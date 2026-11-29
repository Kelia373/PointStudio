// ipc/workspaceMount —— 本地目录挂载与受控文本直读的跨进程边界。
//
// 这一层只做三件事：校验参数 → 委托服务 → 统一错误码。不碰业务判断。
// 目录选择框必须走主进程（渲染层没有权限，也不该知道路径细节）。
import { BrowserWindow, dialog, ipcMain } from 'electron'

import {
  LOCAL_FILE_CHANNELS,
  WORKSPACE_MOUNT_CHANNELS,
  type IpcResult,
  type LocalFileReadDto,
  type WorkspaceMountDto,
  type WorkspaceTreeEntryDto
} from '../../shared/types/ipc.ts'
import type { LocalFileReadService } from '../services/localFileReadService.ts'
import type { WorkspaceMountService } from '../services/workspaceMountService.ts'
import { isUuid } from './validators.ts'

export interface WorkspaceMountIpcOptions {
  mounts: WorkspaceMountService
  files: LocalFileReadService
}

function isMountRequest(value: unknown): value is { rootPath: string; name?: string } {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record['rootPath'] === 'string' &&
    (record['name'] === undefined || typeof record['name'] === 'string')
  )
}

function isRelativeDir(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= 400)
}

export function registerWorkspaceMountIpc(options: WorkspaceMountIpcOptions): void {
  ipcMain.handle(WORKSPACE_MOUNT_CHANNELS.list, async (): Promise<WorkspaceMountDto[]> => {
    return options.mounts.list()
  })

  ipcMain.handle(
    WORKSPACE_MOUNT_CHANNELS.mount,
    async (_event, request: unknown): Promise<IpcResult<WorkspaceMountDto>> => {
      if (!isMountRequest(request)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await options.mounts.mount(request)
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    WORKSPACE_MOUNT_CHANNELS.pickAndMount,
    async (event): Promise<IpcResult<WorkspaceMountDto>> => {
      const window = BrowserWindow.fromWebContents(event.sender)
      const picked = window
        ? await dialog.showOpenDialog(window, {
            title: '选择一个本地文件夹作为工作区',
            properties: ['openDirectory' as const]
          })
        : await dialog.showOpenDialog({
            title: '选择一个本地文件夹作为工作区',
            properties: ['openDirectory' as const]
          })
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, code: 'E_CANCELLED' }
      }
      const result = await options.mounts.mount({ rootPath: picked.filePaths[0] })
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    WORKSPACE_MOUNT_CHANNELS.rename,
    async (_event, id: unknown, name: unknown): Promise<IpcResult<WorkspaceMountDto>> => {
      if (typeof id !== 'string' || !isUuid(id) || typeof name !== 'string') {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await options.mounts.rename(id, name)
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    WORKSPACE_MOUNT_CHANNELS.unmount,
    async (_event, id: unknown): Promise<IpcResult<true>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await options.mounts.unmount(id)
      return result.ok
        ? { ok: true, value: true }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    WORKSPACE_MOUNT_CHANNELS.listTree,
    async (_event, id: unknown, relativeDir: unknown): Promise<IpcResult<WorkspaceTreeEntryDto[]>> => {
      if (typeof id !== 'string' || !isUuid(id) || !isRelativeDir(relativeDir)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const mount = await options.mounts.get(id)
      if (mount === null) {
        return { ok: false, code: 'E_NOT_FOUND' }
      }
      const result = await options.files.listTree(mount.rootPath, relativeDir, mount.ignoreGlobs)
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    LOCAL_FILE_CHANNELS.pick,
    async (event): Promise<IpcResult<LocalFileReadDto>> => {
      const window = BrowserWindow.fromWebContents(event.sender)
      const picked = window
        ? await dialog.showOpenDialog(window, {
            title: '选择要附加的本地文本文件',
            properties: ['openFile' as const]
          })
        : await dialog.showOpenDialog({
            title: '选择要附加的本地文本文件',
            properties: ['openFile' as const]
          })
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, code: 'E_CANCELLED' }
      }
      const result = await options.files.readTextFile(picked.filePaths[0])
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    LOCAL_FILE_CHANNELS.read,
    async (_event, absolutePath: unknown): Promise<IpcResult<LocalFileReadDto>> => {
      if (typeof absolutePath !== 'string' || absolutePath.length > 4096) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await options.files.readTextFile(absolutePath)
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )
}
