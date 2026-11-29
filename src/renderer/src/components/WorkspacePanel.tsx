// 工作区面板（右屏抽屉）：两件事——
// 1. Phase 1：挂载本地真实目录（零拷贝），浏览目录树、预览文本、绑定到当前会话；
// 2. 旧的「导入到私有目录」文件列表（并行保留，不破坏既有导入流程）。
//
// 渲染层不碰 fs：目录树、文件内容全部经主进程 IPC 返回。
import { useCallback, useEffect, useState, type ReactElement } from 'react'

import ConfirmButton from './ConfirmButton'
import { describeError } from '../../../shared/i18n/errors.ts'
import type {
  LocalFileReadDto,
  WorkspaceFileDto,
  WorkspaceMountDto,
  WorkspaceTreeEntryDto
} from '../../../shared/types/ipc.ts'
import { formatBytes } from '../../../shared/utils/format.ts'

export default function WorkspacePanel({
  onClose,
  conversationId,
  boundWorkspaceId,
  onBound
}: {
  onClose: () => void
  /** 当前会话：用于「绑定到本会话」。 */
  conversationId?: string | null
  /** 当前会话已绑定的工作区 id。 */
  boundWorkspaceId?: string | null
  /** 绑定成功后通知上层刷新会话列表。 */
  onBound?: () => void
}) {
  const [files, setFiles] = useState<WorkspaceFileDto[]>([])
  const [mounts, setMounts] = useState<WorkspaceMountDto[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [trees, setTrees] = useState<Record<string, WorkspaceTreeEntryDto[]>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [preview, setPreview] = useState<LocalFileReadDto | null>(null)

  const reload = useCallback(async (): Promise<void> => {
    setFiles(await window.pointstudio.workspace.list())
    setMounts(await window.pointstudio.workspaceMounts.list())
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  async function pickAndImport(): Promise<void> {
    const result = await window.pointstudio.workspace.pickAndImport()
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMessage(`已导入 ${result.value.path}`)
    await reload()
  }

  async function remove(id: string): Promise<void> {
    const result = await window.pointstudio.workspace.remove(id)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMessage(null)
    await reload()
  }

  async function pickAndMount(): Promise<void> {
    const result = await window.pointstudio.workspaceMounts.pickAndMount()
    if (!result.ok) {
      if (result.code !== 'E_CANCELLED') {
        setMessage(describeError(result.code))
      }
      return
    }
    setMessage(`已挂载 ${result.value.rootPath}`)
    await reload()
  }

  async function unmount(id: string): Promise<void> {
    const result = await window.pointstudio.workspaceMounts.unmount(id)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMessage('已取消挂载；本地文件夹未删除')
    // 主进程已把关联会话的 workspaceId 置回 null，界面要立刻刷新绑定态。
    if (boundWorkspaceId === id) {
      onBound?.()
    }
    await reload()
  }

  async function bind(next: string | null): Promise<void> {
    if (conversationId === null || conversationId === undefined) {
      setMessage('先在左侧选中一个会话，再绑定工作区')
      return
    }
    const result = await window.pointstudio.conversations.setWorkspace(conversationId, next)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMessage(next === null ? '已解除本会话的工作区绑定' : '已绑定到本会话')
    onBound?.()
  }

  async function toggleDir(workspaceId: string, relativePath: string): Promise<void> {
    const key = `${workspaceId}:${relativePath}`
    const nextOpen = !(expanded[key] ?? false)
    setExpanded((current) => ({ ...current, [key]: nextOpen }))
    if (!nextOpen || trees[key] !== undefined) {
      return
    }
    const result = await window.pointstudio.workspaceMounts.listTree(workspaceId, relativePath)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setTrees((current) => ({ ...current, [key]: result.value }))
  }

  async function openFile(id: string, entry: WorkspaceTreeEntryDto): Promise<void> {
    const mount = mounts.find((item) => item.id === id)
    if (mount === undefined) {
      return
    }
    // 目录树里的 relativePath 需要拼回绝对路径：主进程只接受绝对路径。
    const absolute = `${mount.rootPath.replace(/[\\/]+$/, '')}${
      mount.rootPath.includes('\\') ? '\\' : '/'
    }${entry.relativePath.replace(/\//g, mount.rootPath.includes('\\') ? '\\' : '/')}`
    const result = await window.pointstudio.localFiles.read(absolute)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setPreview(result.value)
  }

  async function refreshTree(id: string, relativePath: string): Promise<void> {
    const result = await window.pointstudio.workspaceMounts.listTree(id, relativePath)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setTrees((current) => ({ ...current, [`${id}:${relativePath}`]: result.value }))
  }

  useEffect(() => {
    for (const mount of mounts) {
      const key = `${mount.id}:`
      if (trees[key] === undefined) {
        void refreshTree(mount.id, '')
      }
    }
    // 依赖只用 mounts 的 id 串，避免每次渲染都触发。
  }, [mounts.map((mount) => mount.id).join(',')])

  function renderTree(mount: WorkspaceMountDto, relativePath: string, depth: number): ReactElement[] {
    const key = `${mount.id}:${relativePath}`
    const entries = trees[key] ?? []
    const rows: ReactElement[] = []
    for (const entry of entries) {
      if (entry.kind === 'dir') {
        const dirKey = `${mount.id}:${entry.relativePath}`
        const open = expanded[dirKey] ?? false
        rows.push(
          <li key={dirKey} className="workspace__tree-item">
            <button
              type="button"
              className="workspace__tree-row"
              style={{ paddingLeft: `${depth * 14 + 4}px` }}
              onClick={() => void toggleDir(mount.id, entry.relativePath)}
            >
              <span className="workspace__tree-icon">{open ? '▾' : '▸'}</span>
              {entry.name}
            </button>
            {open ? renderTree(mount, entry.relativePath, depth + 1) : null}
          </li>
        )
      } else {
        rows.push(
          <li key={`${mount.id}:${entry.relativePath}`} className="workspace__tree-item">
            <button
              type="button"
              className="workspace__tree-row"
              style={{ paddingLeft: `${depth * 14 + 18}px` }}
              title={entry.relativePath}
              onClick={() => void openFile(mount.id, entry)}
            >
              <span className="workspace__tree-icon">·</span>
              {entry.name}
              {entry.sizeBytes !== undefined ? (
                <span className="workspace__size">{formatBytes(entry.sizeBytes)}</span>
              ) : null}
            </button>
          </li>
        )
      }
    }
    return rows
  }

  return (
    <div className="workspace">
      <div className="workspace__head">
        <span className="workspace__title">工作区 · {mounts.length} 个目录</span>
        <button className="workspace__import" type="button" onClick={() => void pickAndMount()}>
          挂载目录
        </button>
        <button className="workspace__close" type="button" onClick={onClose}>
          关闭
        </button>
      </div>

      {message ? <div className="workspace__message">{message}</div> : null}

      <ul className="workspace__list">
        {mounts.map((mount) => {
          const bound = boundWorkspaceId === mount.id
          return (
            <li key={mount.id} className="workspace__mount">
              <div className="workspace__mount-head">
                <span className="workspace__name" title={mount.rootPath}>
                  {mount.name}
                </span>
                <span className="workspace__size">{bound ? '已绑定本会话' : ''}</span>
                <button
                  className="workspace__bind"
                  type="button"
                  onClick={() => void bind(bound ? null : mount.id)}
                >
                  {bound ? '解除绑定' : '绑定本会话'}
                </button>
                <ConfirmButton
                  className="workspace__remove"
                  label="取消挂载"
                  ariaLabel="取消挂载"
                  title="仅取消挂载，不会删除本地文件夹"
                  confirmLabel="只取消挂载?"
                  onConfirm={() => void unmount(mount.id)}
                />
              </div>
              <div className="workspace__path">{mount.rootPath}</div>
              <ul className="workspace__tree">{renderTree(mount, '', 0)}</ul>
            </li>
          )
        })}
        {mounts.length === 0 ? (
          <li className="workspace__empty">
            还没有挂载目录。挂载后，目录内容仍留在本地，不会被复制进软件。
          </li>
        ) : null}
      </ul>

      <div className="workspace__head workspace__head--soft">
        <span className="workspace__title">已导入文件 · {files.length}</span>
        <button className="workspace__import" type="button" onClick={() => void pickAndImport()}>
          导入文件
        </button>
      </div>

      <ul className="workspace__list">
        {files.map((file) => (
          <li key={file.id} className="workspace__item">
            <span className="workspace__name" title={file.path}>
              {file.path}
            </span>
            <span className="workspace__size">{formatBytes(file.sizeBytes)}</span>
            <ConfirmButton
              className="workspace__remove"
              label="移除"
              ariaLabel="移除文件"
              title="移除文件"
              confirmLabel="确认移除?"
              onConfirm={() => void remove(file.id)}
            />
          </li>
        ))}
        {files.length === 0 ? (
          <li className="workspace__empty">
            还没有导入文件。导入后检索会引用这些文件的内容。
          </li>
        ) : null}
      </ul>

      {preview !== null ? (
        <div className="workspace__preview" role="dialog" aria-label="文件预览">
          <div className="workspace__head">
            <span className="workspace__title" title={preview.path}>
              {preview.name}
              {preview.truncated ? '（已截断）' : ''}
            </span>
            <button className="workspace__close" type="button" onClick={() => setPreview(null)}>
              关闭
            </button>
          </div>
          <pre className="workspace__preview-body">{preview.content}</pre>
        </div>
      ) : null}
    </div>
  )
}
