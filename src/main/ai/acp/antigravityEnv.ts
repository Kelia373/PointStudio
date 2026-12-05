// ai/acp/antigravityEnv —— 反重力子进程的环境构造（纯函数）。
//
// 为什么单独一个文件：这是**账号隔离的唯一落点**。多账号能不能真的互不污染，
// 全看这里有没有把宿主环境的变量清干净——写在服务里就没法单测，只能靠人肉试。
//
// 顺序很重要：
//   1. 先强制注入必需的变量（垫片、文件存储、unbuffered）；
//   2. 再把所有可能的宿主干扰**整段剥离**（含前缀匹配 `AGY_ACP_*`）；
//   3. 最后按当前 Profile 的认证方式精确注入所需变量。
// 反过来（先注入后剥离）会把刚注入的 Key 一起刮掉，表现是「登录成功但一用就 401」。
import { join } from 'node:path'

export type AntigravityAuthMethod =
  | 'oauth-personal'
  | 'oauth-business'
  | 'gemini-api-key'
  | 'agent-platform'

/** 必须被剥掉的宿主变量：只要留着任意一个，运行时就会去用「宿主的」凭据。 */
export const HOST_ENV_KEYS_STRIPPED: readonly string[] = [
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_GENAI_USE_GCA',
  'CLOUDSDK_CONFIG',
  'CLOUDSDK_CORE_PROJECT',
  'CLOUDSDK_COMPUTE_REGION'
]

/** 前缀剥离：`AGY_ACP_*` 全部，再由我们按需重新注入。 */
export const HOST_ENV_PREFIXES_STRIPPED: readonly string[] = ['AGY_ACP_', 'AGY_']

export interface AntigravityProfileEnvInput {
  authMethod: AntigravityAuthMethod
  gcpProject: string | null
  gcpLocation: string | null
  /** 解密后的明文 Key；只有 gemini-api-key 模式会用到。 */
  apiKey: string | null
}

/** 每个 Profile 独占的目录集合。 */
export interface AntigravityProfileDirs {
  root: string
  home: string
  config: string
  data: string
  cache: string
}

export function buildProfileDirs(userDataDir: string, profileId: string): AntigravityProfileDirs {
  const root = join(userDataDir, 'antigravity', 'profiles', profileId)
  return {
    root,
    home: join(root, 'home'),
    config: join(root, 'xdg-config'),
    data: join(root, 'xdg-data'),
    cache: join(root, 'xdg-cache')
  }
}

/**
 * 构造子进程环境。
 *
 * @param baseEnv 宿主环境（`process.env`）；只读，不修改。
 * @param profile 当前 Profile 的认证配置。
 * @param profileDirs 该 Profile 独占目录（`buildProfileDirs`）。
 * @param apiKey 明文 Key；非 gemini-api-key 模式会被忽略。
 * @param browserShimPath 垫片可执行文件（见 browserShim）。
 */
export function buildIsolatedAntigravityEnv(
  baseEnv: Record<string, string | undefined>,
  profile: AntigravityProfileEnvInput,
  profileDirs: AntigravityProfileDirs,
  apiKey: string | null,
  browserShimPath: string
): Record<string, string> {
  const out: Record<string, string> = {}

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue
    }
    if (HOST_ENV_KEYS_STRIPPED.includes(key)) {
      continue
    }
    if (HOST_ENV_PREFIXES_STRIPPED.some((prefix) => key.startsWith(prefix))) {
      continue
    }
    // HOME / USERPROFILE / XDG_* 下面统一覆盖，这里先跳过，免得两处都写。
    if (
      key === 'HOME' ||
      key === 'USERPROFILE' ||
      key === 'XDG_CONFIG_HOME' ||
      key === 'XDG_DATA_HOME' ||
      key === 'XDG_CACHE_HOME' ||
      key === 'BROWSER'
    ) {
      continue
    }
    out[key] = value
  }

  // 1) 强制项：文件存储 + 无缓冲输出（子进程日志要能实时读到）。
  out['AGY_ACP_FORCE_FILE_STORAGE'] = '1'
  out['PYTHONUNBUFFERED'] = '1'

  // 2) 目录隔离：HOME 一改，运行时自己写的 SSO / token 缓存就落进 Profile 目录。
  out['HOME'] = profileDirs.home
  out['USERPROFILE'] = profileDirs.home
  out['XDG_CONFIG_HOME'] = profileDirs.config
  out['XDG_DATA_HOME'] = profileDirs.data
  out['XDG_CACHE_HOME'] = profileDirs.cache

  // 3) 垫片：登录页 URL 必须回到我们手里。
  out['BROWSER'] = browserShimPath

  // 4) 按认证方式精确注入。
  switch (profile.authMethod) {
    case 'oauth-business': {
      if (profile.gcpProject) {
        out['GOOGLE_CLOUD_PROJECT'] = profile.gcpProject
      }
      if (profile.gcpLocation) {
        out['GOOGLE_CLOUD_LOCATION'] = profile.gcpLocation
      }
      break
    }
    case 'gemini-api-key': {
      if (apiKey && apiKey.trim() !== '') {
        out['GEMINI_API_KEY'] = apiKey
      }
      break
    }
    case 'oauth-personal':
    case 'agent-platform':
      // 两种都是走官方登录流程，不注入任何模型凭据。
      break
  }

  return out
}

/** 环境变量里是否出现了不该出现的宿主凭据（只用于自检 / 单测断言）。 */
export function findLeakedHostKeys(env: Record<string, string>): string[] {
  return Object.keys(env).filter(
    (key) =>
      key === 'GOOGLE_API_KEY' ||
      key === 'GEMINI_API_KEY' ||
      key === 'GOOGLE_APPLICATION_CREDENTIALS' ||
      (key.startsWith('AGY_ACP_') && key !== 'AGY_ACP_FORCE_FILE_STORAGE')
  )
}

/**
 * 脱敏 Key 提示：`AIzaSyD****9f2c`。
 * 只用于界面显示「已保存哪一把」，永不回传完整 Key。
 */
export function maskApiKey(apiKey: string | null): string | null {
  if (!apiKey) {
    return null
  }
  const trimmed = apiKey.trim()
  if (trimmed === '') {
    return null
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****`
  }
  return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`
}
