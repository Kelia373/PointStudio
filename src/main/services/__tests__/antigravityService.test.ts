// 契约测试：反重力服务的编排层。
//
// 这里守的是四条会直接坏事的边界：
// 1. **多账号隔离**：磁盘目录互不重叠、环境变量互不串味（宿主 GOOGLE_* 必须 100% 剥离）；
// 2. **7 态登录**：正常、取消、超时过期、无订阅失败、手动回调；
// 3. **SSRF 门**：`submitCallbackUrl` 只接受本机回环，其它一律拒；
// 4. **零明文出主进程**：`status()` 的 JSON 扫描不到任何 Key / token。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildIsolatedAntigravityEnv,
  buildProfileDirs,
  findLeakedHostKeys,
  maskApiKey
} from '../../ai/acp/antigravityEnv.ts'
import {
  AUTH_FLOW_TIMEOUT_MS,
  createIdleFlow,
  explainAuthFailure,
  isAuthFlowActive,
  isAuthFlowExpired,
  transitionAuthFlow
} from '../../ai/acp/authFlow.ts'
import {
  isAllowedAuthUrl,
  isLoopbackCallbackUrl,
  buildWindowsWrapper,
  buildUnixWrapper
} from '../../ai/acp/browserShim.ts'
import {
  AntigravityService,
  pickAuthUrl,
  probeCustomRuntime,
  sanitizeConfig,
  type AntigravityServiceDeps
} from '../antigravityService.ts'
import { AntigravitySecretStore, isSafeProfileId } from '../antigravitySecrets.ts'

const FAKE_API_KEY = 'AIzaSyFAKE_KEY_FOR_TESTS_9f2c'

/** 一个假的 ACP 子进程：记录我们发了什么，并允许测试主动推事件。 */
interface FakeClient {
  pid: number
  requests: Array<{ method: string; params: unknown; timeoutMs?: number }>
  disposed: boolean
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  dispose(): void
  push(notification: { method: string; params?: unknown }): void
  /** 模拟运行时往 stderr 打一行（授权链接就是从这里来的）。 */
  writeStderr(line: string): void
  failNext(message: string): void
  exit(): void
  /** 让下一次 `authenticate` 挂起，直到测试手动 resolve。 */
  holdAuthenticate(): { resolve: (value: unknown) => void; reject: (error: Error) => void }
}

interface FakeClientFactory {
  clients: FakeClient[]
  spawn: AntigravityServiceDeps['spawn']
}

function makeFakeClients(options: { holdAuthenticate?: boolean } = {}): FakeClientFactory {
  const clients: FakeClient[] = []
  const spawn = ((
    _spawnOptions: import('../../ai/acp/jsonRpcClient.ts').AcpSpawnOptions,
    hooks?: { onStderr?: (line: string) => void; onStderrChunk?: (chunk: string) => void }
  ): FakeClient => {
    const requestLog: Array<{ method: string; params: unknown; timeoutMs?: number }> = []
    const listeners = new Set<(notification: { method: string; params?: unknown }) => void>()
    let failure: string | null = null
    let exited = false
    // 真实运行时里 `authenticate` 会阻塞到用户在浏览器完成 OAuth。
    // 默认按「立刻 resolve」处理（gemini-api-key 走的就是这条）；
    // 要复现浏览器流程的用例用 `holdAuthenticate: true`。
    let holdAuthenticate = options.holdAuthenticate === true
    let pendingAuthenticate:
      | { resolve: (value: unknown) => void; reject: (error: Error) => void }
      | null = null

    const client: FakeClient = {
      pid: 1000 + clients.length,
      requests: requestLog,
      disposed: false,
      request: (method, params, timeoutMs) => {
        requestLog.push({ method, params, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
        if (failure) {
          return Promise.reject(new Error(failure))
        }
        if (exited) {
          return Promise.reject(new Error('ACP 进程已退出'))
        }
        // `authenticate` 在真实运行时里会阻塞到用户在浏览器完成 OAuth。
        // 默认按「立刻 resolve」处理（gemini-api-key 就是这样）；
        // 需要模拟挂起的用例先调 `holdAuthenticate`。
        if (method === 'authenticate' && holdAuthenticate) {
          return new Promise<unknown>((resolve, reject) => {
            pendingAuthenticate = { resolve, reject }
          })
        }
        return Promise.resolve({})
      },
      dispose: () => {
        client.disposed = true
      },
      push: (notification) => {
        for (const listener of listeners) {
          listener(notification)
        }
      },
      writeStderr: (line) => {
        // 与真实 AcpJsonRpcClient 的顺序一致：先给原始块，再给按行切好的那行。
        hooks?.onStderrChunk?.(line)
        hooks?.onStderr?.(line.trim())
      },
      failNext: (message) => {
        failure = message
      },
      exit: () => {
        exited = true
      },
      holdAuthenticate: () => {
        holdAuthenticate = true
        return {
          resolve: (value: unknown) => {
            pendingAuthenticate?.resolve(value)
            pendingAuthenticate = null
          },
          reject: (error: Error) => {
            pendingAuthenticate?.reject(error)
            pendingAuthenticate = null
          }
        }
      }
    }
    // onNotification 通过闭包登记；服务侧调用点见下方 spawn 包装。
    ;(client as unknown as { onNotification: unknown }).onNotification = (
      listener: (notification: { method: string; params?: unknown }) => void
    ) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    clients.push(client)
    return client
  }) as unknown as AntigravityServiceDeps['spawn']
  return { clients, spawn }
}

/** 听话的 cipher：base64 就是「加密」，测试只看往返与权限。 */
function fakeCipher(available = true) {
  return {
    isAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8')
      if (!text.startsWith('enc:')) {
        throw new Error('bad cipher')
      }
      return text.slice(4)
    }
  }
}

interface Harness {
  service: AntigravityService
  dir: string
  clients: FakeClient[]
  /** 每次 spawn 时实际传的 args（用于验证 launchArgs 透传）。 */
  spawnArgs: string[][]
  opened: string[]
  events: unknown[]
  advance: (iso: string) => void
  /**
   * 模拟垫片的回环 POST。
   *
   * 真的往 `POINTSTUDIO_BROWSER_SHIM_ENDPOINT` 发一次请求，而不是直接调服务内部方法：
   * 要验的正是「回环这条路有没有和 stderr 那条走同一道白名单与去重」，
   * 绕过 HTTP 层就等于把被测的东西替换掉了。
   */
  postToReceiver: (url: string) => Promise<void>
  cleanup: () => Promise<void>
}

async function makeService(
  overrides: Partial<AntigravityServiceDeps> = {},
  options: {
    cipherAvailable?: boolean
    resolveOnPath?: string | null
    holdAuthenticate?: boolean
    markerArgs?: string[]
  } = {}
): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-agy-svc-'))
  const fake = makeFakeClients({ holdAuthenticate: options.holdAuthenticate })
  const opened: string[] = []
  const spawnArgs: string[][] = []
  const events: unknown[] = []
  let clock = '2026-12-04T00:00:00.000Z'
  /** 最近一次 spawn 的完整环境（含垫片回环地址）。 */
  let lastEnv: Record<string, string | undefined> = {}

  // 每个测试都要有一个可用的托管运行时：造一份最小安装标记。
  const versionDir = join(dir, 'agent-runtimes', 'antigravity', '1.5.2')
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { INSTALL_MARKER } = await import('../../ai/acp/registryInstaller.ts')
  await mkdir(versionDir, { recursive: true })
  await writeFile(join(versionDir, 'agy_acp_server.exe'), 'MZ fake', { mode: 0o755 })
  await writeFile(
    join(versionDir, INSTALL_MARKER),
    JSON.stringify({
      version: '1.5.2',
      sha256: 'a'.repeat(64),
      binaryRelPath: 'agy_acp_server.exe',
      args: options.markerArgs ?? [],
      installedAt: clock
    }),
    'utf8'
  )

  const service = new AntigravityService({
    userDataDir: dir,
    platform: 'win32',
    execPath: join(dir, 'electron.exe'),
    now: () => clock,
    newId: () => `profile-${fake.clients.length}-${Math.random().toString(36).slice(2, 8)}`,
    baseEnv: {
      PATH: 'C:\\Windows\\System32',
      HOME: 'C:\\Users\\real-home',
      USERPROFILE: 'C:\\Users\\real-home',
      XDG_CONFIG_HOME: 'C:\\Users\\real-home\\.config',
      GOOGLE_API_KEY: 'host-google-api-key',
      GEMINI_API_KEY: 'host-gemini-key',
      GOOGLE_APPLICATION_CREDENTIALS: 'C:\\creds.json',
      GOOGLE_CLOUD_PROJECT: 'host-project',
      GOOGLE_CLOUD_LOCATION: 'host-location',
      AGY_ACP_TOKEN: 'host-agy-token',
      AGY_ACP_FORCE_FILE_STORAGE: '0',
      BROWSER: 'firefox'
    },
    cipher: fakeCipher(options.cipherAvailable ?? true),
    openExternal: async (url) => {
      opened.push(url)
    },
    fetchImpl: (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch,
    spawn: (spawnOptions, hooks) => {
      spawnArgs.push([...(spawnOptions.args ?? [])])
      // 记下这一次的真实环境：回环端点地址只有从这里才拿得到。
      lastEnv = (spawnOptions.env ?? {}) as Record<string, string | undefined>
      return fake.spawn(spawnOptions, hooks)
    },
    resolveOnPath: () => options.resolveOnPath ?? null,
    ...overrides
  })

  service.subscribe((event) => events.push(event))

  return {
    service,
    dir,
    clients: fake.clients,
    spawnArgs,
    opened,
    events,
    advance: (iso: string) => {
      clock = iso
    },
    postToReceiver: async (url: string) => {
      const endpoint = lastEnv['POINTSTUDIO_BROWSER_SHIM_ENDPOINT']
      assert.ok(endpoint, '服务必须把回环地址交给垫片（否则这条路径根本不存在）')
      const response = await fetch(`${endpoint}/browser`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url })
      })
      assert.equal(response.status, 204, '回环端点应回 204')
    },
    cleanup: async () => {
      service.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  }
}

// ---------------------------------------------------------------- 隔离

test('环境隔离：宿主 GOOGLE_* / GEMINI_API_KEY / GEMINI_HOME / AGY_ACP_* 全部剥离', () => {
  const dirs = buildProfileDirs('/data', 'p1')
  const env = buildIsolatedAntigravityEnv(
    {
      PATH: '/usr/bin',
      HOME: '/home/real',
      GOOGLE_API_KEY: 'leak',
      GEMINI_API_KEY: 'leak',
      GOOGLE_APPLICATION_CREDENTIALS: '/creds.json',
      GOOGLE_CLOUD_PROJECT: 'leak-project',
      GOOGLE_CLOUD_LOCATION: 'leak-location',
      AGY_ACP_TOKEN: 'leak-token',
      AGY_ACP_FORCE_FILE_STORAGE: '0',
      AGY_SOMETHING: 'leak',
      // 宿主自己装过 Gemini CLI 时一定会有这个：留着就是所有账号共用一份登录态。
      GEMINI_HOME: '/home/real/.gemini',
      BROWSER: 'firefox'
    },
    { authMethod: 'oauth-personal', gcpProject: null, gcpLocation: null, apiKey: null },
    dirs,
    null,
    '/data/antigravity/shims/browser-shim.sh'
  )

  assert.deepEqual(findLeakedHostKeys(env), [], '不许存在任何宿主凭据变量')
  assert.equal(env['GOOGLE_CLOUD_PROJECT'], undefined)
  assert.equal(env['GEMINI_API_KEY'], undefined)
  assert.equal(env['BROWSER'], '/data/antigravity/shims/browser-shim.sh')
  assert.equal(env['PATH'], '/usr/bin', '非凭据变量要保留')

  // 强制项。
  assert.equal(env['AGY_ACP_FORCE_FILE_STORAGE'], '1')
  assert.equal(env['PYTHONUNBUFFERED'], '1')
  // 垫片直指 exe 时没法在命令行里塞环境变量，只能由父进程给。
  assert.equal(env['ELECTRON_RUN_AS_NODE'], '1')

  // 目录隔离：HOME 一族全部指向 Profile 目录。
  assert.equal(env['HOME'], dirs.home)
  assert.equal(env['USERPROFILE'], dirs.home)
  assert.equal(env['XDG_CONFIG_HOME'], dirs.config)
  assert.equal(env['XDG_DATA_HOME'], dirs.data)
  assert.equal(env['XDG_CACHE_HOME'], dirs.cache)
})

test('环境隔离：GEMINI_HOME 剥离宿主值并注入该 Profile 独占目录', () => {
  const dirs = buildProfileDirs('/data', 'p-gemini')
  const env = buildIsolatedAntigravityEnv(
    // 宿主两个都要：一个是「用户自己装的 Gemini CLI」，一个是相对路径写法。
    { PATH: '/usr/bin', GEMINI_HOME: '/home/real/.gemini' },
    { authMethod: 'oauth-personal', gcpProject: null, gcpLocation: null, apiKey: null },
    dirs,
    null,
    '/shim'
  )

  assert.equal(env['GEMINI_HOME'], dirs.geminiHome, '必须注入该 Profile 自己的账号根')
  assert.notEqual(env['GEMINI_HOME'], '/home/real/.gemini', '宿主值必须被替换掉')
  assert.ok(env['GEMINI_HOME']!.startsWith(dirs.root), '注入目录必须落在 Profile 根下')

  // 两个 Profile 的账号根不能是同一个目录，否则「隔离」只是说法。
  const other = buildProfileDirs('/data', 'p-other')
  assert.notEqual(other.geminiHome, dirs.geminiHome)
  assert.equal(
    buildIsolatedAntigravityEnv({ PATH: '/usr/bin' }, { authMethod: 'oauth-personal', gcpProject: null, gcpLocation: null, apiKey: null }, other, null, '/shim')['GEMINI_HOME'],
    other.geminiHome
  )
})

test('环境隔离：没设宿主 GEMINI_HOME 时也照样注入（不依赖运行时的默认回退）', () => {
  const dirs = buildProfileDirs('/data', 'p-default')
  const env = buildIsolatedAntigravityEnv(
    { PATH: '/usr/bin' },
    { authMethod: 'oauth-personal', gcpProject: null, gcpLocation: null, apiKey: null },
    dirs,
    null,
    '/shim'
  )
  // 运行时日志会写 "default; $GEMINI_HOME is unset"——那种情况下它回退到 $HOME/.gemini，
  // 一旦 HOME 也被换掉就只是「碰巧」隔离。显式注入才是确定的。
  assert.equal(env['GEMINI_HOME'], dirs.geminiHome)
})

test('环境隔离：oauth-business 只注入 GCP 项目与区域', () => {
  const dirs = buildProfileDirs('/data', 'p2')
  const env = buildIsolatedAntigravityEnv(
    { PATH: '/usr/bin' },
    { authMethod: 'oauth-business', gcpProject: 'my-project', gcpLocation: 'europe-west1', apiKey: 'ignored' },
    dirs,
    'ignored',
    '/shim'
  )
  assert.equal(env['GOOGLE_CLOUD_PROJECT'], 'my-project')
  assert.equal(env['GOOGLE_CLOUD_LOCATION'], 'europe-west1')
  // 企业模式不该带任何 API Key。
  assert.equal(env['GEMINI_API_KEY'], undefined)
})

test('环境隔离：gemini-api-key 只注入该 Profile 的 Key', () => {
  const dirs = buildProfileDirs('/data', 'p3')
  const env = buildIsolatedAntigravityEnv(
    { PATH: '/usr/bin', GEMINI_API_KEY: 'host-key' },
    { authMethod: 'gemini-api-key', gcpProject: null, gcpLocation: null, apiKey: FAKE_API_KEY },
    dirs,
    FAKE_API_KEY,
    '/shim'
  )
  assert.equal(env['GEMINI_API_KEY'], FAKE_API_KEY)
  assert.equal(env['GOOGLE_CLOUD_PROJECT'], undefined)
  // 换一个 Profile 就是另一把 Key，不会串。
  const other = buildIsolatedAntigravityEnv(
    { PATH: '/usr/bin' },
    { authMethod: 'gemini-api-key', gcpProject: null, gcpLocation: null, apiKey: 'second-key' },
    buildProfileDirs('/data', 'p4'),
    'second-key',
    '/shim'
  )
  assert.equal(other['GEMINI_API_KEY'], 'second-key')
})

test('Profile 目录互不重叠（每个账号自己一份）', () => {
  const a = buildProfileDirs('/data', 'p1')
  const b = buildProfileDirs('/data', 'p2')
  const flat = (dirs: typeof a): string[] => Object.values(dirs)
  for (const value of flat(a)) {
    assert.equal(flat(b).includes(value), false, `${value} 被两个账号共用`)
  }
  assert.ok(a.root.endsWith(join('profiles', 'p1')))
})

test('Key 脱敏：只显示首尾，短 Key 也不整段露出', () => {
  assert.equal(maskApiKey(null), null)
  assert.equal(maskApiKey('  '), null)
  assert.equal(maskApiKey(FAKE_API_KEY), 'AIzaSy****9f2c')
  assert.equal(maskApiKey('short'), 'sh****')
  assert.equal(maskApiKey(FAKE_API_KEY)?.includes(FAKE_API_KEY), false)
})

// ---------------------------------------------------------------- 状态机

test('7 态状态机：正常登录 starting → waiting → verifying → signedIn', () => {
  const now = '2026-12-04T00:00:00.000Z'
  let flow = createIdleFlow()
  flow = transitionAuthFlow(flow, { type: 'started', profileId: 'p1' }, now)
  assert.equal(flow.phase, 'starting')
  assert.equal(flow.startedAt, now)

  flow = transitionAuthFlow(flow, { type: 'auth-url', url: 'https://accounts.google.com/o/oauth2' }, now)
  assert.equal(flow.phase, 'waiting')
  assert.equal(flow.authUrl, 'https://accounts.google.com/o/oauth2')

  flow = transitionAuthFlow(flow, { type: 'verifying' }, now)
  assert.equal(flow.phase, 'verifying')

  flow = transitionAuthFlow(flow, { type: 'signed-in', email: 'me@example.com', planLabel: null }, now)
  assert.equal(flow.phase, 'signedIn')
  assert.equal(flow.authUrl, null)
  assert.match(flow.message ?? '', /me@example\.com/)
  assert.equal(isAuthFlowActive(flow), false)
})

test('7 态状态机：取消 / 超时过期 / 无订阅失败', () => {
  const now = '2026-12-04T00:00:00.000Z'
  const waiting = transitionAuthFlow(
    transitionAuthFlow(createIdleFlow(), { type: 'started', profileId: 'p1' }, now),
    { type: 'auth-url', url: 'https://x' },
    now
  )

  assert.equal(transitionAuthFlow(waiting, { type: 'cancelled' }, now).phase, 'cancelled')
  assert.equal(transitionAuthFlow(waiting, { type: 'expired' }, now).phase, 'expired')

  const failed = transitionAuthFlow(
    waiting,
    { type: 'failed', message: '当前 Google 账号没有可用的反重力订阅' },
    now
  )
  assert.equal(failed.phase, 'failed')
  assert.match(failed.message ?? '', /订阅/)
})

test('7 态状态机：迟到事件不能把已登录打回等待（幂等守门）', () => {
  const now = '2026-12-04T00:00:00.000Z'
  let flow = transitionAuthFlow(createIdleFlow(), { type: 'started', profileId: 'p1' }, now)
  flow = transitionAuthFlow(flow, { type: 'auth-url', url: 'https://x' }, now)
  flow = transitionAuthFlow(flow, { type: 'signed-in', email: null, planLabel: null }, now)

  const after = transitionAuthFlow(flow, { type: 'auth-url', url: 'https://late' }, now)
  assert.equal(after.phase, 'signedIn', '已登录不该被迟到事件改回 waiting')
  assert.equal(after.authUrl, null)

  const lateFailure = transitionAuthFlow(flow, { type: 'failed', message: 'x' }, now)
  assert.equal(lateFailure.phase, 'signedIn')
})

test('超时判定：只在活跃态且 elapsed 超阈值时才过期', () => {
  const started = '2026-12-04T00:00:00.000Z'
  const flow = transitionAuthFlow(createIdleFlow(), { type: 'started', profileId: 'p1' }, started)
  const base = Date.parse(started)

  assert.equal(isAuthFlowExpired(flow, base + 1_000), false)
  assert.equal(isAuthFlowExpired(flow, base + AUTH_FLOW_TIMEOUT_MS + 1), true)

  // 已经结束的流程永不判超时（否则会把 signedIn 改成 expired）。
  const done = transitionAuthFlow(flow, { type: 'signed-in', email: null, planLabel: null }, started)
  assert.equal(isAuthFlowExpired(done, base + AUTH_FLOW_TIMEOUT_MS * 10), false)
  assert.equal(isAuthFlowActive(done), false)
})

test('失败原因翻译：无订阅 / 企业策略 / 网络 / 协议不兼容', () => {
  assert.match(explainAuthFailure('Error: no subscription for user'), /没有可用的反重力订阅/)
  assert.match(explainAuthFailure('disabled by your organization'), /企业管理员/)
  assert.match(explainAuthFailure('getaddrinfo ENOTFOUND oauth2.googleapis.com'), /无法连接/)
  assert.match(explainAuthFailure('unsupported protocolVersion 7'), /协议版本/)
  assert.match(explainAuthFailure('API key invalid'), /API Key 无效/)
  // 不认识的错误原样透出，不编原因。
  assert.equal(explainAuthFailure('weird failure'), 'weird failure')
  assert.match(explainAuthFailure(''), /未收到运行时的原因/)
})

// ---------------------------------------------------------------- URL 白名单

test('授权 URL 白名单：只放 https 与本机回环', () => {
  assert.equal(isAllowedAuthUrl('https://accounts.google.com/o/oauth2/auth?x=1'), true)
  assert.equal(isAllowedAuthUrl('http://127.0.0.1:8080/cb'), true)
  assert.equal(isAllowedAuthUrl('http://localhost:1234/cb'), true)
  assert.equal(isAllowedAuthUrl('http://evil.example/cb'), false, '任意 http 主机不许放行')
  assert.equal(isAllowedAuthUrl('file:///etc/passwd'), false)
  assert.equal(isAllowedAuthUrl('javascript:alert(1)'), false)
  assert.equal(isAllowedAuthUrl('not a url'), false)
})

test('手动回调 URL 白名单：必须 http + 本机 + 显式端口（防 SSRF）', () => {
  assert.equal(isLoopbackCallbackUrl('http://127.0.0.1:51111/oauth2callback?code=x'), true)
  assert.equal(isLoopbackCallbackUrl('http://localhost:8080/cb'), true)

  // 这一组是这条红线的存在意义：渲染层传来的一切都会被主进程 GET。
  assert.equal(isLoopbackCallbackUrl('http://169.254.169.254/latest/meta-data'), false)
  assert.equal(isLoopbackCallbackUrl('http://10.0.0.5:80/admin'), false)
  assert.equal(isLoopbackCallbackUrl('https://127.0.0.1:80/cb'), false, 'https 回调不在协议内')
  assert.equal(isLoopbackCallbackUrl('http://127.0.0.1/cb'), false, '没端口不许（默认 80 等于任意内网）')
  assert.equal(isLoopbackCallbackUrl('http://localhost.evil.example:80/cb'), false)
  assert.equal(isLoopbackCallbackUrl('file:///etc/passwd'), false)
  assert.equal(isLoopbackCallbackUrl(''), false)
})

test('授权 URL 提取：多种字段名都要认（运行时字段不统一）', () => {
  assert.equal(pickAuthUrl({ authUrl: 'https://a' }), 'https://a')
  assert.equal(pickAuthUrl({ authorizationUrl: 'https://b' }), 'https://b')
  assert.equal(pickAuthUrl({ auth: { url: 'https://c' } }), 'https://c')
  assert.equal(pickAuthUrl({ url: '' }), null)
  assert.equal(pickAuthUrl({}), null)
})

// ---------------------------------------------------------------- 服务编排

test('status()：未装运行时 + 零账号 也有可渲染的完整 DTO', async () => {
  const harness = await makeService()
  try {
    // 删掉伪造的运行时，从「纯净首次启动」开始。
    await rm(join(harness.dir, 'agent-runtimes'), { recursive: true, force: true })

    const status = await harness.service.status()
    assert.equal(status.runtime.installed, false)
    assert.equal(status.runtime.source, 'missing')
    assert.equal(status.runtime.verified, false)
    assert.deepEqual(status.profiles, [])
    assert.equal(status.activeProfileId, null)
    assert.equal(status.authFlow.phase, 'idle')
    // 官方未开放配额：诚实返回空。
    assert.equal(status.authFlow.authUrl, null)
  } finally {
    await harness.cleanup()
  }
})

test('托管运行时探测：读安装标记，来源标记为 managed', async () => {
  const harness = await makeService()
  try {
    const status = await harness.service.status()
    assert.equal(status.runtime.installed, true)
    assert.equal(status.runtime.source, 'managed')
    assert.equal(status.runtime.version, '1.5.2')
    assert.ok(status.runtime.executablePath?.endsWith('agy_acp_server.exe'))
  } finally {
    await harness.cleanup()
  }
})

test('自定义路径优先于托管安装；失效自定义路径不静默回退', async () => {
  const harness = await makeService()
  try {
    const missing = join(harness.dir, 'nope', 'agy.exe')
    const applied = await harness.service.setCustomRuntimePath(missing)
    assert.equal(applied.ok, true)

    const status = await harness.service.status()
    assert.equal(status.runtime.source, 'custom', '自定义路径优先')
    assert.equal(status.runtime.installed, false)
    assert.match(status.runtime.lastError ?? '', /自定义路径不存在/)
  } finally {
    await harness.cleanup()
  }
})

test('自定义路径校验：必须是绝对路径', async () => {
  const harness = await makeService()
  try {
    const relative = await harness.service.setCustomRuntimePath('tools/agy.exe')
    assert.equal(relative.ok, false)
    if (!relative.ok) {
      assert.equal(relative.code, 'E_AGY_BAD_PATH')
    }
  } finally {
    await harness.cleanup()
  }
})

test('probeCustomRuntime：存在 / 不存在两条路径', async () => {
  const harness = await makeService()
  try {
    const { writeFile } = await import('node:fs/promises')
    const customPath = join(harness.dir, 'custom-agy.exe')
    await writeFile(customPath, 'MZ', { mode: 0o755 })

    const existing = await probeCustomRuntime(customPath)
    assert.equal(existing.installed, true)
    assert.equal(existing.source, 'custom')

    const missing = await probeCustomRuntime(join(harness.dir, 'ghost.exe'))
    assert.equal(missing.installed, false)
  } finally {
    await harness.cleanup()
  }
})

test('多账号：创建后各占独立目录，第一个自动成为当前账号', async () => {
  const harness = await makeService()
  try {
    const first = await harness.service.createProfile({ label: '个人号' })
    assert.equal(first.ok, true)
    const second = await harness.service.createProfile({ label: '工作号' })
    assert.equal(second.ok, true)
    if (!first.ok || !second.ok) {
      return
    }

    const status = await harness.service.status()
    assert.equal(status.profiles.length, 2)
    assert.equal(status.activeProfileId, first.value.id, '第一个账号自动成为当前账号')

    for (const profile of [first.value, second.value]) {
      const dirs = buildProfileDirs(harness.dir, profile.id)
      assert.equal(existsSync(dirs.home), true, `${profile.label} 缺 home 目录`)
      assert.equal(existsSync(dirs.data), true, `${profile.label} 缺 data 目录`)
    }
    // 两份目录不重叠。
    assert.notEqual(
      buildProfileDirs(harness.dir, first.value.id).root,
      buildProfileDirs(harness.dir, second.value.id).root
    )

    // 切换。
    const switched = await harness.service.switchProfile(second.value.id)
    assert.equal(switched.ok, true)
    const afterSwitch = await harness.service.status()
    assert.equal(afterSwitch.activeProfileId, second.value.id)
  } finally {
    await harness.cleanup()
  }
})

test('多账号：删除当前账号后自动落到剩下的第一个', async () => {
  const harness = await makeService()
  try {
    const first = await harness.service.createProfile({ label: 'A' })
    const second = await harness.service.createProfile({ label: 'B' })
    if (!first.ok || !second.ok) {
      return
    }

    const removed = await harness.service.removeProfile(first.value.id)
    assert.equal(removed.ok, true)
    if (removed.ok) {
      assert.equal(removed.value.activeProfileId, second.value.id)
      assert.equal(removed.value.profiles.length, 1)
    }
  } finally {
    await harness.cleanup()
  }
})

test('Profile 入参校验：空名 / 太长 都要拒', async () => {
  const harness = await makeService()
  try {
    const empty = await harness.service.createProfile({ label: '   ' })
    assert.equal(empty.ok, false)
    if (!empty.ok) {
      assert.equal(empty.code, 'E_AGY_LABEL_REQUIRED')
    }

    const long = await harness.service.createProfile({ label: 'x'.repeat(61) })
    assert.equal(long.ok, false)
    if (!long.ok) {
      assert.equal(long.code, 'E_AGY_LABEL_TOO_LONG')
    }
  } finally {
    await harness.cleanup()
  }
})

test('认证配置落盘：config.json 只有元数据，没有 Key', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: 'Key 号' })
    if (!created.ok) {
      return
    }
    const saved = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })
    assert.equal(saved.ok, true)
    if (saved.ok) {
      assert.equal(saved.value.hasApiKey, true)
      assert.equal(saved.value.apiKeyHint, 'AIzaSy****9f2c')
      assert.equal(saved.value.authMethod, 'gemini-api-key')
    }

    const raw = await readFile(join(harness.dir, 'antigravity', 'config.json'), 'utf8')
    assert.equal(raw.includes(FAKE_API_KEY), false, 'config.json 不许出现明文 Key')

    // 凭据单独落在 secrets 目录。
    const secretRaw = await readFile(
      join(harness.dir, 'antigravity', 'secrets', `${created.value.id}.json`),
      'utf8'
    )
    assert.equal(secretRaw.includes(FAKE_API_KEY), false, '启用加密时文件里也不该有明文')
  } finally {
    await harness.cleanup()
  }
})

test('认证配置：企业模式必须给 GCP 项目与区域', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '企业号' })
    if (!created.ok) {
      return
    }
    const missing = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'oauth-business'
    })
    assert.equal(missing.ok, false)
    if (!missing.ok) {
      assert.equal(missing.code, 'E_AGY_GCP_REQUIRED')
    }

    const badProject = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'oauth-business',
      gcpProject: 'a',
      gcpLocation: 'us-central1'
    })
    assert.equal(badProject.ok, false)
    if (!badProject.ok) {
      assert.equal(badProject.code, 'E_AGY_BAD_GCP_PROJECT')
    }

    const ok = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'oauth-business',
      gcpProject: 'my-gcp-project',
      gcpLocation: 'us-central1'
    })
    assert.equal(ok.ok, true)
    if (ok.ok) {
      assert.equal(ok.value.gcpProject, 'my-gcp-project')
      assert.equal(ok.value.gcpLocation, 'us-central1')
    }
  } finally {
    await harness.cleanup()
  }
})

test('认证配置：留空重存不会误删已存的 Key（P0 连带缺陷）', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '留空重存' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })
    assert.equal(
      (await harness.service.status()).profiles[0]?.hasApiKey,
      true,
      '前置条件：Key 已保存'
    )

    // 用户只改了标签 / 或者什么都没改直接点保存：`apiKey` 字段缺席。
    const resaved = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      label: '留空重存（改名）'
    })
    assert.equal(resaved.ok, true)
    if (resaved.ok) {
      assert.equal(resaved.value.hasApiKey, true, '留空重存不该删掉已有 Key')
      assert.equal(resaved.value.apiKeyHint, 'AIzaSy****9f2c')
      assert.equal(resaved.value.label, '留空重存（改名）')
    }

    // 显式传空串才是「清除」。
    const cleared = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: ''
    })
    assert.equal(cleared.ok, true)
    if (cleared.ok) {
      assert.equal(cleared.value.hasApiKey, false, '传空串才该清除')
    }
  } finally {
    await harness.cleanup()
  }
})

test('托管运行时启动参数来自安装标记（漏传官方包可能直接起不来）', async () => {
  const harness = await makeService({}, { markerArgs: ['--uid=pointstudio'] })
  try {
    const status = await harness.service.status()
    assert.equal(status.runtime.source, 'managed')
    // launchArgs 属于「怎么启动」，不该漏进公开 DTO。
    assert.equal('launchArgs' in status.runtime, false, 'launchArgs 不该出现在公开 DTO 里')

    const created = await harness.service.createProfile({ label: '参数号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)

    // spawn 时必须把安装标记里的 args 原样带上。
    const spawnedArgs = harness.spawnArgs[0]
    assert.deepEqual(spawnedArgs, ['--uid=pointstudio'], '托管运行时要透传 install-complete.json 里的 args')
  } finally {
    await harness.cleanup()
  }
})

test('PATH 来源的运行时补 `acp` 子命令（agy 本体不是 ACP 服务）', async () => {
  const harness = await makeService({}, { resolveOnPath: 'C:\\Tools\\agy.cmd' })
  try {
    await rm(join(harness.dir, 'agent-runtimes'), { recursive: true, force: true })
    const created = await harness.service.createProfile({ label: 'PATH 号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    assert.deepEqual(harness.spawnArgs[0], ['acp'])
  } finally {
    await harness.cleanup()
  }
})

test('重新打开浏览器：真的走 openExternal，且复用活跃 flow 的 URL', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '重开号' })
    if (!created.ok) {
      return
    }

    // 没有活跃登录时明确拒绝。
    const idle = await harness.service.reopenAuthUrl()
    assert.equal(idle.ok, false)
    if (!idle.ok) {
      assert.equal(idle.code, 'E_AGY_NO_AUTH_FLOW')
    }

    await harness.service.startAuth(created.value.id)
    // `starting` 阶段还没拿到 URL：如实报，不假装打开过。
    const pending = await harness.service.reopenAuthUrl()
    assert.equal(pending.ok, false)
    if (!pending.ok) {
      assert.equal(pending.code, 'E_AGY_AUTH_URL_PENDING')
    }

    harness.clients[0]!.push({
      method: 'auth/update',
      params: { authUrl: 'https://accounts.google.com/o/oauth2/auth' }
    })
    assert.deepEqual(harness.opened, ['https://accounts.google.com/o/oauth2/auth'])

    const reopened = await harness.service.reopenAuthUrl()
    assert.equal(reopened.ok, true)
    // 真的又调了一次 openExternal（不是只写剪贴板）。
    assert.deepEqual(harness.opened, [
      'https://accounts.google.com/o/oauth2/auth',
      'https://accounts.google.com/o/oauth2/auth'
    ])
  } finally {
    await harness.cleanup()
  }
})

test('重新打开浏览器：运行时给的 URL 不在白名单时拒绝', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '重开号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)

    // 白名单外的主机：通知层已经拦掉，这里直接验服务层复核。
    harness.clients[0]!.push({ method: 'auth/update', params: { authUrl: 'http://evil.example/cb' } })
    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'failed', '非法 URL 应直接判失败，而不是打开它')

    const reopened = await harness.service.reopenAuthUrl()
    assert.equal(reopened.ok, false, '流程已失败，不该再能重开')
  } finally {
    await harness.cleanup()
  }
})

test('登录：authenticate resolve 但只带回 URL → 补开浏览器，不误判成功', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: 'URL 回包' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const spawned = harness.clients[0]!

    // 有些实现把授权地址放在 authenticate 的 resolve 结果里。
    spawned.holdAuthenticate().resolve({ authUrl: 'https://accounts.google.com/o/oauth2/auth' })
    await new Promise((resolve) => setTimeout(resolve, 30))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'waiting', '只拿到 URL 说明握手还没完，不能判已登录')
    assert.equal(status.authFlow.authUrl, 'https://accounts.google.com/o/oauth2/auth')
    assert.deepEqual(harness.opened, ['https://accounts.google.com/o/oauth2/auth'])
    assert.equal(spawned.disposed, false, '还在等回调，子进程要留着')
  } finally {
    await harness.cleanup()
  }
})

test('登录：authenticate reject 但已拿到 authUrl → 不误杀等待中的进程', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '等待中报错' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const spawned = harness.clients[0]!

    spawned.push({
      method: 'auth/update',
      params: { authUrl: 'https://accounts.google.com/o/oauth2/auth' }
    })
    assert.equal((await harness.service.status()).authFlow.phase, 'waiting')

    // 运行时用 error 表达「还在等浏览器」：此时不能把它当失败。
    spawned.holdAuthenticate().reject(new Error('still waiting for browser'))
    await new Promise((resolve) => setTimeout(resolve, 30))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'waiting', '已拿到 URL 的等待中不该被判失败')
    assert.equal(spawned.disposed, false)
  } finally {
    await harness.cleanup()
  }
})

test('登录：authenticate reject 且没拿到 URL → failed', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '直接失败' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const spawned = harness.clients[0]!

    spawned.holdAuthenticate().reject(new Error('no subscription for this user'))
    await new Promise((resolve) => setTimeout(resolve, 30))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'failed')
    assert.match(status.authFlow.message ?? '', /没有可用的反重力订阅/)
    assert.equal(spawned.disposed, true)
  } finally {
    await harness.cleanup()
  }
})

test('登录：取消后迟到的 authenticate resolve 不改状态', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '迟到号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const spawned = harness.clients[0]!

    await harness.service.cancelAuth()
    // 取消之后 authenticate 才 resolve：不能把 cancelled 改回 signedIn。
    spawned.holdAuthenticate().resolve({ email: 'late@example.com' })
    await new Promise((resolve) => setTimeout(resolve, 30))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'cancelled')
    const profile = status.profiles.find((item) => item.id === created.value.id)
    assert.equal(profile?.signedIn, false)
  } finally {
    await harness.cleanup()
  }
})

test('改认证方式会清掉旧凭据（否则会用上一把 Key 走新模式）', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '切换模式' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })

    const switched = await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'oauth-personal'
    })
    assert.equal(switched.ok, true)
    if (switched.ok) {
      assert.equal(switched.value.hasApiKey, false, '换模式后旧 Key 必须清掉')
      assert.equal(switched.value.signedIn, false)
      assert.equal(switched.value.email, null)
    }
  } finally {
    await harness.cleanup()
  }
})

test('登录：waiting 态带授权 URL，并交给系统浏览器打开', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '登录号' })
    if (!created.ok) {
      return
    }

    const started = await harness.service.startAuth(created.value.id)
    assert.equal(started.ok, true)
    // `authenticate` 现在在后台跑：startAuth 必须立刻返回，不能把 IPC 挂死。
    assert.equal(started.value.phase, 'starting')

    // 运行时通过 ACP 通知推授权地址。
    const client = harness.clients[0]
    assert.ok(client, '应该已经起了 ACP 子进程')
    client.push({ method: 'auth/update', params: { authUrl: 'https://accounts.google.com/o/oauth2/auth' } })

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'waiting')
    assert.equal(status.authFlow.authUrl, 'https://accounts.google.com/o/oauth2/auth')
    assert.deepEqual(harness.opened, ['https://accounts.google.com/o/oauth2/auth'])

    // authenticate 拿到了自定义超时（默认 15s 会杀掉刚输完密码的登录）。
    const authenticate = client.requests.find((item) => item.method === 'authenticate')
    assert.ok(authenticate, '应该发过 authenticate')
    assert.equal(authenticate.timeoutMs, AUTH_FLOW_TIMEOUT_MS)
  } finally {
    await harness.cleanup()
  }
})

test('登录：authenticate 挂起 → 收到 URL 转 waiting → resolve 后自动 signedIn', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '完整流程' })
    if (!created.ok) {
      return
    }

    const started = await harness.service.startAuth(created.value.id)
    assert.equal(started.ok, true)

    const spawned = harness.clients[0]!
    // 挂起的是 spawn 之后才发的请求，这里统一控制：先切 waiting。
    spawned.push({
      method: 'auth/update',
      params: { authUrl: 'https://accounts.google.com/o/oauth2/auth' }
    })
    assert.equal((await harness.service.status()).authFlow.phase, 'waiting')

    // 用户在浏览器完成登录 → authenticate resolve。
    spawned.holdAuthenticate().resolve({ email: 'me@example.com', plan: '个人版' })
    await new Promise((resolve) => setTimeout(resolve, 30))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'signedIn')
    assert.match(status.authFlow.message ?? '', /me@example\.com/)

    const profile = status.profiles.find((item) => item.id === created.value.id)
    assert.equal(profile?.signedIn, true)
    assert.equal(profile?.email, 'me@example.com')
    assert.equal(profile?.planLabel, '个人版')
    assert.equal(spawned.disposed, true, '登录完成后必须关掉子进程')
  } finally {
    await harness.cleanup()
  }
})

test('登录：取消会杀掉子进程并转 cancelled', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '取消号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!

    const cancelled = await harness.service.cancelAuth()
    assert.equal(cancelled.ok, true)
    if (cancelled.ok) {
      assert.equal(cancelled.value.phase, 'cancelled')
    }
    assert.equal(client.disposed, true, '取消必须杀子进程')

    const again = await harness.service.cancelAuth()
    assert.equal(again.ok, false)
    if (!again.ok) {
      assert.equal(again.code, 'E_AGY_NO_AUTH_FLOW')
    }
  } finally {
    await harness.cleanup()
  }
})

test('登录：运行时推 error 通知 → failed 并翻译成中文原因', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '失败号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!

    client.push({ method: 'auth/error', params: { message: 'no subscription for this user' } })

    // applyFailure 走一次异步落盘，等它完成。
    await new Promise((resolve) => setTimeout(resolve, 20))

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'failed')
    assert.match(status.authFlow.message ?? '', /没有可用的反重力订阅/)
    assert.equal(client.disposed, true)

    const profile = status.profiles.find((item) => item.id === created.value.id)
    assert.match(profile?.lastError ?? '', /订阅/)
  } finally {
    await harness.cleanup()
  }
})

test('登录：没有运行时 → E_AGY_RUNTIME_MISSING（不是「登录失败」）', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '无运行时' })
    if (!created.ok) {
      return
    }
    await rm(join(harness.dir, 'agent-runtimes'), { recursive: true, force: true })

    const result = await harness.service.startAuth(created.value.id)
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_RUNTIME_MISSING')
    }
  } finally {
    await harness.cleanup()
  }
})

test('登录：gemini-api-key 模式没有 Key 时明确拒绝', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: 'Key 号' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key'
    })

    const result = await harness.service.startAuth(created.value.id)
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_API_KEY_REQUIRED')
    }
  } finally {
    await harness.cleanup()
  }
})

test('登录：gemini-api-key 模式验活成功 → signedIn', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: 'Key 号' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })

    const result = await harness.service.startAuth(created.value.id)
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.value.phase, 'signedIn')
    }

    const status = await harness.service.status()
    const profile = status.profiles.find((item) => item.id === created.value.id)
    assert.equal(profile?.signedIn, true)
    assert.ok(profile?.lastVerifiedAt)
  } finally {
    await harness.cleanup()
  }
})

test('登录：运行时把授权链接打在 stderr → 立刻 waiting 并打开浏览器（真机形态）', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: 'stderr 号' })
    if (!created.ok) {
      return
    }
    const started = await harness.service.startAuth(created.value.id)
    assert.equal(started.ok, true)

    const client = harness.clients[0]!
    // 官方 agy_acp_server 1.5.2 的真实输出：不推 ACP 通知、也不 resolve authenticate，
    // 只把链接打在 stderr 这一行里。
    const authUrl =
      'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=abc' +
      '&redirect_uri=http%3A%2F%2F127.0.0.1%3A4809%2F&state=xyz&prompt=consent'
    client.writeStderr(`Open the following link to authenticate the ACP server: ${authUrl}`)

    const status = await harness.service.status()
    assert.equal(status.authFlow.phase, 'waiting', '收到 URL 必须立刻离开 starting')
    assert.equal(status.authFlow.authUrl, authUrl)
    assert.deepEqual(harness.opened, [authUrl], '必须真的交给系统浏览器')
  } finally {
    await harness.cleanup()
  }
})

test('登录：stderr 里非白名单的链接不打开，也不会被当成授权地址', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '可疑号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!

    // file: 与内网 http 都不该被当成登录页。
    client.writeStderr('see file:///C:/Users/me/secret.txt for details')
    client.writeStderr('proxy at http://192.168.1.10/admin')

    assert.deepEqual(harness.opened, [], '白名单外的一律不许打开')
    assert.equal((await harness.service.status()).authFlow.phase, 'starting', '拿不到合法 URL 就继续等')
  } finally {
    await harness.cleanup()
  }
})

test('登录：同一个 URL 从 stderr 重复到达时只打开一次浏览器', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '去重号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=dup'
    // 按块与按行会各扫一次，实际运行时同一行可能被两条通路都命中。
    client.writeStderr(authUrl)
    client.writeStderr(authUrl)

    assert.deepEqual(harness.opened, [authUrl], '重复 URL 不该连开多个标签')
  } finally {
    await harness.cleanup()
  }
})

test('登录：回环 HTTP 失败时改走 inbox 文件，1 秒内被读走并打开', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: 'inbox 号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)

    // 模拟垫片「回环 POST 没打通、只能落盘」：直接往 inbox 里丢一个文件。
    const { mkdir, writeFile } = await import('node:fs/promises')
    const inbox = join(harness.dir, 'antigravity', 'shims', 'inbox')
    await mkdir(inbox, { recursive: true })
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=inbox'
    await writeFile(
      join(inbox, `browser-${Date.now()}-x.json`),
      JSON.stringify({ url: authUrl }),
      'utf8'
    )

    // 服务每拍（1s）drain 一次；给两拍余量。
    await waitFor(() => harness.opened.length > 0, 4_000)

    assert.deepEqual(harness.opened, [authUrl], 'inbox 里的 URL 必须被读走并打开')
    assert.equal((await harness.service.status()).authFlow.phase, 'waiting')
    // 读过就删：第二拍不该重复打开。
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    assert.equal(harness.opened.length, 1)
  } finally {
    await harness.cleanup()
  }
})

test('登录：stderr 的 URL 也要过 seq 守门，旧流程的迟到链接不打开', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '迟到号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const staleClient = harness.clients[0]!
    await harness.service.cancelAuth()
    assert.deepEqual(harness.opened, [])

    // 取消之后，旧客户端才把链接打出来。
    staleClient.writeStderr(
      'Open the following link: https://accounts.google.com/o/oauth2/v2/auth?client_id=late'
    )
    assert.deepEqual(harness.opened, [], '已取消的流程不该再打开浏览器')
    assert.equal((await harness.service.status()).authFlow.phase, 'cancelled')
  } finally {
    await harness.cleanup()
  }
})

test('登录：stderr 与垫片回环拿的是同一条 URL 时只打开一次浏览器', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '双路号' })
    if (!created.ok) {
      return
    }
    // 让垫片的回环端点真的起来，才能模拟「stderr 先到、POST 后到」。
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!

    const authUrl =
      'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=dual' +
      '&redirect_uri=http%3A%2F%2F127.0.0.1%3A4809%2F&state=dual&prompt=consent'

    // 1) 运行时 stderr 先到 → 切 waiting + 打开一次。
    client.writeStderr(`Open the following link to authenticate the ACP server: ${authUrl}`)
    assert.equal((await harness.service.status()).authFlow.phase, 'waiting')
    assert.deepEqual(harness.opened, [authUrl])

    // 2) 几十毫秒后垫片的 POST 才到（同一 URL）：不该再开第二个标签。
    await harness.postToReceiver(authUrl)
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.deepEqual(harness.opened, [authUrl], '同一条 URL 只允许打开一次浏览器')
    assert.equal((await harness.service.status()).authFlow.authUrl, authUrl)
  } finally {
    await harness.cleanup()
  }
})

test('登录：垫片与 stderr 两条路都过白名单，回环来的可疑链接不打开', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '白名单号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)

    // 回环端点收到内网 http：与 stderr 同一道门，必须拒。
    await harness.postToReceiver('http://192.168.1.10/admin')
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.deepEqual(harness.opened, [], '白名单外的链接不许走回环这条路绕过')
    assert.equal((await harness.service.status()).authFlow.phase, 'starting')
  } finally {
    await harness.cleanup()
  }
})

test('创建账号时同步建好 gemini-home（运行时账号根）', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '目录号' })
    if (!created.ok) {
      return
    }
    const dirs = buildProfileDirs(harness.dir, created.value.id)
    assert.ok(existsSync(dirs.geminiHome), `必须预先建好 ${dirs.geminiHome}`)
    assert.ok(existsSync(dirs.home))
  } finally {
    await harness.cleanup()
  }
})

/** 等一个条件成立；超时返回，让断言给出真实差异而不是永远挂着。 */
async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('登录：已有流程在跑时拒绝重复启动（不静默重开）', async () => {
  const harness = await makeService({}, { holdAuthenticate: true })
  try {
    const created = await harness.service.createProfile({ label: '并发号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const second = await harness.service.startAuth(created.value.id)
    assert.equal(second.ok, false)
    if (!second.ok) {
      assert.equal(second.code, 'E_AGY_AUTH_IN_PROGRESS')
    }

    // 登录中也不许切换账号：会杀掉正在登录的进程。
    const switched = await harness.service.switchProfile(created.value.id)
    assert.equal(switched.ok, false)
    if (!switched.ok) {
      assert.equal(switched.code, 'E_AGY_AUTH_IN_PROGRESS')
    }
  } finally {
    await harness.cleanup()
  }
})

test('手动回调：非回环 URL 一律拒（SSRF 门）', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '回调号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    harness.clients[0]!.push({ method: 'auth/update', params: { authUrl: 'https://accounts.google.com/x' } })

    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5:8080/cb',
      'https://127.0.0.1:8080/cb',
      'http://127.0.0.1/cb'
    ]) {
      const rejected = await harness.service.submitCallbackUrl(url)
      assert.equal(rejected.ok, false, `${url} 不该被放行`)
      if (!rejected.ok) {
        assert.equal(rejected.code, 'E_AGY_CALLBACK_NOT_LOOPBACK')
      }
    }
  } finally {
    await harness.cleanup()
  }
})

test('手动回调：合法回环 URL 会由主进程转发', async () => {
  const fetched: string[] = []
  const harness = await makeService(
    {
      fetchImpl: (async (input: string | URL | Request) => {
        fetched.push(String(input))
        return new Response('ok', { status: 200 })
      }) as unknown as typeof fetch
    },
    { holdAuthenticate: true }
  )
  try {
    const created = await harness.service.createProfile({ label: '回调号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    harness.clients[0]!.push({ method: 'auth/update', params: { authUrl: 'https://accounts.google.com/x' } })

    const ok = await harness.service.submitCallbackUrl('http://127.0.0.1:51111/oauth2callback?code=abc')
    assert.equal(ok.ok, true)
    assert.deepEqual(fetched, ['http://127.0.0.1:51111/oauth2callback?code=abc'])
    if (ok.ok) {
      assert.equal(ok.value.phase, 'verifying')
    }
  } finally {
    await harness.cleanup()
  }
})

test('手动回调：本机端口不可达时如实报失败（不假装成功）', async () => {
  const harness = await makeService(
    {
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED')
      }) as unknown as typeof fetch
    },
    { holdAuthenticate: true }
  )
  try {
    const created = await harness.service.createProfile({ label: '回调号' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    harness.clients[0]!.push({ method: 'auth/update', params: { authUrl: 'https://accounts.google.com/x' } })

    const result = await harness.service.submitCallbackUrl('http://127.0.0.1:51111/cb')
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_CALLBACK_UNREACHABLE')
    }
  } finally {
    await harness.cleanup()
  }
})

test('手动回调：没有进行中的登录时拒绝', async () => {
  const harness = await makeService()
  try {
    const result = await harness.service.submitCallbackUrl('http://127.0.0.1:51111/cb')
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_NO_AUTH_FLOW')
    }
  } finally {
    await harness.cleanup()
  }
})

test('退出登录：清掉凭据与登录态', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '退出号' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })
    await harness.service.startAuth(created.value.id)

    const signedOut = await harness.service.signOut(created.value.id)
    assert.equal(signedOut.ok, true)
    if (signedOut.ok) {
      const profile = signedOut.value.profiles.find((item) => item.id === created.value.id)
      assert.equal(profile?.signedIn, false)
      assert.equal(profile?.hasApiKey, false)
      assert.equal(profile?.email, null)
    }

    assert.equal(
      existsSync(join(harness.dir, 'antigravity', 'secrets', `${created.value.id}.json`)),
      false,
      '退出登录后不该留着凭据文件'
    )
  } finally {
    await harness.cleanup()
  }
})

test('零明文出主进程：status() 的 JSON 扫描不到任何 Key / token', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '脱敏号' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })
    await harness.service.startAuth(created.value.id)

    const serialized = JSON.stringify(await harness.service.status())
    assert.equal(serialized.includes(FAKE_API_KEY), false, 'status() 泄漏了明文 Key')
    assert.equal(serialized.includes('accessToken'), false)
    assert.equal(serialized.includes('refreshToken'), false)
    // 脱敏提示在，方便用户确认「保存的是哪一把」。
    assert.match(serialized, /AIzaSy\*\*\*\*9f2c/)

    // 事件推送同样不许带明文。
    const eventJson = JSON.stringify(harness.events)
    assert.equal(eventJson.includes(FAKE_API_KEY), false, '事件通道泄漏了明文 Key')
  } finally {
    await harness.cleanup()
  }
})

test('加密后端不可用时降级落盘（文件里仍是加密标记之外的结构）', async () => {
  const harness = await makeService({}, { cipherAvailable: false })
  try {
    const created = await harness.service.createProfile({ label: '降级号' })
    if (!created.ok) {
      return
    }
    await harness.service.saveAuthConfig({
      profileId: created.value.id,
      authMethod: 'gemini-api-key',
      apiKey: FAKE_API_KEY
    })

    const raw = await readFile(
      join(harness.dir, 'antigravity', 'secrets', `${created.value.id}.json`),
      'utf8'
    )
    const entry = JSON.parse(raw) as { encrypted: boolean; payload: string }
    assert.equal(entry.encrypted, false, '无加密后端时要显式标记为未加密')
    // 降级是明知的取舍，但 DTO 仍然脱敏。
    assert.equal(JSON.stringify(await harness.service.status()).includes(FAKE_API_KEY), false)
  } finally {
    await harness.cleanup()
  }
})

test('dispose：杀掉子进程并幂等', async () => {
  const harness = await makeService()
  try {
    const created = await harness.service.createProfile({ label: '退出清理' })
    if (!created.ok) {
      return
    }
    await harness.service.startAuth(created.value.id)
    const client = harness.clients[0]!

    harness.service.dispose()
    assert.equal(client.disposed, true)
    assert.equal(harness.service.hasActiveAuth(), false)
    harness.service.dispose()
  } finally {
    await harness.cleanup()
  }
})

test('PATH 来源的运行时也算可用（用户自己装了 agy）', async () => {
  const harness = await makeService({}, { resolveOnPath: 'C:\\Tools\\agy.cmd' })
  try {
    await rm(join(harness.dir, 'agent-runtimes'), { recursive: true, force: true })
    const status = await harness.service.status()
    assert.equal(status.runtime.source, 'path')
    assert.equal(status.runtime.installed, true)
    assert.equal(status.runtime.executablePath, 'C:\\Tools\\agy.cmd')
  } finally {
    await harness.cleanup()
  }
})

// ---------------------------------------------------------------- 配置与凭据

test('配置清洗：手改坏的 config.json 也能起（不崩、不丢别的账号）', () => {
  const sanitized = sanitizeConfig({
    version: 99,
    activeProfileId: 'ghost',
    profiles: [
      { id: 'ok', label: 'ok', authMethod: 'gemini-api-key' },
      { id: '../evil', label: 'evil' },
      { id: 'nope', authMethod: 'not-a-method' }
    ],
    runtime: { source: 'path', verified: true }
  })
  assert.deepEqual(sanitized.profiles.map((item) => item.id), ['ok', 'nope'])
  assert.equal(sanitized.profiles[1]?.authMethod, 'oauth-personal', '未知认证方式落回默认')
  assert.equal(sanitized.activeProfileId, 'ok', '指向不存在账号时落回第一个')
  assert.equal(sanitized.runtime.source, 'path')

  const empty = sanitizeConfig(null)
  assert.deepEqual(empty.profiles, [])
  assert.equal(empty.activeProfileId, null)
})

test('Profile id 安全性：会拼进目录与文件名，必须白名单', () => {
  assert.equal(isSafeProfileId('profile-1'), true)
  assert.equal(isSafeProfileId('a.b_c-d'), true)
  assert.equal(isSafeProfileId('../etc'), false)
  assert.equal(isSafeProfileId('a/b'), false)
  assert.equal(isSafeProfileId(''), false)
  assert.equal(isSafeProfileId('x'.repeat(65)), false)
})

test('凭据存储：加密往返 + 清除 + 损坏文件按「无凭据」处理', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-agy-secret-'))
  try {
    const store = new AntigravitySecretStore(dir, {
      now: () => '2026-12-04T00:00:00.000Z',
      cipher: fakeCipher(true)
    })

    const written = await store.write('p1', { apiKey: FAKE_API_KEY, email: 'me@example.com' })
    assert.equal(written.encrypted, true)

    const back = await store.read('p1')
    assert.equal(back?.apiKey, FAKE_API_KEY)
    assert.equal(back?.email, 'me@example.com')

    await store.remove('p1')
    assert.equal(await store.read('p1'), null)

    // 空 bundle 等于清除，不该留空壳文件。
    await store.write('p2', {})
    assert.equal(await store.read('p2'), null)

    // 损坏文件：返回 null，不抛。
    await store.write('p3', { apiKey: 'k' })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'antigravity', 'secrets', 'p3.json'), 'not json', 'utf8')
    assert.equal(await store.read('p3'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('凭据存储：密文存在但加密后端消失时按「无凭据」处理（不抛）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-agy-secret2-'))
  try {
    const writer = new AntigravitySecretStore(dir, {
      now: () => '2026-12-04T00:00:00.000Z',
      cipher: fakeCipher(true)
    })
    await writer.write('p1', { apiKey: FAKE_API_KEY })

    const reader = new AntigravitySecretStore(dir, {
      now: () => '2026-12-04T00:00:00.000Z',
      cipher: fakeCipher(false)
    })
    assert.equal(await reader.read('p1'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('包装器脚本：Windows .cmd 用 "%~1"（不是裸 %*），Unix sh 用 "$@"', () => {
  const win = buildWindowsWrapper('C:\\App\\PointStudio.exe', 'C:\\data\\browser-shim.cjs')
  assert.match(win, /ELECTRON_RUN_AS_NODE=1/)
  assert.match(win, /PointStudio\.exe/)
  // 裸 %* 会把含 `&` 的 OAuth URL 交回 cmd.exe 解析，URL 从第一个 & 处断掉。
  assert.match(win, /"%~1"/, '参数必须用 "%~1" 透传')
  assert.doesNotMatch(win, /%\*/, '不能再出现裸 %*')

  const unix = buildUnixWrapper('/opt/PointStudio', '/data/browser-shim.cjs')
  assert.match(unix, /^#!\/bin\/sh/)
  assert.match(unix, /ELECTRON_RUN_AS_NODE=1/)
  assert.match(unix, /"\$@"/)
})

