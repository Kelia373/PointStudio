// 右栏 + 全屏架构树的结构红线。
//
// 这两块最容易出的不是样式问题，是「功能丢失」与「假装已落盘」：
// 1. 换掉旧 Inspector 时，它的上下文遥测与智能体编辑面不能跟着消失；
// 2. 全屏覆盖层必须给键盘出口（Esc），否则用户会被关在里面；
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

test('右栏两个分段 Tab：Points Board 默认 + 文件与变更', () => {
  assert.ok(rp.includes("tab === 'points'"), 'Points Board 是默认 Tab')
  assert.ok(rp.includes('Points Board'), '必须有 Points Board 标签')
  assert.ok(rp.includes('文件与变更'), '必须有「文件与变更」标签')
  assert.match(rp, /role="tablist"/, '分段切换需要 tablist 语义')
  assert.match(rp, /aria-selected=/, 'tab 必须暴露选中态')
})

test('右栏可折叠、有全屏入口', () => {
  assert.ok(rp.includes('right-panel--collapsed'), '折叠态必须可表达')
  assert.ok(rp.includes('onOpenFullscreen'), '右栏必须有全屏展开入口')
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

test('「智能体」编辑面仍然可达（从侧栏 Agent 设置进入）', () => {
  assert.ok(rp.includes("tab === 'agent'"), '右栏必须能给智能体编辑面留位')
  assert.ok(chat.includes('agentContent'), '主壳必须把智能体编辑面注入右栏')
  assert.ok(chat.includes('<Inspector'), '旧 Inspector 组件仍被复用来渲染编辑面')
})

test('全屏架构树：Esc 可关闭，遮罩语义正确', () => {
  assert.ok(fs.includes("'Escape'"), '全屏层必须支持 Esc 关闭')
  assert.match(fs, /role="dialog"/, '全屏层是 dialog')
  assert.match(fs, /aria-modal="true"/, '必须标明是模态')
  assert.ok(fs.includes('onClose'), '必须有显式关闭入口')
})

test('全屏架构树：有缩放控制与一键返回', () => {
  assert.ok(fs.includes('setZoom'), '必须有缩放控制')
  assert.ok(fs.includes('返回三栏工作台'), '必须有一键返回')
})

test('架构树必须显式标注「本地视图」——不能假装已落盘', () => {
  assert.ok(fs.includes('board.notice'), '全屏层必须显示本地视图提示')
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

test('全屏层零 dangerouslySetInnerHTML', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(fs + rp), false, '不允许注入 HTML')
})
