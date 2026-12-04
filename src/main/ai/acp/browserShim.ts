// ai/acp/browserShim —— 把 ACP 运行时的 `BROWSER <url>` 调用接回主进程。
//
// 为什么需要它：官方 ACP 在登录时按 Unix 惯例调用 `$BROWSER <url>`。
// 直接把它指向系统浏览器会让我们**看不到**那个 URL，于是界面无法显示
// 「重新打开浏览器 / 复制链接 / 手动粘贴回调」，用户只剩一个卡住的「登录中」。
//
// 做法：生成一个极小的垫片脚本，把 URL 写回本地回环端点（失败则写事件文件），
// 自己立刻 exit 0。主进程收到后再决定怎么处理。
//
// 两条约束：
// 1. **不依赖外部 node**：垫片用 `ELECTRON_RUN_AS_NODE=1` 跑当前 Electron 二进制，
//    用户机器上没有装 Node 也能用。
// 2. **垫片只允许被登录流程调用**：URL 必须过白名单（https / 本机回环），
//    否则等于把任意 URL 交给系统浏览器——那是一个可被利用的跳板。
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

/** 垫片脚本内容；刻意不用任何 npm 包，只碰 node 内置。 */
export function buildShimScriptSource(): string {
  return `// PointStudio 反重力登录垫片（自动生成，请勿手改）。
// ACP 运行时用 BROWSER 环境变量调它：argv[2] 是授权页 URL。
// 行为：尽力把 URL 交回主进程，然后永远 exit 0——登录流程不该因为我们卡住。
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const url = process.argv[2] || ''
if (!url) {
  process.exit(0)
}

const endpoint = process.env.POINTSTUDIO_BROWSER_SHIM_ENDPOINT || ''
const inbox = process.env.POINTSTUDIO_BROWSER_SHIM_INBOX || ''
const payload = JSON.stringify({ url })

function writeInbox(callback) {
  if (!inbox) {
    callback()
    return
  }
  try {
    const file = path.join(inbox, 'browser-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json')
    fs.mkdirSync(inbox, { recursive: true })
    fs.writeFileSync(file, payload, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // 写不进事件文件也不该让登录失败：主进程还有超时兜底。
  }
  callback()
}

if (!endpoint) {
  writeInbox(() => process.exit(0))
} else {
  let target
  try {
    target = new URL(endpoint)
  } catch {
    writeInbox(() => process.exit(0))
    target = null
  }
  if (!target) {
    // 已在上面收尾。
  } else {
    const request = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: '/browser',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
        timeout: 1500
      },
      (response) => {
        response.resume()
        response.on('end', () => process.exit(0))
      }
    )
    request.on('error', () => writeInbox(() => process.exit(0)))
    request.on('timeout', () => {
      request.destroy()
      writeInbox(() => process.exit(0))
    })
    request.end(payload)
  }
}
`
}

/** Windows 包装器：.cmd 只是转手；真正的逻辑在 .mjs 里。 */
export function buildWindowsWrapper(execPath: string, scriptPath: string): string {
  return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${execPath}" "${scriptPath}" %*\r\n`
}

/** Unix 包装器：0o700，只有本人可执行。 */
export function buildUnixWrapper(execPath: string, scriptPath: string): string {
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${execPath}" "${scriptPath}" "$@"\n`
}

export interface BrowserShimPaths {
  /** 生成目录，便于展示与清理。 */
  dir: string
  script: string
  /** 写进 BROWSER 的那个路径：Windows 是 .cmd，其余是 .sh。 */
  command: string
  inboxDir: string
}

export interface BrowserShimDeps {
  platform: NodeJS.Platform
  execPath: string
}

/**
 * 生成（或覆盖）垫片。每次启动都覆盖写：版本升级后旧垫片不能留。
 * 失败向上抛——垫片不可用时登录流程本来就没法正确工作，不该静默降级到「用系统浏览器」。
 */
export async function ensureBrowserShim(
  userDataDir: string,
  deps: BrowserShimDeps
): Promise<BrowserShimPaths> {
  const dir = join(userDataDir, 'antigravity', 'shims')
  const inboxDir = join(dir, 'inbox')
  const script = join(dir, 'browser-shim.mjs')
  await mkdir(inboxDir, { recursive: true })
  await writeFile(script, buildShimScriptSource(), { encoding: 'utf8', mode: 0o600 })

  if (deps.platform === 'win32') {
    const command = join(dir, 'browser-shim.cmd')
    await writeFile(command, buildWindowsWrapper(deps.execPath, script), 'utf8')
    return { dir, script, command, inboxDir }
  }

  const command = join(dir, 'browser-shim.sh')
  await writeFile(command, buildUnixWrapper(deps.execPath, script), 'utf8')
  await chmod(command, 0o700)
  return { dir, script, command, inboxDir }
}

// ---------------------------------------------------------------- URL 白名单

/** 登录页只可能是 https，或本机回环的 http（本地 OAuth 回调）。 */
export function isAllowedAuthUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol === 'https:') {
    return url.hostname !== ''
  }
  if (url.protocol !== 'http:') {
    return false
  }
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
}

/**
 * 手动回调 URL 的白名单：必须是 `http://127.0.0.1:<port>/...` 或 `http://localhost:<port>/...`。
 *
 * 这是**防 SSRF 的那道门**：用户粘贴的字符串会被主进程直接 GET。
 * 放行 https 或任意主机，等于给渲染层（以及任何能触发它的地方）一个内网探测器。
 */
export function isLoopbackCallbackUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'http:') {
    return false
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    return false
  }
  return url.port !== '' && Number(url.port) > 0
}

// ---------------------------------------------------------------- 回环接收端

export interface BrowserUrlReceiverOptions {
  /** 收到 URL 后回调；本类不做业务判断。 */
  onUrl: (url: string) => void
  /** 日志出口；缺省 console。 */
  onError?: (error: Error) => void
}

/**
 * 本地回环端点：垫片 POST /browser，这里转成回调。
 *
 * 只绑 127.0.0.1 且不对外暴露端口：任何本机进程都能猜到端口，
 * 所以收到的 URL 仍然要过 `isAllowedAuthUrl`（服务层做）。
 */
export class BrowserUrlReceiver {
  private server: Server | null = null
  private port: number | null = null
  private readonly options: BrowserUrlReceiverOptions

  constructor(options: BrowserUrlReceiverOptions) {
    this.options = options
  }

  get endpoint(): string | null {
    return this.port === null ? null : `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<string> {
    if (this.server) {
      return this.endpoint ?? ''
    }
    const server = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/browser') {
        response.statusCode = 404
        response.end()
        return
      }
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => {
        // 防御：URL 不该超过 8 KB；超了直接断，不无限缓冲。
        if (chunks.reduce((sum, item) => sum + item.byteLength, 0) > 8_192) {
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      request.on('end', () => {
        response.statusCode = 204
        response.end()
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (typeof parsed === 'object' && parsed !== null) {
            const url = (parsed as Record<string, unknown>)['url']
            if (typeof url === 'string' && url !== '') {
              this.options.onUrl(url)
            }
          }
        } catch (error) {
          this.options.onError?.(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
    server.on('error', (error) => this.options.onError?.(error))

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })

    const address = server.address() as AddressInfo | null
    this.port = address?.port ?? null
    this.server = server
    if (this.port === null) {
      throw new Error('本地回环端口分配失败')
    }
    return this.endpoint ?? ''
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = null
    if (!server) {
      return
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
