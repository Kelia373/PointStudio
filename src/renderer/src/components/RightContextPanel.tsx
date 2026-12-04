// 右栏上下文面板（Design §6 Pane 3）。
//
// 两个分段 Tab：Points Board（默认）| 文件与变更。
// - Points Board：主干-支脉大纲树 + 状态徽标 + 全屏展开入口。
// - 文件与变更：原有工作区文件树 / 计划面板 / 分屏预览，零功能丢失。
//
// 面板只渲染 pointsBoardView 的输出与调用方注入的 children，
// 不做任何派生判断——树怎么长在纯函数里，可单测。
import type { FlatRow, PointTreeNodeDto, PointsBoardView, StatusCounts } from '../lib/pointsBoardView'
import Icon from './Icon'
import type { ReactNode } from 'react'

export type RightPanelTab = 'points' | 'files' | 'agent'

const STATUS_LABEL: Record<PointTreeNodeDto['status'], string> = {
  exploring: '探索中',
  crystallized: '已结晶',
  pending: '待拍板',
  archived: '已归档'
}

const KIND_LABEL: Record<PointTreeNodeDto['kind'], string> = {
  trunk: '主干任务',
  branch: '细节分支',
  decision: '待决策',
  doc: '参考'
}

export interface RightContextPanelProps {
  tab: RightPanelTab
  onTab: (tab: RightPanelTab) => void
  collapsed: boolean
  board: PointsBoardView
  rows: FlatRow[]
  counts: StatusCounts
  selectedId: string | null
  onSelect: (id: string) => void
  onOpenFullscreen: () => void
  onToggleCollapse: () => void
  /** 「文件与变更」Tab 的内容由主壳注入（工作区文件树 / 计划面板 / 分屏）。 */
  filesContent: ReactNode
  /** 「智能体」Tab 的内容（旧 Inspector 的编辑面，从侧栏 Agent 设置进入）。 */
  agentContent?: ReactNode
  /** 是否显示「智能体」Tab：只有从 Agent Bench 点进来时才出现。 */
  agentTabOpen?: boolean
}

export default function RightContextPanel({
  tab,
  onTab,
  collapsed,
  board,
  rows,
  counts,
  selectedId,
  onSelect,
  onOpenFullscreen,
  onToggleCollapse,
  filesContent,
  agentContent = null,
  agentTabOpen = false
}: RightContextPanelProps) {
  return (
    <aside
      className={`right-panel${collapsed ? ' right-panel--collapsed' : ''}`}
      aria-label="上下文面板"
    >
      <div className="rp-header">
        <div className="segmented-tabs" role="tablist" aria-label="上下文视图">
          <button
            className={`seg-tab${tab === 'points' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={tab === 'points'}
            onClick={() => onTab('points')}
          >
            Points Board
          </button>
          <button
            className={`seg-tab${tab === 'files' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={tab === 'files'}
            onClick={() => onTab('files')}
          >
            文件与变更
          </button>
          {/* 智能体编辑面：只从侧栏 Agent 设置进入，不在默认两个 Tab 里占位 */}
          {agentTabOpen ? (
            <button
              className={`seg-tab${tab === 'agent' ? ' active' : ''}`}
              type="button"
              role="tab"
              aria-selected={tab === 'agent'}
              onClick={() => onTab('agent')}
            >
              智能体
            </button>
          ) : null}
        </div>
        <button
          className="tb-icon-btn"
          type="button"
          onClick={onOpenFullscreen}
          title="展开全屏 Points Board 架构树"
          aria-label="展开全屏架构树"
        >
          <Icon name="maximize-2" size={14} />
        </button>
        <button
          className="tb-icon-btn"
          type="button"
          onClick={onToggleCollapse}
          title="折叠右栏"
          aria-label="折叠右栏"
        >
          <Icon name="chevron-right" size={14} />
        </button>
      </div>

      <div className="rp-body">
        {tab === 'points' ? (
          <div className="rp-pane">
            <div className="pb-summary-bar">
              <span className="pb-notice" title={board.notice}>
                {board.notice}
              </span>
              <span className="pb-counters">
                <span className="pb-count pb-count--crystallized">{counts.crystallized} 结晶</span>
                <span className="pb-count pb-count--exploring">{counts.exploring} 探索</span>
                <span className="pb-count pb-count--pending">{counts.pending} 待定</span>
              </span>
            </div>

            {rows.length === 0 ? (
              <p className="pb-empty">
                还没有可展示的节点。选一条会话、或在对话里跑一次计划，主干与支脉会出现在这里。
              </p>
            ) : (
              <ol className="pb-tree">
                {rows.map(({ node, depth }) => (
                  <li
                    key={node.id}
                    className={`pb-node pb-node--${node.status}${
                      node.id === selectedId ? ' is-selected' : ''
                    }`}
                    style={{ ['--pb-depth' as string]: String(depth) }}
                  >
                    <button
                      className="pb-node-btn"
                      type="button"
                      onClick={() => onSelect(node.id)}
                      aria-pressed={node.id === selectedId}
                    >
                      <span className="pb-node-top">
                        <span className="pb-node-kind">{KIND_LABEL[node.kind]}</span>
                        <span className={`pb-badge pb-badge--${node.status}`}>
                          {STATUS_LABEL[node.status]}
                        </span>
                      </span>
                      <span className="pb-node-title">{node.title}</span>
                      {node.summary ? (
                        <span className="pb-node-desc">{node.summary}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : tab === 'agent' ? (
          <div className="rp-pane">{agentContent}</div>
        ) : (
          <div className="rp-pane">{filesContent}</div>
        )}
      </div>
    </aside>
  )
}
