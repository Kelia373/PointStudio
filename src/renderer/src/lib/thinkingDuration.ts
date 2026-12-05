// lib/thinkingDuration —— 思考耗时的展示格式（纯函数）。
//
// 施工单要求 `已思考 4.2s`：一位小数 + `s`。旧实现写的是「4.2 秒」，
// 中英混排时「秒」比「s」更占宽，折叠头会被挤掉摘要，所以统一成 s。
// 单独成文件是因为「负数 / 缺省 / 超大值怎么显示」需要逐条钉住。
/** 耗时 → `4.2s`；不是有限非负数就返回 null（不猜、也不显示 0.0s 冒充有耗时）。 */
export function formatThinkingDuration(durationMs: number | undefined | null): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null
  }
  return `${(durationMs / 1000).toFixed(1)}s`
}
