// ai/domain/backup —— 备份文档的格式与解析。
//
// 备份是「带走数据」的唯一保证，所以格式必须自带版本号：
// 将来格式变了，旧程序读到新文件要明确拒绝，而不是读到一半写坏。
import type { Assistant } from './assistant.ts'
import { DEFAULT_ASSISTANT_ID } from './assistant.ts'
import type { Conversation, Message } from './conversation.ts'
import type { WorkspaceMount } from './workspaceMount.ts'

export const BACKUP_VERSION = 1

export interface BackupPayload {
  conversations: Conversation[]
  messages: Message[]
  assistants: Assistant[]
  /** Phase 1 起：目录挂载登记。旧备份没有这个字段，读取时默认空数组。 */
  workspaces?: WorkspaceMount[]
}

export interface BackupDocument extends BackupPayload {
  version: number
  exportedAt: string
  /** 解析出口一律给数组（旧备份缺省填空数组）。 */
  workspaces: WorkspaceMount[]
}

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export function createBackup(payload: BackupPayload, context: { now: string }): BackupDocument {
  return {
    version: BACKUP_VERSION,
    exportedAt: context.now,
    conversations: payload.conversations,
    messages: payload.messages,
    assistants: payload.assistants,
    workspaces: payload.workspaces ?? []
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isConversation(value: unknown): value is Conversation {
  if (!isObject(value)) {
    return false
  }
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    (value.assistantId === null || typeof value.assistantId === 'string') &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  )
}

/**
 * 旧备份（v1）允许会话 `assistantId` 为 `null`（裸聊天）。运行时契约已收紧为必填，
 * 所以导入时统一归一到默认助手，避免把 `null` 混进内存击穿类型。
 */
function normalizeConversation(value: Conversation): Conversation {
  const raw = value.assistantId as string | null
  if (typeof raw === 'string' && raw !== '') {
    return value
  }
  return { ...value, assistantId: DEFAULT_ASSISTANT_ID }
}

/** 目录挂载登记的形状校验：字段全是纯 JSON，缺一个就当脏数据拒收。 */
function isWorkspaceMount(value: unknown): value is WorkspaceMount {
  if (!isObject(value)) {
    return false
  }
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.rootPath === 'string' &&
    Array.isArray(value.ignoreGlobs) &&
    (value.ignoreGlobs as unknown[]).every((item) => typeof item === 'string') &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  )
}

function isMessage(value: unknown): value is Message {
  if (!isObject(value)) {
    return false
  }
  return (
    typeof value.id === 'string' &&
    typeof value.conversationId === 'string' &&
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.content === 'string' &&
    (value.status === 'complete' || value.status === 'error') &&
    (value.references === undefined ||
      (Array.isArray(value.references) &&
        value.references.every(
          (item) =>
            isObject(item) && typeof item.chunkId === 'string' && typeof item.source === 'string'
        ))) &&
    // 带图会话要能导出再恢复：images 必须是合法元数据数组
    (value.images === undefined ||
      (Array.isArray(value.images) &&
        value.images.every(
          (item) =>
            isObject(item) &&
            typeof item.id === 'string' &&
            typeof item.mimeType === 'string' &&
            typeof item.name === 'string' &&
            typeof item.sizeBytes === 'number'
        ))) &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  )
}

function isAssistant(value: unknown): value is Assistant {
  if (!isObject(value)) {
    return false
  }
  const params = value.params
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.systemPrompt === 'string' &&
    (value.providerId === null || typeof value.providerId === 'string') &&
    (value.modelId === null || typeof value.modelId === 'string') &&
    isObject(params) &&
    typeof params.temperature === 'number' &&
    typeof params.maxTokens === 'number' &&
    typeof params.topP === 'number' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  )
}

export function parseBackup(text: string): Validation<BackupDocument> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, errors: ['E_BACKUP_NOT_JSON'] }
  }

  if (!isObject(parsed)) {
    return { ok: false, errors: ['E_BACKUP_SHAPE'] }
  }
  if (parsed.version !== BACKUP_VERSION) {
    // 版本先判：结构可能完全不同，先按新版本乱读一遍只会更糟。
    return { ok: false, errors: ['E_BACKUP_VERSION'] }
  }

  const { conversations, messages, assistants } = parsed
  if (!Array.isArray(conversations) || !Array.isArray(messages) || !Array.isArray(assistants)) {
    return { ok: false, errors: ['E_BACKUP_SHAPE'] }
  }

  // 旧备份没有 workspaces：缺省即空数组，向后 100% 兼容。
  const rawWorkspaces = parsed.workspaces === undefined ? [] : parsed.workspaces
  if (!Array.isArray(rawWorkspaces) || !rawWorkspaces.every(isWorkspaceMount)) {
    return { ok: false, errors: ['E_BACKUP_SHAPE'] }
  }
  const workspaces = rawWorkspaces as WorkspaceMount[]

  if (
    !conversations.every(isConversation) ||
    !messages.every(isMessage) ||
    !assistants.every(isAssistant)
  ) {
    return { ok: false, errors: ['E_BACKUP_SHAPE'] }
  }

  return {
    ok: true,
    value: {
      version: BACKUP_VERSION,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      conversations: conversations.map(normalizeConversation),
      messages,
      assistants,
      workspaces
    }
  }
}

export function summarizeBackup(doc: BackupDocument): {
  conversations: number
  messages: number
  assistants: number
} {
  return {
    conversations: doc.conversations.length,
    messages: doc.messages.length,
    assistants: doc.assistants.length
  }
}
