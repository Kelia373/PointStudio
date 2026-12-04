// ai/acp/registryInstaller —— 从官方 ACP Registry 自托管安装反重力运行时。
//
// 全部产物落在 **PointStudio 自己的 userData** 下：
//   userData/agent-runtimes/antigravity/<version>/
// 绝不探测、读取、回退或拼接任何第三方客户端的路径（红线）。
//
// 安装不是「下载完就算」：包要校验 SHA-256 与魔数，落盘要原子，
// 落盘后还要用 ACP `initialize` 验活。任何一步失败都要能说清失败在哪一步。
//
// 依赖全部是 Node 内置（fetch / crypto / fs / path / os）；
// 解压交给系统自带的 PowerShell / unzip / tar，不引第三方库。
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { probeAcpInitialize, type AcpSpawnOptions } from './jsonRpcClient.ts'

export const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
export const ANTIGRAVITY_REGISTRY_ID = 'antigravity-acp'

/** 安装进度阶段。与 IPC 的 install-progress.stage 一一对应。 */
export type InstallStage =
  | 'fetching-registry'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'probing'
  | 'done'
  | 'error'

export interface InstallProgress {
  stage: InstallStage
  /** 0~100；只在下载阶段有值，其余为 null。 */
  percent: number | null
  message: string
}

export type InstallResult =
  | {
      ok: true
      version: string
      executablePath: string
      sha256: string | null
      verified: boolean
      probeMessage: string | null
    }
  | { ok: false; code: string; message: string }

/** 依赖注入面：单测全部替换，真实运行用默认实现。 */
export interface RegistryInstallerDeps {
  fetchImpl: typeof fetch
  /** 平台键，如 'windows-x86_64'；缺省由 process.platform + process.arch 推导。 */
  platformKey?: string
  now: () => string
  /** 解压器：`archivePath` → `destDir`。 */
  extract: (archivePath: string, destDir: string) => Promise<void>
  /** 验活。 */
  probe: (spawnOptions: AcpSpawnOptions) => Promise<{ ok: true } | { ok: false; message: string }>
  /** 用哪个运行时去跑垫片（BROWSER shim 也用同一个）。 */
  execPath: string
  onProgress?: (progress: InstallProgress) => void
}

export interface InstallOptions {
  /** userData 根目录。 */
  userDataDir: string
  /** 覆盖 registry 地址（测试用）。 */
  registryUrl?: string
  deps?: Partial<RegistryInstallerDeps>
}

// ---------------------------------------------------------------- 平台映射

/**
 * 官方 registry 的二进制键格式为 `<os>-<arch>`。
 * 注意 Windows 的 arm64 官方写作 `aarch64`（不是 arm64），macOS 也是。
 */
export function platformKeyFor(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const archPart =
    arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch === 'ia32' ? null : null
  if (archPart === null) {
    return null
  }
  if (platform === 'win32') {
    return `windows-${archPart}`
  }
  if (platform === 'darwin') {
    return `darwin-${archPart}`
  }
  if (platform === 'linux') {
    return `linux-${archPart}`
  }
  return null
}

// ---------------------------------------------------------------- registry 结构

interface RegistryBinaryEntry {
  archive: string
  cmd: string
  args?: string[]
  sha256?: string
}

export interface AntigravityRegistryEntry {
  id: string
  name: string
  version: string
  binary: RegistryBinaryEntry
}

export interface ParsedRegistry {
  version: string
  entry: AntigravityRegistryEntry
}

const SAFE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/

/**
 * 从 registry JSON 里取反重力条目并选当前平台的二进制。
 * 找不到 / 结构不对一律返回可读的错误，不抛。
 */
export function parseRegistry(
  raw: unknown,
  platformKey: string
): { ok: true; value: ParsedRegistry } | { ok: false; code: string; message: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, code: 'E_AGY_REGISTRY_SHAPE', message: 'Registry 不是 JSON 对象' }
  }
  const root = raw as Record<string, unknown>
  const agents = root['agents']
  if (!Array.isArray(agents)) {
    return { ok: false, code: 'E_AGY_REGISTRY_SHAPE', message: 'Registry 缺少 agents 列表' }
  }

  const target = agents.find(
    (item): boolean =>
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>)['id'] === ANTIGRAVITY_REGISTRY_ID
  ) as Record<string, unknown> | undefined
  if (!target) {
    return {
      ok: false,
      code: 'E_AGY_NOT_IN_REGISTRY',
      message: '官方 ACP Registry 里没有 antigravity-acp 条目'
    }
  }

  const version = typeof target['version'] === 'string' ? target['version'].trim() : ''
  // 版本号会拼进安装目录：不合规就直接拒，绝不让它带 `..` 或分隔符落地。
  if (!SAFE_VERSION_PATTERN.test(version)) {
    return {
      ok: false,
      code: 'E_AGY_REGISTRY_SHAPE',
      message: `Registry 里的版本号不可用作目录名：${version || '(空)'}`
    }
  }

  const distribution = target['distribution']
  const binaries =
    typeof distribution === 'object' && distribution !== null
      ? (distribution as Record<string, unknown>)['binary']
      : undefined
  if (typeof binaries !== 'object' || binaries === null) {
    return { ok: false, code: 'E_AGY_NO_BINARY', message: 'antigravity-acp 没有二进制发行物' }
  }

  const selected = (binaries as Record<string, unknown>)[platformKey]
  if (typeof selected !== 'object' || selected === null) {
    return {
      ok: false,
      code: 'E_AGY_PLATFORM_UNSUPPORTED',
      message: `官方 registry 未提供当前平台（${platformKey}）的发行物`
    }
  }
  const entry = selected as Record<string, unknown>
  const archive = typeof entry['archive'] === 'string' ? entry['archive'] : ''
  const cmd = typeof entry['cmd'] === 'string' ? entry['cmd'] : ''
  if (!isHttpsUrl(archive) || cmd.trim() === '') {
    return { ok: false, code: 'E_AGY_NO_BINARY', message: '发行物缺少合法的 archive 或 cmd' }
  }

  return {
    ok: true,
    value: {
      version,
      entry: {
        id: ANTIGRAVITY_REGISTRY_ID,
        name: typeof target['name'] === 'string' ? target['name'] : 'Google Antigravity',
        version,
        binary: {
          archive,
          cmd,
          ...(Array.isArray(entry['args'])
            ? { args: entry['args'].filter((item): item is string => typeof item === 'string') }
            : {}),
          ...(typeof entry['sha256'] === 'string' ? { sha256: entry['sha256'].toLowerCase() } : {})
        }
      }
    }
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- 校验

/** 压缩包魔数：只做最外层判断，防止把 HTML 错误页当成包解开。 */
export function sniffArchiveMagic(head: Buffer): 'zip' | 'gzip' | 'unknown' {
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    return 'zip'
  }
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    return 'gzip'
  }
  return 'unknown'
}

/** 文件名的实际容器类型；`tar.gz` 只看 gzip 魔数。 */
export function archiveKindFromUrl(url: string): 'zip' | 'gzip' | 'unknown' {
  const pathname = (() => {
    try {
      return new URL(url).pathname.toLowerCase()
    } catch {
      return url.toLowerCase()
    }
  })()
  if (pathname.endsWith('.zip')) {
    return 'zip'
  }
  if (
    pathname.endsWith('.tar.gz') ||
    pathname.endsWith('.tgz') ||
    pathname.endsWith('.tar.bz2') ||
    pathname.endsWith('.tar.xz')
  ) {
    return 'gzip'
  }
  return 'unknown'
}

export function sha256Hex(buffer: Uint8Array): string {
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * 校验下载到的包：非空 → 魔数匹配扩展名 → SHA-256（registry 给了才查）。
 * 任何一项不过都要在落盘前拦下，不能「先装上再说」。
 */
export function verifyArchive(options: {
  bytes: Uint8Array
  expectedSha256: string | null
  expectedKind: 'zip' | 'gzip'
}): { ok: true; sha256: string } | { ok: false; code: string; message: string } {
  if (options.bytes.byteLength === 0) {
    return { ok: false, code: 'E_AGY_EMPTY_ARCHIVE', message: '下载到的压缩包是空文件' }
  }
  const magic = sniffArchiveMagic(Buffer.from(options.bytes.subarray(0, 8)))
  if (magic === 'unknown') {
    return {
      ok: false,
      code: 'E_AGY_BAD_ARCHIVE',
      message: '下载内容不是压缩包（可能是错误页或代理劫持）'
    }
  }
  const matchesKind =
    options.expectedKind === 'zip' ? magic === 'zip' : magic === 'gzip'
  if (!matchesKind) {
    return {
      ok: false,
      code: 'E_AGY_BAD_ARCHIVE',
      message: `压缩包类型与发行物扩展名不符：期望 ${options.expectedKind}，实际 ${magic}`
    }
  }

  const digest = sha256Hex(options.bytes)
  if (options.expectedSha256 && digest !== options.expectedSha256.toLowerCase()) {
    return {
      ok: false,
      code: 'E_AGY_CHECKSUM_MISMATCH',
      message: `SHA-256 校验失败：期望 ${options.expectedSha256}，实际 ${digest}`
    }
  }
  return { ok: true, sha256: digest }
}

// ---------------------------------------------------------------- 安装

/** 安装标记文件名；存在即表示这一版已经完整落盘。 */
export const INSTALL_MARKER = '.install-complete.json'

export interface InstallMarker {
  version: string
  sha256: string | null
  /** 相对安装目录的可执行文件路径（registry 的 cmd 去掉 `./`）。 */
  binaryRelPath: string
  /** registry 里为该发行物指定的固定参数（如 linux 的 `--uid=`）。 */
  args: string[]
  installedAt: string
}

/** registry 的 cmd 形如 `./agy_acp_server.exe`；转成相对路径并挡掉越界。 */
export function normalizeBinaryRelPath(cmd: string): string | null {
  const trimmed = cmd.trim().replace(/^[.][\\/]/, '').replace(/\\/g, '/')
  if (trimmed === '' || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    return null
  }
  const segments = trimmed.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null
  }
  return segments.join('/')
}

export function antigravityInstallRoot(userDataDir: string): string {
  return join(userDataDir, 'agent-runtimes', 'antigravity')
}

export function antigravityVersionDir(userDataDir: string, version: string): string {
  return join(antigravityInstallRoot(userDataDir), version)
}

/** 读标记文件；不存在或损坏都返回 null（损坏等于未安装，重新装一次更安全）。 */
export async function readInstallMarker(versionDir: string): Promise<InstallMarker | null> {
  try {
    const text = await readFile(join(versionDir, INSTALL_MARKER), 'utf8')
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) {
      return null
    }
    const record = parsed as Record<string, unknown>
    if (typeof record['version'] !== 'string' || typeof record['binaryRelPath'] !== 'string') {
      return null
    }
    return {
      version: record['version'],
      sha256: typeof record['sha256'] === 'string' ? record['sha256'] : null,
      binaryRelPath: record['binaryRelPath'],
      args: Array.isArray(record['args'])
        ? record['args'].filter((item): item is string => typeof item === 'string')
        : [],
      installedAt: typeof record['installedAt'] === 'string' ? record['installedAt'] : ''
    }
  } catch {
    return null
  }
}

/** 列出已安装版本目录（按名字排序，取最新一个即可）。 */
export async function listInstalledVersions(userDataDir: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises')
    try {
    const entries = await readdir(antigravityInstallRoot(userDataDir), { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      // 目录名是版本号：按数字段比较，避免 1.10.0 排在 1.9.0 后面。
      .sort(compareVersions)
  } catch {
    return []
  }
}

/** 版本号比较：逐段数字优先，段数不同短的在前。非法段按 0 处理，不抛。 */
export function compareVersions(a: string, b: string): number {
  const split = (value: string): number[] =>
    value.split(/[._-]/).map((part) => {
      const digits = /^\d+/.exec(part)
      return digits ? Number(digits[0]) : 0
    })
  const left = split(a)
  const right = split(b)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

/**
 * 下载 + 校验 + 解压 + 原子落盘 + 验活。
 *
 * 落盘顺序刻意这样：先在临时目录解完，校验通过后再 rename 成正式目录。
 * 中途失败时最多是临时目录要清，正式目录不会出现「装了一半」。
 */
export async function installAntigravityRuntime(options: InstallOptions): Promise<InstallResult> {
  const deps = resolveDeps(options.deps)
  const platformKey = deps.platformKey ?? platformKeyFor()
  const progress = (stage: InstallStage, percent: number | null, message: string): void => {
    deps.onProgress?.({ stage, percent, message })
  }

  if (!platformKey) {
    return {
      ok: false,
      code: 'E_AGY_PLATFORM_UNSUPPORTED',
      message: `不支持的平台组合：${process.platform}/${process.arch}`
    }
  }

  // 1) registry
  progress('fetching-registry', null, '正在获取官方 ACP Registry…')
  let registryRaw: unknown
  try {
    const response = await deps.fetchImpl(options.registryUrl ?? ACP_REGISTRY_URL, {
      headers: { accept: 'application/json' }
    })
    if (!response.ok) {
      return {
        ok: false,
        code: 'E_AGY_REGISTRY_FETCH',
        message: `官方 Registry 返回 HTTP ${response.status}`
      }
    }
    registryRaw = await response.json()
  } catch (error) {
    return {
      ok: false,
      code: 'E_AGY_REGISTRY_FETCH',
      message: `获取官方 Registry 失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  const parsed = parseRegistry(registryRaw, platformKey)
  if (!parsed.ok) {
    return parsed
  }
  const { version, entry } = parsed.value

  const binaryRelPath = normalizeBinaryRelPath(entry.binary.cmd)
  if (!binaryRelPath) {
    return { ok: false, code: 'E_AGY_NO_BINARY', message: `发行物 cmd 不可用：${entry.binary.cmd}` }
  }

  // 2) 下载
  progress('downloading', 0, `正在下载反重力运行时 ${version}…`)
  let bytes: Uint8Array
  try {
    bytes = await downloadWithProgress(deps.fetchImpl, entry.binary.archive, (percent) => {
      progress('downloading', percent, `正在下载反重力运行时 ${version}… ${percent}%`)
    })
  } catch (error) {
    return {
      ok: false,
      code: 'E_AGY_DOWNLOAD',
      message: `下载失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  // 3) 校验
  progress('verifying', null, '正在校验下载内容…')
  const expectedKind = archiveKindFromUrl(entry.binary.archive)
  const kind = expectedKind === 'unknown' ? sniffArchiveMagic(Buffer.from(bytes.subarray(0, 8))) : expectedKind
  if (kind === 'unknown') {
    return { ok: false, code: 'E_AGY_BAD_ARCHIVE', message: '发行物既不是 zip 也不是 gzip 包' }
  }
  const verifiedArchive = verifyArchive({
    bytes,
    expectedSha256: entry.binary.sha256 ?? null,
    expectedKind: kind
  })
  if (!verifiedArchive.ok) {
    return verifiedArchive
  }

  // 4) 解压到临时目录，再原子 rename
  progress('extracting', null, '正在解压…')
  const installRoot = antigravityInstallRoot(options.userDataDir)
  const versionDir = antigravityVersionDir(options.userDataDir, version)
  const stagingDir = join(installRoot, `.staging-${version}-${deps.now().replace(/[^0-9]/g, '')}`)
  const archivePath = join(stagingDir, `package.${kind === 'zip' ? 'zip' : 'tar.gz'}`)
  const unpackDir = join(stagingDir, 'unpacked')

  try {
    await mkdir(unpackDir, { recursive: true })
    await writeFile(archivePath, bytes)
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true })
    return {
      ok: false,
      code: 'E_AGY_WRITE_FAILED',
      message: `写入临时文件失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  try {
    await deps.extract(archivePath, unpackDir)
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true })
    return {
      ok: false,
      code: 'E_AGY_EXTRACT_FAILED',
      message: `解压失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  const stagedBinary = join(unpackDir, binaryRelPath)
  try {
    await access(stagedBinary, fsConstants.X_OK)
  } catch {
    await rm(stagingDir, { recursive: true, force: true })
    return {
      ok: false,
      code: 'E_AGY_BINARY_MISSING',
      message: `解压后找不到可执行文件：${binaryRelPath}`
    }
  }

  const marker: InstallMarker = {
    version,
    sha256: verifiedArchive.sha256,
    binaryRelPath,
    args: entry.binary.args ?? [],
    installedAt: deps.now()
  }

  try {
    await writeFile(join(unpackDir, INSTALL_MARKER), `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
    // 目标可能已存在旧版本：先整个删掉再 rename，避免「新旧混在一起」。
    await rm(versionDir, { recursive: true, force: true })
    await mkdir(installRoot, { recursive: true })
    await rename(unpackDir, versionDir)
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true })
    return {
      ok: false,
      code: 'E_AGY_WRITE_FAILED',
      message: `落盘失败：${error instanceof Error ? error.message : String(error)}`
    }
  } finally {
    // 解压目录已经 rename 走了；临时目录剩下的只有原压缩包。
    await rm(stagingDir, { recursive: true, force: true })
  }

  // 5) 验活
  progress('probing', null, '正在验证 ACP 运行时…')
  const executablePath = join(versionDir, binaryRelPath)
  const probe = await deps.probe({
    command: executablePath,
    args: entry.binary.args ?? []
  })

  progress(
    'done',
    100,
    probe.ok ? `反重力运行时 ${version} 已就绪` : `已安装 ${version}，但验活未通过`
  )

  return {
    ok: true,
    version,
    executablePath,
    sha256: verifiedArchive.sha256,
    verified: probe.ok,
    probeMessage: probe.ok ? null : probe.message
  }
}

function resolveDeps(overrides: Partial<RegistryInstallerDeps> | undefined): RegistryInstallerDeps {
  const extract = overrides?.extract ?? defaultExtract
  const probe =
    overrides?.probe ??
    (async (spawnOptions: AcpSpawnOptions): Promise<{ ok: true } | { ok: false; message: string }> => {
      const result = await probeAcpInitialize(spawnOptions)
      return result.ok ? { ok: true } : { ok: false, message: result.message }
    })

  return {
    fetchImpl: overrides?.fetchImpl ?? fetch,
    ...(overrides?.platformKey ? { platformKey: overrides.platformKey } : {}),
    now: overrides?.now ?? (() => new Date().toISOString()),
    extract,
    probe,
    execPath: overrides?.execPath ?? process.execPath,
    ...(overrides?.onProgress ? { onProgress: overrides.onProgress } : {})
  }
}

/** 流式下载并按已读字节回调百分比；服务端没给 content-length 时回调 null。 */
async function downloadWithProgress(
  fetchImpl: typeof fetch,
  url: string,
  onPercent: (percent: number | null) => void
): Promise<Uint8Array> {
  const response = await fetchImpl(url)
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  const total = Number(response.headers.get('content-length') ?? '')
  if (!(total > 0) || !response.body) {
    onPercent(null)
    return new Uint8Array(await response.arrayBuffer())
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  let lastPercent = -1
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    if (value) {
      chunks.push(value)
      received += value.byteLength
      const percent = Math.min(99, Math.floor((received / total) * 100))
      if (percent !== lastPercent) {
        lastPercent = percent
        onPercent(percent)
      }
    }
  }
  const merged = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  onPercent(100)
  return merged
}

/**
 * 系统解压：Windows 用 PowerShell `Expand-Archive`，macOS/Linux 用 unzip / tar。
 * 只调用系统自带工具，不新增依赖。
 */
async function defaultExtract(archivePath: string, destDir: string): Promise<void> {
  const isZip = archivePath.toLowerCase().endsWith('.zip')
  if (process.platform === 'win32') {
    const script = isZip
      ? `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      : `tar -xzf '${archivePath.replace(/'/g, "''")}' -C '${destDir.replace(/'/g, "''")}'`
    await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
    return
  }
  if (isZip) {
    await runFile('unzip', ['-o', '-q', archivePath, '-d', destDir])
    return
  }
  await runFile('tar', ['-xzf', archivePath, '-C', destDir])
}

// ---------------------------------------------------------------- 运行时探测

export type RuntimeProbeResult = { ok: true; version: string | null } | { ok: false; message: string }

export interface ProbeRuntimeOptions {
  executablePath: string
  args: readonly string[]
  env: Record<string, string | undefined>
  /** 起客户端；服务层注入，单测可用假实现。缺省走真实 spawn。 */
  spawn?: (options: AcpSpawnOptions) => {
    request(method: string, params: unknown): Promise<unknown>
    dispose(): void
  }
}

/**
 * 验活一个已经在磁盘上的运行时（托管安装或用户自定义路径）。
 *
 * 不 import 服务的类型，只要求 `spawn` 返回「能请求、能 dispose」的东西——
 * 这样 installer 与 service 之间没有循环依赖。
 */
export async function probeManagedRuntime(options: ProbeRuntimeOptions): Promise<RuntimeProbeResult> {
  const { probeAcpInitialize } = await import('./jsonRpcClient.ts')
  if (!options.spawn) {
    const result = await probeAcpInitialize({
      command: options.executablePath,
      args: options.args,
      env: options.env
    })
    return result.ok ? { ok: true, version: result.info.agentVersion } : { ok: false, message: result.message }
  }

  const client = options.spawn({
    command: options.executablePath,
    args: options.args,
    env: options.env
  })
  try {
    const result = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const { readInitializeResult } = await import('./jsonRpcClient.ts')
    const parsed = readInitializeResult(result)
    return parsed.ok
      ? { ok: true, version: parsed.info.agentVersion }
      : { ok: false, message: parsed.message }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  } finally {
    client.dispose()
  }
}

/**
 * 在系统 PATH 里找 `agy`（调用方通常传 `['acp']` 作为参数）。
 *
 * 只读 PATH，不碰任何第三方客户端目录——这条是「零 Orca」红线的落点之一。
 */
export function resolvePathRuntime(
  name: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): string | null {
  const pathValue = env['PATH'] ?? env['Path'] ?? ''
  if (pathValue === '') {
    return null
  }
  const separator = platform === 'win32' ? ';' : ':'
  const extensions =
    platform === 'win32'
      ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((item) => item !== '')
      : ['']

  for (const dir of pathValue.split(separator)) {
    if (dir.trim() === '') {
      continue
    }
    for (const ext of extensions) {
      const candidate = join(dir, `${name}${ext}`)
      try {
        // 同步存在性检查：探测发生在 status() 路径上，异步会更啰嗦但收益不大。
        require('node:fs').accessSync(candidate, fsConstants.X_OK)
        return candidate
      } catch {
        // 这个目录里没有，继续。
      }
    }
  }
  return null
}

function runFile(file: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { windowsHide: true }, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(`${file} 执行失败：${stderr?.trim() || error.message}`))
        return
      }
      resolve()
    })
  })
}
