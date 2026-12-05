// ToolCallList —— 工具调用展开过程（紧凑单行 + 可展开明细）。
//
// 数据全部来自主进程真实发射的 ToolCallTraceDto（tool-start / tool-done），
// 本组件不做任何推断：没有轨迹就是没有，绝不用「假设它调用了什么」占位。
//
// 单行折叠形态：`▸ [图标] 工具名 · target摘要 · 耗时 · 状态`
// 展开后：左侧 2px 导引竖线包裹的入参 / 输出 / 报错（等宽字体）。
import { useState } from 'react'

import type { ToolCallTraceDto } from '../../../shared/types/ipc.ts'
import Icon, { type IconName } from './Icon'

/**
 * 工具名 → 语义图标。
 *
 * 刻意只映射到 `Icon` 已有的图标（不新增图标资源、不引新依赖）：
 * 认不出来的工具一律用 `settings`（齿轮）代表「一个动作」，
 * 不猜成文件/网络——猜错比不显示更误导。
 */
const TOOL_ICON: Record<string, IconName> = {
  read_text_file: 'folder',
  list_dir: 'folder',
  search: 'search',
  web_fetch: 'compass',
  calc: 'gauge',
  now: 'gauge'
}

const STATUS_LABEL: Record<ToolCallTraceDto['status'], string> = {
  running: '运行中',
  success: '成功',
  failed: '失败'
}

export default function ToolCallList({ calls }: { calls: ToolCallTraceDto[] }) {
  if (calls.length === 0) {
    return null
  }
  return (
    <ul className="toolcalls">
      {calls.map((call) => (
        <ToolCallRow key={call.id} call={call} />
      ))}
    </ul>
  )
}

function ToolCallRow({ call }: { call: ToolCallTraceDto }) {
  const [open, setOpen] = useState(false)
  const details = [
    call.input === undefined ? null : { label: '入参', body: call.input },
    call.output === undefined ? null : { label: '输出', body: call.output },
    call.error === undefined ? null : { label: '错误', body: call.error }
  ].filter((item): item is { label: string; body: string } => item !== null)

  return (
    <li className={`toolcall toolcall--${call.status}${open ? ' is-open' : ''}`}>
      <button
        className="toolcall__head"
        type="button"
        aria-expanded={open}
        disabled={details.length === 0}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon
          name="arrow-down"
          className={`toolcall__caret${open ? ' is-open' : ''}`}
          size={11}
        />
        <span className="toolcall__icon" aria-hidden="true">
          <Icon name={TOOL_ICON[call.name] ?? 'settings'} size={12} />
        </span>
        <span className="toolcall__name">{call.name}</span>
        {call.target !== undefined ? (
          <span className="toolcall__target" title={call.target}>
            {call.target}
          </span>
        ) : null}
        {typeof call.durationMs === 'number' ? (
          <span className="toolcall__duration">{formatDuration(call.durationMs)}</span>
        ) : null}
        <span className="toolcall__status">
          {/* 运行中给脉冲点，结束给实心语义点。 */}
          <span className={`toolcall__dot toolcall__dot--${call.status}`} aria-hidden="true" />
          {STATUS_LABEL[call.status]}
        </span>
      </button>
      {open && details.length > 0 ? (
        <div className="toolcall__body">
          <div className="toolcall__guide">
            {details.map((item) => (
              <div key={item.label} className="toolcall__block">
                <span className="toolcall__label">{item.label}</span>
                <pre className="toolcall__pre">{item.body}</pre>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </li>
  )
}

/** 毫秒 → `0.4s` / `12s` / `1m05s`；只做展示，不参与任何计算。 */
function formatDuration(ms: number): string {
  if (ms < 1_000) {
    return `${(ms / 1_000).toFixed(1)}s`
  }
  if (ms < 60_000) {
    return `${Math.round(ms / 1_000)}s`
  }
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1_000)
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}
