// ai/acp/browserShim —— 把 ACP 运行时的 `BROWSER <url>` 调用接回主进程。
//
// 为什么需要它：官方 ACP 在登录时按 Unix 惯例调用 `$BROWSER <url>`。
// 直接把它指向系统浏览器会让我们**看不到**那个 URL，于是界面无法显示
// 「重新打开浏览器 / 复制链接 / 手动粘贴回调」，用户只剩一个卡住的「登录中」。
//
// 做法：生成一个极小的垫片脚本，把 URL 写回本地回环端点（失败则写事件文件），
// 自己立刻 exit 0。主进程收到后再决定怎么处理。
//
// 三条约束（每一条都对应一次真实踩坑）：
// 1. **垫片必须是 CommonJS**：`.mjs` 会被按 ESM 解析，`require` 直接
//    `ReferenceError`，垫片 100% 起不来（登录卡死的第一个真因）。
// 2. **Windows 的 BROWSER 不能是 `.cmd`**：Python 的 `webbrowser` 对 `.cmd`
//    走 `cmd.exe /c`，而 `list2cmdline` 只给「含空格」的参数加引号——OAuth URL
//    没有空格，里面的 `&` 就被 cmd 当成命令分隔符切开，运行时只能拿到
//    `...?response_type=code` 这一截（第二个真因）。
//    所以 BROWSER 写成「exe + 脚本 + %s」：`webbrowser` 会走
//    `Popen([exe, script, url])` 直传 argv，`&` 只是普通字符。
// 3. **不依赖外部 node**：垫片用 `ELECTRON_RUN_AS_NODE=1` 跑当前 Electron 二进制，
//    用户机器上没有装 Node 也能用。
//
// URL 白名单在服务层，不在这里：垫片只负责把字符串送回来。
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

/** 垫片脚本文件名。**必须**是 `.cjs`，见文件头第 1 条。 */
export const SHIM_SCRIPT_NAME = 'browser-shim.cjs'

/** 旧版（ESM，秒崩）文件名。生成新垫片时顺手清掉，免得留个坏文件误导排查。 */
export const LEGACY_SHIM_SCRIPT_NAME = 'browser-shim.mjs'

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

function writeInbox() {
  if (!inbox) {
    return
  }
  try {
    const file = path.join(inbox, 'browser-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json')
    fs.mkdirSync(inbox, { recursive: true })
    fs.writeFileSync(file, payload, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // 写不进事件文件也不该让登录失败：主进程还有超时兜底。
  }
}

if (!endpoint) {
  writeInbox()
  process.exit(0)
}

let target
try {
  target = new URL(endpoint)
} catch {
  writeInbox()
  process.exit(0)
}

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
request.on('error', () => {
  writeInbox()
  process.exit(0)
})
request.on('timeout', () => {
  request.destroy()
  writeInbox()
  process.exit(0)
})
request.end(payload)
`
}

/**
 * Windows 包装器：给**会自己解析引号**的调用方用（cmd、PowerShell、手敲）。
 *
 * `%*` 会把参数原样拼回命令行，URL 里的 `&` 就又交给 cmd 了；
 * `"%~1"` 把第一个参数剥掉外层引号再重新加引号，`&` 变成引号内字符。
 * 注意：这条路径**救不了** Python 的 `webbrowser`——它压根不给 URL 加引号，
 * 截断发生在这个 .cmd 被执行之前。所以 BROWSER 不指向它，见 `buildBrowserCommand`。
 */
export function buildWindowsWrapper(execPath: string, scriptPath: string): string {
  return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${execPath}" "${scriptPath}" "%~1"\r\n`
}

/** Unix 包装器：0o700，只有本人可执行。`"$@"` 天然保留 `&`。 */
export function buildUnixWrapper(execPath: string, scriptPath: string): string {
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${execPath}" "${scriptPath}" "$@"\n`
}

/**
 * 写进 `BROWSER` 环境变量的值。
 *
 * - Windows：`"<exe>" "<script>" %s`。Python 的 `webbrowser` 会 `shlex.split`
 *   成 `[exe, script, '%s']`，再把 `%s` 换成 URL 走 `Popen(list)` —— 不经 shell，
 *   `&` 与空格都只是一个普通字符。这是真机验证过的唯一稳定形态。
 * - 其它平台：指向 `.sh`，靠 shebang + `"$@"` 保参数。
 */
export function buildBrowserCommand(
  platform: NodeJS.Platform,
  execPath: string,
  scriptPath: string
): string {
  if (platform === 'win32') {
    return `"${execPath}" "${scriptPath}" %s`
  }
  return scriptPath
}

export interface BrowserShimPaths {
  /** 生成目录，便于展示与清理。 */
  dir: string
  script: string
  /** 包装器文件（Windows `.cmd` / 其余 `.sh`）；给会自己加引号的调用方用。 */
  wrapper: string
  /** 原样写进 `BROWSER` 的值：Windows 是带 `%s` 的命令行，其余是脚本路径。 */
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
  const script = join(dir, SHIM_SCRIPT_NAME)
  await mkdir(inboxDir, { recursive: true })
  await writeFile(script, buildShimScriptSource(), { encoding: 'utf8', mode: 0o600 })
  // 旧版 ESM 垫片是「登录卡死」的真因之一，留着只会让下一次排查看错文件。
  await rm(join(dir, LEGACY_SHIM_SCRIPT_NAME), { force: true })

  const command = buildBrowserCommand(deps.platform, deps.execPath, script)

  if (deps.platform === 'win32') {
    const wrapper = join(dir, 'browser-shim.cmd')
    await writeFile(wrapper, buildWindowsWrapper(deps.execPath, script), 'utf8')
    return { dir, script, wrapper, command, inboxDir }
  }

  const wrapper = join(dir, 'browser-shim.sh')
  await writeFile(wrapper, buildUnixWrapper(deps.execPath, script), 'utf8')
  await chmod(wrapper, 0o700)
  return { dir, script, wrapper, command, inboxDir }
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

// ---------------------------------------------------------------- stderr / inbox 兜底

/**
 * 从运行时 stderr 里抠出授权链接。
 *
 * 为什么必需（不是「可选兜底」）：官方 `agy_acp_server` 1.5.2 实测**不通过
 * ACP 通知推 URL，也不 resolve `authenticate`**，它只往 stderr 打一行：
 *
 *   `Open the following link to authenticate the ACP server: https://accounts.google.com/...`
 *
 * 不读 stderr 就等于永远拿不到 URL——即使垫片完全正常，界面也会一直卡在
 * 「正在启动运行时」。白名单仍然由调用方用 `isAllowedAuthUrl` 复核。
 */
/**
 * 从运行时 stderr 这一类「纯文本日志」里抠出授权链接。
 *
 * 为什么必需（不是「可选兜底」）：官方 `agy_acp_server` 1.5.2 实测**不通过
 * ACP 通知推 URL，也不 resolve `authenticate`**，它只往 stderr 打一行：
 *
 *   `Open the following link to authenticate the ACP server: https://accounts.google.com/...`
 *
 * 不读 stderr 就等于永远拿不到 URL——即使垫片完全正常，界面也会一直卡在
 * 「正在启动运行时」。白名单在这里就要过：调用方拿到的是「可以打开」的地址。
 */
export function extractAuthUrlFromStderr(text: string): string | null {
  return extractAuthUrlsFromText(text)[0] ?? null
}

/**
 * 从任意一段文本里取出**所有**通过白名单的 URL。
 *
 * 按块扫比按行扫更不容易漏：运行时可能把日志前缀和 URL 拼在同一块里，
 * 也可能一行里同时出现回调地址与授权地址。调用方自己去重。
 */
export function extractAuthUrlsFromText(text: string): string[] {
  if (text === '') {
    return []
  }
  // URL 到空白 / 引号 / 尖括号为止；OAuth 链接里不会有这些字符。
  const matches = text.match(/https?:\/\/[^\s"'<>]+/g)
  if (!matches) {
    return []
  }
  const seen = new Set<string>()
  const urls: string[] = []
  for (const candidate of matches) {
    // 去掉运行时日志偶尔会带上的句尾标点。
    const trimmed = candidate.replace(/[.,;)\]]+$/, '')
    if (seen.has(trimmed) || !isAllowedAuthUrl(trimmed)) {
      continue
    }
    seen.add(trimmed)
    urls.push(trimmed)
  }
  return urls
}

/**
 * drain 事件目录：把垫片写下的所有 JSON 读出来并删除。
 *
 * 为什么要有它：回环 HTTP 可能失败（端口还没起、杀软拦本地连接、
 * 用户改了代理），那时垫片只能落文件。只写不读等于白写。
 * 单次调用即清空，避免文件无限堆积。
 */
export async function drainBrowserInbox(inboxDir: string): Promise<string[]> {
  let entries: string[]
  try {
    entries = await readdir(inboxDir)
  } catch {
    return []
  }
  const urls: string[] = []
  for (const name of entries) {
    if (!name.endsWith('.json')) {
      continue
    }
    const file = join(inboxDir, name)
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        const url = (parsed as Record<string, unknown>)['url']
        if (typeof url === 'string' && url !== '') {
          urls.push(url)
        }
      }
    } catch {
      // 半截文件（垫片还在写）或手改坏了：删掉，下一拍还会再写一份。
    }
    await rm(file, { force: true })
  }
  return urls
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
