// 契约测试：主副画布的状态机。
//
// 页签/画布语义在这次换壳里正式定名：中栏最多两张画布，左 = 主画布，右 = 副画布。
// Points Board 从「全屏弹窗」改成「占一张画布」，所以这里同时钉住三条互斥规则：
// 1. 只有主画布时开板子 → 占主画布，副画布不开；
// 2. 已开副画布时开板子 → 占副画布，主画布对话不动；
// 3. 板子占着主画布时开副画布 → 板子迁进副画布，主画布恢复对话。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ConversationDto } from '../../../../shared/types/ipc.ts'
import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_RATIO,
  boardCanvasOf,
  clampSplitRatio,
  closeCanvasBoard,
  createCanvasState,
  createSplitState,
  openPointsBoardInCanvas,
  parseSplitState,
  reconcileSplitSession,
  setSecondaryTarget,
  setSplitRatio,
  toggleSecondaryCanvas,
  toggleSplitPane
} from '../splitView.ts'

function conversation(id: string): ConversationDto {
  return {
    id,
    title: id,
    assistantId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

test('缺省是关闭、左右各半、副画布指向会话', () => {
  const state = createSplitState()
  assert.equal(state.enabled, false)
  assert.equal(state.kind, 'session')
  assert.equal(state.ratio, SPLIT_DEFAULT_RATIO)
  assert.equal(state.sessionId, null)
  // 画布级状态在基础分栏状态之上补一个「板子占着主画布」标志，缺省不占
  assert.equal(createCanvasState().primaryBoardOpen, false)
})

test('开关副画布：不带参数是切换，带参数是设为', () => {
  const opened = toggleSplitPane(createSplitState())
  assert.equal(opened.enabled, true)
  assert.equal(toggleSplitPane(opened).enabled, false)
  assert.equal(toggleSplitPane(createSplitState(), true).enabled, true)
  // 已经是目标态时返回原对象，不制造无谓重渲染
  assert.equal(toggleSplitPane(opened, true), opened)
})

test('比例钳制在 [0.25, 0.75]，非法值回落到默认', () => {
  assert.equal(clampSplitRatio(0.1), SPLIT_MIN_RATIO)
  assert.equal(clampSplitRatio(0.9), SPLIT_MAX_RATIO)
  assert.equal(clampSplitRatio(Number.NaN), SPLIT_DEFAULT_RATIO)
  const state = setSplitRatio(createSplitState(), 0.62)
  assert.equal(state.ratio, 0.62)
  assert.equal(setSplitRatio(state, 0.01).ratio, SPLIT_MIN_RATIO)
})

test('切换副画布目标：形态 / 会话 / 功能页各自生效', () => {
  const base = createSplitState()
  const toPage = setSecondaryTarget(base, { kind: 'page', pageId: 'prompts' })
  assert.equal(toPage.kind, 'page')
  assert.equal(toPage.pageId, 'prompts')
  const toSession = setSecondaryTarget(toPage, { kind: 'session', sessionId: 's9' })
  assert.equal(toSession.kind, 'session')
  assert.equal(toSession.sessionId, 's9')
  const toTrace = setSecondaryTarget(toSession, { kind: 'trace', traceMissionId: 'm9' })
  assert.equal(toTrace.kind, 'trace')
  assert.equal(toTrace.traceMissionId, 'm9')
  // 没变化就复用原对象
  assert.equal(setSecondaryTarget(toSession, { kind: 'session' }), toSession)
})

test('会话被删除时回退到另一条，优先避开主窗格', () => {
  const sessions = [conversation('s1'), conversation('s2'), conversation('s3')]
  const state = { ...createSplitState(), sessionId: 'gone' }
  const next = reconcileSplitSession(state, sessions, 's1')
  assert.equal(next.sessionId, 's2')
  // 已经是有效会话则原样返回
  assert.equal(reconcileSplitSession(next, sessions, 's1'), next)
  // 用户主动选的空保持为空，不在刷新时偷偷回填
  const empty = { ...createSplitState(), sessionId: null }
  assert.equal(reconcileSplitSession(empty, sessions, 's1'), empty)
  // 只剩主会话时退而求其次
  assert.equal(reconcileSplitSession(state, [conversation('s1')], 's1').sessionId, 's1')
  // 一条会话都没有就置空
  assert.equal(reconcileSplitSession(state, [], null).sessionId, null)
})

test('非会话形态不因会话列表变化被改写', () => {
  const state = { ...createSplitState(), kind: 'markdown' as const, sessionId: 'gone' }
  assert.equal(reconcileSplitSession(state, [conversation('s1')], 's1'), state)
})

test('持久化恢复：坏数据回落默认，越界比例被钳制', () => {
  assert.equal(parseSplitState(null).enabled, false)
  assert.equal(parseSplitState('not json').enabled, false)
  const restored = parseSplitState(
    JSON.stringify({ enabled: true, kind: 'page', pageId: 'prompts', ratio: 9 })
  )
  assert.equal(restored.enabled, true)
  assert.equal(restored.kind, 'page')
  assert.equal(restored.pageId, 'prompts')
  assert.equal(restored.ratio, SPLIT_MAX_RATIO)
  // 未知形态不接受
  assert.equal(parseSplitState(JSON.stringify({ kind: 'video' })).kind, 'session')
})

test('Points Board 是合法画布类型，持久化能原样恢复', () => {
  const restored = parseSplitState(JSON.stringify({ enabled: true, kind: 'points' }))
  assert.equal(restored.kind, 'points')
  assert.equal(boardCanvasOf(restored), 'secondary')
})

test('主画布占用标志与副画布互斥：脏数据里两个都真时以副画布为准', () => {
  const dirty = parseSplitState(
    JSON.stringify({ enabled: true, kind: 'points', primaryBoardOpen: true })
  )
  assert.equal(dirty.primaryBoardOpen, false)
  // 副画布关闭时才接受「板子占着主画布」
  const primary = parseSplitState(JSON.stringify({ enabled: false, primaryBoardOpen: true }))
  assert.equal(primary.primaryBoardOpen, true)
  assert.equal(boardCanvasOf(primary), 'primary')
})

test('只有主画布时开 Points Board：占主画布，不偷偷开副画布', () => {
  const opened = openPointsBoardInCanvas(createCanvasState())
  assert.equal(opened.primaryBoardOpen, true)
  assert.equal(opened.enabled, false, '左右侧边栏必须保持完整可见')
  assert.equal(boardCanvasOf(opened), 'primary')
  // 已经是目标态就复用原对象
  assert.equal(openPointsBoardInCanvas(opened), opened)
})

test('已开副画布时开 Points Board：占副画布，主画布对话不动', () => {
  const split = toggleSecondaryCanvas(createCanvasState(), 's1', true)
  const opened = openPointsBoardInCanvas(split)
  assert.equal(opened.enabled, true)
  assert.equal(opened.kind, 'points')
  assert.equal(opened.primaryBoardOpen, false, '主画布必须继续显示对话')
  assert.equal(opened.sessionId, split.sessionId, '副画布原会话选择保留，切回来还在')
  assert.equal(boardCanvasOf(opened), 'secondary')
})

test('板子占着主画布时开副画布：板子迁进副画布，主画布恢复对话', () => {
  const board = openPointsBoardInCanvas(createCanvasState())
  const split = toggleSecondaryCanvas(board, 's1', true)
  assert.equal(split.enabled, true)
  assert.equal(split.kind, 'points')
  assert.equal(split.primaryBoardOpen, false)
  assert.equal(boardCanvasOf(split), 'secondary')
})

test('首次开副画布时兜一个会话；已选的空不自动回填', () => {
  const opened = toggleSecondaryCanvas(createCanvasState(), 's2')
  assert.equal(opened.enabled, true)
  assert.equal(opened.sessionId, 's2', '首次打开给兜底会话，免得副画布空着')
  // 用户显式清空过（sessionId = null 且已有目标形态）时，不再偷偷填回去
  const cleared = { ...opened, sessionId: null }
  assert.equal(toggleSecondaryCanvas(cleared, 's2').sessionId, null)
  // 全局没有会话就置空
  assert.equal(toggleSecondaryCanvas(createCanvasState(), null).sessionId, null)
})

test('关副画布同时清掉主画布占用标记', () => {
  const split = toggleSecondaryCanvas(
    openPointsBoardInCanvas(createCanvasState()),
    's1',
    true
  )
  const closed = toggleSecondaryCanvas(split, 's1', false)
  assert.equal(closed.enabled, false)
  assert.equal(closed.primaryBoardOpen, false)
  assert.equal(boardCanvasOf(closed), null)
})

test('「收起」只退出占用的那张画布', () => {
  // 主画布占用 → 只清标记，副画布本来就关着
  const primary = closeCanvasBoard(openPointsBoardInCanvas(createCanvasState()))
  assert.equal(primary.primaryBoardOpen, false)
  assert.equal(primary.enabled, false)
  // 副画布占用 → 关副画布
  const secondary = closeCanvasBoard(
    openPointsBoardInCanvas(toggleSecondaryCanvas(createCanvasState(), 's1', true))
  )
  assert.equal(secondary.enabled, false)
  // 没在显示就原样返回
  const idle = createCanvasState()
  assert.equal(closeCanvasBoard(idle), idle)
})
