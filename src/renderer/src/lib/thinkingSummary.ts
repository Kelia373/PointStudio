// lib/thinkingSummary —— 思考过程的首行摘要（纯函数）。
//
// 折叠头要显示 `已思考 4.2s · <首行主题>`，主题必须短到不把折叠头撑开。
// 单独成文件的原因：正则剥 Markdown 前缀这种活儿最容易写成「差不多就对」，
// 写进组件里就没法穷举边界。
import { formatThinkingDuration } from './thinkingDuration.ts'
/** 摘要上限。超过就截断加省略号——折叠头只有一行。 */
export const THINKING_SUMMARY_MAX = 36

/**
 * 取思考内容里第一条有实质内容的行，去掉 Markdown 前缀后截断。
 *
 * 去掉的前缀（模型很爱在思考开头写这些）：
 * - 标题井号：`### 分析问题`
 * - 列表符：`- ` / `* ` / `1. ` / `1) `
 * - 引用：`> `
 * - 粗体 / 行内码的包裹符号（保留里面的字）
 *
 * 都是空的（或只有符号）时返回 null，让调用方决定不显示摘要，而不是显示一个「·」。
 */
export function summarizeThinking(reasoning: string): string | null {
  if (typeof reasoning !== 'string' || reasoning.trim() === '') {
    return null
  }
  for (const rawLine of reasoning.split(/\r?\n/)) {
    const text = stripMarkdownPrefix(rawLine)
    if (text === '') {
      continue
    }
    return truncateSummary(text)
  }
  return null
}

/** 剥掉行首的 Markdown 结构符号；只处理「行首」，不动行内内容。 */
function stripMarkdownPrefix(line: string): string {
  let text = line.trim()
  // 引用与标题可以叠加（`> ## 标题`），所以循环剥。
  for (let guard = 0; guard < 4; guard += 1) {
    const before = text
    text = text
      .replace(/^>\s*/, '')
      .replace(/^#{1,6}\s*/, '')
      .replace(/^([-*+]|\d{1,2}[.)])\s+/, '')
      .trim()
    if (text === before) {
      break
    }
  }
  // 行内包裹符号：`**粗体**` / `` `代码` `` / `*斜体*`。
  text = text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/^[*_](.+?)[*_]$/, '$1')
    .trim()
  // 只剩符号（例如一行全是 `---`）不算内容。
  if (text === '' || /^[-*_=~#>\s]+$/.test(text)) {
    return ''
  }
  return text
}

/** 截断到上限；被截断时补省略号，且保证总长（含省略号）不超过上限。 */
function truncateSummary(text: string): string {
  const chars = [...text]
  if (chars.length <= THINKING_SUMMARY_MAX) {
    return text
  }
  return `${chars.slice(0, THINKING_SUMMARY_MAX - 1).join('')}…`
}

/**
 * 折叠头文案。
 *
 * 流式思考阶段只写「思考中…」——此时还没有耗时，也没有稳定摘要；
 * 结束后给「已思考 4.2s · 摘要」，摘要拿不到就只给时长，不硬凑主题。
 */
export function thinkingHeadline(input: {
  reasoning: string
  streaming: boolean
  durationMs?: number
}): string {
  if (input.streaming) {
    return '思考中…'
  }
  const duration = formatThinkingDuration(input.durationMs)
  const summary = summarizeThinking(input.reasoning)
  if (duration === null && summary === null) {
    return '已思考'
  }
  if (duration === null) {
    return `已思考 · ${summary}`
  }
  if (summary === null) {
    return `已思考 ${duration}`
  }
  return `已思考 ${duration} · ${summary}`
}
