// ai/cli/hookServer 的契约测试。
//
// 这组测试的核心不是「能收到事件」，而是**收不到也不能拦住 CLI**——
// 那才是真正会伤到用户的失败模式。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { normalizeHookPayload, startHookServer } from '../hookServer.ts'
import type { CliHookEvent } from '../types.ts'

test('归一化：取到工具名、参数、会话与目录', () => {
  const event = normalizeHookPayload('PreToolUse', {
    tool_name: 'shell_command',
    tool_input: { command: 'ls -la' },
    session_id: 'sess-1',
    cwd: '/work'
  })
  assert.deepEqual(event, {
    event: 'PreToolUse',
    toolName: 'shell_command',
    toolInput: { command: 'ls -la' },
    sessionId: 'sess-1',
    cwd: '/work'
  })
})

test('归一化：兼容驼峰别名，取不到就留空，不编造', () => {
  const event = normalizeHookPayload('PostToolUse', {
    toolName: 'read_file',
    toolInput: { absolute_path: '/a.txt' }
  })
  assert.equal(event.toolName, 'read_file')
  assert.deepEqual(event.toolInput, { absolute_path: '/a.txt' })
  // 没有的字段不能瞎填
  assert.equal(event.sessionId, undefined)
  assert.equal(event.cwd, undefined)
})

test('归一化：非对象输入只保留事件名，不抛错', () => {
  assert.deepEqual(normalizeHookPayload('Stop', null), { event: 'Stop' })
  assert.deepEqual(normalizeHookPayload('Stop', 'not-json-object'), { event: 'Stop' })
  assert.deepEqual(normalizeHookPayload('Stop', [1, 2, 3]), { event: 'Stop' })
})

test('归一化：tool_input 不是对象时忽略，避免下游拿到数组', () => {
  const event = normalizeHookPayload('PreToolUse', { tool_input: [1, 2] })
  assert.equal(event.toolInput, undefined)
})

async function post(
  port: number,
  body: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/hook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body
  })
  return { status: response.status, text: await response.text() }
}

test('收到合法事件：订阅者收到归一化结果，响应是「放行」', async () => {
  const server = await startHookServer(0)
  try {
    const seen: CliHookEvent[] = []
    server.onEvent((event) => seen.push(event))

    const response = await post(
      server.port,
      JSON.stringify({ tool_name: 'write_file', tool_input: { file_path: '/x' } }),
      { 'x-cli-hook-event': 'PreToolUse' }
    )

    assert.equal(response.status, 200)
    // 必须是合法 JSON 且语义为「没意见」，否则 CLI 会当成 hook 崩了
    assert.deepEqual(JSON.parse(response.text), {})
    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.event, 'PreToolUse')
    assert.equal(seen[0]?.toolName, 'write_file')
  } finally {
    await server.close()
  }
})

test('非法 JSON 也回 200 放行，绝不拦住 CLI', async () => {
  const server = await startHookServer(0)
  try {
    const seen: CliHookEvent[] = []
    server.onEvent((event) => seen.push(event))

    const response = await post(server.port, 'this is not json', {
      'x-cli-hook-event': 'PreToolUse'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(JSON.parse(response.text), {})
    // 解析失败就不该产生事件——宁缺勿错
    assert.equal(seen.length, 0)
  } finally {
    await server.close()
  }
})

test('非 POST 方法回放行而不是报错', async () => {
  const server = await startHookServer(0)
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/hook`, { method: 'GET' })
    assert.equal(response.status, 405)
    assert.deepEqual(JSON.parse(await response.text()), {})
  } finally {
    await server.close()
  }
})

test('订阅者抛错不影响其它订阅者，也不影响 CLI', async () => {
  const server = await startHookServer(0)
  try {
    const seen: string[] = []
    server.onEvent(() => {
      throw new Error('订阅者自己的 bug')
    })
    server.onEvent((event) => seen.push(event.event))

    const response = await post(server.port, JSON.stringify({ tool_name: 'x' }), {
      'x-cli-hook-event': 'PreToolUse'
    })

    assert.equal(response.status, 200)
    // 好的订阅者仍然收到
    assert.deepEqual(seen, ['PreToolUse'])
  } finally {
    await server.close()
  }
})

test('取消订阅后不再收到事件', async () => {
  const server = await startHookServer(0)
  try {
    const seen: CliHookEvent[] = []
    const off = server.onEvent((event) => seen.push(event))

    await post(server.port, JSON.stringify({ tool_name: 'a' }), { 'x-cli-hook-event': 'PreToolUse' })
    off()
    await post(server.port, JSON.stringify({ tool_name: 'b' }), { 'x-cli-hook-event': 'PreToolUse' })

    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.toolName, 'a')
  } finally {
    await server.close()
  }
})

test('缺少事件头时用 unknown 兜底，不丢整条事件', async () => {
  const server = await startHookServer(0)
  try {
    const seen: CliHookEvent[] = []
    server.onEvent((event) => seen.push(event))

    await post(server.port, JSON.stringify({ tool_name: 'x' }))

    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.event, 'unknown')
  } finally {
    await server.close()
  }
})
