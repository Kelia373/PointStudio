// services/antigravityService —— 反重力（Google Antigravity）ACP 运行时的编排。
//
// 它管四件事，且只有这四件：
//   1. 运行时从哪来（自定义 → 自托管安装 → 系统 PATH），以及是否验活通过；
//   2. 多账号 Profile 的落盘（只有非敏感元数据）与切换；
//   3. 登录流程（7 态）与子进程的生命周期；
//   4. 把内部状态整理成**脱敏 DTO** 交给 IPC。
//
// 不做的事：不装包（registryInstaller 装）、不讲协议（jsonRpcClient 讲）、
// 不 import electron（垫片路径、openExternal、safeStorage 都由装配层注入）。
//
// 红线：这里任何返回值都会过 JSON.stringify 到渲染层，
// 所以明文 Key / token 只允许存在于 `resolveSecret` 的返回值里，绝不进 DTO。
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type {
  AntigravityAuthConfigRequest,
  AntigravityAuthFlowDto,
  AntigravityAuthMethod,
  AntigravityEventDto,
  AntigravityProfileDto,
  AntigravityQuotaItemDto,
  AntigravityRuntimeDto,
  AntigravityStatusDto
} from '../../shared/types/ipc.ts'
import { AcpClientError, AcpJsonRpcClient, type AcpSpawnOptions } from '../ai/acp/jsonRpcClient.ts'
import {
  ensureBrowserShim,
  BrowserUrlReceiver,
  drainBrowserInbox,
  extractAuthUrlFromStderr,
  extractAuthUrlsFromText,
  isAllowedAuthUrl,
  isLoopbackCallbackUrl,
  type BrowserShimPaths
} from '../ai/acp/browserShim.ts'
import { buildIsolatedAntigravityEnv, buildProfileDirs, maskApiKey } from '../ai/acp/antigravityEnv.ts'
import {
  antigravityVersionDir,
  installAntigravityRuntime,
  listInstalledVersions,
  probeManagedRuntime,
  readInstallMarker,
  type InstallProgress
} from '../ai/acp/registryInstaller.ts'
import {
  AUTH_FLOW_TIMEOUT_MS,
  createIdleFlow,
  explainAuthFailure,
  isAuthFlowActive,
  isAuthFlowExpired,
  transitionAuthFlow
} from '../ai/acp/authFlow.ts'
import { AntigravitySecretStore, type SecretCipher } from './antigravitySecrets.ts'

export type AntigravityServiceResult<T> = { ok: true; value: T } | { ok: false; code: string }

/** ACP 对外暴露的认证方式标识。运行时用哪个 id 由它自己声明，这里是我们的映射。 */
export const AUTH_METHOD_IDS: Record<AntigravityAuthMethod, string> = {
  'oauth-personal': 'oauth-personal',
  'oauth-business': 'oauth-business',
  'gemini-api-key': 'gemini-api-key',
  'agent-platform': 'agent-platform'
}

export const AUTH_METHODS: readonly AntigravityAuthMethod[] = [
  'oauth-personal',
  'oauth-business',
  'gemini-api-key',
  'agent-platform'
]

/** config.json 里存的东西：全是可以公开的元数据。 */
interface StoredProfile {
  id: string
  label: string
  authMethod: AntigravityAuthMethod
  email: string | null
  signedIn: boolean
  gcpProject: string | null
  gcpLocation: string | null
  planLabel: string | null
  lastVerifiedAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

interface StoredConfig {
  version: 1
  customRuntimePath: string | null
  activeProfileId: string | null
  profiles: StoredProfile[]
  /** 运行时最近一次验活结果，避免每次 status() 都起子进程。 */
  runtime: {
    source: 'managed' | 'path' | 'custom' | 'missing'
    version: string | null
    executablePath: string | null
    verified: boolean
    lastError: string | null
  }
}

/** 内部运行时结构 = 对外 DTO + 启动参数（后者不进公开 DTO）。 */
interface ResolvedRuntime extends AntigravityRuntimeDto {
  /** 启动这个可执行文件要带的固定参数；来自 Registry 的 `cmd.args` 或 `['acp']`。 */
  launchArgs: string[]
}

/** 内部结构 → 公开 DTO：抹掉 `launchArgs`，避免「怎么启动」漏进状态契约。 */
function stripLaunchArgs(runtime: ResolvedRuntime): AntigravityRuntimeDto {
  const { launchArgs: _ignored, ...rest } = runtime
  return rest
}

function emptyConfig(): StoredConfig {
  return {
    version: 1,
    customRuntimePath: null,
    activeProfileId: null,
    profiles: [],
    runtime: {
      source: 'missing',
      version: null,
      executablePath: null,
      verified: false,
      lastError: null
    }
  }
}

/** 装配层注入的全部外部能力。单测里全部是假实现。 */
export interface AntigravityServiceDeps {
  userDataDir: string
  platform: NodeJS.Platform
  /** 当前 Electron 二进制的路径（垫片要用 `ELECTRON_RUN_AS_NODE` 跑它）。 */
  execPath: string
  now: () => string
  newId: () => string
  baseEnv: Record<string, string | undefined>
  cipher: SecretCipher
  /** 打开系统浏览器；失败只记日志（界面还有「复制链接」兜底）。 */
  openExternal: (url: string) => Promise<void>
  fetchImpl: typeof fetch
  /**
   * 起 ACP 子进程（真实实现走 child_process）。
   *
   * `hooks` 是「运行时日志」这条通路：官方 `agy_acp_server` 1.5.2 既不发 ACP
   * 通知、也不 resolve `authenticate`，只把授权链接打在 stderr，所以服务必须
   * 能读到它，否则界面永远停在「正在启动运行时」。
   */
  spawn: (options: AcpSpawnOptions, hooks?: AcpSpawnHooks) => AcpJsonRpcClient
  /** 系统 PATH 探测：返回 `agy` 的绝对路径。 */
  resolveOnPath: (name: string) => string | null
}

/** 起子进程时额外挂的通路；缺省由装配层转给 `AcpJsonRpcClient`。 */
export interface AcpSpawnHooks {
  onStderr?: (line: string) => void
  onStderrChunk?: (chunk: string) => void
}

export class AntigravityService {
  private readonly deps: AntigravityServiceDeps
  private readonly secrets: AntigravitySecretStore
  private readonly listeners = new Set<(event: AntigravityEventDto) => void>()

  private config: StoredConfig | null = null
  private flow: AntigravityAuthFlowDto = createIdleFlow()
  private shim: BrowserShimPaths | null = null
  private receiver: BrowserUrlReceiver | null = null
  private client: AcpJsonRpcClient | null = null
  private flowTimer: ReturnType<typeof setInterval> | null = null
  /** 一次性口令：只允许当前登录流程消费回调。 */
  private flowSeq = 0
  private installing = false

  constructor(deps: AntigravityServiceDeps) {
    this.deps = deps
    this.secrets = new AntigravitySecretStore(deps.userDataDir, {
      now: deps.now,
      cipher: deps.cipher
    })
  }

  // ---------------------------------------------------------------- 订阅

  subscribe(listener: (event: AntigravityEventDto) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: AntigravityEventDto): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // 订阅者自己的 bug 不该拖垮服务。
      }
    }
  }

  private emitStatus(): void {
    void this.status().then((status) => this.emit({ type: 'status-changed', status }))
  }

  private emitFlow(): void {
    this.emit({ type: 'auth-flow', flow: { ...this.flow } })
  }

  // ---------------------------------------------------------------- 配置读写

  private get configPath(): string {
    return join(this.deps.userDataDir, 'antigravity', 'config.json')
  }

  private async loadConfig(): Promise<StoredConfig> {
    if (this.config) {
      return this.config
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(this.configPath, 'utf8'))
    } catch {
      this.config = emptyConfig()
      return this.config
    }
    this.config = sanitizeConfig(parsed)
    return this.config
  }

  /**
   * 写盘串行化。
   *
   * 两个 IPC 调用可能同时改配置（比如「退出登录」与推进中的登录收尾）。
   * 共用同一个 `.tmp` 路径时，先 rename 走的那次会把临时文件拿走，
   * 后一次 rename 就 ENOENT——用户看到的是「改设置偶发失败」。
   * 所以：临时文件名带序列号，且写盘排队执行。
   */
  private saveChain: Promise<void> = Promise.resolve()
  private saveSeq = 0

  private saveConfig(next: StoredConfig): Promise<void> {
    this.config = next
    const payload = `${JSON.stringify(next, null, 2)}\n`
    this.saveSeq += 1
    const temp = `${this.configPath}.${this.saveSeq}.tmp`
    const dir = join(this.deps.userDataDir, 'antigravity')

    const task = this.saveChain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dir, { recursive: true })
        // 先写临时文件再 rename：配置文件被截断会让所有账号一起「消失」。
        await writeFile(temp, payload, 'utf8')
        await rename(temp, this.configPath)
      })

    // 链上只保留「完成信号」，失败由调用方 await 自己的那一棒决定。
    this.saveChain = task.catch(() => undefined)
    return task
  }

  // ---------------------------------------------------------------- 运行时

  /**
   * 内部运行时结构 = 对外 DTO + 启动参数。
   *
   * `launchArgs` 不放进公开 DTO：它来自官方 Registry 的 `cmd.args`
   * （如 linux 的 `--uid=`），属于「怎么启动」而不是「状态是什么」。
   * 但漏传它会让官方包直接起不来，所以必须一路透传到 spawn。
   */
  private async resolveRuntime(): Promise<ResolvedRuntime> {
    const config = await this.loadConfig()

    if (config.customRuntimePath) {
      const custom = await probeCustomRuntime(config.customRuntimePath)
      // 自定义路径失效时不要静默换成别的：用户会以为是「还在用我的路径」。
      return { ...custom, launchArgs: [] }
    }

    const versions = await listInstalledVersions(this.deps.userDataDir)
    const latest = versions[versions.length - 1]
    if (latest) {
      const versionDir = antigravityVersionDir(this.deps.userDataDir, latest)
      const marker = await readInstallMarker(versionDir)
      if (marker) {
        const executablePath = join(versionDir, marker.binaryRelPath)
        const cached = config.runtime
        const samePath = cached.executablePath === executablePath
        return {
          installed: true,
          source: 'managed',
          version: marker.version,
          executablePath,
          verified: samePath ? cached.verified : false,
          lastError: samePath ? cached.lastError : null,
          // 安装标记里存着 registry 为该发行物指定的参数，必须原样带上。
          launchArgs: marker.args ?? []
        }
      }
    }

    const pathRuntime = await this.resolvePathRuntime()
    if (pathRuntime.installed) {
      return pathRuntime
    }

    return {
      installed: false,
      source: 'missing',
      version: null,
      executablePath: null,
      verified: false,
      lastError: pathRuntime.lastError,
      launchArgs: []
    }
  }

  private async resolvePathRuntime(): Promise<ResolvedRuntime> {
    const found = this.deps.resolveOnPath('agy')
    if (!found) {
      return {
        installed: false,
        source: 'missing',
        version: null,
        executablePath: null,
        verified: false,
        lastError: null,
        launchArgs: []
      }
    }
    return {
      installed: true,
      source: 'path',
      version: null,
      executablePath: found,
      verified: false,
      lastError: null,
      // 系统 PATH 里的 `agy` 是 CLI 本体，要加 `acp` 子命令才是 ACP 服务。
      launchArgs: ['acp']
    }
  }

  /** 启动时或用户显式要求时做一次验活，并把结果记进配置（供 status 复用）。 */
  async verifyRuntime(): Promise<AntigravityRuntimeDto> {
    const runtime = await this.resolveRuntime()
    if (!runtime.installed || !runtime.executablePath) {
      return stripLaunchArgs(runtime)
    }
    const probe = await probeManagedRuntime({
      executablePath: runtime.executablePath,
      args: runtime.launchArgs,
      env: this.deps.baseEnv,
      spawn: this.deps.spawn
    })
    const next: AntigravityRuntimeDto = {
      ...stripLaunchArgs(runtime),
      verified: probe.ok,
      lastError: probe.ok ? null : probe.message
    }
    const config = await this.loadConfig()
    await this.saveConfig({
      ...config,
      runtime: {
        source: next.source,
        version: next.version,
        executablePath: next.executablePath,
        verified: next.verified,
        lastError: next.lastError
      }
    })
    this.emitStatus()
    return next
  }
  async installRuntime(): Promise<AntigravityServiceResult<AntigravityStatusDto>> {
    if (this.installing) {
      return { ok: false, code: 'E_AGY_INSTALL_BUSY' }
    }
    this.installing = true
    try {
      const result = await installAntigravityRuntime({
        userDataDir: this.deps.userDataDir,
        deps: {
          fetchImpl: this.deps.fetchImpl,
          now: this.deps.now,
          execPath: this.deps.execPath,
          onProgress: (progress: InstallProgress) => {
            this.emit({
              type: 'install-progress',
              stage: progress.stage,
              percent: progress.percent,
              message: progress.message
            })
          },
          probe: async (spawnOptions) => {
            const probe = await probeManagedRuntime({
              executablePath: spawnOptions.command,
              args: spawnOptions.args ? [...spawnOptions.args] : [],
              env: this.deps.baseEnv,
              spawn: this.deps.spawn
            })
            return probe.ok ? { ok: true } : { ok: false, message: probe.message }
          }
        }
      })

      if (!result.ok) {
        this.emit({
          type: 'install-progress',
          stage: 'error',
          percent: null,
          message: result.message
        })
        const config = await this.loadConfig()
        await this.saveConfig({
          ...config,
          runtime: { ...config.runtime, verified: false, lastError: result.message }
        })
        this.emitStatus()
        return { ok: false, code: result.code }
      }

      const config = await this.loadConfig()
      await this.saveConfig({
        ...config,
        customRuntimePath: null,
        runtime: {
          source: 'managed',
          version: result.version,
          executablePath: result.executablePath,
          verified: result.verified,
          lastError: result.probeMessage
        }
      })
      this.emitStatus()
      return { ok: true, value: await this.status() }
    } finally {
      this.installing = false
    }
  }

  /** 用户自备的可执行文件；传 null 清除。 */
  async setCustomRuntimePath(
    path: string | null
  ): Promise<AntigravityServiceResult<AntigravityStatusDto>> {
    const trimmed = path?.trim() ?? ''
    if (trimmed !== '' && !/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(trimmed)) {
      return { ok: false, code: 'E_AGY_BAD_PATH' }
    }
    const config = await this.loadConfig()
    await this.saveConfig({
      ...config,
      customRuntimePath: trimmed === '' ? null : trimmed,
      runtime: {
        source: 'missing',
        version: null,
        executablePath: null,
        verified: false,
        lastError: null
      }
    })
    await this.verifyRuntime()
    return { ok: true, value: await this.status() }
  }

  // ---------------------------------------------------------------- Profile

  private buildProfileDto(profile: StoredProfile, apiKeyHint: string | null): AntigravityProfileDto {
    return {
      id: profile.id,
      label: profile.label,
      email: profile.email,
      authMethod: profile.authMethod,
      signedIn: profile.signedIn,
      gcpProject: profile.gcpProject,
      gcpLocation: profile.gcpLocation,
      hasApiKey: apiKeyHint !== null,
      apiKeyHint,
      planLabel: profile.planLabel,
      lastVerifiedAt: profile.lastVerifiedAt,
      lastError: profile.lastError,
      // 官方 ACP 当前未开放配额查询：诚实返回空数组 + unavailable。
      quotas: [] as AntigravityQuotaItemDto[],
      quotaSource: 'unavailable'
    }
  }

  async createProfile(
    request: { label: string }
  ): Promise<AntigravityServiceResult<AntigravityProfileDto>> {
    const label = request.label.trim()
    if (label === '' || label.length > 60) {
      return { ok: false, code: label === '' ? 'E_AGY_LABEL_REQUIRED' : 'E_AGY_LABEL_TOO_LONG' }
    }
    const config = await this.loadConfig()
    if (config.profiles.length >= 12) {
      return { ok: false, code: 'E_AGY_TOO_MANY_PROFILES' }
    }

    const id = this.deps.newId()
    const now = this.deps.now()
    const profile: StoredProfile = {
      id,
      label,
      authMethod: 'oauth-personal',
      email: null,
      signedIn: false,
      gcpProject: null,
      gcpLocation: null,
      planLabel: null,
      lastVerifiedAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now
    }
    await this.saveConfig({
      ...config,
      profiles: [...config.profiles, profile],
      // 第一个账号自动成为当前账号；新增的其它账号需要用户显式切换。
      activeProfileId: config.activeProfileId ?? id
    })
    // 立刻建目录：隔离不是「用到时才建」，用户点开就该看到自己的空目录。
    const dirs = buildProfileDirs(this.deps.userDataDir, id)
    await mkdir(dirs.home, { recursive: true })
    await mkdir(dirs.config, { recursive: true })
    await mkdir(dirs.data, { recursive: true })
    await mkdir(dirs.cache, { recursive: true })
    // 运行时的账号根也要先建：不然第一次登录前它自己 mkdir，失败只落在 stderr 里。
    await mkdir(dirs.geminiHome, { recursive: true })

    this.emitStatus()
    return { ok: true, value: this.buildProfileDto(profile, null) }
  }

  async switchProfile(profileId: string): Promise<AntigravityServiceResult<AntigravityStatusDto>> {
    const config = await this.loadConfig()
    if (!config.profiles.some((item) => item.id === profileId)) {
      return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
    }
    if (isAuthFlowActive(this.flow)) {
      // 切换账号会杀掉正在登录的进程：静默杀掉等于「登录莫名其妙失败」。
      return { ok: false, code: 'E_AGY_AUTH_IN_PROGRESS' }
    }
    await this.saveConfig({ ...config, activeProfileId: profileId })
    this.emitStatus()
    return { ok: true, value: await this.status() }
  }

  async removeProfile(profileId: string): Promise<AntigravityServiceResult<AntigravityStatusDto>> {
    const config = await this.loadConfig()
    if (!config.profiles.some((item) => item.id === profileId)) {
      return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
    }
    if (isAuthFlowActive(this.flow) && this.flow.profileId === profileId) {
      await this.cancelAuth()
    }
    await this.secrets.remove(profileId)
    const profiles = config.profiles.filter((item) => item.id !== profileId)
    await this.saveConfig({
      ...config,
      profiles,
      activeProfileId:
        config.activeProfileId === profileId ? (profiles[0]?.id ?? null) : config.activeProfileId
    })
    this.emitStatus()
    return { ok: true, value: await this.status() }
  }

  async saveAuthConfig(
    request: AntigravityAuthConfigRequest
  ): Promise<AntigravityServiceResult<AntigravityProfileDto>> {
    if (!AUTH_METHODS.includes(request.authMethod)) {
      return { ok: false, code: 'E_AGY_BAD_AUTH_METHOD' }
    }
    const config = await this.loadConfig()
    const existing = config.profiles.find((item) => item.id === request.profileId)
    if (!existing) {
      return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
    }

    const gcpProject = request.gcpProject?.trim() || null
    const gcpLocation = request.gcpLocation?.trim() || null
    if (request.authMethod === 'oauth-business' && (gcpProject === null || gcpLocation === null)) {
      return { ok: false, code: 'E_AGY_GCP_REQUIRED' }
    }
    if (gcpProject !== null && !/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{2,62}$/.test(gcpProject)) {
      return { ok: false, code: 'E_AGY_BAD_GCP_PROJECT' }
    }
    if (gcpLocation !== null && !/^[a-z0-9-]{2,32}$/.test(gcpLocation)) {
      return { ok: false, code: 'E_AGY_BAD_GCP_LOCATION' }
    }

    // 换认证方式等于换凭据：旧的必须清掉，否则会用上一把 Key 去走新模式。
    const methodChanged = existing.authMethod !== request.authMethod
    const bundle = await this.secrets.read(request.profileId)

    /**
     * 「没传」与「传了空串」是两件事，必须分开：
     *   - `apiKey === undefined`：用户只改了别的字段 → 保留已存的 Key（P0 修复的落点）
     *   - `apiKey === ''`：用户点了「清除」→ 显式删掉已存的 Key
     *   - 非空字符串：写入新 Key
     * 之前把两者都揉成空串，界面留空重存配置就会静默删掉用户的 Key。
     */
    const apiKeyProvided = typeof request.apiKey === 'string'
    const apiKeyInput = apiKeyProvided ? (request.apiKey as string).trim() : ''
    if (apiKeyInput.length > 4096) {
      return { ok: false, code: 'E_AGY_BAD_API_KEY' }
    }

    const nextBundle = { ...(bundle ?? {}) }
    if (methodChanged) {
      delete nextBundle.accessToken
      delete nextBundle.refreshToken
      delete nextBundle.apiKey
    }
    if (request.authMethod !== 'gemini-api-key') {
      // 其它三种模式都不留 Key：留着只会被误当成「这个账号配过 Key」。
      delete nextBundle.apiKey
    } else if (apiKeyInput !== '') {
      nextBundle.apiKey = apiKeyInput
    } else if (apiKeyProvided) {
      // 显式清空。
      delete nextBundle.apiKey
    }

    const signedInAfter = methodChanged ? false : existing.signedIn
    const profile: StoredProfile = {
      ...existing,
      label: request.label?.trim() ? request.label.trim().slice(0, 60) : existing.label,
      authMethod: request.authMethod,
      gcpProject: request.authMethod === 'oauth-business' ? gcpProject : null,
      gcpLocation: request.authMethod === 'oauth-business' ? gcpLocation : null,
      signedIn: request.authMethod === 'gemini-api-key' ? false : signedInAfter,
      email: methodChanged ? null : existing.email,
      planLabel: methodChanged ? null : existing.planLabel,
      lastVerifiedAt: methodChanged ? null : existing.lastVerifiedAt,
      lastError: null,
      updatedAt: this.deps.now()
    }

    await this.secrets.write(request.profileId, nextBundle)
    await this.saveConfig({
      ...config,
      profiles: config.profiles.map((item) => (item.id === profile.id ? profile : item))
    })
    this.emitStatus()
    return {
      ok: true,
      value: this.buildProfileDto(profile, maskApiKey(nextBundle.apiKey ?? null))
    }
  }

  // ---------------------------------------------------------------- 登录

  async startAuth(profileId: string): Promise<AntigravityServiceResult<AntigravityAuthFlowDto>> {
    const config = await this.loadConfig()
    const profile = config.profiles.find((item) => item.id === profileId)
    if (!profile) {
      return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
    }
    if (isAuthFlowActive(this.flow)) {
      return { ok: false, code: 'E_AGY_AUTH_IN_PROGRESS' }
    }

    const runtime = await this.resolveRuntime()
    if (!runtime.installed || !runtime.executablePath) {
      return { ok: false, code: 'E_AGY_RUNTIME_MISSING' }
    }

    const bundle = await this.secrets.read(profileId)
    // gemini-api-key 模式不需要浏览器，也不该起登录子进程的授权页。
    if (profile.authMethod === 'gemini-api-key') {
      if (!bundle?.apiKey) {
        return { ok: false, code: 'E_AGY_API_KEY_REQUIRED' }
      }
      return this.verifyApiKey(profile, bundle.apiKey, runtime)
    }

    this.flowSeq += 1
    this.setFlow(transitionAuthFlow(this.flow, { type: 'started', profileId }, this.deps.now()))

    try {
      await this.ensureShimAndReceiver()
    } catch (error) {
      this.setFlow(
        transitionAuthFlow(
          this.flow,
          {
            type: 'failed',
            message: `准备登录环境失败：${error instanceof Error ? error.message : String(error)}`
          },
          this.deps.now()
        )
      )
      return { ok: true, value: { ...this.flow } }
    }

    const dirs = buildProfileDirs(this.deps.userDataDir, profileId)
    const env = buildIsolatedAntigravityEnv(
      this.deps.baseEnv,
      {
        authMethod: profile.authMethod,
        gcpProject: profile.gcpProject,
        gcpLocation: profile.gcpLocation,
        apiKey: null
      },
      dirs,
      null,
      this.shim?.command ?? ''
    )
    if (this.receiver?.endpoint) {
      env['POINTSTUDIO_BROWSER_SHIM_ENDPOINT'] = this.receiver.endpoint
    }
    // inbox 目录无论回环是否可用都要给：垫片写文件是最后一道兜底。
    env['POINTSTUDIO_BROWSER_SHIM_INBOX'] = this.shim?.inboxDir ?? ''

    const seq = this.flowSeq
    // stderr 里可能就带着授权链接（官方运行时只打这里），所以两条通路都要接。
    const handleUrl = (raw: string): void => this.acceptAuthUrl(profile, raw, seq, 'runtime')
    let client: AcpJsonRpcClient
    try {
      client = this.deps.spawn(
        {
          command: runtime.executablePath,
          args: runtime.launchArgs,
          env,
          cwd: dirs.root
        },
        {
          onStderr: (line) => {
            const found = extractAuthUrlFromStderr(line)
            if (found) {
              handleUrl(found)
            }
          },
          onStderrChunk: (chunk) => {
            // 整块再扫一次：链接可能被日志前缀切在同一块的中间。
            for (const found of extractAuthUrlsFromText(chunk)) {
              handleUrl(found)
            }
          }
        }
      )
    } catch (error) {
      this.setFlow(
        transitionAuthFlow(
          this.flow,
          {
            type: 'failed',
            message: `无法启动 ACP 运行时：${error instanceof Error ? error.message : String(error)}`
          },
          this.deps.now()
        )
      )
      return { ok: true, value: { ...this.flow } }
    }
    this.client = client

    client.onNotification((notification) => {
      if (this.flowSeq !== seq) {
        return
      }
      this.handleAuthNotification(profile, notification)
    })

    // 初始化失败是「运行时不可用」，不是「登录失败」：消息要能区分，否则用户会去重设密码。
    try {
      await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    } catch (error) {
      this.teardownClient()
      this.setFlow(
        transitionAuthFlow(
          this.flow,
          { type: 'failed', message: explainAuthFailure(describeAcpError(error)) },
          this.deps.now()
        )
      )
      return { ok: true, value: { ...this.flow } }
    }

    /**
     * `authenticate` 是**长耗时阻塞 RPC**：运行时唤起 `BROWSER <authUrl>` 后，
     * 要一直等到用户在浏览器完成 Google OAuth 才 resolve。
     *
     * 所以这里绝不能 `await`：否则渲染层的 IPC 被挂死（按钮永远「登录中」），
     * 而且默认 15 秒超时会在用户刚输完密码时把请求杀掉。
     * 做法是「后台跑 + 立刻返回当前 flow」，进度一律走事件通道推给界面。
     */
    this.startFlowTimer()
    void this.runAuthenticate(profile, client, seq)
    return { ok: true, value: { ...this.flow } }
  }

  /**
   * 收到授权 URL 的唯一落点：白名单 → 立刻切 `waiting` → 打开系统浏览器。
   *
   * 三个来源（回环 POST、垫片 inbox 文件、运行时 stderr）全部走这里，
   * 免得三处各写一遍、行为慢慢分叉。`seq` 挡住上一次流程的迟到事件。
   *
   * `origin` 决定「白名单没过时怎么办」，两个来源的可信度不一样：
   * - `runtime`：URL 来自我们自己拉起的子进程的 stderr，它给了个非法地址
   *   说明运行时行为异常，应当明确失败并说清原因。
   * - `shim`：回环端点是 127.0.0.1 上的普通端口，**本机任何进程都能 POST**。
   *   在这里让流程失败等于给本机进程一个「一条请求打死别人登录」的开关，
   *   所以只静默丢弃，不改变状态。
   */
  private acceptAuthUrl(
    profile: StoredProfile,
    raw: string,
    seq: number,
    origin: 'runtime' | 'shim'
  ): void {
    if (this.flowSeq !== seq) {
      return
    }
    if (this.flow.phase !== 'starting' && this.flow.phase !== 'waiting') {
      return
    }
    const url = raw.trim()
    if (!isAllowedAuthUrl(url)) {
      if (origin === 'runtime') {
        this.applyFailure(profile, '运行时返回的登录地址不在白名单内，已拒绝打开', true)
      }
      return
    }
    // 同一个 URL 重复到达（stderr + 垫片 + inbox 三路可能都命中）只处理一次：
    // 重复 openExternal 会连开好几个浏览器标签。
    if (this.flow.authUrl === url) {
      return
    }
    this.setFlow(transitionAuthFlow(this.flow, { type: 'auth-url', url }, this.deps.now()))
    void this.deps.openExternal(url).catch(() => undefined)
  }

  /**
   * 后台推进 `authenticate`。
   *
   * 三条收尾路径都要判 `flowSeq` 与「流程是否仍活跃」：
   * 用户可能已经点了取消、或者超时定时器已经把它判成 expired——
   * 这时迟到的响应不能把状态改回去。
   *
   * `authenticate` 是**长耗时阻塞 RPC**：运行时唤起 `BROWSER <authUrl>` 后，
   * 要一直等到用户在浏览器完成 Google OAuth 才 resolve。所以调用点绝不 await，
   * 否则渲染层的 IPC 被挂死（按钮永远「登录中」），默认 15 秒超时还会在用户
   * 刚输完密码时把请求杀掉。这里只负责把最终结果折成状态。
   */
  private async runAuthenticate(
    profile: StoredProfile,
    client: AcpJsonRpcClient,
    seq: number
  ): Promise<void> {
    const stillCurrent = (): boolean => this.flowSeq === seq && isAuthFlowActive(this.flow)

    try {
      const result = await client.request(
        'authenticate',
        {
          methodId: AUTH_METHOD_IDS[profile.authMethod],
          ...(profile.gcpProject ? { gcpProject: profile.gcpProject } : {}),
          ...(profile.gcpLocation ? { gcpLocation: profile.gcpLocation } : {})
        },
        // 与登录总时长一致：这个 RPC 的「合理耗时」正是用户在浏览器里操作的时间。
        AUTH_FLOW_TIMEOUT_MS
      )

      if (!stillCurrent()) {
        return
      }

      const payload =
        typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {}
      const email = pickString(payload, ['email', 'account', 'userEmail'])
      const planLabel = pickString(payload, ['plan', 'planLabel', 'subscription', 'tier'])
      const authUrl = pickAuthUrl(payload)

      // 有些实现把 URL 放在 resolve 结果里（而不是通知）：补一次「打开浏览器」。
      if (authUrl && this.flow.authUrl === null) {
        this.acceptAuthUrl(profile, authUrl, seq, 'runtime')
        // 只拿到 URL 说明握手还没完，等回调 / 通知，不在这里判成功。
        return
      }

      // `authenticate` 正常 resolve 且没有待打开的 URL → 登录已完成。
      if (this.flow.phase === 'starting' || this.flow.phase === 'waiting' || this.flow.phase === 'verifying') {
        await this.applySuccess(profile, { email, planLabel })
      }
    } catch (error) {
      if (!stillCurrent()) {
        return
      }
      // 有些运行时把「还在等浏览器」表达成 error：已经有 authUrl 时不算失败，
      // 否则会把正在等待的进程误杀，用户刚输完密码就收到「登录失败」。
      if (this.flow.authUrl !== null && this.flow.phase === 'waiting') {
        return
      }
      this.applyFailure(profile, explainAuthFailure(describeAcpError(error)), true)
    }
  }

  /** gemini-api-key：不需要浏览器，直接发 initialize + authenticate 验活。 */
  private async verifyApiKey(
    profile: StoredProfile,
    apiKey: string,
    runtime: ResolvedRuntime
  ): Promise<AntigravityServiceResult<AntigravityAuthFlowDto>> {
    if (!runtime.executablePath) {
      return { ok: false, code: 'E_AGY_RUNTIME_MISSING' }
    }
    const dirs = buildProfileDirs(this.deps.userDataDir, profile.id)
    const env = buildIsolatedAntigravityEnv(
      this.deps.baseEnv,
      {
        authMethod: profile.authMethod,
        gcpProject: profile.gcpProject,
        gcpLocation: profile.gcpLocation,
        apiKey
      },
      dirs,
      apiKey,
      this.shim?.command ?? ''
    )

    this.setFlow(transitionAuthFlow(this.flow, { type: 'started', profileId: profile.id }, this.deps.now()))
    this.setFlow(transitionAuthFlow(this.flow, { type: 'verifying' }, this.deps.now()))

    let client: AcpJsonRpcClient
    try {
      client = this.deps.spawn({
        command: runtime.executablePath,
        args: runtime.launchArgs,
        env,
        cwd: dirs.root
      })
    } catch (error) {
      this.applyFailure(profile, describeAcpError(error), false)
      return { ok: true, value: { ...this.flow } }
    }

    try {
      await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      await client.request('authenticate', { methodId: AUTH_METHOD_IDS[profile.authMethod] })
      await this.applySuccess(profile, {
        email: profile.email,
        planLabel: 'Gemini API Key'
      })
    } catch (error) {
      this.applyFailure(profile, explainAuthFailure(describeAcpError(error)), false)
    } finally {
      client.dispose()
    }
    return { ok: true, value: { ...this.flow } }
  }

  private handleAuthNotification(
    profile: StoredProfile,
    notification: { method: string; params?: unknown }
  ): void {
    const params =
      typeof notification.params === 'object' && notification.params !== null
        ? (notification.params as Record<string, unknown>)
        : {}

    const authUrl = pickAuthUrl(params)
    if (authUrl && this.flow.authUrl === null) {
      // seq 用 0 会让 acceptAuthUrl 拒掉；这里直接用当前序号。
      this.acceptAuthUrl(profile, authUrl, this.flowSeq, 'runtime')
      return
    }

    const email = pickString(params, ['email', 'account', 'userEmail'])
    const plan = pickString(params, ['plan', 'planLabel', 'subscription', 'tier'])

    if (notification.method.includes('auth') && notification.method.includes('complete')) {
      void this.applySuccess(profile, { email, planLabel: plan })
      return
    }
    if (notification.method.includes('auth') && notification.method.includes('error')) {
      const raw = pickString(params, ['message', 'error', 'reason']) ?? ''
      this.applyFailure(profile, explainAuthFailure(raw), true)
      return
    }

    // 通用推进：ACP 里 session/update 也可能表示鉴权往前走了一步。
    if (this.flow.phase === 'waiting' && pickString(params, ['status']) === 'verifying') {
      this.setFlow(transitionAuthFlow(this.flow, { type: 'verifying' }, this.deps.now()))
    }
  }

  private async applySuccess(
    profile: StoredProfile,
    extra: { email: string | null; planLabel: string | null }
  ): Promise<void> {
    this.stopFlowTimer()
    this.teardownClient()
    const now = this.deps.now()
    const email = extra.email ?? profile.email
    const planLabel = extra.planLabel ?? profile.planLabel

    // 与 applyFailure 同一条纪律：状态先切（同步可见），落盘在后台。
    this.setFlow(transitionAuthFlow(this.flow, { type: 'signed-in', email, planLabel }, now))

    const nextProfile: StoredProfile = {
      ...profile,
      signedIn: true,
      email,
      planLabel,
      lastVerifiedAt: now,
      lastError: null,
      updatedAt: now
    }
    void this.loadConfig()
      .then((config) =>
        this.saveConfig({
          ...config,
          activeProfileId: profile.id,
          profiles: config.profiles.map((item) => (item.id === profile.id ? nextProfile : item))
        })
      )
      .then(async () => {
        if (!email) {
          return
        }
        const bundle = await this.secrets.read(profile.id)
        // 邮箱是展示用的元数据，但和 token 放一起更省一次读写；不含敏感信息。
        await this.secrets.write(profile.id, { ...(bundle ?? {}), email })
      })
      .then(() => this.emitStatus())
      .catch(() => undefined)
  }

  private applyFailure(profile: StoredProfile, message: string, killClient: boolean): void {
    this.stopFlowTimer()
    if (killClient) {
      this.teardownClient()
    }
    const now = this.deps.now()
    // 状态先切（同步、立即对 status() 可见），落盘是后台的附带动作。
    // 先落盘再切状态会让「刚失败的操作」在几十毫秒内仍显示旧阶段，
    // 调用方（与单测）看到的就是「怎么还没失败」——CI 上就是这样翻的。
    this.setFlow(transitionAuthFlow(this.flow, { type: 'failed', message }, now))
    void this.loadConfig()
      .then((config) =>
        this.saveConfig({
          ...config,
          profiles: config.profiles.map((item) =>
            item.id === profile.id ? { ...item, lastError: message, updatedAt: now } : item
          )
        })
      )
      .then(() => this.emitStatus())
      .catch(() => undefined)
  }

  /**
   * 「手动粘贴回调链接」的兜底。
   *
   * 这里直接由主进程发本机 GET，所以**必须**先过严格回环白名单：
   * 放行任意 URL 等于给渲染层一个内网探针（SSRF）。
   */
  async submitCallbackUrl(rawUrl: string): Promise<AntigravityServiceResult<AntigravityAuthFlowDto>> {
    const url = rawUrl.trim()
    if (!isLoopbackCallbackUrl(url)) {
      return { ok: false, code: 'E_AGY_CALLBACK_NOT_LOOPBACK' }
    }
    if (this.flow.phase !== 'waiting' && this.flow.phase !== 'verifying') {
      return { ok: false, code: 'E_AGY_NO_AUTH_FLOW' }
    }

    this.setFlow(transitionAuthFlow(this.flow, { type: 'verifying' }, this.deps.now()))
    try {
      const response = await this.deps.fetchImpl(url, { method: 'GET' })
      if (!response.ok) {
        return { ok: false, code: 'E_AGY_CALLBACK_REJECTED' }
      }
    } catch {
      // 本地端口可能已经关掉（登录已完成 / 运行时退出过）：如实报，不要假装成功。
      return { ok: false, code: 'E_AGY_CALLBACK_UNREACHABLE' }
    }

    // 回调转发成功只是「我们知道它收到了」，最终要等 ACP 的 signed-in。
    return { ok: true, value: { ...this.flow } }
  }

  /**
   * 重新用系统浏览器打开当前授权页。
   *
   * 零入参，URL 只从**活跃 flow** 里取——渲染层没有机会借这个通道打开任意 URL。
   * 这里仍然复核一次白名单：flow.authUrl 可能是从运行时回包来的，不该无条件信任。
   */
  async reopenAuthUrl(): Promise<AntigravityServiceResult<AntigravityAuthFlowDto>> {
    if (!isAuthFlowActive(this.flow)) {
      return { ok: false, code: 'E_AGY_NO_AUTH_FLOW' }
    }
    const url = this.flow.authUrl
    if (!url) {
      // 还在 `starting`：浏览器地址都还没拿到，如实说，不假装打开过。
      return { ok: false, code: 'E_AGY_AUTH_URL_PENDING' }
    }
    if (!isAllowedAuthUrl(url)) {
      return { ok: false, code: 'E_AGY_BAD_AUTH_URL' }
    }
    try {
      await this.deps.openExternal(url)
    } catch {
      return { ok: false, code: 'E_AGY_OPEN_BROWSER_FAILED' }
    }
    return { ok: true, value: { ...this.flow } }
  }

  async cancelAuth(): Promise<AntigravityServiceResult<AntigravityAuthFlowDto>> {
    if (!isAuthFlowActive(this.flow)) {
      return { ok: false, code: 'E_AGY_NO_AUTH_FLOW' }
    }
    this.stopFlowTimer()
    this.teardownClient()
    this.setFlow(transitionAuthFlow(this.flow, { type: 'cancelled' }, this.deps.now()))
    return { ok: true, value: { ...this.flow } }
  }

  async signOut(profileId: string): Promise<AntigravityServiceResult<AntigravityStatusDto>> {
    const config = await this.loadConfig()
    const profile = config.profiles.find((item) => item.id === profileId)
    if (!profile) {
      return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
    }
    if (isAuthFlowActive(this.flow) && this.flow.profileId === profileId) {
      await this.cancelAuth()
    }
    await this.secrets.remove(profileId)
    await this.saveConfig({
      ...config,
      profiles: config.profiles.map((item) =>
        item.id === profileId
          ? {
              ...item,
              signedIn: false,
              email: null,
              planLabel: null,
              lastVerifiedAt: null,
              lastError: null,
              updatedAt: this.deps.now()
            }
          : item
      )
    })
    this.emitStatus()
    return { ok: true, value: await this.status() }
  }

  // ---------------------------------------------------------------- 状态

  async status(): Promise<AntigravityStatusDto> {
    const config = await this.loadConfig()
    const runtime = await this.resolveRuntime()
    const profiles: AntigravityProfileDto[] = []
    for (const item of config.profiles) {
      const bundle = await this.secrets.read(item.id)
      profiles.push(this.buildProfileDto(item, maskApiKey(bundle?.apiKey ?? null)))
    }
    return {
      runtime: stripLaunchArgs(runtime),
      activeProfileId: config.activeProfileId,
      profiles,
      authFlow: { ...this.flow }
    }
  }

  /** 供装配层判定是否还有活着的子进程（退出前调用 dispose）。 */
  hasActiveAuth(): boolean {
    return isAuthFlowActive(this.flow) || this.client !== null
  }

  /** `app.on('before-quit')` 调用：杀掉子进程、关回环端口、停定时器。 */
  dispose(): void {
    this.stopFlowTimer()
    this.teardownClient()
    void this.receiver?.stop()
    this.receiver = null
    // 退出时把流程收尾成 cancelled：不留一个「永远在登录中」的状态给下次启动读。
    if (isAuthFlowActive(this.flow)) {
      this.flow = { ...this.flow, phase: 'cancelled', authUrl: null, message: '应用退出，登录已中止' }
    }
  }

  // ---------------------------------------------------------------- 内部

  private setFlow(next: AntigravityAuthFlowDto): void {
    this.flow = next
    this.emitFlow()
  }

  private async ensureShimAndReceiver(): Promise<void> {
    if (!this.shim) {
      this.shim = await ensureBrowserShim(this.deps.userDataDir, {
        platform: this.deps.platform,
        execPath: this.deps.execPath
      })
    }
    if (!this.receiver) {
      const receiver = new BrowserUrlReceiver({
        onUrl: (url) => {
          // 必须走和 stderr / inbox 同一个落点：白名单、seq 守门与「同一 URL 只开一次」
          // 都在 acceptAuthUrl 里。这里自己再写一遍就会漏掉去重——
          // 运行时先把链接打在 stderr、几十毫秒后垫片的 POST 才到时，
          // 用户会看到两个一模一样的浏览器标签页。
          const profile = this.activeProfile()
          if (profile) {
            this.acceptAuthUrl(profile, url, this.flowSeq, 'shim')
          }
        },
        onError: () => undefined
      })
      await receiver.start()
      this.receiver = receiver
    }
  }

  private startFlowTimer(): void {
    this.stopFlowTimer()
    this.flowTimer = setInterval(() => {
      // 每一拍都先 drain 垫片的 inbox：回环 HTTP 失败时 URL 只落在文件里，
      // 不主动读就等于那条兜底通路完全没有。
      void this.drainInboxOnce()
      // 超时判定必须和 `flow.startedAt` 用同一个时钟源：两处各取一个
      // （deps.now() 与 Date.now()）会在时钟漂移或测试注入固定时间时
      // 判出「刚开始就过期」——用户看到的是登录按钮一闪就变「等待超时」。
      if (isAuthFlowExpired(this.flow, this.nowMs(), AUTH_FLOW_TIMEOUT_MS)) {
        this.stopFlowTimer()
        this.teardownClient()
        this.setFlow(transitionAuthFlow(this.flow, { type: 'expired' }, this.deps.now()))
      }
    }, 1_000)
    // Node 的定时器默认会吊住进程；退出不该被它拖住。
    this.flowTimer.unref?.()
  }

  /** `deps.now()` 的毫秒值；注入的时钟坏了就退回真实时间，不抛。 */
  private nowMs(): number {
    const parsed = Date.parse(this.deps.now())
    return Number.isNaN(parsed) ? Date.now() : parsed
  }

  /**
   * 读一次 inbox。
   *
   * 轮询而不是 `fs.watch`：垫片是「写完就退出」的一次性进程，
   * Windows 上的 watch 对短命文件经常丢事件，轮询在这里更可靠（一个目录、1 秒一次）。
   */
  private async drainInboxOnce(): Promise<void> {
    const inbox = this.shim?.inboxDir
    if (!inbox) {
      return
    }
    const profile = this.activeProfile()
    if (!profile) {
      return
    }
    const seq = this.flowSeq
    for (const url of await drainBrowserInbox(inbox)) {
      this.acceptAuthUrl(profile, url, seq, 'shim')
    }
  }

  private activeProfile(): StoredProfile | null {
    if (!this.config) {
      return null
    }
    // 以**正在登录的那个** Profile 为准：切换账号被禁止时两者一致，
    // 但不一致时（手动改过 config.json）错误信息要归到真正在登录的账号上。
    const id = this.flow.profileId ?? this.config.activeProfileId
    return this.config.profiles.find((item) => item.id === id) ?? null
  }

  private stopFlowTimer(): void {
    if (this.flowTimer) {
      clearInterval(this.flowTimer)
      this.flowTimer = null
    }
  }

  private teardownClient(): void {
    const client = this.client
    this.client = null
    if (client) {
      client.dispose()
    }
  }
}

// ---------------------------------------------------------------- 纯函数辅助

/** 用户自定义路径的探测：只看存在性，验活统一走 verifyRuntime。 */
export async function probeCustomRuntime(customPath: string): Promise<AntigravityRuntimeDto> {
  try {
    await access(customPath)
  } catch {
    return {
      installed: false,
      source: 'custom',
      version: null,
      executablePath: customPath,
      verified: false,
      lastError: `自定义路径不存在：${customPath}`
    }
  }
  return {
    installed: true,
    source: 'custom',
    version: null,
    executablePath: customPath,
    verified: false,
    lastError: null
  }
}

/** 从运行时回包 / 通知里取授权 URL。字段名不统一，这里按常见几种找。 */
export function pickAuthUrl(params: Record<string, unknown>): string | null {
  for (const key of ['authUrl', 'authorizationUrl', 'url', 'verificationUrl']) {
    const value = params[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  const nested = params['auth']
  if (typeof nested === 'object' && nested !== null) {
    const inner = nested as Record<string, unknown>
    for (const key of ['url', 'authUrl', 'authorizationUrl']) {
      const value = inner[key]
      if (typeof value === 'string' && value.trim() !== '') {
        return value.trim()
      }
    }
  }
  return null
}

function pickString(params: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = params[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  return null
}

function describeAcpError(error: unknown): string {
  if (error instanceof AcpClientError) {
    return error.message
  }
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

/** 配置反序列化：外部文件可能被手改，逐字段过滤（宁可少一个账号，也不崩）。 */
export function sanitizeConfig(raw: unknown): StoredConfig {
  const base = emptyConfig()
  if (typeof raw !== 'object' || raw === null) {
    return base
  }
  const record = raw as Record<string, unknown>
  const profiles: StoredProfile[] = []
  const list = record['profiles']
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item !== 'object' || item === null) {
        continue
      }
      const entry = item as Record<string, unknown>
      const id = typeof entry['id'] === 'string' ? entry['id'] : ''
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
        continue
      }
      const authMethod = AUTH_METHODS.includes(entry['authMethod'] as AntigravityAuthMethod)
        ? (entry['authMethod'] as AntigravityAuthMethod)
        : 'oauth-personal'
      profiles.push({
        id,
        label: typeof entry['label'] === 'string' ? entry['label'] : '反重力账号',
        authMethod,
        email: typeof entry['email'] === 'string' ? entry['email'] : null,
        signedIn: entry['signedIn'] === true,
        gcpProject: typeof entry['gcpProject'] === 'string' ? entry['gcpProject'] : null,
        gcpLocation: typeof entry['gcpLocation'] === 'string' ? entry['gcpLocation'] : null,
        planLabel: typeof entry['planLabel'] === 'string' ? entry['planLabel'] : null,
        lastVerifiedAt: typeof entry['lastVerifiedAt'] === 'string' ? entry['lastVerifiedAt'] : null,
        lastError: typeof entry['lastError'] === 'string' ? entry['lastError'] : null,
        createdAt: typeof entry['createdAt'] === 'string' ? entry['createdAt'] : '',
        updatedAt: typeof entry['updatedAt'] === 'string' ? entry['updatedAt'] : ''
      })
    }
  }

  const runtimeRaw =
    typeof record['runtime'] === 'object' && record['runtime'] !== null
      ? (record['runtime'] as Record<string, unknown>)
      : {}
  const source =
    runtimeRaw['source'] === 'managed' || runtimeRaw['source'] === 'path' || runtimeRaw['source'] === 'custom'
      ? (runtimeRaw['source'] as 'managed' | 'path' | 'custom')
      : 'missing'

  const activeProfileId =
    typeof record['activeProfileId'] === 'string' &&
    profiles.some((item) => item.id === record['activeProfileId'])
      ? (record['activeProfileId'] as string)
      : (profiles[0]?.id ?? null)

  return {
    version: 1,
    customRuntimePath:
      typeof record['customRuntimePath'] === 'string' && record['customRuntimePath'] !== ''
        ? record['customRuntimePath']
        : null,
    activeProfileId,
    profiles,
    runtime: {
      source,
      version: typeof runtimeRaw['version'] === 'string' ? runtimeRaw['version'] : null,
      executablePath:
        typeof runtimeRaw['executablePath'] === 'string' ? runtimeRaw['executablePath'] : null,
      verified: runtimeRaw['verified'] === true,
      lastError: typeof runtimeRaw['lastError'] === 'string' ? runtimeRaw['lastError'] : null
    }
  }
}

/** 事件通道名由装配层用，服务自己不需要；集中在这里避免拼错。 */
export const ANTIGRAVITY_EVENT_CHANNEL = 'antigravity:event'


