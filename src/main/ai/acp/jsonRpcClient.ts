// ai/acp/jsonRpcClient —— ACP 的标准 stdio JSON-RPC 2.0 客户端内核。
//
// 只做协议：起子进程、按行切 NDJSON、请求 id 映射、超时、通知、退出收尾。
// 不含业务判断（谁该登录、装在哪、显示什么），那些在 services / installer 里。
//
// 三条必须写死的观察，因为它们是真实崩溃过的形状：
// 1. **chunk 不等于行**：一个 `stdout` 事件可能只有半行，也可能一次来三行。
//    少一层缓冲就会出现「JSON.parse 到一半」的间歇性失败，且只在慢机器上复现。
// 2. **响应不保证顺序**：server 可能先回 id=2 再回 id=1。按到达顺序当队列是错的。
// 3. **进程死了不等于请求有结果**：必须统一 reject，否则 await 永远挂着，
//    界面上表现为「登录中」永不结束——比报错更难查。
//
// 本文件不 import electron，也不做磁盘 IO：单测可以直接喂假进程。
import { spawn as nodeSpawn } from 'node:child_process'

/** 最小子进程契约：只描述我们会用到的字段，测试可以传假实现。 */
export interface AcpChildProcessLike {
  readonly pid?: number
  readonly stdin: NodeJS.WritableStream
  readonly stdout: NodeJS.ReadableStream
  readonly stderr?: NodeJS.ReadableStream
  kill(signal?: NodeJS.Signals | number): boolean
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface AcpSpawnOptions {
  /** 可执行文件绝对路径或 PATH 里的名字。 */
  command: string
  args?: readonly string[]
  cwd?: string
  /** 显式环境；缺省继承宿主（隔离由调用方构造，见 antigravityService）。 */
  env?: Record<string, string | undefined>
  spawnImpl?: (options: AcpSpawnOptions) => AcpChildProcessLike
}

export interface AcpJsonRpcClientOptions {
  spawnOptions: AcpSpawnOptions
  /** 单次请求超时；ACP 的 initialize 在冷启动机器上可能接近 10 秒。 */
  requestTimeoutMs?: number
  /**
   * stderr 每来一行回调一次（已去掉行尾换行）。
   *
   * 为什么协议层要给这个口子：官方 `agy_acp_server` 把 OAuth 授权链接
   * **只打在 stderr**，既不通过 ACP 通知推，也不 resolve `authenticate`。
   * 只在协议层 `console.warn` 掉，业务层就永远拿不到 URL，
   * 界面上表现为「一直卡在正在启动运行时」。
   */
  onStderr?: (line: string) => void
  /**
   * stderr 的**原始块**回调（未切行）。授权链接可能和别的日志拼在同一块里，
   * 按块扫比按行更不容易漏。两者互不替代，服务层按需要各扫一次。
   */
  onStderrChunk?: (chunk: string) => void
}

export interface AcpNotification {
  method: string
  params?: unknown
}

export interface JsonRpcErrorShape {
  code: number
  message: string
  data?: unknown
}

export type AcpRequestOutcome = { ok: true; result: unknown } | { ok: false; error: JsonRpcErrorShape }

const DEFAULT_TIMEOUT_MS = 30_000

/** 协议错误码：用字符串常量而不是随手 throw，调用方要按码分支。 */
export const ACP_ERROR_CODES = {
  timeout: 'E_ACP_TIMEOUT',
  exited: 'E_ACP_EXITED',
  disposed: 'E_ACP_DISPOSED',
  badResponse: 'E_ACP_BAD_RESPONSE',
  spawnFailed: 'E_ACP_SPAWN_FAILED',
  /** server 回了 JSON-RPC error 对象（不是我们的码，但需要同一套 DTO）。 */
  remote: 'E_ACP_REMOTE'
} as const

export class AcpClientError extends Error {
  readonly code: string
  readonly data?: unknown

  constructor(code: string, message: string, data?: unknown) {
    super(message)
    this.name = 'AcpClientError'
    this.code = code
    this.data = data
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  method: string
}

/** 把一段 stdout 字节流增量切成完整行。半包留在 tail 里等下一块。 */
export class LineSplitter {
  private tail = ''

  /** 喂一块数据，返回**已经完整**的行（不含换行符）。 */
  push(chunk: string): string[] {
    const joined = this.tail + chunk
    const parts = joined.split('\n')
    // 最后一段没有换行符，是半包，留到下一次。
    this.tail = parts.pop() ?? ''
    return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  }

  /** 进程结束时把残留的半包吐出来（有些 server 不发尾换行）。 */
  flush(): string[] {
    const rest = this.tail.trim()
    this.tail = ''
    return rest === '' ? [] : [rest]
  }
}

/** 解析一行 NDJSON；空行、非 JSON、非对象一律返回 null（stderr 噪声会混进来）。 */
export function parseJsonRpcLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (trimmed === '' || !trimmed.startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export class AcpJsonRpcClient {
  private readonly child: AcpChildProcessLike
  private readonly timeoutMs: number
  private readonly pending = new Map<number, PendingRequest>()
  private readonly notificationListeners = new Set<(notification: AcpNotification) => void>()
  private readonly splitter = new LineSplitter()
  private readonly stderrSplitter = new LineSplitter()
  private readonly stderrListener: ((line: string) => void) | null
  private readonly stderrChunkListener: ((chunk: string) => void) | null
  private nextId = 1
  private closed = false
  /** 退出原因只记一次，避免 exit + error 两个事件把 code 覆盖成 null。 */
  private exitError: AcpClientError | null = null

  constructor(options: AcpJsonRpcClientOptions) {
    this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS
    this.stderrListener = options.onStderr ?? null
    this.stderrChunkListener = options.onStderrChunk ?? null
    const spawnImpl = options.spawnOptions.spawnImpl ?? defaultSpawn
    try {
      this.child = spawnImpl(options.spawnOptions)
    } catch (error) {
      throw new AcpClientError(
        ACP_ERROR_CODES.spawnFailed,
        error instanceof Error ? error.message : String(error)
      )
    }

    this.child.stdout.setEncoding?.('utf8')
    this.child.stdout.on('data', (chunk: string | Buffer) => this.onStdout(String(chunk)))
    this.child.stderr?.setEncoding?.('utf8')
    this.child.stderr?.on('data', (chunk: string | Buffer) => this.onStderr(String(chunk)))
    this.child.on('exit', (code, signal) => this.onExit(code, signal))
    this.child.on('error', (error) => this.onExit(null, error.message))
  }

  get pid(): number | null {
    return this.child.pid ?? null
  }

  /** 订阅 server 主动推的通知（session/update 等）。返回解绑函数。 */
  onNotification(listener: (notification: AcpNotification) => void): () => void {
    this.notificationListeners.add(listener)
    return () => this.notificationListeners.delete(listener)
  }

  /** 发一个请求并等它的响应。超时 / 退出都会 reject（带稳定 code）。 */
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(this.exitError ?? new AcpClientError(ACP_ERROR_CODES.exited, 'ACP 进程已退出'))
    }
    const id = this.nextId
    this.nextId += 1
    // 按次超时：`authenticate` 是长耗时阻塞 RPC（等用户在浏览器完成 OAuth），
    // 固定 15 秒会在用户刚输完密码时把它杀掉。
    const effectiveTimeout = timeoutMs ?? this.timeoutMs

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        // 先删再 reject：晚到的响应不能再去 resolve 一个已失效的 Promise。
        this.pending.delete(id)
        reject(new AcpClientError(ACP_ERROR_CODES.timeout, `ACP 请求超时：${method}`))
      }, effectiveTimeout)

      this.pending.set(id, { resolve, reject, timer, method })
      try {
        this.write({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(
          new AcpClientError(
            ACP_ERROR_CODES.exited,
            error instanceof Error ? error.message : String(error)
          )
        )
      }
    })
  }

  /** 主动关闭：先置 closed，再统一收尾未完成请求，最后杀进程。 */
  dispose(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.failAllPending(new AcpClientError(ACP_ERROR_CODES.disposed, 'ACP 客户端已关闭'))
    try {
      this.child.kill()
    } catch {
      // 进程可能已经死了；关闭请求不该再抛。
    }
  }

  private write(payload: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private onStdout(chunk: string): void {
    for (const line of this.splitter.push(chunk)) {
      this.handleLine(line)
    }
  }

  private onStderr(chunk: string): void {
    // 原始块先给出去：授权链接可能和别的日志拼在同一块里，按块扫不易漏。
    this.stderrChunkListener?.(chunk)
    for (const line of this.stderrSplitter.push(chunk)) {
      const trimmed = line.trim()
      if (trimmed === '') {
        continue
      }
      // 先交给业务层：它才是需要这行内容的人（授权链接就在 stderr 里）。
      this.stderrListener?.(trimmed)
      // 仍然写日志：运行时的诊断信息对排查有用，但不能替代上面那条通路。
      console.warn('[acp] stderr:', trimmed.slice(0, 400))
    }
  }

  private handleLine(line: string): void {
    const message = parseJsonRpcLine(line)
    if (!message) {
      return
    }

    const id = message['id']
    if (typeof id === 'number') {
      const entry = this.pending.get(id)
      if (!entry) {
        // 超时后晚到的响应：丢掉即可，不能当成新请求。
        return
      }
      this.pending.delete(id)
      clearTimeout(entry.timer)

      const error = message['error']
      if (error && typeof error === 'object') {
        const shape = toErrorShape(error as Record<string, unknown>)
        entry.reject(new AcpClientError(ACP_ERROR_CODES.remote, shape.message, shape))
        return
      }
      entry.resolve(message['result'])
      return
    }

    const method = message['method']
    if (typeof method === 'string') {
      const notification: AcpNotification = {
        method,
        ...(message['params'] !== undefined ? { params: message['params'] } : {})
      }
      for (const listener of this.notificationListeners) {
        try {
          listener(notification)
        } catch {
          // 订阅者自己的 bug 不该拖垮协议层。
        }
      }
    }
  }

  private onExit(code: number | null, detail: string | null): void {
    if (this.closed) {
      return
    }
    this.closed = true
    // 残留半包也要解一次：有些 server 退出前最后一条不带换行。
    for (const line of this.splitter.flush()) {
      this.handleLine(line)
    }
    const reason = detail ?? (code === null ? '进程退出' : `进程退出（code ${code}）`)
    this.exitError = new AcpClientError(ACP_ERROR_CODES.exited, `ACP ${reason}`)
    this.failAllPending(this.exitError)
  }

  private failAllPending(error: AcpClientError): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }
}

function toErrorShape(raw: Record<string, unknown>): JsonRpcErrorShape {
  const code = typeof raw['code'] === 'number' ? raw['code'] : -1
  const message = typeof raw['message'] === 'string' ? raw['message'] : '未知 ACP 错误'
  return { code, message, ...(raw['data'] !== undefined ? { data: raw['data'] } : {}) }
}

function defaultSpawn(options: AcpSpawnOptions): AcpChildProcessLike {
  const child = nodeSpawn(options.command, [...(options.args ?? [])], {
    cwd: options.cwd,
    env: options.env as NodeJS.ProcessEnv | undefined,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  return child as unknown as AcpChildProcessLike
}

// ---------------------------------------------------------------- 验活

export interface AcpInitializeInfo {
  /** server 自报的名字；官方反重力为 'antigravity-acp'。 */
  agentName: string
  agentVersion: string | null
  protocolVersion: number
}

export type ProbeAcpResult =
  | { ok: true; info: AcpInitializeInfo }
  | { ok: false; code: string; message: string }

/**
 * 标准 ACP 验活：发 `initialize`（protocolVersion: 1），严格校验回包。
 *
 * 「装上了」和「能用」是两回事：包能解开、文件能执行，仍然可能因为缺依赖
 * 或版本不兼容起不来。只有 initialize 通了才算 verified。
 */
export async function probeAcpInitialize(
  spawnOptions: AcpSpawnOptions,
  options: { timeoutMs?: number } = {}
): Promise<ProbeAcpResult> {
  let client: AcpJsonRpcClient
  try {
    client = new AcpJsonRpcClient({
      spawnOptions,
      requestTimeoutMs: options.timeoutMs ?? 15_000
    })
  } catch (error) {
    return {
      ok: false,
      code: error instanceof AcpClientError ? error.code : ACP_ERROR_CODES.spawnFailed,
      message: error instanceof Error ? error.message : String(error)
    }
  }

  try {
    const result = await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {}
    })
    return readInitializeResult(result)
  } catch (error) {
    if (error instanceof AcpClientError) {
      return { ok: false, code: error.code, message: error.message }
    }
    return { ok: false, code: ACP_ERROR_CODES.badResponse, message: String(error) }
  } finally {
    client.dispose()
  }
}

/** 校验 `initialize` 的回包结构。纯函数，方便单测直接喂异常回包。 */
export function readInitializeResult(result: unknown): ProbeAcpResult {
  if (typeof result !== 'object' || result === null) {
    return { ok: false, code: ACP_ERROR_CODES.badResponse, message: 'ACP 未返回 initialize 结果' }
  }
  const record = result as Record<string, unknown>
  const protocolVersion = record['protocolVersion']
  if (protocolVersion !== 1) {
    return {
      ok: false,
      code: ACP_ERROR_CODES.badResponse,
      message: `ACP 协议版本不匹配：期望 1，实际 ${String(protocolVersion)}`
    }
  }

  const agentInfo = record['agentInfo']
  const info = typeof agentInfo === 'object' && agentInfo !== null ? (agentInfo as Record<string, unknown>) : {}
  const agentName = typeof info['name'] === 'string' ? info['name'].trim() : ''
  if (agentName === '') {
    return {
      ok: false,
      code: ACP_ERROR_CODES.badResponse,
      message: 'ACP initialize 回包缺少 agentInfo.name，无法确认对端身份'
    }
  }

  return {
    ok: true,
    info: {
      agentName,
      agentVersion: typeof info['version'] === 'string' ? info['version'] : null,
      protocolVersion: 1
    }
  }
}
