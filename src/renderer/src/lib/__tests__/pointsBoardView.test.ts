// Points Board 视图模型的契约测试（Design §6 Pane 3 + Fullscreen Points Board）。
//
// 这是给下一单 F3 的**纯 JSON 接缝**：真实 points:* IPC 数据接进来时，
// 只需要换数据源，视图模型与渲染都不用动。所以本测试的重点不是「好看」，
// 而是「形状稳定」+「绝不假装已落盘」：
// 1. 空会话要返回空树而不是 undefined（调用方不该到处判空）；
// 2. 节点必须来自真实来源（计划步骤 / CLI 工具事件 / 挂载工作区），
//    不能编造不存在的分支；
// 3. 必须显式标注这是本地视图、未持久化——用户看到「已结晶」会以为已经存下来了。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildPointsBoard,
  countByStatus,
  findNode,
  flattenTree,
  LOCAL_BOARD_NOTICE,
  mapPlanStatusToPointStatus,
  type PointTreeNodeDto
} from '../pointsBoardView.ts'

const EMPTY_INPUT = {
  conversationTitle: null,
  plan: null,
  cliToolEvents: [],
  workspaces: []
}

test('空会话返回空树，且仍带「本地视图」标记', () => {
  const board = buildPointsBoard(EMPTY_INPUT)
  assert.deepEqual(board.nodes, [])
  assert.equal(board.persisted, false)
  assert.equal(board.notice, LOCAL_BOARD_NOTICE)
  assert.equal(board.rootId, null)
})

test('会话标题成为主干节点（trunk）', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 'CLI 执行流展示与流程复盘'
  })
  assert.equal(board.nodes.length, 1)
  const root = board.nodes[0]!
  assert.equal(root.kind, 'trunk')
  assert.equal(root.title, 'CLI 执行流展示与流程复盘')
  assert.equal(root.parentId, null)
  assert.equal(board.rootId, root.id)
})

test('计划步骤挂成主干下的支脉，状态按步骤真实状态映射', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: '实现计划',
    plan: {
      total: 3,
      steps: [
        { id: 's1', action: '读取配置', status: 'success' },
        { id: 's2', action: '运行测试', status: 'running' },
        { id: 's3', action: '写文档', status: 'pending' }
      ]
    }
  })
  const children = board.nodes.filter((node) => node.parentId !== null)
  assert.equal(children.length, 3)
  assert.deepEqual(
    children.map((node) => node.status),
    ['crystallized', 'exploring', 'pending']
  )
  // 每个子节点都挂在主干上
  assert.ok(children.every((node) => node.parentId === board.rootId))
})

test('失败步骤不粉饰成 pending：映射为 pending 但摘要写失败', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 't',
    plan: {
      total: 1,
      steps: [{ id: 's1', action: '部署', status: 'failed' }]
    }
  })
  const node = board.nodes.find((item) => item.parentId !== null)!
  assert.equal(node.status, 'pending')
  assert.match(node.summary ?? '', /失败/)
})

test('CLI 工具事件聚合成枝，不逐个铺开（否则一屏几百条）', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 't',
    cliToolEvents: ['Read', 'Bash', 'Read', 'Edit', 'Bash', 'Bash']
  })
  const tools = board.nodes.filter((node) => node.kind === 'branch')
  assert.equal(tools.length, 1, '同类事件聚合成一个节点')
  assert.match(tools[0]!.title, /CLI 工具调用/)
  assert.match(tools[0]!.summary ?? '', /Bash ×3/)
})

test('挂载工作区成为只读分支节点', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 't',
    workspaces: [
      { id: 'w1', name: 'PointStudio', primary: true },
      { id: 'w2', name: 'cli-runtime', primary: false }
    ]
  })
  const ws = board.nodes.filter((node) => node.kind === 'doc')
  assert.equal(ws.length, 2)
  assert.match(ws[0]!.title, /PointStudio/)
  assert.match(ws[0]!.summary ?? '', /Primary/)
  assert.match(ws[1]!.summary ?? '', /只读/)
})

test('节点 id 稳定：同样输入两次构建得到同样的 id（React key 不会抖）', () => {
  const input = {
    ...EMPTY_INPUT,
    conversationTitle: 't',
    plan: { total: 1, steps: [{ id: 's1', action: 'a', status: 'success' as const }] }
  }
  const a = buildPointsBoard(input)
  const b = buildPointsBoard(input)
  assert.deepEqual(
    a.nodes.map((n) => n.id),
    b.nodes.map((n) => n.id)
  )
})

test('countByStatus 只数真实存在的节点', () => {
  const board = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 't',
    plan: {
      total: 2,
      steps: [
        { id: 's1', action: 'a', status: 'success' },
        { id: 's2', action: 'b', status: 'running' }
      ]
    }
  })
  const counts = countByStatus(board.nodes)
  // 主干是 exploring，两条支脉分别是 crystallized / exploring
  assert.equal(counts.crystallized, 1)
  assert.equal(counts.exploring, 2)
  assert.equal(counts.pending, 0)
  assert.equal(counts.archived, 0)
})

test('flattenTree 按父子顺序展开并带深度（大纲树缩进用）', () => {
  const nodes: PointTreeNodeDto[] = [
    { id: 'r', parentId: null, title: 'root', status: 'exploring', kind: 'trunk' },
    { id: 'a', parentId: 'r', title: 'a', status: 'crystallized', kind: 'branch' },
    { id: 'b', parentId: 'a', title: 'b', status: 'pending', kind: 'decision' }
  ]
  const flat = flattenTree(nodes, 'r')
  assert.deepEqual(
    flat.map((row) => [row.node.id, row.depth]),
    [
      ['r', 0],
      ['a', 1],
      ['b', 2]
    ]
  )
})

test('findNode 找不到返回 null（调用方能安全渲染选中详情）', () => {
  const nodes = buildPointsBoard({
    ...EMPTY_INPUT,
    conversationTitle: 't'
  }).nodes
  assert.equal(findNode(nodes, 'nope'), null)
  assert.equal(findNode(nodes, nodes[0]!.id)!.id, nodes[0]!.id)
})

test('mapPlanStatusToPointStatus 覆盖五态，且不把 failed 说成已完成', () => {
  assert.equal(mapPlanStatusToPointStatus('success'), 'crystallized')
  assert.equal(mapPlanStatusToPointStatus('running'), 'exploring')
  assert.equal(mapPlanStatusToPointStatus('pending'), 'pending')
  assert.equal(mapPlanStatusToPointStatus('skipped'), 'archived')
  assert.equal(mapPlanStatusToPointStatus('failed'), 'pending')
})

test('buildPointsBoard 不修改入参', () => {
  const input = {
    ...EMPTY_INPUT,
    conversationTitle: 't',
    plan: { total: 1, steps: [{ id: 's1', action: 'a', status: 'success' as const }] }
  }
  const snapshot = JSON.stringify(input)
  buildPointsBoard(input)
  assert.equal(JSON.stringify(input), snapshot)
})
