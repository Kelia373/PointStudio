// lib/benchRows —— Agent Bench 的「单层扁平行」装配（纯函数）。
//
// 为什么单独一层：旧实现是「小组卡片 → 组内 Agent → 专题折叠」三层，
// 层级与容器状态（collapsed / topicsOpen / benchFilter）纠缠在一起，
// 只能靠人眼看对不对。扁平化之后界面只剩一种东西——行，
// 于是「哪些行、什么顺序、每行右侧显示什么」可以在这里穷举。
//
// 三条规则：
// 1. 小组与未入组的 Agent 同层平铺，不接受嵌套；
// 2. 组内 Agent 不再单独成行（小组行代表它们），避免同一 Agent 出现两次；
// 3. 专题会话不是行，挂在小组成员的会话集合里，点行进入。
import type {
  AgentGroupDto,
  AssistantDto,
  ConversationDto
} from '../../../shared/types/ipc.ts'
import { computeGroupBenchStatus } from './agentGroups.ts'
import { computeAgentBenchStatus } from './dispatchFilter.ts'

/** 一行的右侧状态：只有「需要人注意」的才给胶囊，其余给极淡的时间/计数。 */
export type BenchRowTone = 'working' | 'waiting' | 'error' | 'idle' | 'disabled'

export interface BenchRow {
  kind: 'agent' | 'group'
  id: string
  name: string
  avatar: string | null
  /** ACP / 内置等标签用的补充说明；缺省不显示。 */
  hint: string | null
  /** 语义状态；idle / disabled 不显示胶囊，只显示副信息。 */
  tone: BenchRowTone
  /** 右侧胶囊文案；仅 working / waiting / error 有值。 */
  badge: string | null
  /** 空闲时右侧显示的极淡信息：会话数或最近活跃时间。 */
  meta: string | null
  /** 有会话可进（点击是否真的能切过去）。 */
  hasSession: boolean
}

/** 非空闲状态才显示胶囊；这三个词是产品口径，别在组件里另拼一套。 */
export const BENCH_BADGE_LABEL: Record<'working' | 'waiting' | 'error', string> = {
  working: '运行中',
  waiting: '待审批',
  error: '待确认'
}

/**
 * 状态 → 胶囊。
 *
 * `waiting` 与 `error` 在旧实现里分别叫「等待人工确认」「执行异常」，
 * 这里按施工单统一成「待审批 / 待确认」：两者对用户都是「要我动手」，
 * 但语义不同（等人放行 vs 等失败后决定重试），所以不合并成一个词。
 */
export function benchBadge(tone: BenchRowTone): string | null {
  if (tone === 'working') {
    return BENCH_BADGE_LABEL.working
  }
  if (tone === 'waiting') {
    return BENCH_BADGE_LABEL.waiting
  }
  if (tone === 'error') {
    return BENCH_BADGE_LABEL.error
  }
  return null
}

/**
 * 最近活跃时间 → `2m` / `5h` / `3d`。
 *
 * 只做粗粒度：列表里精确到秒没有意义，反而让眼睛一直去读。
 * 时间不可解析或来自未来时返回 null（不显示），绝不编一个数字。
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

/** 会话的「最近活跃」取 createdAt / updatedAt 里能解析出的更晚者。 */
function latestActivityOf(conversations: readonly ConversationDto[]): string | null {
  let best: number | null = null
  let bestIso: string | null = null
  for (const conversation of conversations) {
    for (const raw of [conversation.updatedAt, conversation.createdAt]) {
      if (typeof raw !== 'string' || raw === '') {
        continue
      }
      const at = Date.parse(raw)
      if (Number.isNaN(at)) {
        continue
      }
      if (best === null || at > best) {
        best = at
        bestIso = raw
      }
    }
  }
  return bestIso
}

export interface BuildBenchRowsInput {
  assistants: readonly AssistantDto[]
  groups: readonly AgentGroupDto[]
  conversations: readonly ConversationDto[]
  /** 每个 Agent 的会话 id 集合（首页 + 专题）；用于判断「点进去有没有内容」。 */
  sessionsByAgentId: Record<string, readonly string[]>
  inflightConversationId: string | null
  planStatus?: 'idle' | 'running' | 'completed' | 'failed' | 'stopped' | null
  planSessionId?: string | null
  nowMs: number
  /** 只保留启用中的 Agent（顶栏那个「隐藏已停用」开关）。 */
  hideDisabled?: boolean
}

/**
 * 装配扁平行。
 *
 * 顺序：小组（按 groups 原序）→ 未入组的 Agent（按传入顺序）。
 * 这个顺序对用户是稳定的：新建小组不会让它前面 Agent 的位置跳来跳去。
 */
export function buildBenchRows(input: BuildBenchRowsInput): BenchRow[] {
  const rows: BenchRow[] = []
  const grouped = new Set<string>()
  for (const group of input.groups) {
    for (const memberId of group.memberIds) {
      grouped.add(memberId)
    }
  }

  for (const group of input.groups) {
    const members = group.memberIds
      .map((id) => input.assistants.find((agent) => agent.id === id) ?? null)
      .filter((agent): agent is AssistantDto => agent !== null)
    // 全员停用且开了「隐藏已停用」时整行消失，而不是留一个点不动的空壳。
    if (input.hideDisabled === true && members.length > 0 && members.every((agent) => agent.enabled === false)) {
      continue
    }
    const bench = computeGroupBenchStatus(
      group,
      [...input.assistants],
      [...input.conversations],
      input.inflightConversationId,
      {
        planStatus: input.planStatus ?? null,
        planSessionId: input.planSessionId ?? null
      }
    )
    const memberSessions = members.flatMap((agent) => input.sessionsByAgentId[agent.id] ?? [])
    const allSessions = [
      ...memberSessions,
      ...input.conversations.filter((item) => item.groupId === group.id).map((item) => item.id)
    ]
    const sessions = [...new Set(allSessions)]
    rows.push({
      kind: 'group',
      id: group.id,
      name: group.name,
      avatar: null,
      hint: `${members.length} 个成员`,
      tone: bench.state as BenchRowTone,
      badge: benchBadge(bench.state as BenchRowTone),
      meta: benchRowMeta(bench.state as BenchRowTone, sessions.length, null, input.nowMs, sessions, input.conversations),
      hasSession: sessions.length > 0
    })
  }

  for (const agent of input.assistants) {
    if (grouped.has(agent.id)) {
      continue
    }
    if (input.hideDisabled === true && agent.enabled === false) {
      continue
    }
    const bench = computeAgentBenchStatus(agent.id, [...input.conversations], input.inflightConversationId, {
      enabled: agent.enabled !== false,
      planStatus: input.planStatus ?? null,
      activeSessionId: input.planSessionId ?? null
    })
    const sessions = input.sessionsByAgentId[agent.id] ?? []
    const tone = (agent.enabled === false ? 'disabled' : bench.state) as BenchRowTone
    rows.push({
      kind: 'agent',
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar ?? null,
      hint: null,
      tone,
      badge: benchBadge(tone),
      meta: benchRowMeta(
        tone,
        bench.sessionCount,
        latestActivityOf(input.conversations.filter((item) => sessions.includes(item.id))),
        input.nowMs,
        [...sessions],
        input.conversations
      ),
      hasSession: sessions.length > 0
    })
  }

  return rows
}

/**
 * 右侧副信息。
 *
 * 优先级：非空闲状态 → 什么都不显示（胶囊已经说明问题，再堆数字只会更吵）；
 * 空闲 → 最近活跃时间，拿不到时间就退回会话数。
 */
function benchRowMeta(
  tone: BenchRowTone,
  sessionCount: number,
  latestIso: string | null,
  nowMs: number,
  sessionIds: readonly string[],
  conversations: readonly ConversationDto[]
): string | null {
  if (tone === 'working' || tone === 'waiting' || tone === 'error') {
    return null
  }
  if (tone === 'disabled') {
    return '已停用'
  }
  const iso =
    latestIso ??
    latestActivityOf(conversations.filter((item) => sessionIds.includes(item.id)))
  const age = formatRelativeAge(iso, nowMs)
  if (age !== null) {
    return age
  }
  return sessionCount > 0 ? String(sessionCount) : null
}
