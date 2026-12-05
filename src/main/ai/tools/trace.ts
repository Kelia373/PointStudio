// ai/tools/trace —— 工具调用轨迹的「安全预览」（纯函数）。
//
// 主进程要把工具调用的入参/输出送到渲染层并落盘，这两处都有体积上限：
// 一次 read_text_file 的输出可能是整个文件，模型的一次 search 参数可能带
// 几十条 query。原样过 IPC 的后果是界面卡死、磁盘上的消息 JSON 膨胀。
//
// 所以截断是**收缩口**：只在这里做，调用方不再自己 slice。
import type { ToolCallTraceDto } from '../../../shared/types/ipc.ts'

/** 单字段预览上限（字符数）。够看清「是什么」，又不至于撑爆一条事件。 */
export const TRACE_PREVIEW_LIMIT = 2_000

/** target 更短：它只出现在折叠后的单行里。 */
export const TRACE_TARGET_LIMIT = 120

/**
 * 截断到 limit 字符（按码点，不切代理对），被截断时补一行说明。
 *
 * 补说明而不是只加省略号：读的人要知道「后面还有」，否则会以为工具只返回了这么多。
 */
export function clipPreview(value: string | null | undefined, limit = TRACE_PREVIEW_LIMIT): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const chars = [...value]
  if (chars.length <= limit) {
    return value
  }
  const kept = chars.slice(0, limit).join('')
  const dropped = chars.length - limit
  return `${kept}\n…（已截断 ${dropped} 字）`
}

/** 从入参里挑一个「最像对象」的值做 target 摘要；挑不到就 undefined。 */
export function deriveToolTarget(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return undefined
  }
  const record = input as Record<string, unknown>
  // 按「最能说明动了什么」的顺序找：路径 > 名称 > 查询词。
  for (const key of ['path', 'relativePath', 'file', 'filePath', 'name', 'query', 'q', 'url']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return clipPreview(value.trim(), TRACE_TARGET_LIMIT)
    }
  }
  return undefined
}

/** 入参 → 可读 JSON 预览。序列化失败（循环引用）时退回 String()，不抛。 */
export function previewToolInput(input: unknown): string | undefined {
  if (input === undefined) {
    return undefined
  }
  try {
    return clipPreview(JSON.stringify(input, null, 2))
  } catch {
    return clipPreview(String(input))
  }
}

/**
 * 收敛一条轨迹：截断所有自由文本，并且不把 undefined 写成显式 undefined 字段。
 *
 * `status` 由调用方给，这里只做「长度与形状」的收尾。
 */
export function sanitizeTrace(trace: ToolCallTraceDto): ToolCallTraceDto {
  return {
    id: trace.id,
    name: trace.name,
    status: trace.status,
    ...(trace.target === undefined ? {} : { target: clipPreview(trace.target, TRACE_TARGET_LIMIT) }),
    ...(trace.durationMs === undefined ? {} : { durationMs: trace.durationMs }),
    ...(trace.input === undefined ? {} : { input: clipPreview(trace.input) }),
    ...(trace.output === undefined ? {} : { output: clipPreview(trace.output) }),
    ...(trace.error === undefined ? {} : { error: clipPreview(trace.error) })
  }
}
