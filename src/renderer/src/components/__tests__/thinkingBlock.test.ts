// 契约测试：思考过程折叠块（结构守卫）。
//
// 纯逻辑（摘要 / 耗时 / Markdown）在 lib/__tests__/thinkingSummary.test.ts 里
// 逐条钉住了；这里只守「组件有没有把这些逻辑用对」以及三条交互规则。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../ThinkingBlock.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

test('expect-2：折叠头走统一文案函数，不在组件里拼「已深度思考」', () => {
  const code = withoutComments(src)
  assert.ok(code.includes('thinkingHeadline'), '必须用 thinkingHeadline 生成折叠头')
  assert.equal(code.includes('已深度思考'), false, '旧文案已废弃')
  assert.equal(code.includes(' 秒'), false, '耗时统一成 s，不再写「秒」')
})

test('expect-2：流式默认展开 → 正文到达自动收起', () => {
  const code = withoutComments(src)
  // 初始值跟随 streamingReasoning。
  assert.match(code, /useState\(streamingReasoning\)/, '初始展开态跟随流式状态')
  // streamingReasoning 变化时同步（受 manual 守门）。
  assert.match(
    code,
    /if \(manual\.current\) \{\s*return\s*\}[\s\S]{0,80}setOpen\(streamingReasoning\)/,
    '流式状态变化要同步展开态，但手动之后不覆盖'
  )
})

test('expect-2：用户手动点过之后，本次流式期间不被自动状态覆盖', () => {
  const code = withoutComments(src)
  assert.ok(code.includes('manual.current = true'), '点击要置 manual')
  // manual 一旦置位就只在依赖变化时被「跳过」，不会被重置回 false。
  const setFalse = /manual\.current\s*=\s*false/.test(code)
  assert.equal(setFalse, false, 'manual 不该被重置，否则又会被自动收起')
})

test('expect-2：展开区复用仓库既有的 2px 导引竖线，不另造一套', () => {
  // 仓库原本就有 .thinking__body（含 border-left 2px + --line-strong）。
  // 这里守的是「没有重复定义第二份 .thinking* 样式」——重复会让后者覆盖前者，
  // 把 --line-strong 静默降级成 --border。
  const bodies = css.match(/^\.thinking__body \{/gm) ?? []
  assert.equal(bodies.length, 1, '.thinking__body 只允许一处定义')

  const body = css.slice(css.indexOf('.thinking__body {'))
  assert.match(
    body.slice(0, 220),
    /border-left:\s*2px solid var\(--line-strong\)/,
    '沿用原有导引竖线（--line-strong），不要降级成 --border'
  )
  // 组件直接渲染进 .thinking__body，不再套一层 .thinking__guide。
  assert.equal(src.includes('thinking__guide'), false, '不该多包一层 guide 容器')
})

test('expect-2：展开区支持列表 / 行内码 / 粗体，且不拼 HTML 字符串', () => {
  const code = withoutComments(src)
  assert.ok(code.includes('parseThinkingMarkdown'), '走轻量 Markdown 解析')
  assert.ok(code.includes("line.ordered ? 'ol' : 'ul'"), '有序 / 无序列表')
  assert.ok(code.includes('thinking__code'), '行内码')
  assert.ok(code.includes('thinking__strong'), '粗体')
  // 思考内容是模型输出：绝不能走 dangerouslySetInnerHTML。
  assert.equal(code.includes('dangerouslySetInnerHTML'), false, '不能用原始 HTML 渲染模型输出')
})

test('expect-2：无外框（不加 border 容器）', () => {
  const block = css.slice(css.indexOf('.thinking {'))
  const head = block.slice(0, 240)
  assert.doesNotMatch(head, /border:\s*1px/, '折叠块外壳不该有边框')
})
