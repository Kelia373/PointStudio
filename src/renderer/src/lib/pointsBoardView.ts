// lib/pointsBoardView —— Points Board 的纯视图模型（右栏大纲 + 全屏架构树共用）。
//
// 这是**为下一单 F3 预留的纯 JSON 接缝**：真实的 points:* IPC 数据接进来时，
// 只需要换数据源，这里的形状、渲染、缩进逻辑都不用动。
//
// 三条硬约束，每条都防一种「界面说谎」：
// 1. **空输入返回空树，不返回 undefined**。调用方不该到处判空。
// 2. **节点只能来自真实来源**：会话标题、计划步骤、CLI 工具事件、挂载工作区。
//    不编造不存在的分支——架构树里多一个凭空节点，比空着更误导。
// 3. **必须显式标注「本地视图 · 未持久化」**。用户看到「已结晶」会以为
//    这份结论已经存进数据库了，而实际上刷新就没了。
//
// 纯函数：不碰 DOM、不读全局、不 import electron/react。

export type PointNodeStatus = 'exploring' | 'crystallized' | 'pending' | 'archived'

/** 下一单 F3 会用到的节点形状：字段足够渲染，也足够被 IPC 直传。 */
export interface PointTreeNodeDto {
  id: string
  parentId: string | null
  title: string
  summary?: string
  status: PointNodeStatus
  kind: 'trunk' | 'branch' | 'decision' | 'doc'
}

/** 明确告诉用户这不是已落盘的真相。渲染层必须把这个文案显示出来。 */
export const LOCAL_BOARD_NOTICE = '本地视图 · Phase 2 持久化待接'

export interface PlanStepInput {
  id: string
  action: string
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped'
}

export interface PlanBoardInput {
  total: number
  steps: PlanStepInput[]
}

export interface WorkspaceBoardInput {
  id: string
  name: string
  primary: boolean
}

export interface PointsBoardInput {
  conversationTitle: string | null
  plan: PlanBoardInput | null
  /** CLI 收到的工具名序列（按到达顺序）。 */
  cliToolEvents: string[]
  workspaces: WorkspaceBoardInput[]
}

export interface PointsBoardView {
  nodes: PointTreeNodeDto[]
  /** 主干 id；没有会话标题时为 null。 */
  rootId: string | null
  /** 恒为 false：本轮还没有持久化通道。字段留着，F3 接上后改这里。 */
  persisted: boolean
  notice: string
}

export interface StatusCounts {
  exploring: number
  crystallized: number
  pending: number
  archived: number
}

/** 计划步骤状态 → 节点状态。failed 不粉饰：它仍是「未拍板」。 */
export function mapPlanStatusToPointStatus(
  status: PlanStepInput['status']
): PointNodeStatus {
  switch (status) {
    case 'success':
      return 'crystallized'
    case 'running':
      return 'exploring'
    case 'pending':
      return 'pending'
    case 'skipped':
      return 'archived'
    case 'failed':
      // 失败 = 有结论说「此路不通」，但还没有替代方案 → 挂在待定
      return 'pending'
  }
}

const PLAN_STATUS_SUMMARY: Record<PlanStepInput['status'], string> = {
  success: '已完成',
  running: '执行中',
  pending: '待执行',
  failed: '失败 · 需要重新决策',
  skipped: '已跳过'
}

function toolSummary(events: string[]): string {
  const counts = new Map<string, number>()
  for (const name of events) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name} ×${count}`)
    .join(' · ')
}

export function buildPointsBoard(input: PointsBoardInput): PointsBoardView {
  const nodes: PointTreeNodeDto[] = []
  let rootId: string | null = null

  if (input.conversationTitle !== null && input.conversationTitle !== '') {
    rootId = 'point-root'
    nodes.push({
      id: rootId,
      parentId: null,
      title: input.conversationTitle,
      status: 'exploring',
      kind: 'trunk'
    })
  }

  // 计划步骤：挂成主干下的支脉。没有主干时它们自己作根，仍能渲染。
  if (input.plan !== null) {
    for (const step of input.plan.steps) {
      nodes.push({
        id: `point-step-${step.id}`,
        parentId: rootId,
        title: step.action,
        summary: PLAN_STATUS_SUMMARY[step.status],
        status: mapPlanStatusToPointStatus(step.status),
        // 需要用户拍板的（失败 / 待执行）视觉上是 decision
        kind: step.status === 'failed' ? 'decision' : 'branch'
      })
    }
  }

  // CLI 工具事件：聚合成一个节点。逐个铺开的话一屏几百条，反而看不出结构。
  if (input.cliToolEvents.length > 0) {
    nodes.push({
      id: 'point-cli-tools',
      parentId: rootId,
      title: `CLI 工具调用 · ${input.cliToolEvents.length} 次`,
      summary: toolSummary(input.cliToolEvents),
      status: 'crystallized',
      kind: 'branch'
    })
  }

  // 挂载工作区：只读参考节点，明确区分 Primary。
  for (const workspace of input.workspaces) {
    nodes.push({
      id: `point-ws-${workspace.id}`,
      parentId: rootId,
      title: workspace.name,
      summary: workspace.primary ? 'Primary · 可写' : '只读附挂 · 参考',
      status: 'archived',
      kind: 'doc'
    })
  }

  return {
    nodes,
    rootId,
    persisted: false,
    notice: LOCAL_BOARD_NOTICE
  }
}

export function countByStatus(nodes: readonly PointTreeNodeDto[]): StatusCounts {
  const counts: StatusCounts = {
    exploring: 0,
    crystallized: 0,
    pending: 0,
    archived: 0
  }
  for (const node of nodes) {
    counts[node.status] += 1
  }
  return counts
}

export interface FlatRow {
  node: PointTreeNodeDto
  depth: number
}

/**
 * 按父子顺序展开成大纲行（渲染缩进用）。
 * 孤儿节点（parentId 指向不存在的节点）挂到第一层，不静默丢弃。
 */
export function flattenTree(
  nodes: readonly PointTreeNodeDto[],
  rootId: string | null
): FlatRow[] {
  const byParent = new Map<string | null, PointTreeNodeDto[]>()
  const known = new Set(nodes.map((node) => node.id))
  for (const node of nodes) {
    // 父节点不存在 → 当根处理，避免整棵子树消失
    const parent = node.parentId !== null && known.has(node.parentId) ? node.parentId : null
    const bucket = byParent.get(parent)
    if (bucket) {
      bucket.push(node)
    } else {
      byParent.set(parent, [node])
    }
  }

  const rows: FlatRow[] = []
  const visit = (parentId: string | null, depth: number): void => {
    for (const node of byParent.get(parentId) ?? []) {
      rows.push({ node, depth })
      visit(node.id, depth + 1)
    }
  }
  visit(null, 0)

  // rootId 只用于调用方定位选中项；展开顺序以父子关系为准。
  void rootId
  return rows
}

export function findNode(
  nodes: readonly PointTreeNodeDto[],
  id: string
): PointTreeNodeDto | null {
  return nodes.find((node) => node.id === id) ?? null
}
