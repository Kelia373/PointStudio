// lib/sidebarSplit —— Agent Bench 与 Project 之间的可拖拽分隔条比例。
//
// 只做两件事：把比例夹在安全区间（两边都有最小高度、底部设置不被挤出），
// 以及在 localStorage 里记住它。
export const SIDEBAR_SPLIT_KEY = 'pointstudio.sidebarSplit'

/** 默认比例：Agent Bench 占可用高度的 60%。 */
export const DEFAULT_SIDEBAR_RATIO = 0.6

/** 上下各留 20%：任何一边都不能被拖没，否则用户会以为那一块消失了。 */
export const MIN_SIDEBAR_RATIO = 0.2
const MAX_SIDEBAR_RATIO = 0.8

export function clampSidebarRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return DEFAULT_SIDEBAR_RATIO
  }
  return Math.min(MAX_SIDEBAR_RATIO, Math.max(MIN_SIDEBAR_RATIO, ratio))
}

export function loadSidebarRatio(storage?: Pick<Storage, 'getItem'>): number {
  try {
    const raw = storage?.getItem(SIDEBAR_SPLIT_KEY)
    if (raw === undefined || raw === null || raw === '') {
      return DEFAULT_SIDEBAR_RATIO
    }
    return clampSidebarRatio(Number(raw))
  } catch {
    return DEFAULT_SIDEBAR_RATIO
  }
}

export function saveSidebarRatio(
  ratio: number,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    storage?.setItem(SIDEBAR_SPLIT_KEY, String(clampSidebarRatio(ratio)))
  } catch {
    // 存不下就算了：下次启动回到默认比例。
  }
}
