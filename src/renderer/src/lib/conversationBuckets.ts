// lib/conversationBuckets —— 会话按「自由对话 / Agent 主聊天 / Agent 专题 / 小组」分桶。
//
// 纯函数，不碰 React / DOM / 存储：侧栏只负责渲染，分桶规则由测试钉死。
// 兜底原则：assistantId 指向不存在 Agent 的孤儿会话归入自由对话，绝不丢。
import type { AssistantDto, ConversationDto } from '../../../shared/types/ipc.ts'

export interface ConversationBuckets {
  /** 旧自由对话桶：仅在未传 `defaultAssistantId` 时使用（兼容老调用方与老测试）。 */
  /** 未归属会话：assistantId 为 null 或指向已删 Agent。侧栏必须渲染这一桶，否则会话会静默消失。 */
  orphanConversations: ConversationDto[]
  /** 旧自由对话桶（保留字段以兼容老调用方，与 orphanConversations 内容一致）。 */
  freeChats: ConversationDto[]
  /** 每个 Agent 当前唯一的主聊天（isHome === true && 非小组）。 */
  agentHomeById: Record<string, ConversationDto | null>
  /** 每个 Agent 下的专题 / 归档子会话（!isHome && 非小组），updatedAt 倒序。 */
  agentTopicsById: Record<string, ConversationDto[]>
  /** 小组会话，按 groupId 分桶，updatedAt 倒序。 */
  groupChatsById: Record<string, ConversationDto[]>
  /** Phase 1.5：绑定在有效项目（工作区）下的专题会话，按 workspaceId 分桶。 */
  projectConversationsById: Record<string, ConversationDto[]>
}

export interface BucketOptions {
  /**
   * 「全员归属 Agent」模式：无主 / 孤儿单聊兜底进这个 Agent 的专题桶，
   * `freeChats` 恒为空。不传则保持旧的自由对话分桶。
   */
  defaultAssistantId?: string
  /**
   * Phase 1.5：当前有效的工作区 id 集合。
   * 传了就把「绑定到有效项目」的专题会话收进 projectConversationsById，
   * 不再重复出现在 Agent 专题桶里；不传时保持旧行为（零破坏）。
   */
  workspaceIds?: ReadonlySet<string> | readonly string[]
}

function byUpdatedDesc(a: ConversationDto, b: ConversationDto): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)
}

export function partitionConversations(
  conversations: readonly ConversationDto[],
  assistants: readonly Pick<AssistantDto, 'id'>[],
  options: BucketOptions = {}
): ConversationBuckets {
  const knownAgents = new Set(assistants.map((assistant) => assistant.id))
  const fallback = options.defaultAssistantId
  const orphanConversations: ConversationDto[] = []
  const agentHomeById: Record<string, ConversationDto | null> = {}
  const agentTopicsById: Record<string, ConversationDto[]> = {}
  const groupChatsById: Record<string, ConversationDto[]> = {}
  const projectConversationsById: Record<string, ConversationDto[]> = {}
  const workspaceSet =
    options.workspaceIds === undefined
      ? null
      : options.workspaceIds instanceof Set
        ? options.workspaceIds
        : new Set(options.workspaceIds)

  for (const conversation of conversations) {
    if (conversation.groupId != null) {
      const list = groupChatsById[conversation.groupId] ?? []
      list.push(conversation)
      groupChatsById[conversation.groupId] = list
      continue
    }
    // 绑定到有效项目的专题会话只在 Project 下出现，且只挂在 Primary（workspaceIds[0]）下。
    if (
      workspaceSet !== null &&
      conversation.isHome !== true &&
      typeof conversation.workspaceId === 'string' &&
      workspaceSet.has(conversation.workspaceId)
    ) {
      const list = projectConversationsById[conversation.workspaceId] ?? []
      list.push(conversation)
      projectConversationsById[conversation.workspaceId] = list
      continue
    }
    const owner = conversation.assistantId
    const ownerId =
      typeof owner === 'string' && owner !== '' && knownAgents.has(owner) ? owner : null
    if (ownerId === null) {
      // 兜底 Agent 自己都不存在时（停止收编 / assistants.json 损坏），
      // 宁可回自由对话桶让它可见，也不能塞进一个查不到的桶里凭空消失。
      if (fallback === undefined || !knownAgents.has(fallback)) {
        orphanConversations.push(conversation)
        continue
      }
      // 收编模式：没有归属就落到兜底 Agent 的专题，不再制造无主会话。
      const orphanTopics = agentTopicsById[fallback] ?? []
      orphanTopics.push(conversation)
      agentTopicsById[fallback] = orphanTopics
      continue
    }
    if (conversation.isHome === true) {
      const existing = agentHomeById[ownerId] ?? null
      if (existing === null || conversation.updatedAt > existing.updatedAt) {
        if (existing !== null) {
          const topics = agentTopicsById[ownerId] ?? []
          topics.push(existing)
          agentTopicsById[ownerId] = topics
        }
        agentHomeById[ownerId] = conversation
      } else {
        const topics = agentTopicsById[ownerId] ?? []
        topics.push(conversation)
        agentTopicsById[ownerId] = topics
      }
      continue
    }
    const topics = agentTopicsById[ownerId] ?? []
    topics.push(conversation)
    agentTopicsById[ownerId] = topics
  }

  for (const list of Object.values(agentTopicsById)) {
    list.sort(byUpdatedDesc)
  }
  for (const list of Object.values(groupChatsById)) {
    list.sort(byUpdatedDesc)
  }
  for (const list of Object.values(projectConversationsById)) {
    list.sort(byUpdatedDesc)
  }
  orphanConversations.sort(byUpdatedDesc)

  return {
    orphanConversations,
    // 同一份数组：老调用方读 freeChats 与读 orphanConversations 完全等价。
    freeChats: orphanConversations,
    agentHomeById,
    agentTopicsById,
    groupChatsById,
    projectConversationsById
  }
}

/** 找某个 Agent 的主聊天；忽略小组会话，多条时取最新。 */
export function findAgentHomeConversation(
  agentId: string,
  conversations: readonly ConversationDto[]
): ConversationDto | null {
  let found: ConversationDto | null = null
  for (const conversation of conversations) {
    if (
      conversation.isHome !== true ||
      conversation.assistantId !== agentId ||
      conversation.groupId != null
    ) {
      continue
    }
    if (found === null || conversation.updatedAt > found.updatedAt) {
      found = conversation
    }
  }
  return found
}

/** 侧栏搜索：只过滤「专题」与「小组会话」的标题，主聊天保留（否则 Agent 行会失去入口）。 */
export function filterBuckets(
  buckets: ConversationBuckets,
  keyword: string
): ConversationBuckets {
  const needle = keyword.trim().toLowerCase()
  if (needle === '') {
    return buckets
  }
  const match = (item: ConversationDto): boolean =>
    item.title.toLowerCase().includes(needle)

  const agentTopicsById: Record<string, ConversationDto[]> = {}
  for (const [agentId, topics] of Object.entries(buckets.agentTopicsById)) {
    const kept = topics.filter(match)
    if (kept.length > 0) {
      agentTopicsById[agentId] = kept
    }
  }

  const groupChatsById: Record<string, ConversationDto[]> = {}
  for (const [groupId, chats] of Object.entries(buckets.groupChatsById)) {
    const kept = chats.filter(match)
    if (kept.length > 0) {
      groupChatsById[groupId] = kept
    }
  }

  const projectConversationsById: Record<string, ConversationDto[]> = {}
  for (const [workspaceId, items] of Object.entries(buckets.projectConversationsById)) {
    const kept = items.filter(match)
    if (kept.length > 0) {
      projectConversationsById[workspaceId] = kept
    }
  }

  // 未归属会话也要参与搜索：否则用户搜一个明确记得的标题却什么都搜不到。
  const orphanConversations = buckets.orphanConversations.filter(match)

  return {
    ...buckets,
    agentTopicsById,
    groupChatsById,
    projectConversationsById,
    orphanConversations,
    // 别名必须一起换，否则两份数据又漂移了。
    freeChats: orphanConversations
  }
}
