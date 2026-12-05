// lib/thinkingMarkdown —— 思考折叠区用的「轻量 Markdown」行解析（纯函数）。
//
// 为什么不用完整的 Markdown 渲染器：思考内容是模型的草稿，出现表格、图片、
// HTML 的概率远低于列表与行内码；上完整解析器会把折叠区变成一个需要安全
// 审计的入口（原始 HTML）。这里只认四种结构，产出结构化 token，由组件按
// React 元素渲染——不拼 HTML 字符串，天然没有注入面。
//
// 支持：有序列表、无序列表、行内代码 `code`、粗体 **text**，其余按普通段落。
export type ThinkingInline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }

export type ThinkingLine =
  | { kind: 'paragraph'; inlines: ThinkingInline[] }
  | { kind: 'list'; ordered: boolean; start: number; items: ThinkingInline[][] }

/**
 * 把一段思考文本切成「段落 / 列表」行模型。
 *
 * 连续的同类型列表项合成一个 list，避免每项单独一个 `<ul>`（视觉上会是
 * 一堆互不相连的单行列表）。空行结束当前列表。
 */
export function parseThinkingMarkdown(reasoning: string): ThinkingLine[] {
  if (typeof reasoning !== 'string' || reasoning.trim() === '') {
    return []
  }
  const lines: ThinkingLine[] = []
  let currentList: Extract<ThinkingLine, { kind: 'list' }> | null = null

  const flushList = (): void => {
    if (currentList !== null) {
      lines.push(currentList)
      currentList = null
    }
  }

  for (const rawLine of reasoning.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') {
      flushList()
      continue
    }

    const unordered = /^[-*+]\s+(.*)$/.exec(line)
    if (unordered) {
      if (currentList === null || currentList.ordered) {
        flushList()
        currentList = { kind: 'list', ordered: false, start: 1, items: [] }
      }
      currentList.items.push(parseInline(unordered[1] ?? ''))
      continue
    }

    const ordered = /^(\d{1,3})[.)]\s+(.*)$/.exec(line)
    if (ordered) {
      if (currentList === null || !currentList.ordered) {
        flushList()
        currentList = {
          kind: 'list',
          ordered: true,
          start: Number(ordered[1] ?? 1),
          items: []
        }
      }
      currentList.items.push(parseInline(ordered[2] ?? ''))
      continue
    }

    flushList()
    lines.push({ kind: 'paragraph', inlines: parseInline(line) })
  }

  flushList()
  return lines
}

/**
 * 行内解析：`code` 与 **bold**。
 *
 * 先切行内码再切粗体：行内码里的星号应当原样保留（`` `a**b` `` 不是粗体）。
 * 未闭合的标记按普通文本处理——模型流式输出时经常只打了半边。
 */
export function parseInline(text: string): ThinkingInline[] {
  const out: ThinkingInline[] = []
  let rest = text

  while (rest !== '') {
    const code = /`([^`]+)`/.exec(rest)
    if (code !== null && code.index >= 0) {
      pushText(out, rest.slice(0, code.index))
      out.push({ kind: 'code', text: code[1] ?? '' })
      rest = rest.slice(code.index + code[0].length)
      continue
    }
    break
  }
  pushTextWithStrong(out, rest)
  return out
}

function pushTextWithStrong(out: ThinkingInline[], text: string): void {
  let rest = text
  while (rest !== '') {
    const bold = /\*\*([^*]+)\*\*/.exec(rest)
    if (bold === null || bold.index < 0) {
      pushText(out, rest)
      return
    }
    pushText(out, rest.slice(0, bold.index))
    out.push({ kind: 'strong', text: bold[1] ?? '' })
    rest = rest.slice(bold.index + bold[0].length)
  }
}

function pushText(out: ThinkingInline[], text: string): void {
  if (text !== '') {
    out.push({ kind: 'text', text })
  }
}
