// Phase 1.5：轻量「新建会话」选框。
//
// Agent 必选（缺省预选当前会话的 Agent，回退通用助手），Project 可选。
// 只在侧栏里用，不引入任何存储/主进程依赖；确认后交给上层创建。
import { useState } from 'react'

import type { AssistantDto, WorkspaceMountDto } from '../../../shared/types/ipc.ts'
import Icon from './Icon'

export interface SessionCreateDefaults {
  assistantId?: string
  workspaceId?: string | null
}

export default function SessionCreatePopover({
  assistants,
  mounts,
  defaults,
  onClose,
  onConfirm,
  onAddProject
}: {
  assistants: AssistantDto[]
  mounts: WorkspaceMountDto[]
  defaults: SessionCreateDefaults
  onClose: () => void
  onConfirm: (choice: { assistantId: string; workspaceId: string | null }) => void
  /** 现场挂载：成功后自动选中新项目，省得用户再下拉一遍。 */
  onAddProject?: () => Promise<WorkspaceMountDto | null>
}) {
  const enabled = assistants.filter((assistant) => assistant.enabled !== false)
  const [assistantId, setAssistantId] = useState(
    defaults.assistantId ?? enabled[0]?.id ?? ''
  )
  const [workspaceId, setWorkspaceId] = useState<string | null>(
    defaults.workspaceId ?? null
  )

  return (
    <div className="session-create" role="dialog" aria-label="新建会话">
      <span className="session-create__mask" role="presentation" onClick={onClose} />
      <div className="session-create__box">
        <div className="session-create__head">
          <strong>新建会话</strong>
          <button className="session-create__close" type="button" onClick={onClose}>
            关闭
          </button>
        </div>

        <label className="session-create__row">
          <span>Agent（必选）</span>
          <select value={assistantId} onChange={(event) => setAssistantId(event.target.value)}>
            {enabled.map((assistant) => (
              <option key={assistant.id} value={assistant.id}>
                {assistant.name}
              </option>
            ))}
          </select>
        </label>

        <label className="session-create__row">
          <span>Project（可选）</span>
          <select
            value={workspaceId ?? ''}
            onChange={(event) => setWorkspaceId(event.target.value === '' ? null : event.target.value)}
          >
            <option value="">不绑定工作区（轻聊）</option>
            {mounts.map((mount) => (
              <option key={mount.id} value={mount.id}>
                {mount.name}
              </option>
            ))}
          </select>
        </label>

        {onAddProject ? (
          <button
            className="session-create__add"
            type="button"
            onClick={() => {
              void (async () => {
                const added = await onAddProject()
                if (added) {
                  setWorkspaceId(added.id)
                }
              })()
            }}
          >
            <Icon name="folder" size={12} /> 挂载本地文件夹
          </button>
        ) : null}

        <div className="session-create__acts">
          <button className="session-create__cancel" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="session-create__ok"
            type="button"
            disabled={assistantId === ''}
            onClick={() => onConfirm({ assistantId, workspaceId })}
          >
            创建
          </button>
        </div>
      </div>
    </div>
  )
}
