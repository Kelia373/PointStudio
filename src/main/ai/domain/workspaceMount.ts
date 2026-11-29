// ai/domain/workspaceMount —— 本地目录挂载的纯规则层（不碰 fs、不碰 electron）。
//
// 这一层的职责只有三件：路径怎么算合法、哪些文件永不读、名字怎么校验。
// 真正的目录扫描与文件读取在 services/localFileReadService.ts（注入式 fs，便于单测）。
//
// 安全模型（与施工单一致）：
// - 用户显式选择的路径允许读，但敏感路径（密钥 / .env / .git 等）一律拒；
// - 路径必须绝对、不含 `..` 片段、不含 NUL；软链逃逸由服务层 realpath 再兜一次。
import type { WorkspaceMountDto } from '../../../shared/types/ipc.ts'

export type { WorkspaceMountDto }

/** 域内别名：服务层与测试都用这个短名字。 */
export type WorkspaceMount = WorkspaceMountDto

/** 默认过滤：版本库、依赖、构建产物与系统噪声，不让目录树被垃圾淹没。 */
export const DEFAULT_IGNORE_GLOBS = [
  '.git',
  'node_modules',
  'dist',
  'out',
  '.next',
  '.pnpm-store',
  '.DS_Store'
] as const

export const WORKSPACE_NAME_MAX = 40

export type PathCheck =
  | { ok: true; value: string }
  | { ok: false; code: 'E_BAD_PATH' }

export type NameCheck =
  | { ok: true; value: string }
  | { ok: false; code: 'E_NAME_REQUIRED' | 'E_NAME_TOO_LONG' }

/**
 * 规范化挂载路径：必须绝对（Windows 盘符 / UNC 或 POSIX `/`），
 * 不含 NUL 与 `..`；去掉尾部多余分隔符（根路径除外）。
 */
export function normalizeMountPath(raw: unknown): PathCheck {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'E_BAD_PATH' }
  }
  const value = raw.trim()
  if (value === '' || value.includes('\u0000')) {
    return { ok: false, code: 'E_BAD_PATH' }
  }
  // Windows 备用数据流（`.env::$DATA`）与设备命名空间（`\\.\PhysicalDrive0`）
  // 都能绕过后面按段匹配的黑名单，这里直接拒。
  if (value.includes('::$') || /^\\\\\.\\/.test(value)) {
    return { ok: false, code: 'E_BAD_PATH' }
  }
  const isWindows = /^[A-Za-z]:[\\/]/.test(value)
  const isUnc = /^\\\\[^\\/]+[\\/]/.test(value)
  const isPosix = value.startsWith('/')
  if (!isWindows && !isUnc && !isPosix) {
    return { ok: false, code: 'E_BAD_PATH' }
  }
  if (value.split(/[\\/]+/).some((segment) => segment === '..')) {
    return { ok: false, code: 'E_BAD_PATH' }
  }

  const trimmed = value.replace(/[\\/]+$/, '')
  if (trimmed === '') {
    // POSIX 根：保留单个分隔符。
    return { ok: true, value: '/' }
  }
  if (/^[A-Za-z]:$/.test(trimmed)) {
    // 盘符根：补回一个反斜杠。
    return { ok: true, value: `${trimmed}\\` }
  }
  // Windows 路径统一成反斜杠，保证 D:/foo 与 D:\foo 去重一致。
  if (isWindows || isUnc) {
    return { ok: true, value: trimmed.replace(/\//g, '\\') }
  }
  return { ok: true, value: trimmed }
}

/** 目录名：折叠空白、非空、码点长度不超过 40。 */
export function validateWorkspaceName(raw: unknown): NameCheck {
  const folded = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
  if (folded === '') {
    return { ok: false, code: 'E_NAME_REQUIRED' }
  }
  if ([...folded].length > WORKSPACE_NAME_MAX) {
    return { ok: false, code: 'E_NAME_TOO_LONG' }
  }
  return { ok: true, value: folded }
}

/**
 * 敏感路径黑名单：命中即拒读。
 *
 * 规则按「路径段」而不是子串匹配，避免 `my-ssh-notes.md` 这类正常文件被误杀。
 * `.env.example` / `.env.sample` 这类模板文件放行——它们本来就需要被读到。
 */
export function isBlockedSensitivePath(absPath: string): boolean {
  // Win32 备用数据流：`.env::$DATA` 会把 basename 变成 `.env::$data`。
  if (absPath.includes('::$')) {
    return true
  }
  const segments = absPath
    .toLowerCase()
    .split(/[\\/]+/)
    .filter((segment) => segment !== '')
    // Win32 会忽略每段的尾点与尾空格（`.env.` == `.env`），匹配前先归一。
    .map((segment) => segment.replace(/[. ]+$/, ''))
  if (segments.some((segment) => ['.ssh', '.gnupg', '.aws', '.git', '.docker', '.ssh2'].includes(segment))) {
    return true
  }
  const base = segments[segments.length - 1] ?? ''
  if (
    [
      'id_rsa',
      'id_rsa.pub',
      'id_ed25519',
      'id_ed25519.pub',
      'id_ed25519_sk',
      'credentials',
      'credentials.json',
      '.npmrc',
      '.netrc'
    ].includes(base)
  ) {
    return true
  }
  if (base.endsWith('.pem')) {
    return true
  }
  // `.env` 及所有 `.env.*` 默认全拦，只放行模板文件。
  if (base === '.env' || base.startsWith('.env.')) {
    return !['.env.example', '.env.sample', '.env.template'].includes(base)
  }
  return false
}

/** 取文件名（不依赖 node:path，纯字符串）。 */
export function fileNameOf(absPath: string): string {
  const parts = absPath.split(/[\\/]+/).filter((part) => part !== '')
  return parts[parts.length - 1] ?? absPath
}

/** 取父目录（POSIX 风格返回，Windows 盘符根原样返回）。 */
export function parentPathOf(absPath: string): string {
  const normalized = absPath.replace(/[\\/]+$/, '')
  const cut = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  if (cut < 0) {
    return normalized
  }
  const parent = normalized.slice(0, cut)
  if (parent === '' ) {
    return '/'
  }
  if (/^[A-Za-z]:$/.test(parent)) {
    return `${parent}\\`
  }
  return parent
}
