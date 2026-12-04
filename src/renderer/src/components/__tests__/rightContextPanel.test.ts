// 右栏 + Points Board 画布视图的结构红线。
//
// 这两块最容易出的不是样式问题，是「功能丢失」与「假装已落盘」：
// 1. 顶栏的「工作区挂载 + 导出会话」搬进右栏「设置」，搬丢了就是零功能丢失的反面；
// 2. Points Board 从全屏弹窗改成画布内嵌视图，不能还剩模态语义/遮罩，
//    也不能把「收起」出口一起删掉；
// 3. 节点状态必须来自真实数据，界面必须标明「本地视图」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const rp = readFileSync(new URL('../RightContextPanel.tsx', import.meta.url), 'utf8')
const fs = readFileSync(new URL('../PointsBoardFullscreen.tsx', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')

function block(source: string, selector: string): string {
  const start = source.indexOf(selector)
  assert.notEqual(start, -1, `找不到选择器 ${selector}`)
  const open = source.indexOf('{', start)
  const close = source.indexOf('}', open)
  return source.slice(open + 1, close)
}

test('右栏三个常驻分段 Tab：Points Board 默认 + 文件与变更 + 设置', () => {
  assert.ok(rp.includes("tab === 'points'"), 'Points Board 是默认 Tab')
  assert.ok(rp.includes('Points Board'), '必须有 Points Board 标签')
  assert.ok(rp.includes('文件与变更'), '必须有「文件与变更」标签')
  assert.ok(rp.includes("tab === 'settings'"), '必须有「设置」分段')
  assert.ok(rp.includes('\n            设置\n'), '「设置」必须是常驻可见的第三段')
  assert.match(rp, /role="tablist"/, '分段切换需要 tablist 语义')
  assert.match(rp, /aria-selected=/, 'tab 必须暴露选中态')
})

test('「设置」承接工作区挂载：Primary 可读写 + 只读附挂摘要', () => {
  assert.match(rp, /工作区挂载/, '「设置」必须有工作区挂载分区')
  assert.match(rp, /Primary/, '必须标出 Primary 主仓')
  assert.match(rp, /可读写/, 'Primary 必须写清是可读写')
  assert.match(rp, /只读/, '附挂必须写清是只读')
  assert.match(rp, /onOpenWorkspaces/, '必须能打开 WorkspacePanel 管理挂载')
  assert.match(
    chat,
    /onOpenWorkspaces: \(\) => setDrawer\('workspace'\)/,
    '主壳必须把「打开工作区管理」接到既有抽屉，不新写一套'
  )
  assert.match(chat, /attachedWorkspaces/, '主壳必须注入只读附挂列表')
})

test('「设置」承接导出会话（原顶栏按钮）', () => {
  assert.match(rp, /onExportConversation/, '右栏必须有导出入口')
  assert.match(rp, /导出会话/, '按钮文案必须是「导出会话」')
  assert.match(
    chat,
    /onExportConversation: \(\) => void exportConversation\(\)/,
    '主壳必须把既有导出动作传下去'
  )
})

test('右栏可折叠、有画布内展开入口', () => {
  assert.ok(rp.includes('right-panel--collapsed'), '折叠态必须可表达')
  assert.ok(rp.includes('onOpenFullscreen'), '右栏必须保留展开入口（现为画布级）')
})

test('两侧折叠必须真的落到 DOM 上（开关点了不能没反应）', () => {
  const sidebar = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8')
  assert.match(
    sidebar,
    /className=\{`side\$\{collapsed \? ' side--collapsed' : ''\}`\}/,
    '左栏 collapsed 必须拼进 className，否则 CSS 规则永远不生效'
  )
  assert.match(
    rp,
    /className=\{`right-panel\$\{collapsed \? ' right-panel--collapsed' : ''\}`\}/,
    '右栏 collapsed 必须拼进 className'
  )
  // CSS 兜底：两处折叠态都要有宽度归零
  for (const selector of ['.side--collapsed', '.right-panel--collapsed']) {
    const body = block(css, selector)
    assert.match(body, /width:\s*0/, `${selector} 必须把宽度归零`)
  }
})

test('「文件与变更」承接旧 Inspector 的遥测，不漏功能', () => {
  for (const label of ['消息', '引用片段', '上一轮耗时', '首字延迟', 'MCP 连接']) {
    assert.ok(rp.includes(label) || chat.includes(label), `旧 Inspector 的「${label}」不能丢`)
  }
})

test('「文件与变更」不再有旧的「分屏预览」按钮', () => {
  assert.equal(rp.includes('分屏预览'), false, '分屏预览已迁进主画布顶部画布条')
  assert.equal(chat.includes('分屏预览'), false, '主壳也不该再渲染这个按钮')
})

test('「智能体」编辑面仍然可达（从侧栏 Agent 设置进入）', () => {
  assert.ok(rp.includes("tab === 'agent'"), '右栏必须能给智能体编辑面留位')
  assert.ok(chat.includes('agentContent'), '主壳必须把智能体编辑面注入右栏')
  assert.ok(chat.includes('<Inspector'), '旧 Inspector 组件仍被复用来渲染编辑面')
})

test('Points Board 是画布内嵌视图：不再是模态遮罩', () => {
  const board = block(css, '.fs-board')
  assert.match(board, /position:\s*relative/, '画布视图必须是 relative，不能 fixed 盖住窗口')
  assert.match(board, /flex:\s*1/, '必须填满所在画布')
  assert.match(board, /min-height:\s*0/, '必须能随画布收缩')
  assert.match(board, /min-width:\s*0/, '必须能随画布收缩')
  assert.doesNotMatch(board, /position:\s*fixed/, '不许再全屏覆盖')
  assert.doesNotMatch(board, /inset:\s*0/, '不许再全屏覆盖')
  assert.doesNotMatch(board, /z-index:\s*60/, '不再需要覆盖层 z-index')
  assert.equal(/role="dialog"/.test(fs), false, '不再是 dialog')
  assert.equal(/aria-modal/.test(fs), false, '不再是模态层')
})

test('Points Board 画布视图：有缩放控制与「收起」出口', () => {
  assert.ok(fs.includes('setZoom'), '必须有缩放控制')
  assert.match(fs, /ZOOM_MIN = 0\.7/, '缩放下限 0.7')
  assert.match(fs, /ZOOM_MAX = 1\.4/, '缩放上限 1.4')
  assert.ok(fs.includes('收起'), '必须有「收起」返回对话的出口')
  assert.ok(fs.includes('onClose'), '收起必须由主壳注入动作')
  // 不再用 Esc 兜退出：它不是覆盖层，键盘出口不再是它的事
  assert.equal(fs.includes("'Escape'"), false, '画布视图不应再抢 Esc')
})

test('架构树必须显式标注「本地视图」——不能假装已落盘', () => {
  assert.ok(fs.includes('board.notice'), '画布视图必须显示本地视图提示')
  assert.ok(rp.includes('board.notice'), '右栏大纲必须显示本地视图提示')
})

test('右栏宽度落在 320–420 区间 token 内', () => {
  // 用带边界的匹配取主规则：`.right-panel {`
  // 不能只 indexOf('.right-panel')——`.workbench-body > .right-panel` 会先命中
  const panelMatch = /(^|\n)\.right-panel\s*\{([^}]*)\}/.exec(css)
  assert.ok(panelMatch, '必须存在 .right-panel 主规则')
  const panel = panelMatch![2]!
  assert.match(panel, /width:\s*var\(--insp-w\)/, '右栏宽度必须取 token')
  const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')
  assert.match(tokens, /--insp-min:\s*320px/, '右栏最小宽 320')
  assert.match(tokens, /--insp-max:\s*420px/, '右栏最大宽 420')
  const inspW = /--insp-w:\s*(\d+)px/.exec(tokens)
  assert.ok(inspW, '--insp-w 必须存在')
  const value = Number(inspW![1])
  assert.ok(value >= 320 && value <= 420, `--insp-w 必须在 320–420 之间，实际 ${value}`)
})

test('画布视图零 dangerouslySetInnerHTML', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(fs + rp), false, '不允许注入 HTML')
})
