// 42px 统一顶栏（Design §6「Top Window Chrome」）——浏览器式会话页签栏。
//
// 三段职责已经收敛成「窗口边框」本身，不再兼任状态面板：
// 左：品牌标 + 左栏折叠开关（+ 公开插件槽 appbar.left）。宽度绑定左栏宽度，
//     右边界与下方 .side 的右边界像素级对齐，中段自然与主画布左边界重合。
// 中：会话页签（会话名 + 单页签 × + 尾部 + 新建），多页签时横向滚动。
// 右：只留明暗切换（保留圆形羽化扩散）+ 零占位公开插槽 appbar.right。
//
// 组件不持有任何状态：页签的开/关/激活与工作区、外观全部由主壳注入。
// 顶栏只显示，不判断——这样换壳不会改变任何业务行为。
import type { AppearanceState } from '../lib/appearance'
import BrandLogo from './BrandLogo'
import Icon from './Icon'
import { Slot } from '../runtime/SlotRenderer'
import type { ReactNode } from 'react'

export interface BrowserTab {
  id: string
  title: string
}

export interface WorkbenchTopbarProps {
  appearance: AppearanceState
  /** 已打开的会话页签，保持打开顺序。 */
  tabs: BrowserTab[]
  /** 当前激活的页签 id。 */
  activeTabId: string | null
  onSelectTab: (id: string) => void
  /** 只关标签，不删会话。 */
  onCloseTab: (id: string) => void
  onCreateTab: () => void
  /** 左栏折叠。 */
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  /** 换肤：坐标由点击事件给出，扩散圆心跟着鼠标。 */
  onToggleTheme: (origin: { x: number; y: number }) => void
  /**
   * 公开插件插槽 topbar.right（docs 声明 `{ sessionId }`）。
   *
   * 顶栏右段肉眼只剩换肤按钮，但这个对外承诺的扩展点必须保留渲染位：
   * 插件作者按文档注册过组件，换壳后不能凭空消失。
   */
  centerExtras?: ReactNode
  /**
   * 公开插件插槽 appbar.left 的 props（docs 声明 `{ mode, busy }`）。
   *
   * 底栏被 42px 顶栏取代，但这两个插槽是**对外承诺的扩展点**，不能跟着消失：
   * 插件作者按文档注册过组件，换壳后必须还在。值由主壳注入，插槽本身留在顶栏。
   */
  pluginSlotLeft?: { mode: string; busy: boolean }
}

export default function WorkbenchTopbar({
  appearance,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onCreateTab,
  sidebarCollapsed,
  onToggleSidebar,
  onToggleTheme,
  centerExtras = null,
  pluginSlotLeft = { mode: '', busy: false }
}: WorkbenchTopbarProps) {
  return (
    <header
      className={`titlebar${sidebarCollapsed ? ' titlebar--side-collapsed' : ''}`}
    >
      {/* ---------------- 左段：宽度与左栏同步，右边界与 .side 对齐 ---------------- */}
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

        {/* 公开插件插槽：底栏删了，但这两个扩展点是文档承诺的，必须在新顶栏有真实渲染位。 */}
        <Slot name="appbar.left" props={{ mode: pluginSlotLeft.mode, busy: pluginSlotLeft.busy }} />
      </div>

      {/* ---------------- 中段：浏览器式会话页签 ---------------- */}
      <div className="tb-center">
        <div className="tb-tabs" role="tablist" aria-label="会话页签">
          {tabs.map((tab) => {
            const active = tab.id === activeTabId
            return (
              <div key={tab.id} className={`tb-tab${active ? ' is-active' : ''}`}>
                <button
                  className="tb-tab__label"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={tab.title}
                  onClick={() => onSelectTab(tab.id)}
                >
                  <span className="tb-tab__name">{tab.title}</span>
                </button>
                <button
                  className="tb-tab__close"
                  type="button"
                  title="关闭页签（不删除会话）"
                  aria-label={`关闭页签 ${tab.title}`}
                  onClick={() => onCloseTab(tab.id)}
                >
                  <Icon name="x" size={11} />
                </button>
              </div>
            )
          })}
        </div>

        <button
          className="tb-tab-new"
          type="button"
          onClick={onCreateTab}
          title="新建会话"
          aria-label="新建会话"
        >
          <Icon name="plus" size={14} />
        </button>
      </div>

      {/* ---------------- 右段：只留换肤 + 公开插槽，零杂项 ---------------- */}
      <div className="tb-right">
        {/* 对外承诺的 topbar.right 扩展点：零默认占位，有插件时才长出来 */}
        {centerExtras}

        <button
          className="tb-icon-btn"
          type="button"
          onClick={(event) => onToggleTheme({ x: event.clientX, y: event.clientY })}
          title={appearance.theme === 'dark' ? '切换到浅色（圆形扩散）' : '切换到深色（圆形扩散）'}
          aria-label="切换明暗主题"
        >
          <Icon name={appearance.theme === 'dark' ? 'moon' : 'sun'} size={15} />
        </button>

        {/* 公开插件插槽 appbar.right：承接 Token 累计 / 当前模型 / 版本号这类只读信息。 */}
        <Slot name="appbar.right" props={{}} />
      </div>
    </header>
  )
}
