// 契约测试：ACP 的 stdio JSON-RPC 2.0 客户端内核。
//
// 这些用例都是从真实故障反推出来的六类形状——不是「测一遍代码」：
// 1. 分片：一行 JSON 被拆成两个 chunk（慢机器上必现）；
// 2. 粘包：一次 chunk 里三行响应；
// 3. 乱序：id=2 的响应比 id=1 先到；
// 4. 超时：server 不回，请求必须自己 reject（否则界面永远「登录中」）；
// 5. stderr 噪声：运行时往 stderr 打日志，不能污染协议解析；
// 6. 意外退出：进程死了，所有未完成请求要一起 reject。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  ACP_ERROR_CODES,
  AcpJsonRpcClient,
  LineSplitter,
  parseJsonRpcLine,
  probeAcpInitialize,
  readInitializeResult,
  type AcpChildProcessLike
} from '../jsonRpcClient.ts'

/** 假子进程：stdin/stdout/stderr 都是 EventEmitter 化的最小流。 */
class FakeStream extends EventEmitter {
  written: string[] = []
  setEncoding(): this {
    return this
  }
  write(chunk: string): boolean {
    this.written.push(chunk)
    return true
  }
  /** 模拟运行时的 stdout 分片到达。 */
  emitData(chunk: string): void {
    this.emit('data', chunk)
  }
}

interface Harness {
  client: AcpJsonRpcClient
  stdin: FakeStream
  stdout: FakeStream
  stderr: FakeStream
  /** 进程退出。 */
  exit: (code: number | null, signal?: string | null) => void
  /** 已写出的请求（解析后的对象）。 */
  requests: () => Array<Record<string, unknown>>
}

function makeHarness(timeoutMs = 2_000): Harness {
  const stdin = new FakeStream()
  const stdout = new FakeStream()
  const stderr = new FakeStream()
  let emitExit: ((code: number | null, signal: string | null) => void) | null = null

  const child: AcpChildProcessLike = {
    pid: 4242,
    stdin: stdin as unknown as NodeJS.WritableStream,
    stdout: stdout as unknown as NodeJS.ReadableStream,
    stderr: stderr as unknown as NodeJS.ReadableStream,
    kill: () => true,
    on: (event: string, listener: (...args: never[]) => void) => {
      if (event === 'exit') {
        emitExit = listener as unknown as (code: number | null, signal: string | null) => void
      }
      return child
    }
  } as AcpChildProcessLike

  const client = new AcpJsonRpcClient({
    spawnOptions: { command: 'fake-acp', spawnImpl: () => child },
    requestTimeoutMs: timeoutMs
  })

  return {
    client,
    stdin,
    stdout,
    stderr,
    exit: (code, signal = null) => emitExit?.(code, signal),
    requests: () =>
      stdin.written
        .join('')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>)
  }
}

test('NDJSON 切行：半包留到下一次，粘包一次吐出多行', () => {
  const splitter = new LineSplitter()
  assert.deepEqual(splitter.push('{"a":1}\n{"b"'), ['{"a":1}'])
  assert.deepEqual(splitter.push(':2}\n{"c":3}\n'), ['{"b":2}', '{"c":3}'])
  assert.deepEqual(splitter.push('tail'), [])
  assert.deepEqual(splitter.flush(), ['tail'])
})

test('CRLF 与空行：Windows 运行时的 \\r\\n 也要吃掉', () => {
  const splitter = new LineSplitter()
  assert.deepEqual(splitter.push('{"a":1}\r\n\r\n'), ['{"a":1}', ''])
})

test('解析行：空行与非 JSON 一律 null（stderr 噪声混进 stdout 时不炸）', () => {
  assert.equal(parseJsonRpcLine(''), null)
  assert.equal(parseJsonRpcLine('   '), null)
  assert.equal(parseJsonRpcLine('INFO starting up'), null)
  assert.equal(parseJsonRpcLine('{"half":'), null)
  assert.deepEqual(parseJsonRpcLine('{"id":1}'), { id: 1 })
})

test('1. 分片：一行响应拆成两个 chunk 仍能解析', async () => {
  const { client, stdout } = makeHarness()
  const pending = client.request('initialize', { protocolVersion: 1 })
  await Promise.resolve()

  stdout.emitData('{"jsonrpc":"2.0","id":1,"res')
  // 半包到达时不应该 resolve，也不应该 reject。
  let settled = false
  void pending.finally(() => {
    settled = true
  })
  await Promise.resolve()
  assert.equal(settled, false, '半包不该提前收尾')

  stdout.emitData('ult":{"protocolVersion":1}}\n')
  assert.deepEqual(await pending, { protocolVersion: 1 })
  client.dispose()
})

test('2. 粘包：一个 chunk 里三行，只有匹配 id 的那条被消费', async () => {
  const { client, stdout } = makeHarness()
  const pending = client.request('initialize', {})
  await Promise.resolve()

  stdout.emitData(
    [
      '{"jsonrpc":"2.0","method":"session/update","params":{"state":"running"}}',
      'garbage line',
      '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      ''
    ].join('\n')
  )

  assert.deepEqual(await pending, { ok: true })
  client.dispose()
})

test('3. 乱序：id=2 先回，id=1 后回，各自对号', async () => {
  const { client, stdout } = makeHarness()
  const first = client.request('first', {})
  await Promise.resolve()
  const second = client.request('second', {})
  await Promise.resolve()

  stdout.emitData('{"jsonrpc":"2.0","id":2,"result":"two"}\n')
  stdout.emitData('{"jsonrpc":"2.0","id":1,"result":"one"}\n')

  assert.equal(await second, 'two')
  assert.equal(await first, 'one')
  client.dispose()
})

test('4. 超时：server 不回，请求自己 reject 且从 Map 里清掉', async () => {
  const { client } = makeHarness(30)
  await assert.rejects(
    () => client.request('initialize', {}),
    (error: Error & { code?: string }) => error.code === ACP_ERROR_CODES.timeout
  )
  client.dispose()
})

test('4b. 超时后的迟到响应被丢弃，不影响后续请求', async () => {
  const { client, stdout } = makeHarness(30)
  await assert.rejects(() => client.request('slow', {}))

  const next = client.request('fast', {})
  await Promise.resolve()
  // 迟到的 id=1（已超时）与正常的 id=2 一起来。
  stdout.emitData('{"jsonrpc":"2.0","id":1,"result":"late"}\n{"jsonrpc":"2.0","id":2,"result":"ok"}\n')
  assert.equal(await next, 'ok')
  client.dispose()
})

test('5. stderr 噪声：写日志不影响协议解析', async () => {
  const { client, stdout, stderr } = makeHarness()
  const pending = client.request('initialize', {})

  stderr.emitData('WARN: quota cache miss\n')
  stderr.emitData('{"jsonrpc":"2.0","id":99,"result":"not-on-stdout"}\n')
  stdout.emitData('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n')

  assert.deepEqual(await pending, { ok: true })
  client.dispose()
})

test('6. 意外退出：所有未完成请求一起 reject（不能挂死）', async () => {
  const { client, exit } = makeHarness(10_000)
  const first = client.request('a', {})
  const second = client.request('b', {})
  await Promise.resolve()

  exit(1)

  for (const pending of [first, second]) {
    await assert.rejects(
      () => pending,
      (error: Error & { code?: string }) => error.code === ACP_ERROR_CODES.exited
    )
  }
  // 退出之后再发请求要立刻拒绝，而不是写进一个死管道。
  await assert.rejects(
    () => client.request('c', {}),
    (error: Error & { code?: string }) => error.code === ACP_ERROR_CODES.exited
  )
})

test('退出时残留半包也会被解析（有些 server 不发尾换行）', async () => {
  const { client, stdout, exit } = makeHarness()
  const pending = client.request('initialize', {})
  await Promise.resolve()

  stdout.emitData('{"jsonrpc":"2.0","id":1,"result":"no-newline"}')
  exit(0)

  assert.equal(await pending, 'no-newline')
})

test('dispose 幂等：重复调用安全，未完成请求按已关闭拒绝', async () => {
  const { client } = makeHarness(10_000)
  const pending = client.request('x', {})
  client.dispose()
  client.dispose()

  await assert.rejects(
    () => pending,
    (error: Error & { code?: string }) => error.code === ACP_ERROR_CODES.disposed
  )
})

test('JSON-RPC error 对象：转成 remote 错误并带上原始 code/message', async () => {
  const { client, stdout } = makeHarness()
  const pending = client.request('authenticate', {})
  await Promise.resolve()

  stdout.emitData(
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"no subscription"}}\n'
  )

  await assert.rejects(
    () => pending,
    (error: Error & { code?: string; data?: unknown }) =>
      error.code === ACP_ERROR_CODES.remote &&
      (error.data as { message?: string }).message === 'no subscription'
  )
  client.dispose()
})

test('通知：server 主动推的 method 事件会被订阅者收到', async () => {
  const { client, stdout } = makeHarness()
  const seen: string[] = []
  const off = client.onNotification((notification) => seen.push(notification.method))

  stdout.emitData('{"jsonrpc":"2.0","method":"session/update","params":{"authUrl":"https://x"}}\n')
  assert.deepEqual(seen, ['session/update'])

  off()
  stdout.emitData('{"jsonrpc":"2.0","method":"session/update","params":{}}\n')
  assert.deepEqual(seen, ['session/update'], '解绑后不该再收到')
  client.dispose()
})

test('initialize 回包校验：版本与 agentInfo 必须对得上', () => {
  assert.deepEqual(readInitializeResult({ protocolVersion: 1, agentInfo: { name: 'antigravity-acp' } }), {
    ok: true,
    info: { agentName: 'antigravity-acp', agentVersion: null, protocolVersion: 1 }
  })
  assert.deepEqual(
    readInitializeResult({
      protocolVersion: 1,
      agentInfo: { name: 'antigravity-acp', version: '1.5.2' }
    }),
    { ok: true, info: { agentName: 'antigravity-acp', agentVersion: '1.5.2', protocolVersion: 1 } }
  )

  // 版本不对：明确拒绝，不「兼容一下」。
  const wrongVersion = readInitializeResult({ protocolVersion: 2, agentInfo: { name: 'x' } })
  assert.equal(wrongVersion.ok, false)
  assert.match((wrongVersion as { message: string }).message, /协议版本/)

  // 没有 name：无法确认对端身份。
  const noName = readInitializeResult({ protocolVersion: 1, agentInfo: {} })
  assert.equal(noName.ok, false)
  assert.match((noName as { message: string }).message, /agentInfo\.name/)

  assert.equal(readInitializeResult(null).ok, false)
  assert.equal(readInitializeResult('text').ok, false)
})

test('probeAcpInitialize：验活成功与启动失败两条路径', async () => {
  const ok = await probeAcpInitialize({
    command: 'fake',
    spawnImpl: () => {
      const stdin = new FakeStream()
      const stdout = new FakeStream()
      const child = {
        pid: 1,
        stdin: stdin as unknown as NodeJS.WritableStream,
        stdout: stdout as unknown as NodeJS.ReadableStream,
        kill: () => true,
        on: () => child
      } as unknown as AcpChildProcessLike
      // 收到请求后立刻回一个合法 initialize 响应。
      stdin.on('newListener', () => undefined)
      queueMicrotask(() =>
        stdout.emitData('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"antigravity-acp"}}}\n')
      )
      return child
    }
  })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.info.agentName, 'antigravity-acp')
  }

  const failed = await probeAcpInitialize({
    command: 'missing',
    spawnImpl: () => {
      throw new Error('spawn ENOENT')
    }
  })
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.code, ACP_ERROR_CODES.spawnFailed)
  }
})
