// 42px 统一顶栏的契约测试 —— 浏览器式会话页签栏。
//
// 顶栏这次被收敛成「窗口边框 + 页签栏」，失败模式从「信息缺位」变成了
// 「边界错位」与「功能丢失」：
// 1. 左段宽度必须绑定 --side-w，右边界与下面 .side 像素级对齐，
//    否则中段最左端不落在主画布左边界上——这正是 #2 要修的那个错位；
// 2. 页签只显示会话名 + 单页签 ×，尾部有 +，多页签横向滚动；
// 3. 右段肉眼只剩换肤按钮，零杂项（状态胶囊 / 模型名 / 导出 / 标注 / 分屏 /
//    全屏板子 / 右栏展开 / DEV 调试组全部撤掉），但两个公开插槽必须还在。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')
const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')

/** 取某条选择器的声明块（本仓库 CSS 是平的）。 */
/**
 * 精确取「选择器等于 selector」的声明块。
 *
 * 不能用 indexOf：`.tb-left,` `/ .tb-center` `/ .tb-right` 的共享分组规则会先命中，
 * 断言就会拿分组规则去校验单段规则，改错也照样绿。
 */
function exactBlock(source: string, selector: string): string {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks: string[] = []
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!
      .split(',')
      .map((item) => item.replace(/\s+/g, ' ').trim())
    if (selectors.includes(selector)) {
      blocks.push(match[2]!)
    }
  }
  assert.ok(blocks.length > 0, `找不到选择器 ${selector}`)
  return blocks.join('\n')
}

test('顶栏是 42px 单行：token 定义与栏高一致', () => {
  assert.match(tokens, /--titlebar-h:\s*42px/, '必须有 --titlebar-h: 42px')
  const bar = exactBlock(css, '.titlebar')
  assert.match(bar, /height:\s*var\(--titlebar-h\)/, '顶栏高度必须取 token，不写裸值')
  assert.match(bar, /display:\s*flex/, '顶栏是三段横排')
  assert.match(bar, /white-space:\s*nowrap/, '封板要求严格不换行')
})

test('左段宽度绑定 --side-w，右边界与左栏像素级对齐', () => {
  const left = exactBlock(css, '.tb-left')
  assert.match(left, /width:\s*var\(--side-w\)/, '左段宽度必须绑定左栏宽度')
  assert.match(left, /min-width:\s*var\(--side-w\)/, 'min-width 也要绑，否则内容会把左段撑开')
  assert.match(left, /border-right:\s*1px solid var\(--border\)/, '左段要有右分隔边')
  // 过渡必须与 .side 同一档，否则折叠时两条边不同步、肉眼可见地错开
  assert.match(
    left,
    /transition:[^;]*var\(--dur-panel\)[^;]*var\(--ease-out\)/,
    '过渡要与 .side 一致（--dur-panel + --ease-out）'
  )
  // .titlebar 自身不能有左右 padding：多 1px 就把左段推到 --side-w 之外
  const bar = exactBlock(css, '.titlebar')
  assert.match(bar, /padding:\s*0;/, '.titlebar 不能有左右 padding，否则带宽与左栏对不齐')
  // 左栏折叠时切回紧凑宽度
  const collapsed = exactBlock(css, '.titlebar--side-collapsed .tb-left')
  assert.match(collapsed, /width:\s*auto/, '左栏折叠时左段必须收回紧凑宽度')
  assert.match(collapsed, /border-right-color:\s*transparent/, '折叠后不再画分隔边')
  // 折叠态必须真的落到 DOM 上（类名不拼进 className 时 CSS 永远不生效）
  assert.match(
    topbar,
    /className=\{`titlebar\$\{sidebarCollapsed \? ' titlebar--side-collapsed' : ''\}`\}/,
    '折叠类名必须拼进 titlebar 的 className'
  )
})

test('中段从左上角起排：flex-start + 底部对齐，页签横向滚动', () => {
  const center = exactBlock(css, '.tb-center')
  assert.match(center, /justify-content:\s*flex-start/, '页签必须从主画布左边界起排')
  assert.match(center, /align-items:\s*flex-end/, '页签底部贴住底轨')
  const tabs = exactBlock(css, '.tb-tabs')
  assert.match(tabs, /overflow-x:\s*auto/, '页签多时必须横向滚动')
})

test('页签渲染会话名 + 单页签关闭 + 尾部新建按钮', () => {
  assert.match(topbar, /role="tablist"/, '页签栏必须是 tablist 语义')
  assert.match(topbar, /role="tab"/, '每个页签必须是 tab')
  assert.match(topbar, /aria-selected=\{active\}/, 'tab 必须暴露选中态')
  assert.match(topbar, /tb-tab__name/, '页签必须显示会话名称')
  assert.match(topbar, /tb-tab__close/, '每个页签必须有自己的关闭按钮')
  assert.match(topbar, /onCloseTab\(tab\.id\)/, '关闭按钮必须只关这一条页签')
  assert.match(topbar, /tb-tab-new/, '尾部必须有新建按钮')
  assert.match(topbar, /onCreateTab/, '新建按钮必须由主壳注入动作')
})

test('激活页签的描边与圆角在 token 里（不写裸值）', () => {
  const active = exactBlock(css, '.tb-tab.is-active')
  assert.match(active, /background:\s*var\(--bg\)/, '激活页签背景取 --bg，与主画布同色')
  assert.match(active, /border-color:\s*var\(--border\)/, '上左右描边取 --border')
  const tab = exactBlock(css, '.tb-tab')
  assert.match(
    tab,
    /border-radius:\s*var\(--rad-ctl\) var\(--rad-ctl\) 0 0/,
    '上圆角取 --rad-ctl，下沿直角才能和主画布无缝衔接'
  )
  assert.match(tab, /color:\s*var\(--text-muted\)/, '非激活页签用 --text-muted')
  assert.match(
    tab,
    /transition:[^;]*var\(--dur-hover\)/,
    'hover 时长必须用 --dur-hover（不写裸毫秒）'
  )
  const hover = exactBlock(css, '.tb-tab:hover')
  assert.match(hover, /background:\s*var\(--bg-hover\)/, 'hover 用 --bg-hover')
})

test('激活页签与主画布无缝衔接：下沿盖住顶栏底边线', () => {
  const bar = exactBlock(css, '.titlebar')
  // 底边线必须用 inset 阴影画：border 永远在子元素之上，页签盖不住它
  assert.match(bar, /box-shadow:\s*inset 0 -1px 0 var\(--border\)/, '底边线用 inset 阴影画')
  assert.equal(/border-bottom:\s*1px/.test(bar), false, '底边线不能再用 border（会压在页签之上）')
  const active = exactBlock(css, '.tb-tab.is-active')
  assert.match(active, /background:\s*var\(--bg\)/, '激活页签与主画布同底色，才有无缝的观感')
  assert.equal(
    /border-bottom:\s*1px/.test(exactBlock(css, '.tb-tab')),
    false,
    '页签不画下边框：下沿就是画布顶边'
  )
})

test('顶栏页签不许在首次加载时被空会话列表清空', () => {
  // 失败模式：首帧 conversations 是空数组，reconcileTabs 立刻把从 localStorage
  // 恢复的页签全裁掉——用户刷新一次，页签栏就空了。
  assert.match(
    chat,
    /conversationsLoaded/,
    '必须有一个「会话列表已拉到」的门闩'
  )
  const cropAt = chat.indexOf('reconcileTabs(')
  assert.ok(cropAt > 0, '必须用 reconcileTabs 剔除已删会话的页签')
  const gateBefore = chat.lastIndexOf('conversationsLoaded', cropAt)
  assert.ok(
    gateBefore > 0 && gateBefore < cropAt,
    '裁剪前必须先判 conversationsLoaded，否则首帧会把恢复的页签全抹掉'
  )
})

test('切会话 / 切页面都会收起点着主画布的 Points Board', () => {
  // 失败模式：板子占着主画布时点侧栏会话，画布纹丝不动，用户以为点了没反应。
  assert.match(chat, /function openConversation\(/, '切会话必须收敛成一个入口')
  const fnAt = chat.indexOf('function openConversation(')
  const body = chat.slice(fnAt, fnAt + 600)
  assert.match(body, /closeCanvasBoard\(current\)/, '切会话时要收起占着主画布的板子')
  // 统一兜底：activeId / activePage 变化就复位，避免各处漏写
  assert.match(
    chat,
    /\[activeId, activePage\]/,
    '必须有按 activeId/activePage 复位的 effect 兜住所有切会话路径'
  )
})

test('右段极简化：肉眼只剩黑白主题切换', () => {
  const right = exactBlock(css, '.tb-right')
  assert.match(right, /justify-content:\s*flex-end/)
  assert.match(topbar, /onToggleTheme/, '换肤由主壳注入（状态归主壳所有）')
  assert.match(topbar, /clientX/, '必须取点击 x 坐标做扩散圆心')
  assert.match(topbar, /clientY/, '必须取点击 y 坐标做扩散圆心')
  // 撤掉的那些入口一个都不能回来
  for (const gone of [
    'statusLabel',
    'lastRunMs',
    'routeBadge',
    'onExportConversation',
    'onToggleAnnotate',
    'onToggleSplit',
    'onOpenFullscreenBoard',
    'onToggleInspector',
    'appearance-debug',
    'import.meta.env.DEV'
  ]) {
    assert.equal(
      topbar.includes(gone),
      false,
      `顶栏不该再有「${gone}」：右段肉眼只保留换肤按钮`
    )
  }
})

test('中段不再有 Agent 胶囊、模型名与引擎切换', () => {
  for (const gone of [
    'agent-lock-pill',
    'modelLabel',
    'model-name',
    'onOpenAgentSwitch',
    'stage-tabs',
    'Command Code CLI',
    'workspace-pill'
  ]) {
    assert.equal(topbar.includes(gone), false, `顶栏不该再有「${gone}」（已迁出或删除）`)
  }
})

test('顶栏零 dangerouslySetInnerHTML', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(topbar), false, '顶栏不允许注入 HTML')
})
