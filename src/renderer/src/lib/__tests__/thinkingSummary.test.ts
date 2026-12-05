// 契约测试：思考过程折叠头的三块纯逻辑。
//
// 1. 摘要：取首条实质行、剥 Markdown 前缀、≤36 字；
// 2. 耗时：`4.2s`，非有限非负数一律 null（不显示 0.0s 冒充有耗时）；
// 3. 轻量 Markdown：只认列表 / 行内码 / 粗体，产出结构化 token 而不是 HTML。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { THINKING_SUMMARY_MAX, summarizeThinking, thinkingHeadline } from '../thinkingSummary.ts'
import { formatThinkingDuration } from '../thinkingDuration.ts'
import { parseInline, parseThinkingMarkdown } from '../thinkingMarkdown.ts'

// ---------------------------------------------------------------- 摘要

test('摘要：取第一条非空行，跳过空行与前导空白', () => {
  assert.equal(summarizeThinking('\n\n  先看目录结构\n再看依赖'), '先看目录结构')
  assert.equal(summarizeThinking('单行内容'), '单行内容')
})

test('摘要：剥掉标题 / 列表 / 引用前缀', () => {
  assert.equal(summarizeThinking('### 分析问题'), '分析问题')
  assert.equal(summarizeThinking('- 检查入口文件'), '检查入口文件')
  assert.equal(summarizeThinking('* 检查入口文件'), '检查入口文件')
  assert.equal(summarizeThinking('1. 先列清单'), '先列清单')
  assert.equal(summarizeThinking('2) 再核验'), '再核验')
  assert.equal(summarizeThinking('> 引用一句'), '引用一句')
  // 叠加前缀也要剥干净（引用里套标题）。
  assert.equal(summarizeThinking('> ## 深层标题'), '深层标题')
})

test('摘要：剥掉行内包裹符号，保留里面的字', () => {
  assert.equal(summarizeThinking('**重点**在这里'), '重点在这里')
  assert.equal(summarizeThinking('`read_text_file` 怎么用'), 'read_text_file 怎么用')
})

test('摘要：只有符号的行不算内容，继续找下一行', () => {
  assert.equal(summarizeThinking('---\n真正的第一句'), '真正的第一句')
  assert.equal(summarizeThinking('###\n- \n- 才轮到这句'), '才轮到这句')
})

test('摘要：超长截断到上限（含省略号），不切断代理对', () => {
  const long = '一'.repeat(100)
  const summary = summarizeThinking(long)!
  assert.equal([...summary].length, THINKING_SUMMARY_MAX)
  assert.ok(summary.endsWith('…'))
  // emoji 是代理对：按码点截断后不该出现半个字符。
  const emoji = '🐼'.repeat(60)
  const cut = summarizeThinking(emoji)!
  assert.equal([...cut].length, THINKING_SUMMARY_MAX)
  assert.equal(cut.includes('\uFFFD'), false)
})

test('摘要：空内容 / 全是空白 / 非字符串都返回 null', () => {
  assert.equal(summarizeThinking(''), null)
  assert.equal(summarizeThinking('   \n\n  '), null)
  assert.equal(summarizeThinking(null as unknown as string), null)
})

// ---------------------------------------------------------------- 耗时

test('耗时：一位小数 + s；缺省与非法值不显示', () => {
  assert.equal(formatThinkingDuration(4_200), '4.2s')
  assert.equal(formatThinkingDuration(0), '0.0s')
  assert.equal(formatThinkingDuration(89_999), '90.0s')
  assert.equal(formatThinkingDuration(undefined), null)
  assert.equal(formatThinkingDuration(null), null)
  assert.equal(formatThinkingDuration(Number.NaN), null)
  assert.equal(formatThinkingDuration(Number.POSITIVE_INFINITY), null)
  assert.equal(formatThinkingDuration(-1), null)
})

// ---------------------------------------------------------------- 折叠头

test('折叠头：流式中只说「思考中…」，不拼还不存在的耗时与摘要', () => {
  assert.equal(
    thinkingHeadline({ reasoning: '正在想', streaming: true, durationMs: 1_000 }),
    '思考中…'
  )
})

test('折叠头：结束后是「已思考 4.2s · 首行摘要」', () => {
  assert.equal(
    thinkingHeadline({ reasoning: '### 先看目录\n再看依赖', streaming: false, durationMs: 4_200 }),
    '已思考 4.2s · 先看目录'
  )
})

test('折叠头：缺耗时只给摘要，缺摘要只给耗时，都没有就不编', () => {
  assert.equal(
    thinkingHeadline({ reasoning: '先看目录', streaming: false }),
    '已思考 · 先看目录'
  )
  assert.equal(
    thinkingHeadline({ reasoning: '---', streaming: false, durationMs: 1_200 }),
    '已思考 1.2s'
  )
  assert.equal(thinkingHeadline({ reasoning: '---', streaming: false }), '已思考')
})

// ---------------------------------------------------------------- 轻量 Markdown

test('Markdown：无序列表合成一个 list，空行结束它', () => {
  const lines = parseThinkingMarkdown('- 第一项\n- 第二项\n\n普通段落')
  assert.equal(lines.length, 2)
  assert.equal(lines[0]!.kind, 'list')
  const list = lines[0] as Extract<typeof lines[number], { kind: 'list' }>
  assert.equal(list.ordered, false)
  assert.equal(list.items.length, 2)
  assert.equal(lines[1]!.kind, 'paragraph')
})

test('Markdown：有序列表保留起始序号', () => {
  const lines = parseThinkingMarkdown('3. 第三步\n4. 第四步')
  const list = lines[0] as Extract<typeof lines[number], { kind: 'list' }>
  assert.equal(list.kind, 'list')
  assert.equal(list.ordered, true)
  assert.equal(list.start, 3)
  assert.equal(list.items.length, 2)
})

test('Markdown：有序与无序相邻时不合并成一个列表', () => {
  const lines = parseThinkingMarkdown('- 无序\n1. 有序')
  assert.equal(lines.length, 2)
  assert.equal((lines[0] as Extract<typeof lines[0], { kind: 'list' }>).ordered, false)
  assert.equal((lines[1] as Extract<typeof lines[1], { kind: 'list' }>).ordered, true)
})

test('Markdown：行内码与粗体各自成 token，其余是 text', () => {
  const inlines = parseInline('先读 `a.ts` 再看 **重点** 部分')
  assert.deepEqual(
    inlines.map((item) => item.kind),
    ['text', 'code', 'text', 'strong', 'text']
  )
  assert.equal(inlines[1]!.text, 'a.ts')
  assert.equal(inlines[3]!.text, '重点')
})

test('Markdown：行内码里的星号不当粗体（先切 code 再切 strong）', () => {
  const inlines = parseInline('`a**b`')
  assert.deepEqual(inlines, [{ kind: 'code', text: 'a**b' }])
})

test('Markdown：未闭合的标记按普通文本处理，不吞字', () => {
  // 流式输出经常只打了半边，此时不能把后半段全变成粗体。
  assert.deepEqual(parseInline('**未闭合的粗体'), [{ kind: 'text', text: '**未闭合的粗体' }])
  assert.deepEqual(parseInline('`未闭合的代码'), [{ kind: 'text', text: '`未闭合的代码' }])
})

test('Markdown：空输入返回空数组，不产出空段落', () => {
  assert.deepEqual(parseThinkingMarkdown(''), [])
  assert.deepEqual(parseThinkingMarkdown('   \n\n '), [])
})
