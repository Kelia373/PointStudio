// ipc/conversation —— 会话与消息的跨进程边界。
//
// 与 chat 的区别：这里全是「一问一答」的请求，没有推流，所以一律用 invoke。
// 边界只做：校验参数 → 委托 service → 把领域错误码原样回去（不翻译成文案）。
import { ipcMain } from 'electron'

import {
  CONVERSATION_CHANNELS,
  DEFAULT_ASSISTANT_ID,
  type ConversationDto,
  type IpcResult,
  type MessageDto
} from '../../shared/types/ipc.ts'
import type { Conversation, Message } from '../ai/domain/conversation.ts'
import type { ConversationService } from '../services/conversationService.ts'
import { renderConversationMarkdown } from '../services/exportService.ts'
import { branchConversation, deleteTurn, truncateFrom } from '../services/turnService.ts'
import {
  isBranchConversationRequest,
  isConversationModelPatch,
  isCreateConversationRequest,
  isUuid
} from './validators.ts'

function toConversationDto(conversation: Conversation): ConversationDto {
  return {
    id: conversation.id,
    title: conversation.title,
    assistantId: conversation.assistantId,
    ...(conversation.workspaceId !== undefined ? { workspaceId: conversation.workspaceId } : {}),
    ...(conversation.workspaceIds && conversation.workspaceIds.length > 0
      ? { workspaceIds: conversation.workspaceIds }
      : {}),
    ...(conversation.model ? { model: conversation.model } : {}),
    ...(conversation.providerId ? { providerId: conversation.providerId } : {}),
    ...(conversation.groupId ? { groupId: conversation.groupId } : {}),
    ...(conversation.isHome ? { isHome: true } : {}),
    ...(conversation.params ? { params: conversation.params } : {}),
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt
  }
}

function toMessageDto(message: Message): MessageDto {
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role,
    content: message.content,
    status: message.status,
    ...(message.references ? { references: message.references } : {}),
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(typeof message.reasoningMs === 'number' ? { reasoningMs: message.reasoningMs } : {}),
    ...(message.attachedFiles && message.attachedFiles.length > 0
      ? { attachedFiles: message.attachedFiles }
      : {}),
    ...(typeof message.assistantId === 'string' ? { assistantId: message.assistantId } : {}),
    ...(typeof message.providerId === 'string' ? { providerId: message.providerId } : {}),
    ...(typeof message.modelId === 'string' ? { modelId: message.modelId } : {}),
    ...(message.images && message.images.length > 0 ? { images: message.images } : {}),
    createdAt: message.createdAt
  }
}


/** 一次重发最多能带多少张图：与「一条消息最多 6 张」同量级，留余量防滥用。 */
const MAX_KEEP_IMAGES = 32

/**
 * 校验「这一轮要保留的附图 id」。
 * 返回 undefined = 没传；null = 传了但非法；Set = 合法集合。
 */
function keepImageIdsOf(value: unknown): Set<string> | null | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || value.length > MAX_KEEP_IMAGES) {
    return null
  }
  const ids = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !isUuid(item)) {
      return null
    }
    ids.add(item)
  }
  return ids
}

export interface ConversationIpcOptions {
  conversations: ConversationService
  /**
   * 删会话 / 删轮次 / 截断后回调：用于回收不再被引用的附图（可选）。
   * `keepImageIds`：这一轮马上要重发的图，回收时必须放过（截断 → 重发之间有窗口期）。
   */
  onMessagesChanged?: (keepImageIds?: ReadonlySet<string>) => Promise<void>
}

export function registerConversationIpc(options: ConversationIpcOptions): void {
  const service = options.conversations

  ipcMain.handle(CONVERSATION_CHANNELS.list, async (): Promise<ConversationDto[]> => {
    const items = await service.list()
    return items.map(toConversationDto)
  })

  ipcMain.handle(
    CONVERSATION_CHANNELS.create,
    async (_event, request: unknown): Promise<IpcResult<ConversationDto>> => {
      if (!isCreateConversationRequest(request)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.create(request ?? {})
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.rename,
    async (_event, id: unknown, title: unknown): Promise<IpcResult<ConversationDto>> => {
      if (typeof id !== 'string' || !isUuid(id) || typeof title !== 'string') {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.rename(id, title)
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.remove,
    async (_event, id: unknown): Promise<IpcResult<true>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.remove(id)
      if (result.ok) {
        await options.onMessagesChanged?.()
      }
      return result.ok ? { ok: true, value: true } : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.setAssistant,
    async (_event, id: unknown, assistantId: unknown): Promise<IpcResult<ConversationDto>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      if (assistantId !== null && (typeof assistantId !== 'string' || !isUuid(assistantId))) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.setAssistant(id, assistantId)
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.setWorkspace,
    async (_event, id: unknown, workspaceId: unknown): Promise<IpcResult<ConversationDto>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      if (workspaceId !== null && (typeof workspaceId !== 'string' || !isUuid(workspaceId))) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.setWorkspace(id, workspaceId)
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.setWorkspaces,
    async (_event, id: unknown, workspaceIds: unknown): Promise<IpcResult<ConversationDto>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      if (
        !Array.isArray(workspaceIds) ||
        workspaceIds.length > 8 ||
        !workspaceIds.every((item) => typeof item === 'string' && isUuid(item))
      ) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await service.setWorkspaces(id, workspaceIds as string[])
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.setModel,
    async (_event, id: unknown, patch: unknown): Promise<IpcResult<ConversationDto>> => {
      if (typeof id !== 'string' || !isUuid(id) || !isConversationModelPatch(patch)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const saved = await service.setModel(id, patch)
      return saved.ok
        ? { ok: true, value: toConversationDto(saved.value) }
        : { ok: false, code: saved.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.deleteTurn,
    async (
      _event,
      conversationId: unknown,
      messageId: unknown
    ): Promise<IpcResult<{ removed: number }>> => {
      if (
        typeof conversationId !== 'string' ||
        !isUuid(conversationId) ||
        typeof messageId !== 'string' ||
        !isUuid(messageId)
      ) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await deleteTurn(service, conversationId, messageId)
      if (result.ok) {
        await options.onMessagesChanged?.()
      }
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.exportMarkdown,
    async (_event, id: unknown): Promise<IpcResult<string>> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const conversation = await service.get(id)
      if (!conversation) {
        return { ok: false, code: 'E_NOT_FOUND' }
      }
      const messages = await service.listMessages(id)
      return { ok: true, value: renderConversationMarkdown(conversation, messages) }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.messages,
    async (_event, id: unknown): Promise<MessageDto[]> => {
      if (typeof id !== 'string' || !isUuid(id)) {
        return []
      }
      const items = await service.listMessages(id)
      return items.map(toMessageDto)
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.truncateFrom,
    async (
      _event,
      conversationId: unknown,
      fromMessageId: unknown,
      keepImageIds?: unknown
    ): Promise<IpcResult<{ removed: number }>> => {
      if (
        typeof conversationId !== 'string' ||
        !isUuid(conversationId) ||
        typeof fromMessageId !== 'string' ||
        !isUuid(fromMessageId)
      ) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const keepIds = keepImageIdsOf(keepImageIds)
      if (keepIds === null) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await truncateFrom(service, conversationId, fromMessageId)
      if (result.ok) {
        await options.onMessagesChanged?.(keepIds)
      }
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

  ipcMain.handle(
    CONVERSATION_CHANNELS.branch,
    async (_event, request: unknown): Promise<IpcResult<ConversationDto>> => {
      if (!isBranchConversationRequest(request)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const result = await branchConversation(service, request, { adoptTo: DEFAULT_ASSISTANT_ID })
      return result.ok
        ? { ok: true, value: toConversationDto(result.value) }
        : { ok: false, code: result.errors[0] ?? 'E_UNKNOWN' }
    }
  )

}

