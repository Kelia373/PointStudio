// services/workspaceMountService —— 本地目录的「登记簿」。
//
// 只记录 rootPath 引用，不复制任何文件；卸载只删登记记录，绝不碰磁盘。
// 目录是否存在的判断注入进来（statKind），这样单测不用真的建目录。
import {
  DEFAULT_IGNORE_GLOBS,
  normalizeMountPath,
  validateWorkspaceName,
  type WorkspaceMount
} from '../ai/domain/workspaceMount.ts'
import type { JsonFileStore } from '../data/fileStore.ts'

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export interface WorkspaceMountDeps {
  newId(): string
  now(): string
  /** 目录探测：'dir' | 'file' | 'missing'。 */
  statKind(absolutePath: string): Promise<'dir' | 'file' | 'missing'>
  /** 卸载时把关联会话的 workspaceId 安全置回 null（不删磁盘）。 */
  clearConversations(workspaceId: string): Promise<void>
}

/** 路径比较用：Windows 大小写不敏感，统一小写再比。 */
function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

export class WorkspaceMountService {
  private readonly store: JsonFileStore<WorkspaceMount>
  private readonly deps: WorkspaceMountDeps

  constructor(store: JsonFileStore<WorkspaceMount>, deps: WorkspaceMountDeps) {
    this.store = store
    this.deps = deps
  }

  async list(): Promise<WorkspaceMount[]> {
    const items = await this.store.readAll()
    return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async get(id: string): Promise<WorkspaceMount | null> {
    const items = await this.store.readAll()
    return items.find((item) => item.id === id) ?? null
  }

  /**
   * 挂载一个本地目录。零拷贝：只写一条登记记录。
   * 同名路径重复挂载直接拒（E_WORKSPACE_EXISTS），避免同一目录出现两个 id。
   */
  async mount(input: { rootPath: unknown; name?: unknown }): Promise<ServiceResult<WorkspaceMount>> {
    const pathCheck = normalizeMountPath(input.rootPath)
    if (!pathCheck.ok) {
      return { ok: false, errors: [pathCheck.code] }
    }
    const rootPath = pathCheck.value

    const kind = await this.deps.statKind(rootPath)
    if (kind === 'missing') {
      return { ok: false, errors: ['E_PATH_NOT_FOUND'] }
    }
    if (kind !== 'dir') {
      return { ok: false, errors: ['E_NOT_A_DIRECTORY'] }
    }

    const items = await this.store.readAll()
    if (items.some((item) => samePath(item.rootPath, rootPath))) {
      return { ok: false, errors: ['E_WORKSPACE_EXISTS'] }
    }

    const fallbackName = rootPath.replace(/[\\/]+$/, '').split(/[\\/]+/).pop() ?? rootPath
    const nameCheck = validateWorkspaceName(
      input.name === undefined || input.name === '' ? fallbackName : input.name
    )
    if (!nameCheck.ok) {
      return { ok: false, errors: [nameCheck.code] }
    }

    const now = this.deps.now()
    const mount: WorkspaceMount = {
      id: this.deps.newId(),
      name: nameCheck.value,
      rootPath,
      ignoreGlobs: [...DEFAULT_IGNORE_GLOBS],
      createdAt: now,
      updatedAt: now
    }
    await this.store.writeAll([...items, mount])
    return { ok: true, value: mount }
  }

  async rename(id: string, rawName: unknown): Promise<ServiceResult<WorkspaceMount>> {
    const nameCheck = validateWorkspaceName(rawName)
    if (!nameCheck.ok) {
      return { ok: false, errors: [nameCheck.code] }
    }
    const items = await this.store.readAll()
    const index = items.findIndex((item) => item.id === id)
    if (index < 0) {
      return { ok: false, errors: ['E_NOT_FOUND'] }
    }
    const updated: WorkspaceMount = {
      ...items[index],
      name: nameCheck.value,
      updatedAt: this.deps.now()
    }
    items[index] = updated
    await this.store.writeAll(items)
    return { ok: true, value: updated }
  }

  /**
   * 卸载：先解绑关联会话，再删登记记录。
   * 物理级保证：这里没有任何删除磁盘目录的调用，用户原文件夹永远不动。
   */
  async unmount(id: string): Promise<ServiceResult<true>> {
    const items = await this.store.readAll()
    if (!items.some((item) => item.id === id)) {
      return { ok: false, errors: ['E_NOT_FOUND'] }
    }
    await this.deps.clearConversations(id)
    await this.store.writeAll(items.filter((item) => item.id !== id))
    return { ok: true, value: true }
  }
}
