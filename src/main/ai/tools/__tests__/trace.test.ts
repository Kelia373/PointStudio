// 契约测试：工具调用轨迹的预览截断。
//
// 这一层守着两个真实的爆炸点：
// 1. 模型/工具把整份文件塞进入参或输出 → 单条 IPC 事件涨到 MB 级；
// 2. 按 UTF-16 下标切字符串会把 emoji 切成两半 → 界面出现替换字符。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  TRACE_PREVIEW_LIMIT,
  TRACE_TARGET_LIMIT,
  clipPreview,
  deriveToolTarget,
  previewToolInput,
  sanitizeTrace
} from '../trace.ts'

test('截断：未超限原样返回，超限后补「已截断 N 字」说明', () => {
  assert.equal(clipPreview('short'), 'short')
  const long = 'a'.repeat(TRACE_PREVIEW_LIMIT + 10)
  const clipped = clipPreview(long)!
  assert.ok(clipped.startsWith('a'.repeat(TRACE_PREVIEW_LIMIT)))
  assert.match(clipped, /已截断 10 字/)
})

test('截断：按码点切，不产生半个 emoji', () => {
  const emoji = '🐼'.repeat(TRACE_PREVIEW_LIMIT + 5)
  const clipped = clipPreview(emoji, 10)!
  assert.equal(clipped.includes('\uFFFD'), false, '不该出现替换字符')
  // 保留的前 10 个码点都是完整熊猫。
  assert.equal([...clipped.split('\n')[0]!].length, 10)
})

test('截断：null / undefined / 非字符串一律 undefined，不写空串', () => {
  assert.equal(clipPreview(null), undefined)
  assert.equal(clipPreview(undefined), undefined)
  assert.equal(clipPreview(123 as unknown as string), undefined)
})

test('target：按 路径 > 名称 > 查询词 的顺序取，且用更短的上限', () => {
  assert.equal(deriveToolTarget({ path: 'src/a.ts' }), 'src/a.ts')
  assert.equal(deriveToolTarget({ relativePath: 'src/b.ts', path: 'x' }), 'x')
  assert.equal(deriveToolTarget({ query: '登录 修复' }), '登录 修复')
  assert.equal(deriveToolTarget({ nothing: 1 }), undefined)
  assert.equal(deriveToolTarget(null), undefined)
  assert.equal(deriveToolTarget('plain string'), undefined)
  // 超长 target 会被压到 TRACE_TARGET_LIMIT 以内（它出现在折叠的单行里）。
  const longPath = `src/${'x'.repeat(500)}.ts`
  const target = deriveToolTarget({ path: longPath })!
  assert.ok([...target.split('\n')[0]!].length <= TRACE_TARGET_LIMIT)
})

test('入参预览：JSON 格式化；循环引用不抛', () => {
  assert.match(previewToolInput({ a: 1 })!, /\n/, '应带缩进')
  const circular: Record<string, unknown> = {}
  circular['self'] = circular
  assert.doesNotThrow(() => previewToolInput(circular))
  assert.equal(previewToolInput(undefined), undefined)
})

test('收敛：截断全部自由文本，且不把 undefined 写成显式字段', () => {
  const trace = sanitizeTrace({
    id: 't1',
    name: 'read_text_file',
    status: 'success',
    target: 'a.ts',
    input: 'x'.repeat(TRACE_PREVIEW_LIMIT + 100),
    output: 'y'.repeat(TRACE_PREVIEW_LIMIT + 100),
    durationMs: 12
  })
  assert.match(trace.input!, /已截断/)
  assert.match(trace.output!, /已截断/)
  assert.equal('error' in trace, false, '没有 error 就不该出现这个键')
  assert.equal(trace.durationMs, 12)
})
