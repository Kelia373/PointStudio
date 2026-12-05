// 契约测试：工具调用过程组件（结构守卫）。
//
// expect-3 要求「流式 running → success/failed 状态推进」与「按 id 原地更新」
// 真贯通。归约逻辑在 lib/__tests__/planRunState.test.ts 里逐条钉住；
// 这里守组件侧的三件事：数据只来自 DTO、三种状态都有可见区分、样式零裸值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../ToolCallList.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')
const panel = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

test('数据只来自 DTO：没有调用就返回 null，不造假行', () => {
  const code = withoutComments(src)
  assert.match(code, /if \(calls\.length === 0\) \{\s*return null/, '空数组必须不渲染')
  // 不能内置任何「示例调用」。
  for (const fake of ['read_text_file', '示例', 'sample']) {
    assert.equal(
      code.includes(`name: '${fake}'`),
      false,
      `不该内置假数据：${fake}`
    )
  }
})

test('三种状态都有可区分的外观（运行中脉冲 / 成功绿 / 失败红）', () => {
  const code = withoutComments(src)
  assert.ok(code.includes('toolcall--${call.status}'), '行上要带状态类')
  assert.ok(code.includes("running: '运行中'"))
  assert.ok(code.includes("success: '成功'"))
  assert.ok(code.includes("failed: '失败'"))
  for (const tone of ['running', 'success', 'failed']) {
    assert.ok(css.includes(`.toolcall__dot--${tone}`), `缺少 ${tone} 状态点样式`)
  }
  // 运行中才脉冲。
  const running = css.slice(css.indexOf('.toolcall__dot--running'))
  assert.match(running.slice(0, 200), /animation:/, '运行中要有脉冲')
  const success = css.slice(css.indexOf('.toolcall__dot--success'))
  assert.doesNotMatch(success.slice(0, 120), /animation:/, '成功后不该继续动')
})

test('单行折叠形态包含：工具名 · target · 耗时 · 状态', () => {
  const code = withoutComments(src)
  for (const part of ['toolcall__name', 'toolcall__target', 'toolcall__duration', 'toolcall__status']) {
    assert.ok(code.includes(part), `折叠行缺少 ${part}`)
  }
  // 没有耗时/没有 target 时不该渲染空壳（用条件渲染而不是占位符）。
  assert.match(code, /call\.target !== undefined \?/, 'target 缺省时不渲染')
  assert.match(code, /typeof call\.durationMs === 'number' \?/, '耗时缺省时不渲染')
})

test('展开区：入参 / 输出 / 报错各自成块，等宽字体，带导引竖线', () => {
  const code = withoutComments(src)
  assert.ok(code.includes('toolcall__guide'), '展开区用导引容器')
  assert.ok(code.includes("label: '入参'"))
  assert.ok(code.includes("label: '输出'"))
  assert.ok(code.includes("label: '错误'"))
  assert.ok(code.includes('toolcall__pre'), '明细用 pre')

  const pre = css.slice(css.indexOf('.toolcall__pre'))
  assert.match(pre.slice(0, 220), /font-family:\s*var\(--mono\)/, '明细要等宽')
  const guide = css.slice(css.indexOf('.toolcall__guide'))
  assert.match(guide.slice(0, 200), /border-left:\s*2px solid var\(--border\)/, '左侧 2px 导引线')
})

test('无可展开内容时按钮禁用，避免点出空面板', () => {
  const code = withoutComments(src)
  assert.match(code, /disabled=\{details\.length === 0\}/)
})

test('ChatPanel 把工具调用挂在计划旁边，且不塞进消息气泡', () => {
  const code = withoutComments(panel)
  assert.ok(code.includes('ToolCallList'), 'ChatPanel 必须渲染 ToolCallList')
  assert.ok(code.includes('planRun?.toolCalls'), '数据来自 planRun.toolCalls')
  // 按 Q1 的结论：这块是「计划执行过程」，与消息气泡正交。
  const bubble = withoutComments(
    readFileSync(new URL('../MessageBubble.tsx', import.meta.url), 'utf8')
  )
  assert.equal(bubble.includes('ToolCallList'), false, '工具调用不该塞进消息气泡')
})

test('样式：零裸色值 / 零裸毫秒 / 零裸 px 字号', () => {
  // 只扫本单新增的工具调用块：从 .plan-tools 到下一个顶层注释块为止。
  // 它是本单新增内容的最后一段；再往后是仓库既有样式，不属于本次改动。
  const start = css.indexOf('.plan-tools {')
  assert.ok(start > 0, '缺少工具调用样式块')
  const next = css.indexOf('/*', start + 1)
  const block = css.slice(start, next === -1 ? undefined : next)
  assert.ok(block.length > 0)
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '出现裸色值')
  assert.doesNotMatch(block, /\brgba?\(/, '出现裸 rgba')
  assert.doesNotMatch(block, /:\s*\d+ms\b/, '出现裸毫秒')
  assert.doesNotMatch(block, /font-size:\s*\d+px/, '出现裸 px 字号')
})
