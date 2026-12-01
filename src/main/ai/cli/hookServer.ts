// ai/cli/hookServer —— 收 CLI 主动推过来的事件。
//
// 为什么需要这个通道：只看 PTY 字节流，我们永远只能靠正则猜「它是不是在调工具」。
// 而 CLI 大多支持 hook（工具调用前后回调），那是**语义**，比字节流可靠得多。
//
// 三条边界：
// 1. **hook 不能拦住 agent 干活**：解析失败、超时、服务没起来，都必须放行。
// 2. **环境变量不可信**：有的 CLI 会把敏感环境变量剥掉（Command Code 就是），
//    所以身份靠请求头 + 端口文件，不靠 env。
// 3. **响应必须是合法 JSON 且语义是「没意见」**：回 4xx/5xx 或空字符串，
//    有的 CLI 会当成 hook 崩溃，进而中断整个任务。

import { createServer, type Server } from 'node:http'
import type { CliHookEvent } from './types.ts'

/** hook 事件的订阅者。 */
export type CliHookListener = (event: CliHookEvent) => void

export interface HookServer {
  readonly port: number
  onEvent(listener: CliHookListener): () => void
  close(): Promise<void>
}

/** 把 CLI 的原始 hook payload 归一成我们的形状。字段取不到就留空，不编造。 */
export function normalizeHookPayload(
  eventName: string,
  raw: unknown
): CliHookEvent {
  const event: CliHookEvent = { event: eventName }
  if (!raw || typeof raw !== 'object') {
    return event
  }

  const body = raw as Record<string, unknown>
  const readString = (key: string): string | undefined => {
    const value = body[key]
    return typeof value === 'string' && value.length > 0 ? value : undefined
  }

  // 各家字段名不完全一致，按已知别名逐个试，取第一个命中的。
  const toolName = readString('tool_name') ?? readString('toolName')
  if (toolName) {
    event.toolName = toolName
  }

  const toolInput = body['tool_input'] ?? body['toolInput']
  if (toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    event.toolInput = toolInput as Record<string, unknown>
  }

  const sessionId = readString('session_id') ?? readString('sessionId')
  if (sessionId) {
    event.sessionId = sessionId
  }

  const cwd = readString('cwd')
  if (cwd) {
    event.cwd = cwd
  }

  return event
}

/** hook 请求体上限。工具输出可能很大，但我们只需要事件，超出就截断而不是拒收。 */
const MAX_BODY_BYTES = 256 * 1024

/**
 * 启动一个 hook 接收服务。
 *
 * 只监听回环地址：hook 是给本机 CLI 调的，不该暴露到网络。
 */
export function startHookServer(port: number): Promise<HookServer> {
  return new Promise((resolve, reject) => {
    const listeners = new Set<CliHookListener>()

    const server: Server = createServer((req, res) => {
      // 只接受 POST；其它方法回 405，但**不动 CLI 的流程**——
      // 这是我们自己的接口被误调，不是 CLI 的错。
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }

      const chunks: Buffer[] = []
      let received = 0
      let truncated = false

      req.on('data', (chunk: Buffer) => {
        if (truncated) {
          return
        }
        received += chunk.length
        if (received > MAX_BODY_BYTES) {
          truncated = true
          return
        }
        chunks.push(chunk)
      })

      req.on('end', () => {
        const eventName =
          (typeof req.headers['x-cli-hook-event'] === 'string'
            ? req.headers['x-cli-hook-event']
            : undefined) ?? 'unknown'

        let parsed: unknown = null
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          // 解析失败也放行：拦住 agent 干活比丢掉一条事件糟糕得多。
        }

        if (parsed !== null) {
          const event = normalizeHookPayload(eventName, parsed)
          for (const listener of listeners) {
            try {
              listener(event)
            } catch {
              // 订阅者自己的 bug 不该影响其它订阅者，更不该影响 CLI。
            }
          }
        }

        // 空对象 = 「没意见，放行」。
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
      })

      req.on('error', () => {
        // 请求本身出错：同样放行，不抛。
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'application/json' })
        }
        res.end('{}')
      })
    })

    server.once('error', reject)

    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      resolve({
        port: actualPort,
        onEvent(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        close() {
          listeners.clear()
          return new Promise<void>((done) => server.close(() => done()))
        }
      })
    })
  })
}
