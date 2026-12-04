// services/antigravitySecrets —— 反重力凭据的落盘。
//
// 红线是「零明文密钥出主进程」，不是「必须加密」——但这两种保证强度差很多，
// 所以顺序是：优先 `safeStorage` 加密 → 没有可用后端时才按 0o600 降级。
// 降级不是无声的：配置文件里记 `encrypted: false`，界面能据此提示。
//
// 每个 Profile 一份文件：删账号就是删文件，不存在「删一半」的中间态。
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 加密后端。主进程注入 Electron safeStorage，测试可用假实现。 */
export interface SecretCipher {
  /** 后端不可用（Linux 无 keyring 等）时返回 false。 */
  isAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface SecretEntry {
  /** 版本号：将来换加密方式时用它判断能否解。 */
  version: 1
  encrypted: boolean
  /** safeStorage 密文的 base64，或降级模式下的明文。 */
  payload: string
  updatedAt: string
}

export interface AntigravitySecretBundle {
  /** OAuth 访问令牌（明文只在主进程内存与这份文件里）。 */
  accessToken?: string
  refreshToken?: string
  /** Gemini API Key 模式。 */
  apiKey?: string
  /** 登录时运行时自报的邮箱等，供界面显示。 */
  email?: string
}

export interface SecretStoreDeps {
  now: () => string
  cipher: SecretCipher
}

export function secretsDir(userDataDir: string): string {
  return join(userDataDir, 'antigravity', 'secrets')
}

/** profileId 会拼进文件名：只允许安全字符，否则拒绝（防目录穿越）。 */
export function isSafeProfileId(profileId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profileId)
}

export class AntigravitySecretStore {
  private readonly dir: string
  private readonly deps: SecretStoreDeps

  constructor(userDataDir: string, deps: SecretStoreDeps) {
    this.dir = secretsDir(userDataDir)
    this.deps = deps
  }

  private pathFor(profileId: string): string | null {
    if (!isSafeProfileId(profileId)) {
      return null
    }
    return join(this.dir, `${profileId}.json`)
  }

  /** 读一份凭据。不存在 / 解不开 / 文件损坏都返回 null——调用方按「没有凭据」处理。 */
  async read(profileId: string): Promise<AntigravitySecretBundle | null> {
    const filePath = this.pathFor(profileId)
    if (!filePath) {
      return null
    }
    let text: string
    try {
      text = await readFile(filePath, 'utf8')
    } catch {
      return null
    }

    let entry: SecretEntry
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null) {
        return null
      }
      const record = parsed as Record<string, unknown>
      if (record['version'] !== 1 || typeof record['payload'] !== 'string') {
        return null
      }
      entry = {
        version: 1,
        encrypted: record['encrypted'] === true,
        payload: record['payload'],
        updatedAt: typeof record['updatedAt'] === 'string' ? record['updatedAt'] : ''
      }
    } catch {
      return null
    }

    let plain: string
    if (entry.encrypted) {
      if (!this.deps.cipher.isAvailable()) {
        // 密文存在但后端没了（换机器 / keyring 丢了）：只能当作没有凭据。
        return null
      }
      try {
        plain = this.deps.cipher.decryptString(Buffer.from(entry.payload, 'base64'))
      } catch {
        return null
      }
    } else {
      plain = entry.payload
    }

    try {
      const parsed: unknown = JSON.parse(plain)
      if (typeof parsed !== 'object' || parsed === null) {
        return null
      }
      const record = parsed as Record<string, unknown>
      return {
        ...(typeof record['accessToken'] === 'string' ? { accessToken: record['accessToken'] } : {}),
        ...(typeof record['refreshToken'] === 'string' ? { refreshToken: record['refreshToken'] } : {}),
        ...(typeof record['apiKey'] === 'string' ? { apiKey: record['apiKey'] } : {}),
        ...(typeof record['email'] === 'string' ? { email: record['email'] } : {})
      }
    } catch {
      return null
    }
  }

  /** 写一份凭据。空对象等价于清除（不留空壳文件）。 */
  async write(profileId: string, bundle: AntigravitySecretBundle): Promise<{ encrypted: boolean }> {
    const filePath = this.pathFor(profileId)
    if (!filePath) {
      throw new Error('E_AGY_BAD_PROFILE_ID')
    }
    const hasAnyValue = Object.values(bundle).some(
      (value) => typeof value === 'string' && value.trim() !== ''
    )
    if (!hasAnyValue) {
      await this.remove(profileId)
      return { encrypted: this.deps.cipher.isAvailable() }
    }

    const plain = JSON.stringify(bundle)
    const available = this.deps.cipher.isAvailable()
    const entry: SecretEntry = available
      ? {
          version: 1,
          encrypted: true,
          payload: this.deps.cipher.encryptString(plain).toString('base64'),
          updatedAt: this.deps.now()
        }
      : { version: 1, encrypted: false, payload: plain, updatedAt: this.deps.now() }

    await mkdir(this.dir, { recursive: true })
    await writeFile(filePath, `${JSON.stringify(entry, null, 2)}\n`, 'utf8')
    // 降级模式下文件是明文：权限必须收紧到只有本人可读写。
    if (!available && process.platform !== 'win32') {
      await chmod(filePath, 0o600)
    }
    return { encrypted: available }
  }

  async remove(profileId: string): Promise<void> {
    const filePath = this.pathFor(profileId)
    if (!filePath) {
      return
    }
    await rm(filePath, { force: true })
  }
}
