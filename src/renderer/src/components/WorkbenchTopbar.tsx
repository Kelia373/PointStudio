// 42px 统一顶栏（Design §6「Top Window Chrome」）。
//
// 替代旧壳的两行结构：52px 品牌条 + 28px 底部 appbar。底栏删掉后，
// 「真模型 / 本地假流式 / 生成中」这类模式信息和耗时不能跟着一起丢，
// 所以右段承接了它们——这是本次换壳最容易漏掉的一处功能丢失。
//
// 三段职责：
// 左：品牌标 + 左栏折叠 + 多工作区 Pill（Primary 主仓名 + 只读附挂数）
// 中：会话标题 + 锁定模型徽标 + 「对话 / Command Code CLI」引擎切换
// 右：模式徽标 + 明暗扩散切换 + 右栏折叠 + 全屏 Points Board
//
// 组件不持有任何状态：工作区、外观、模式全部由主壳注入。
// 顶栏只显示，不判断——这样换壳不会改变任何业务行为。
import type { AppearanceState } from '../lib/appearance'
import BrandLogo from './BrandLogo'
import Icon from './Icon'
import { Slot } from '../runtime/SlotRenderer'
import type { ReactNode } from 'react'

export type StageMode = 'chat' | 'cli'

export interface WorkbenchTopbarProps {
  appearance: AppearanceState
  /** 当前会话标题；无会话时显示占位。 */
  sessionTitle: string | null
  /** 当前锁定的 Agent 名称与模型。 */
  agentName: string | null
  modelLabel: string | null
  /** 运行状态点：green = 有任务在跑，amber = 待审批，idle = 空闲。 */
  statusTone: 'green' | 'amber' | 'idle'
  statusPulse?: boolean
  /** 承接自旧底栏的模式徽标，如「真模型 · deepseek-chat」。 */
  statusLabel: string
  /** 上一轮生成耗时；null 表示没有可显示的。 */
  lastRunMs: number | null
  /** 多工作区：Primary 主仓名与只读附挂数量。 */
  primaryWorkspaceName: string | null
  readOnlyCount: number
  /** 引擎切换。 */
  stageMode: StageMode
  onStageModeChange: (mode: StageMode) => void
  /** 左/右栏折叠。 */
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  inspectorCollapsed: boolean
  onToggleInspector: () => void
  /** 换肤：坐标由点击事件给出，扩散圆心跟着鼠标。 */
  onToggleTheme: (origin: { x: number; y: number }) => void
  /** 打开多工作区管理浮层。 */
  onOpenWorkspaces: () => void
  /** 展开全屏 Points Board。 */
  onOpenFullscreenBoard: () => void
  /** 色盘 / 光效快切（仅 DEV 渲染）。 */
  onPatchAppearance: (patch: Partial<AppearanceState>) => void
  /** 导出当前会话为 Markdown（原顶栏按钮，不能随换壳丢失）。 */
  onExportConversation?: () => void
  exportDisabled?: boolean
  /** 标注模式开关（原顶栏按钮）。 */
  annotate?: boolean
  onToggleAnnotate?: () => void
  /** 左右分屏开关（原顶栏按钮）。 */
  splitEnabled?: boolean
  onToggleSplit?: () => void
  /** 路由决策徽标槽位（原顶栏 RouteBadge）。 */
  routeBadge?: ReactNode
  /** 插件右槽（原 topbar.right）。 */
  centerExtras?: ReactNode
  /**
   * 打开 Agent 切换菜单。
   *
   * 原来顶栏用 DispatchPill 显示「Agent 名 · 项目名」，与中段徽标的 Agent 名
   * 重复，两套名称把右段挤爆、压在中间文字上。现在切换能力并进中段徽标，
   * 显示只剩一处。
   */
  onOpenAgentSwitch?: () => void
  /**
   * 公开插件插槽 appbar.left 的 props（docs 声明 `{ mode, busy }`）。
   *
   * 底栏被 42px 顶栏取代，但这两个插槽是**对外承诺的扩展点**，不能跟着消失：
   * 插件作者按文档注册过组件，换壳后必须还在。值由主壳注入，插槽本身留在顶栏。
   */
  pluginSlotLeft?: { mode: string; busy: boolean }
}

function formatMs(value: number): string {
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(1)}s`
}

export default function WorkbenchTopbar({
  appearance,
  sessionTitle,
  agentName,
  modelLabel,
  statusTone,
  statusPulse = false,
  statusLabel,
  lastRunMs,
  primaryWorkspaceName,
  readOnlyCount,
  stageMode,
  onStageModeChange,
  sidebarCollapsed,
  onToggleSidebar,
  inspectorCollapsed,
  onToggleInspector,
  onToggleTheme,
  onOpenWorkspaces,
  onOpenFullscreenBoard,
  onPatchAppearance,
  onExportConversation,
  exportDisabled = false,
  annotate = false,
  onToggleAnnotate,
  splitEnabled = false,
  onToggleSplit,
  routeBadge = null,
  centerExtras = null,
  onOpenAgentSwitch = () => {},
  pluginSlotLeft = { mode: '', busy: false }
}: WorkbenchTopbarProps) {
  const dotClass =
    statusTone === 'green'
      ? `status-dot green${statusPulse ? ' pulse' : ''}`
      : statusTone === 'amber'
        ? `status-dot amber${statusPulse ? ' pulse' : ''}`
        : 'status-dot idle'

  return (
    <header className="titlebar">
      {/* ---------------- 左段 ---------------- */}
      <div className="tb-left">
        <BrandLogo variant="mini" size={24} className="brand-mark" theme={appearance.theme} />

        <button
          className="tb-icon-btn"
          type="button"
          onClick={onToggleSidebar}
          title={sidebarCollapsed ? '展开左侧工作栏' : '折叠左侧工作栏'}
          aria-label={sidebarCollapsed ? '展开左侧工作栏' : '折叠左侧工作栏'}
          aria-expanded={!sidebarCollapsed}
        >
          <Icon name="panel-left" size={15} />
        </button>

        <span className="tb-divider" aria-hidden="true" />

        <button
          className="workspace-pill"
          type="button"
          onClick={onOpenWorkspaces}
          title="管理多工作区挂载（Primary 可写 + Attached 只读）"
        >
          <Icon name="folder" size={13} className="tb-icon-accent" />
          <span className="ws-name">{primaryWorkspaceName ?? '未挂载工作区'}</span>
          {primaryWorkspaceName !== null ? <span className="ws-role">(Primary)</span> : null}
          {readOnlyCount > 0 ? (
            <span className="ro-badge" title={`${readOnlyCount} 个只读附挂工作区`}>
              +{readOnlyCount} RO
            </span>
          ) : null}
        </button>
      </div>

      {/* ---------------- 中段 ---------------- */}
      <div className="tb-center">
        <h1 className="session-title" title={sessionTitle ?? undefined}>
          {sessionTitle ?? 'PointStudio'}
        </h1>

        {agentName !== null || modelLabel !== null ? (
          <span className="agent-lock-pill" title="模型由当前 Agent 绑定决定（只读）">
            <Icon name="lock" size={11} className="lock-ic" />
            {agentName !== null ? (
              <button
                className="tb-agent-switch"
                type="button"
                onClick={onOpenAgentSwitch}
                title="切换接管本轮的 Agent（原派发胶囊，已并入这里避免重复显示名称）"
              >
                {agentName}
              </button>
            ) : null}
            {modelLabel !== null ? <span className="model-name">{modelLabel}</span> : null}
            <i className={dotClass} aria-hidden="true" />
          </span>
        ) : (
          <i className={dotClass} aria-hidden="true" />
        )}

        <span className="tb-divider" aria-hidden="true" />

        <div className="stage-tabs" role="tablist" aria-label="中栏引擎">
          <button
            className={`stage-tabs__item${stageMode === 'chat' ? ' is-on' : ''}`}
            type="button"
            role="tab"
            aria-selected={stageMode === 'chat'}
            onClick={() => onStageModeChange('chat')}
          >
            对话
          </button>
          <button
            className={`stage-tabs__item${stageMode === 'cli' ? ' is-on' : ''}`}
            type="button"
            role="tab"
            aria-selected={stageMode === 'cli'}
            title="在固定的本地目录里驱动 Command Code CLI"
            onClick={() => onStageModeChange('cli')}
          >
            Command Code CLI
          </button>
        </div>
      </div>

      {/* ---------------- 右段 ---------------- */}
      <div className="tb-right">
        {/* 派发胶囊 / 插件槽：保持原位语义，只是从旧顶栏搬到这里 */}
        {centerExtras}

        {/* 旧底栏的模式信息在这里承接：底栏删了，信息不能丢 */}
        <span
          className={`mode-chip${statusLabel.startsWith('真模型') ? ' mode-chip--live' : ''}`}
          title="当前引擎模式（承接自旧底部状态栏）"
        >
          <i className="mode-chip__dot" aria-hidden="true" />
          {statusLabel}
        </span>

        {routeBadge}

        {lastRunMs !== null ? (
          <span className="telemetry-chip" title="上一轮生成耗时">
            <Icon name="gauge" size={12} />
            {formatMs(lastRunMs)}
          </span>
        ) : null}

        {/* 公开插件插槽：底栏删了，但这两个扩展点是文档承诺的，必须在新顶栏有真实渲染位。
            appbar.left 承接运行态/协同路由等状态类插件（mode + busy）。 */}
        <Slot name="appbar.left" props={{ mode: pluginSlotLeft.mode, busy: pluginSlotLeft.busy }} />

        <span className="tb-divider" aria-hidden="true" />

        {/* 导出 / 标注 / 分屏：原顶栏三个入口，换壳后仍要在 */}
        {onExportConversation ? (
          <button
            className="tb-icon-btn"
            type="button"
            onClick={onExportConversation}
            disabled={exportDisabled}
            title="导出当前会话为 Markdown"
            aria-label="导出当前会话"
          >
            <Icon name="download" size={15} />
          </button>
        ) : null}

        {onToggleAnnotate ? (
          <button
            className={`tb-icon-btn${annotate ? ' active' : ''}`}
            type="button"
            data-annot-skip=""
            onClick={onToggleAnnotate}
            title={annotate ? '退出标注模式' : '标注模式：点界面元素写意见'}
            aria-label="切换标注模式"
          >
            <Icon name="pen-line" size={15} />
          </button>
        ) : null}

        {onToggleSplit ? (
          <button
            className={`tb-icon-btn${splitEnabled ? ' active' : ''}`}
            type="button"
            aria-pressed={splitEnabled}
            onClick={onToggleSplit}
            title={splitEnabled ? '关闭左右分屏' : '左右分屏：并排看会话 / 功能页 / 草稿'}
            aria-label="切换左右分屏"
          >
            <Icon name="panel-left" size={15} />
          </button>
        ) : null}

        <button
          className="tb-icon-btn"
          type="button"
          onClick={(event) => onToggleTheme({ x: event.clientX, y: event.clientY })}
          title={appearance.theme === 'dark' ? '切换到浅色（圆形扩散）' : '切换到深色（圆形扩散）'}
          aria-label="切换明暗主题"
        >
          <Icon name={appearance.theme === 'dark' ? 'moon' : 'sun'} size={15} />
        </button>

        {/* 色盘 / 光效快切：仅开发构建。正式构建里 Vite 按编译期常量整段剔除。 */}
        {import.meta.env.DEV ? (
          <span className="appearance-debug" role="group" aria-label="外观调试（仅开发）">
            <button
              className="appearance-debug__dot appearance-debug__dot--iris"
              type="button"
              title="色盘：iris"
              aria-pressed={appearance.palette === 'iris'}
              data-on={appearance.palette === 'iris' ? 'true' : 'false'}
              onClick={() => onPatchAppearance({ palette: 'iris' })}
            />
            <button
              className="appearance-debug__dot appearance-debug__dot--cobalt"
              type="button"
              title="色盘：cobalt"
              aria-pressed={appearance.palette === 'cobalt'}
              data-on={appearance.palette === 'cobalt' ? 'true' : 'false'}
              onClick={() => onPatchAppearance({ palette: 'cobalt' })}
            />
            <button
              className="appearance-debug__dot appearance-debug__dot--teal"
              type="button"
              title="色盘：teal"
              aria-pressed={appearance.palette === 'teal'}
              data-on={appearance.palette === 'teal' ? 'true' : 'false'}
              onClick={() => onPatchAppearance({ palette: 'teal' })}
            />
            <select
              className="appearance-debug__pick"
              aria-label="光效档位（仅开发）"
              value={appearance.lightTier}
              onChange={(event) =>
                onPatchAppearance({ lightTier: event.target.value as AppearanceState['lightTier'] })
              }
            >
              <option value="off">off</option>
              <option value="soft">soft</option>
              <option value="standard">standard</option>
              <option value="vivid">vivid</option>
            </select>
          </span>
        ) : null}

        <button
          className="tb-icon-btn"
          type="button"
          onClick={onOpenFullscreenBoard}
          title="展开全屏 Points Board 架构树"
          aria-label="展开全屏 Points Board"
        >
          <Icon name="maximize-2" size={15} />
        </button>

        <button
          className={`tb-icon-btn${inspectorCollapsed ? '' : ' active'}`}
          type="button"
          onClick={onToggleInspector}
          title={inspectorCollapsed ? '展开右侧 Points Board' : '折叠右侧 Points Board'}
          aria-label={inspectorCollapsed ? '展开右侧上下文面板' : '折叠右侧上下文面板'}
          aria-expanded={!inspectorCollapsed}
        >
          <Icon name="panel-right" size={15} />
        </button>

        {/* 公开插件插槽 appbar.right：承接 Token 累计 / 当前模型 / 版本号这类只读信息。 */}
        <Slot name="appbar.right" props={{}} />
      </div>
    </header>
  )
}
