// lib/splitView —— 主副画布的状态机（纯函数）。
//
// 中栏最多同时存在两张画布：左 = 主画布（.pane--main），右 = 副画布（.secondary）。
// 副画布既能并排看另一条会话，也能切到注册表里的功能页，还可以当一张临时
// Markdown 草稿纸，或把 Points Board 摊成横向架构树。状态全部放在这个纯对象里，
// 组件只做渲染与转发，方便单测，也方便以后换成主进程持久化。
import type { ConversationDto } from '../../../shared/types/ipc.ts'

export type SecondaryPaneKind = 'session' | 'page' | 'markdown' | 'trace' | 'points'

export interface SplitPaneState {
  enabled: boolean
  kind: SecondaryPaneKind
  /** kind === 'session' 时的会话 id。 */
  sessionId: string | null
  /** kind === 'page' 时的注册表页面 id（如 'board' | 'prompts'）。 */
  pageId: string
  /** kind === 'trace' 时聚焦的任务链 id。 */
  traceMissionId: string | null
  /** kind === 'markdown' 时的编辑器草稿内容。 */
  markdownText: string
  /** 左窗格宽度占比，钳制在 [0.25, 0.75]，默认 0.5。 */
  ratio: number
}

/**
 * 画布级状态：在主副画布之上补一个「Points Board 正占用主画布」的标志。
 *
 * 展开 Points Board 时不再弹全屏覆盖层，而是**占用一张画布**：
 * 只有主画布时占用主画布（左右两栏保持可见），已开副画布时占用副画布。
 * 两个标志放在同一个纯对象里，避免「副画布开着 points、主画布也自己开一张」这种双占。
 */
export interface CanvasBoardState extends SplitPaneState {
  /** true = Points Board 占着主画布（此时副画布一定是关闭的）。 */
  primaryBoardOpen: boolean
}

export const SPLIT_MIN_RATIO = 0.25
export const SPLIT_MAX_RATIO = 0.75
export const SPLIT_DEFAULT_RATIO = 0.5
export const SPLIT_DEFAULT_PAGE_ID = 'board'
export const SPLIT_STORAGE_KEY = 'pointstudio.splitView'
export const SPLIT_MARKDOWN_KEY = 'pointstudio.splitMarkdown'
export const SPLIT_PRIMARY_BOARD_KEY = 'pointstudio.primaryBoardOpen'

export function createSplitState(): SplitPaneState {
  return {
    enabled: false,
    kind: 'session',
    sessionId: null,
    pageId: SPLIT_DEFAULT_PAGE_ID,
    traceMissionId: null,
    markdownText: '',
    ratio: SPLIT_DEFAULT_RATIO
  }
}

export function createCanvasState(): CanvasBoardState {
  return { ...createSplitState(), primaryBoardOpen: false }
}

function isKind(value: unknown): value is SecondaryPaneKind {
  return (
    value === 'session' ||
    value === 'page' ||
    value === 'markdown' ||
    value === 'trace' ||
    value === 'points'
  )
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return SPLIT_DEFAULT_RATIO
  }
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, ratio))
}

/** 开关副画布的基础形态；显式给 enabled 时是「设为」，不给是「切换」。
 *  板子占用等画布级语义走 toggleSecondaryCanvas，不要在这里叠加。 */
export function toggleSplitPane<T extends SplitPaneState>(state: T, enabled?: boolean): T {
  const next = enabled ?? !state.enabled
  return next === state.enabled ? state : { ...state, enabled: next }
}

export function setSplitRatio<T extends SplitPaneState>(state: T, ratio: number): T {
  const next = clampSplitRatio(ratio)
  return next === state.ratio ? state : { ...state, ratio: next }
}

/** 切换副画布的形态或目标；内容没变就复用原对象，避免无谓重渲染。 */
export function setSecondaryTarget<T extends SplitPaneState>(
  state: T,
  patch: Partial<Pick<SplitPaneState, 'kind' | 'sessionId' | 'pageId' | 'traceMissionId'>>
): T {
  let changed = false
  if (patch.kind !== undefined && patch.kind !== state.kind) {
    changed = true
  }
  if (patch.sessionId !== undefined && patch.sessionId !== state.sessionId) {
    changed = true
  }
  if (patch.pageId !== undefined && patch.pageId !== state.pageId) {
    changed = true
  }
  if (patch.traceMissionId !== undefined && patch.traceMissionId !== state.traceMissionId) {
    changed = true
  }
  if (!changed) {
    return state
  }
  return {
    ...state,
    kind: patch.kind ?? state.kind,
    sessionId: patch.sessionId !== undefined ? patch.sessionId : state.sessionId,
    pageId: patch.pageId ?? state.pageId,
    traceMissionId:
      patch.traceMissionId !== undefined ? patch.traceMissionId : state.traceMissionId
  }
}

/**
 * 会话被删掉（或还没选）时给副画布兜一个可用会话：
 * 优先挑「不是主窗格那条」，实在没有就退回第一条，全局没有就置空。
 */
export function reconcileSplitSession<T extends SplitPaneState>(
  state: T,
  sessions: ConversationDto[],
  primarySessionId: string | null
): T {
  if (state.kind !== 'session') {
    return state
  }
  // 用户主动选的「空」保持为空：不要在下一次会话列表刷新时偷偷填一条回去
  if (state.sessionId === null) {
    return state
  }
  if (sessions.some((session) => session.id === state.sessionId)) {
    return state
  }
  const fallback =
    sessions.find((session) => session.id !== primarySessionId) ?? sessions[0] ?? null
  const nextId = fallback ? fallback.id : null
  return nextId === state.sessionId ? state : { ...state, sessionId: nextId }
}

/**
 * 展开 Points Board：它占一张画布，而不是盖住整个中栏。
 *
 * - 只有主画布（split 关闭）→ 占用主画布，左右两栏照常可见；
 * - 已开副画布 → 占用副画布，主画布的对话原样保留。
 *
 * 这样「看架构树」和「继续聊」不再互斥，也不需要全屏遮罩。
 */
export function openPointsBoardInCanvas(state: CanvasBoardState): CanvasBoardState {
  if (!state.enabled) {
    return state.primaryBoardOpen ? state : { ...state, primaryBoardOpen: true }
  }
  if (state.kind === 'points' && !state.primaryBoardOpen) {
    return state
  }
  return { ...state, kind: 'points', primaryBoardOpen: false }
}

/**
 * 开关副画布。三件事必须一起处理，否则会出现「两张画布都显示 Points Board」：
 * 1. 主画布正被 Points Board 占着时开副画布 → 板子迁进副画布，主画布恢复对话；
 * 2. 首次开副画布时给一个兜底会话（调用方传入），保持原有的可用性；
 * 3. 关副画布时一并清掉主画布的占用标记，回到「一张对话主画布」。
 */
export function toggleSecondaryCanvas(
  state: CanvasBoardState,
  fallbackSessionId: string | null,
  force?: boolean
): CanvasBoardState {
  const next = force ?? !state.enabled
  if (!next) {
    if (!state.enabled && !state.primaryBoardOpen) {
      return state
    }
    return { ...state, enabled: false, primaryBoardOpen: false }
  }
  // 板子原来占着主画布：开副画布等于把板子挪到右边，主画布拿回对话
  if (state.primaryBoardOpen) {
    return { ...state, enabled: true, kind: 'points', primaryBoardOpen: false }
  }
  if (state.enabled) {
    return state
  }
  const sessionId =
    state.kind === 'session'
      ? (state.sessionId ?? fallbackSessionId)
      : state.sessionId
  return { ...state, enabled: true, sessionId }
}

/** 画布里的「收起」：关掉占用的那张画布，回到单张对话主画布。 */
export function closeCanvasBoard(state: CanvasBoardState): CanvasBoardState {
  if (state.primaryBoardOpen) {
    return { ...state, primaryBoardOpen: false }
  }
  if (state.enabled && state.kind === 'points') {
    return { ...state, enabled: false }
  }
  return state
}

/** Points Board 当前占的是哪张画布；null 表示没在显示。 */
export function boardCanvasOf(state: CanvasBoardState): 'primary' | 'secondary' | null {
  if (state.primaryBoardOpen) {
    return 'primary'
  }
  return state.enabled && state.kind === 'points' ? 'secondary' : null
}

/** 从 localStorage 的 JSON 里恢复；坏数据一律退回默认值，不让界面卡死在脏状态。 */
export function parseSplitState(raw: string | null): CanvasBoardState {
  const base = createCanvasState()
  if (!raw) {
    return base
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return base
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return base
  }
  const record = parsed as Record<string, unknown>
  const enabled = record['enabled'] === true
  return {
    enabled,
    kind: isKind(record['kind']) ? record['kind'] : base.kind,
    sessionId: typeof record['sessionId'] === 'string' ? record['sessionId'] : null,
    pageId: typeof record['pageId'] === 'string' && record['pageId'] !== '' ? record['pageId'] : base.pageId,
    traceMissionId:
      typeof record['traceMissionId'] === 'string' ? record['traceMissionId'] : null,
    markdownText: '',
    ratio: clampSplitRatio(typeof record['ratio'] === 'number' ? record['ratio'] : base.ratio),
    // 互斥：副画布开着时板子不可能还占着主画布，脏数据按副画布为准
    primaryBoardOpen: !enabled && record['primaryBoardOpen'] === true
  }
}
