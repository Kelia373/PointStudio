// ai/domain/conversation —— 会话与消息的领域模型与纯规则。
//
// 这一层只有数据和判断：不允许读写文件、不允许 import electron。
// 会话（Conversation）是「一组消息的容器」；消息（Message）一旦写入就不再变，
// 编辑是产生新内容并刷新时间，不是原地改写历史语义。

import type { AttachedFileRefDto, MessageImageDto, ReasoningEffortDto } from '../../../shared/types/ipc.ts'

export type MessageRole = 'user' | 'assistant'
export type MessageStatus = 'complete' | 'error'

/** 会话级采样参数：只存显式设置过的项，缺省继承助手 / 全局。 */
export interface ConversationParams {
  temperature?: number
  maxTokens?: number
  topP?: number
  /** 思考强度；缺省 / null 表示跟随模型默认。 */
  effort?: ReasoningEffortDto | null
}

export interface Conversation {
  id: string
  title: string
  /** 绑定的助手；null 表示已解绑（Agent 被删除或历史孤儿会话）。 */
  assistantId: string | null
  /** 兼容字段：始终等于 workspaceIds[0] ?? null（即 Primary 主工作区）。 */
  workspaceId?: string | null
  /** 多工作区挂载集（有序去重）：索引 0 为 Primary（读写），其余为附挂只读。 */
  workspaceIds?: string[]
  /**
   * 会话级模型覆盖。空表示跟随助手 / 全局默认。
   * 模型是「这次执行用什么」，所以跟着会话走，而不是全局一刀切。
   */
  model?: string | null
  /** 会话级服务商覆盖；缺省跟随助手绑定 / 全局默认。 */
  providerId?: string | null
  /** 小组聊天归属的小组 id；普通会话缺省。 */
  groupId?: string | null
  /** true 表示绑定 Agent 的常驻主聊天；缺省/false 为普通或专题会话。 */
  isHome?: boolean
  /** 会话级采样参数覆盖，优先级高于助手与全局默认。 */
  params?: ConversationParams
  createdAt: string
  updatedAt: string
}

/** 回答里引用过的检索片段。只存定位信息，不存正文——正文可能很大且会变。 */
export interface MessageReference {
  /** 形如 `path#3`，可回指到具体块。 */
  chunkId: string
  source: string
}

export interface Message {
  id: string
  conversationId: string
  role: MessageRole
  content: string
  status: MessageStatus
  /** 可选：旧消息没有这个字段，读取时必须容忍缺失。 */
  references?: MessageReference[]
  /** 模型深度思考内容；普通无推理回复缺省。 */
  reasoning?: string
  /** 思考阶段耗时（毫秒）；缺省则不显示秒数。 */
  reasoningMs?: number
  /** 这条回复由哪个 Agent / 哪个模型产出（历史归因，写入时定死）。 */
  assistantId?: string
  providerId?: string
  modelId?: string
  /** 附图（用户提问才有）：只存元数据，本体在 attachments/。 */
  images?: MessageImageDto[]
  /** 本地文件引用（用户提问才有）：只记路径与大小，零拷贝。 */
  attachedFiles?: AttachedFileRefDto[]
  createdAt: string
  updatedAt: string
}

export const DEFAULT_CONVERSATION_TITLE = '新会话'
export const TITLE_MAX_LENGTH = 30

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** 折叠空白：换行、连续空格都压成一个空格，用于把首条消息变成标题。 */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * 由文本派生标题。按**码点**截断，避免把 emoji 劈成半个。
 * 空文本回落到默认标题——标题不允许为空，否则列表里会出现空白行。
 */
export function deriveTitle(text: string): string {
  const collapsed = collapseWhitespace(text)
  if (collapsed === '') {
    return DEFAULT_CONVERSATION_TITLE
  }
  const codePoints = Array.from(collapsed)
  return codePoints.length > TITLE_MAX_LENGTH
    ? codePoints.slice(0, TITLE_MAX_LENGTH).join('')
    : collapsed
}

export function validateTitle(raw: string): Validation<string> {
  const title = collapseWhitespace(raw ?? '')
  if (title === '') {
    return { ok: false, errors: ['E_TITLE_REQUIRED'] }
  }
  if (Array.from(title).length > TITLE_MAX_LENGTH) {
    return { ok: false, errors: ['E_TITLE_TOO_LONG'] }
  }
  return { ok: true, value: title }
}

export function validateMessageContent(raw: string): Validation<string> {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, errors: ['E_EMPTY_CONTENT'] }
  }
  return { ok: true, value: raw }
}

/** 图片消息的兜底标题：只贴图不打字时，比「新会话」更有信息量。 */
export const IMAGE_ONLY_TITLE = '图片消息'
/** 只附了本地文件、没有文字时的兜底标题。 */
export const FILE_ONLY_TITLE = '文件消息'

/**
 * 多工作区归一：去重、去空串、保持顺序（首位即 Primary）。
 *
 * 读写两条路都要过它：
 * - 读旧数据：只有 `workspaceId` 时补成 `[workspaceId]`；
 * - 写新数据：`workspaceIds[0]` 同步进 `workspaceId`，空数组时 `workspaceId = null`。
 */
export function normalizeWorkspaceIds(
  workspaceIds: readonly string[] | undefined,
  workspaceId: string | null | undefined
): { workspaceIds: string[]; workspaceId: string | null } {
  const source =
    workspaceIds !== undefined && workspaceIds.length > 0
      ? workspaceIds
      : workspaceId !== undefined && workspaceId !== null && workspaceId !== ''
        ? [workspaceId]
        : []
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const id of source) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) {
      continue
    }
    seen.add(id)
    normalized.push(id)
  }
  return {
    workspaceIds: normalized,
    workspaceId: normalized.length > 0 ? normalized[0] : null
  }
}

const IMAGE_TOKEN = /\[Image #\d+\]/g

/** 剥掉行内图片占位符 `[Image #N]`，只留自然语言。 */
export function stripImageTokens(text: string): string {
  return collapseWhitespace((text ?? '').replace(IMAGE_TOKEN, ' '))
}

/**
 * 带图消息的标题：有自然语言就照常用它，纯图才用「图片消息」。
 * 纯图时 content 可能只有 `[Image #1]` 这种占位符，不能拿它当标题。
 */
export function deriveMessageTitle(
  text: string,
  hasImages: boolean,
  hasFiles: boolean = false
): string {
  const plain = stripImageTokens(text)
  if (plain !== '') {
    return deriveTitle(plain)
  }
  return hasImages ? IMAGE_ONLY_TITLE : hasFiles ? FILE_ONLY_TITLE : DEFAULT_CONVERSATION_TITLE
}

export function isMessageRole(value: unknown): value is MessageRole {
  return value === 'user' || value === 'assistant'
}

/** 模型名：允许空（表示跟随默认），否则必须是 1~120 字的可见字符。 */
export function validateModelId(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) {
    return { ok: true, value: null }
  }
  if (typeof value !== 'string') {
    return { ok: false, error: 'E_BAD_MODEL' }
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  if (trimmed.length > 120) {
    return { ok: false, error: 'E_BAD_MODEL' }
  }
  return { ok: true, value: trimmed }
}

/** 服务商 id：允许空（跟随默认），否则只认小写字母/数字/下划线/短横线。 */
export function validateProviderId(
  value: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) {
    return { ok: true, value: null }
  }
  if (typeof value !== 'string') {
    return { ok: false, error: 'E_BAD_PROVIDER' }
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(trimmed)) {
    return { ok: false, error: 'E_BAD_PROVIDER' }
  }
  return { ok: true, value: trimmed }
}

/**
 * 采样参数：只认三个数字字段，范围和类型都要卡住。
 * 越界值不是「夹一下」而是报错——静默改值会让人对不上自己设的东西。
 */
export function validateConversationParams(
  value: unknown
): { ok: true; value: ConversationParams } | { ok: false; error: string } {
  if (value === null || value === undefined) {
    return { ok: true, value: {} }
  }
  if (typeof value !== 'object') {
    return { ok: false, error: 'E_BAD_PARAMS' }
  }

  const input = value as Record<string, unknown>
  const result: ConversationParams = {}

  const effort = input['effort']
  if (effort !== undefined && effort !== null) {
    if (
      typeof effort !== 'string' ||
      !['low', 'mid', 'high', 'xhigh', 'max'].includes(effort)
    ) {
      return { ok: false, error: 'E_BAD_PARAMS' }
    }
    result.effort = effort as ReasoningEffortDto
  }

  const ranges: Array<['temperature' | 'topP' | 'maxTokens', number, number]> = [
    ['temperature', 0, 2],
    ['topP', 0, 1],
    ['maxTokens', 1, 32_000]
  ]

  for (const [key, min, max] of ranges) {
    const raw = input[key]
    if (raw === undefined || raw === null) {
      continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
      return { ok: false, error: 'E_BAD_PARAMS' }
    }
    result[key] = raw
  }

  return { ok: true, value: result }
}
