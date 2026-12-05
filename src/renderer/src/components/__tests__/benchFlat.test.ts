// 契约测试：Agent Bench 扁平化后「不该再出现的东西」与「必须还在的东西」。
//
// 这里不做渲染（没有 DOM），只钉住结构形状。施工单点名要删的五样东西，
// 每一样都可能在后续重构里被「顺手加回来」，所以逐条防守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sidebar = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')

/** 去掉注释再断言，避免「说明文字里提到过」造成假失败。 */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

test('expect-1：头部只剩 折叠 + 标题 + 总数 + 一个＋', () => {
  const code = withoutComments(sidebar)
  assert.ok(code.includes('side__head-title">Agent Bench<'))
  assert.ok(code.includes('{benchRows.length}'), '右侧显示总数')
  assert.ok(code.includes('title="新增智能体或小组"'), '一个＋，点击弹新建菜单')
  // 头部不该再有搜索与筛选按钮。
  assert.equal(code.includes('aria-label="搜索 Agent"'), false, '搜索按钮已删')
  assert.equal(code.includes('aria-label="分组排序筛选"'), false, '筛选漏斗已删')
})

test('expect-1：删除搜索框 / 三段胶囊 / 小组副标题 / 专题折叠层', () => {
  const code = withoutComments(sidebar)
  for (const dead of [
    'side__agent-search', // 搜索框
    'side__seg', // 全部 | Agent | 小组
    'side__filter-head', // 筛选菜单
    'openTopics', // 专题展开态
    '专题 {' // 「↑ 专题 N」
  ]) {
    assert.equal(code.includes(dead), false, `「${dead}」必须已删除`)
  }
})

test('expect-1：扁平行结构 = 头像 + 名称 + 右侧单一状态位', () => {
  const code = withoutComments(sidebar)
  assert.ok(code.includes('side__bench-main'), '行主体')
  assert.ok(code.includes('side__bench-avatar'), '头像槽')
  assert.ok(code.includes('side__bench-name'), '名称')
  // 状态是二选一：有胶囊就不显示 meta，反之亦然。
  assert.match(
    code,
    /row\.badge !== null \?[\s\S]{0,220}: row\.meta !== null \?/,
    '胶囊与副信息必须二选一，不能同时显示（那会变成两个状态位）'
  )
})

test('expect-1：点击行直接切换到会话，不再展开多层', () => {
  const code = withoutComments(sidebar)
  assert.ok(code.includes('onOpenAgentHome(row.id)'), 'Agent 行 → 该 Agent 的会话')
  assert.ok(code.includes('onOpenGroupChat(group)'), '小组行 → 小组会话')
  // 行内不该再有「展开子层」的按钮。
  assert.equal(code.includes('side__group-caret'), false)
  assert.equal(code.includes('side__topics-head'), false)
})

test('样式：扁平行选中态是 2px 主题色竖条 + 轻底色，且不位移', () => {
  const block = css.slice(css.indexOf('.side__bench-row--active::before'))
  assert.ok(block.length > 0, '缺少选中态样式')
  const head = block.slice(0, 400)
  assert.match(head, /width:\s*2px/, '左侧竖条应为 2px')
  assert.match(head, /background:\s*var\(--accent\)/, '竖条用主题色')
  // 悬停只提亮，不做位移（长列表里位移会晃眼）。
  const hover = css.slice(css.indexOf('.side__bench-row:hover'))
  assert.doesNotMatch(hover.slice(0, 160), /translate|transform/, '悬停不该位移')
})

test('样式：语义胶囊三色齐全，且空闲不显示胶囊', () => {
  for (const tone of ['working', 'waiting', 'error']) {
    assert.ok(
      css.includes(`.side__bench-badge--${tone}`),
      `缺少 ${tone} 胶囊样式`
    )
  }
  // 空闲没有 badge--idle：说明「空闲不给胶囊」是被结构保证的。
  assert.equal(css.includes('.side__bench-badge--idle'), false, '空闲不该有胶囊样式')
})

test('样式：全部走语义 token，零裸色值 / 零裸毫秒 / 零裸 px 字号', () => {
  // 只扫本单新增的样式块：从 .side__bench 到下一段「工具调用过程」注释为止。
  // （块在文件里的位置会随合并调整，所以按块边界切，不切到文件结尾。）
  const start = css.indexOf('.side__bench {')
  assert.ok(start > 0)
  const next = css.indexOf('/* ---------------------------------------------------------------- 工具调用过程', start)
  const block = css.slice(start, next === -1 ? undefined : next)
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '出现裸色值')
  assert.doesNotMatch(block, /\brgba?\(/, '出现裸 rgba')
  assert.doesNotMatch(block, /:\s*\d+ms\b/, '出现裸毫秒')
  assert.doesNotMatch(block, /font-size:\s*\d+px/, '出现裸 px 字号')
})
