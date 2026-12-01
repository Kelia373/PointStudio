// lib/workspaceTabs —— 浏览器式多 Tab 的纯状态层。
//
// 为什么单独抽出来：开/关 Tab、剔除已删会话、持久化这几件事都是纯数据变换，
// 组件里做就没法测。localStorage 读写也包在这里，并且全程容错（坏数据当空处理）。
export interface WorkspaceTabsState {
  /** 已打开的会话 id，保持打开顺序。 */
  openIds: string[]
  /** 当前激活的会话 id；不在 openIds 里时视为没有激活项。 */
  activeId: string | null
}

export const WORKSPACE_TABS_KEY = 'pointstudio.workspaceTabs'

const MAX_TABS = 12

/** 打开一个 Tab：已存在则只切换激活，不重复加入。 */
export function openTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  if (id === '') {
    return state
  }
  const openIds = state.openIds.includes(id)
    ? state.openIds
    : [...state.openIds, id].slice(-MAX_TABS)
  return { openIds, activeId: id }
}

/**
 * 关闭一个 Tab：**只关标签，不删会话**。
 * 关的是当前激活项时，切到它的相邻标签（优先右边，没有就左边）。
 */
export function closeTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.openIds.indexOf(id)
  if (index < 0) {
    return state
  }
  const openIds = state.openIds.filter((item) => item !== id)
  if (state.activeId !== id) {
    return { openIds, activeId: state.activeId }
  }
  const neighbour = openIds[index] ?? openIds[index - 1] ?? null
  return { openIds, activeId: neighbour }
}

/** 会话被删除后同步剔除对应标签。 */
export function reconcileTabs(
  state: WorkspaceTabsState,
  existingIds: ReadonlySet<string> | readonly string[]
): WorkspaceTabsState {
  const known = existingIds instanceof Set ? existingIds : new Set(existingIds)
  const openIds = state.openIds.filter((id) => known.has(id))
  const activeId =
    state.activeId !== null && openIds.includes(state.activeId)
      ? state.activeId
      : (openIds[openIds.length - 1] ?? null)
  if (openIds.length === state.openIds.length && activeId === state.activeId) {
    return state
  }
  return { openIds, activeId }
}

/** 从 localStorage 读；任何异常或坏形状都退回空状态。 */
export function loadTabsState(storage?: Pick<Storage, 'getItem'>): WorkspaceTabsState {
  const empty: WorkspaceTabsState = { openIds: [], activeId: null }
  try {
    const raw = storage?.getItem(WORKSPACE_TABS_KEY)
    if (raw === undefined || raw === null || raw === '') {
      return empty
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return empty
    }
    const record = parsed as Record<string, unknown>
    const openIds = Array.isArray(record['openIds'])
      ? record['openIds'].filter((item): item is string => typeof item === 'string' && item !== '')
      : []
    const activeId =
      typeof record['activeId'] === 'string' && openIds.includes(record['activeId'])
        ? record['activeId']
        : (openIds[openIds.length - 1] ?? null)
    return { openIds, activeId }
  } catch {
    return empty
  }
}

/** 写入 localStorage；存不下（配额 / 隐私模式）就算了，不影响功能。 */
export function saveTabsState(
  state: WorkspaceTabsState,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    storage?.setItem(WORKSPACE_TABS_KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时静默降级：Tab 只在本次会话内有效。
  }
}
