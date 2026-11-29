// services/localFileReadService —— 受控的本地文本直读与目录树浏览。
//
// 安全边界分两层：域层拒绝非绝对路径 / `..` / 敏感文件；这一层再用
// realpath 确认没有软链逃逸出挂载根目录。fs 能力全部注入，便于单测。
import {
  DEFAULT_IGNORE_GLOBS,
  fileNameOf,
  isBlockedSensitivePath,
  normalizeMountPath
} from '../ai/domain/workspaceMount.ts'
import type { LocalFileReadDto, WorkspaceTreeEntryDto } from '../../shared/types/ipc.ts'

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** 注入的 fs 能力：只暴露读取所需的最小面。 */
export interface LocalFs {
  stat(absolutePath: string): Promise<{ kind: 'file' | 'dir' | 'missing'; sizeBytes: number }>
  readFile(absolutePath: string): Promise<Buffer>
  /** 只读前 limitBytes 字节（大文件不许整个进内存）。 */
  readHead(absolutePath: string, limitBytes: number): Promise<Buffer>
  readdir(
    absolutePath: string
  ): Promise<Array<{ name: string; kind: 'file' | 'dir'; sizeBytes?: number }>>
  realpath(absolutePath: string): Promise<string>
}

export const DEFAULT_MAX_READ_BYTES = 100_000

function joinPath(base: string, relative: string): string {
  if (relative === '') {
    return base
  }
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${separator}${relative.replace(/\//g, separator)}`
}

/** 相对目录：不允许绝对、不允许 `..` 片段。 */
function safeRelativeDir(relativeDir: unknown): string | null {
  if (relativeDir === undefined || relativeDir === null || relativeDir === '') {
    return ''
  }
  if (typeof relativeDir !== 'string') {
    return null
  }
  const normalized = relativeDir.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (normalized === '') {
    return ''
  }
  if (normalized.split('/').some((segment) => segment === '..')) {
    return null
  }
  return normalized
}

function isUnder(root: string, candidate: string): boolean {
  // 分隔符要在去尾部之前判定，否则盘符根 `C:\` 会被剥成 `C:`，
  // 拼出来的前缀变成 `c:/`，永远匹配不上 `c:\users`。
  const separator = root.includes('\\') ? '\\' : '/'
  const normalizedRoot = root.replace(/[\\/]+$/, '').toLowerCase()
  const normalizedCandidate = candidate.toLowerCase()
  if (normalizedCandidate === normalizedRoot) {
    return true
  }
  const prefix = normalizedRoot.endsWith(separator)
    ? normalizedRoot
    : `${normalizedRoot}${separator}`
  return normalizedCandidate.startsWith(prefix)
}

export class LocalFileReadService {
  private readonly fs: LocalFs
  private readonly defaultMaxBytes: number

  constructor(fs: LocalFs, defaultMaxBytes: number = DEFAULT_MAX_READ_BYTES) {
    this.fs = fs
    this.defaultMaxBytes = defaultMaxBytes
  }

  /** 列出挂载根下某一层的直属子项（目录在前、按名称排序、过滤 ignore 项）。 */
  async listTree(
    rootPath: string,
    relativeDir?: string,
    ignoreGlobs: readonly string[] = DEFAULT_IGNORE_GLOBS
  ): Promise<ServiceResult<WorkspaceTreeEntryDto[]>> {
    const rootCheck = normalizeMountPath(rootPath)
    if (!rootCheck.ok) {
      return { ok: false, errors: [rootCheck.code] }
    }
    const relDir = safeRelativeDir(relativeDir)
    if (relDir === null) {
      return { ok: false, errors: ['E_BAD_PATH'] }
    }
    const target = joinPath(rootCheck.value, relDir)

    const rootStat = await this.fs.stat(rootCheck.value)
    if (rootStat.kind !== 'dir') {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    const targetStat = await this.fs.stat(target)
    if (targetStat.kind !== 'dir') {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    try {
      const rootReal = await this.fs.realpath(rootCheck.value)
      const targetReal = await this.fs.realpath(target)
      if (!isUnder(rootReal, targetReal)) {
        return { ok: false, errors: ['E_PATH_BLOCKED'] }
      }
    } catch {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }

    const ignored = new Set(ignoreGlobs)
    const entries = await this.fs.readdir(target)
    const filtered = entries
      .filter((entry) => !ignored.has(entry.name))
      .map<WorkspaceTreeEntryDto>((entry) => ({
        name: entry.name,
        relativePath: relDir === '' ? entry.name : `${relDir}/${entry.name}`,
        kind: entry.kind,
        ...(entry.kind === 'file' && entry.sizeBytes !== undefined
          ? { sizeBytes: entry.sizeBytes }
          : {})
      }))
    filtered.sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === 'dir' ? -1 : 1
      }
      return a.name.localeCompare(b.name)
    })
    return { ok: true, value: filtered }
  }

  /**
   * 在某个挂载根内读文件：realpath 后必须仍在 root 内（挡软链/junction 逃逸）。
   * Agent 的 read_text_file 走这条，不能直接用 readTextFile（它允许任意绝对路径）。
   */
  async readTextFileInRoot(
    rootPath: string,
    relativePath: unknown
  ): Promise<ServiceResult<LocalFileReadDto>> {
    const rootCheck = normalizeMountPath(rootPath)
    if (!rootCheck.ok) {
      return { ok: false, errors: [rootCheck.code] }
    }
    const rel = safeRelativeDir(relativePath)
    if (rel === null || rel === '') {
      return { ok: false, errors: ['E_BAD_PATH'] }
    }
    const target = joinPath(rootCheck.value, rel)
    let rootReal: string
    let fileReal: string
    try {
      rootReal = await this.fs.realpath(rootCheck.value)
      fileReal = await this.fs.realpath(target)
    } catch {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    if (!isUnder(rootReal, fileReal)) {
      return { ok: false, errors: ['E_PATH_BLOCKED'] }
    }
    return this.readTextFile(fileReal, { maxBytes: this.defaultMaxBytes })
  }

  /**
   * 零拷贝读取一个本地文本文件。
   *
   * - 敏感路径（密钥 / .env / .git）直接拒；
   * - 前 4KB 含 NUL 判定为二进制；
   * - 超过上限按字节截断并标记 `truncated`，界面必须如实提示。
   */
  async readTextFile(
    absolutePath: unknown,
    options: { maxBytes?: number } = {}
  ): Promise<ServiceResult<LocalFileReadDto>> {
    const pathCheck = normalizeMountPath(absolutePath)
    if (!pathCheck.ok) {
      return { ok: false, errors: [pathCheck.code] }
    }
    const path = pathCheck.value
    if (isBlockedSensitivePath(path)) {
      return { ok: false, errors: ['E_PATH_BLOCKED'] }
    }

    const stat = await this.fs.stat(path)
    if (stat.kind === 'missing') {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    if (stat.kind !== 'file') {
      return { ok: false, errors: ['E_NOT_A_FILE'] }
    }

    // 软链 / junction 复检：真身若落在敏感目录（如 docs -> .ssh），照样拒。
    let real: string
    try {
      real = await this.fs.realpath(path)
    } catch {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    if (isBlockedSensitivePath(real)) {
      return { ok: false, errors: ['E_PATH_BLOCKED'] }
    }

    const maxBytes = Math.max(1, options.maxBytes ?? this.defaultMaxBytes)
    let bytes: Buffer
    try {
      // 只读前 maxBytes+1 字节：用多出的 1 字节判断是否真的截断，
      // 避免把几百 MB 的文本整个读进内存。
      bytes = await this.fs.readHead(real, maxBytes + 1)
    } catch {
      return { ok: false, errors: ['E_FILE_UNREADABLE'] }
    }
    if (bytes.subarray(0, Math.min(4096, bytes.length)).includes(0)) {
      return { ok: false, errors: ['E_BINARY_FILE'] }
    }

    const truncated = stat.sizeBytes > maxBytes || bytes.length > maxBytes
    let content = (truncated ? bytes.subarray(0, maxBytes) : bytes).toString('utf8')
    if (truncated && content.endsWith('\uFFFD')) {
      // 截断可能切在一个多字节字符中间：去掉半个替换字符，别把乱码喂给模型。
      content = content.slice(0, -1)
    }
    const name = fileNameOf(path)
    return {
      ok: true,
      value: {
        path,
        name,
        sizeBytes: stat.sizeBytes,
        truncated,
        content,
        lineCount: content === '' ? 0 : content.split('\n').length
      }
    }
  }
}
