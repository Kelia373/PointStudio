// 右栏上下文面板（Design §6 Pane 3）。
//
// 三段常驻 Tab：Points Board（默认）| 文件与变更 | 设置（agent 仍按需弹出）。
// - Points Board：主干-支脉大纲树 + 状态徽标 + 画布内展开入口。
// - 文件与变更：原有工作区文件树 / 计划面板，零功能丢失。
// - 设置：当前会话的多工作区挂载（Primary 读写主仓 + 只读附挂摘要）与导出会话。
//
// 面板只渲染 pointsBoardView 的输出与调用方注入的 children，
// 不做任何派生判断——树怎么长在纯函数里，可单测。
import type { WorkspaceMountDto } from '../../../shared/types/ipc.ts'
import type { FlatRow, PointTreeNodeDto, PointsBoardView, StatusCounts } from '../lib/pointsBoardView'
import Icon from './Icon'
import type { ReactNode } from 'react'

export type RightPanelTab = 'points' | 'files' | 'settings' | 'agent'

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
  /** 把 Points Board 摊到一张画布上（单画布时占主画布）。 */
  onOpenFullscreen: () => void
  onToggleCollapse: () => void
  /** 「文件与变更」Tab 的内容由主壳注入（工作区文件树 / 计划面板）。 */
  filesContent: ReactNode
  /** 「智能体」Tab 的内容（旧 Inspector 的编辑面，从侧栏 Agent 设置进入）。 */
  agentContent?: ReactNode
  /** 是否显示「智能体」Tab：只有从 Agent Bench 点进来时才出现。 */
  agentTabOpen?: boolean
  /** 「设置」Tab：打开多工作区管理浮层（Primary 挂载 / 只读附挂增减）。 */
  onOpenWorkspaces?: () => void
  /** 「设置」Tab：导出当前会话为 Markdown（原顶栏按钮迁到这里）。 */
  onExportConversation?: () => void
  exportDisabled?: boolean
  /** 当前会话的 Primary 读写主仓。 */
  primaryWorkspace?: WorkspaceMountDto | null
  /** 当前会话的只读附挂仓。 */
  attachedWorkspaces?: readonly WorkspaceMountDto[]
  /** 可接管的 Agent 候选。 */
  agentOptions?: readonly { id: string; name: string }[]
  /** 主聊天 / 群聊由绑定决定，不能在此换人。 */
  canSwitchAgent?: boolean
  activeAgentId?: string | null
  onSwitchAgent?: (agentId: string) => void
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
  agentTabOpen = false,
  onOpenWorkspaces,
  onExportConversation,
  exportDisabled = false,
  primaryWorkspace = null,
  attachedWorkspaces = [],
  agentOptions = [],
  canSwitchAgent = false,
  activeAgentId = null,
  onSwitchAgent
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
          <button
            className={`seg-tab${tab === 'settings' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={tab === 'settings'}
            onClick={() => onTab('settings')}
          >
            设置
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
          title="在画布里展开 Points Board 架构树"
          aria-label="在画布里展开 Points Board"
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
        ) : tab === 'settings' ? (
          <div className="rp-pane">
            {/* 工作区挂载：原顶栏左段的 Pill 迁到这里，承担同一份职能 */}
            <section className="rp-section" aria-label="工作区挂载">
              <div className="rp-section__head">
                <span className="rp-section__title">工作区挂载</span>
                {onOpenWorkspaces ? (
                  <button
                    className="rp-btn rp-btn--compact"
                    type="button"
                    onClick={onOpenWorkspaces}
                    title="打开工作区管理（挂载 / 绑定 / 取消挂载）"
                  >
                    <Icon name="folder" size={12} />
                    管理
                  </button>
                ) : null}
              </div>

              <div className="rp-mount">
                <span className="rp-mount__role rp-mount__role--primary">Primary</span>
                <span className="rp-mount__name" title={primaryWorkspace?.rootPath ?? undefined}>
                  {primaryWorkspace?.name ?? '未挂载工作区'}
                </span>
                <span className="rp-mount__mode">可读写</span>
              </div>

              {attachedWorkspaces.length > 0 ? (
                <ul className="rp-mount-list">
                  {attachedWorkspaces.map((mount) => (
                    <li key={mount.id} className="rp-mount">
                      <span className="rp-mount__role">附挂</span>
                      <span className="rp-mount__name" title={mount.rootPath}>
                        {mount.name}
                      </span>
                      <span className="rp-mount__mode">只读</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rp-hint">
                  当前会话只挂了主仓。附挂的目录一律只读，不会成为 CLI 的落脚点。
                </p>
              )}
            </section>

            <section className="rp-section" aria-label="会话操作">
              <div className="rp-section__head">
                <span className="rp-section__title">会话</span>
              </div>
              {onExportConversation ? (
                <button
                  className="rp-btn"
                  type="button"
                  onClick={onExportConversation}
                  disabled={exportDisabled}
                  title="导出当前会话为 Markdown"
                >
                  <Icon name="download" size={12} />
                  导出会话
                </button>
              ) : null}
            </section>

            {/* 接管本轮的 Agent：原顶栏中段徽标上的切换入口迁到这里。
                换人会写一条交接记录，这条可追溯证据不能随顶栏极简化丢掉。 */}
            {onSwitchAgent ? (
              <section className="rp-section" aria-label="接管 Agent">
                <div className="rp-section__head">
                  <span className="rp-section__title">接管 Agent</span>
                </div>
                {canSwitchAgent && agentOptions.length > 0 ? (
                  <ul className="rp-mount-list">
                    {agentOptions.map((agent) => (
                      <li key={agent.id}>
                        <button
                          className={`rp-agent-pick${
                            agent.id === activeAgentId ? ' is-on' : ''
                          }`}
                          type="button"
                          aria-pressed={agent.id === activeAgentId}
                          onClick={() => onSwitchAgent(agent.id)}
                        >
                          {agent.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rp-hint">
                    主聊天与群聊的接管 Agent 由会话绑定决定，不能在这里换。
                  </p>
                )}
              </section>
            ) : null}
          </div>
        ) : (
          <div className="rp-pane">{filesContent}</div>
        )}
      </div>
    </aside>
  )
}
