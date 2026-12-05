// lib/durationText —— 工具耗时 / 相对时间的展示格式（纯函数）。
//
// 单独成文件的两个理由：
// 1. 进位边界容易写错（见 formatToolDuration 的注释），写进组件就没法穷举；
// 2. 思考块与工具调用块都要用同一套口径，避免两处各写一份慢慢分叉。

/**
 * 毫秒 → `0.4s` / `12s` / `1m05s`；只做展示，不参与任何计算。
 *
 * 进位必须先算整秒再拆分钟：若先 `floor(ms / 60000)` 取分钟、再对余数四舍五入，
 * 119_500ms 会得到 `1m60s`（余下 59.5 秒进位成 60）。这里先整体四舍五入到整秒，
 * 再拆分钟与秒，秒数永远落在 0..59。
 */
export function formatToolDuration(ms: number): string {
  if (ms < 1_000) {
    return `${(ms / 1_000).toFixed(1)}s`
  }
  const totalSeconds = Math.round(ms / 1_000)
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}

/**
 * 最近活跃时间 → `2m` / `5h` / `3d`。
 *
 * 列表里精确到秒没有意义，反而让眼睛一直去读。时间不可解析或来自未来时
 * 返回 null（不显示），绝不编一个数字。
 */
export function formatRelativeAge(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) {
    return null
  }
  const at = Date.parse(iso)
  if (Number.isNaN(at)) {
    return null
  }
  const diff = nowMs - at
  if (diff < 0) {
    return null
  }
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) {
    return 'now'
  }
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours}h`
  }
  return `${Math.floor(hours / 24)}d`
}
