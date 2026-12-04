// ipc/validators —— 进程边界的运行时校验（不依赖 electron，可直接单测）。
//
// 为什么单独成文件：这些判断原来散在五个 handler 里，各自复制同一份 UUID
// 正则与字段检查——改一处漏一处的风险很高，而且一行都测不到。
//
// 铁律：渲染进程是**不可信**的。TypeScript 类型在跨进程时不存在，
// 所以每个入参都必须真的验一遍。
import type {
  AgentPermissionMode,
  AgentRunRequest,
  AntigravityAuthConfigRequest,
  AntigravityAuthMethod,
  ChatSendRequest,
  CreateConversationRequest,
  ProviderSettingsDraftRequest,
  SaveProviderAccountRequest,
  UsageRangeDto
} from '../../shared/types/ipc.ts'
import { AGENT_PERMISSION_MODES } from '../../shared/types/ipc.ts'
import type { AssistantDraft } from '../ai/domain/assistant.ts'
import {
  isProviderAccountId,
  isWireProtocol,
  type ProviderAccountParams
} from '../ai/domain/providerAccounts.ts'

export { isProviderAccountId } from '../ai/domain/providerAccounts.ts'

const MAX_TEXT_LENGTH = 8_000

/** 边界层沿用原有 import 路径；实现已下沉到 utils（服务层也要用）。 */
export { isUuid } from '../utils/uuid.ts'
import { isUuid } from '../utils/uuid.ts'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isChatSendRequest(value: unknown): value is ChatSendRequest {
  if (!isObject(value)) {
    return false
  }
  if (
    value.assistantId !== undefined &&
    value.assistantId !== null &&
    (typeof value.assistantId !== 'string' || value.assistantId.length > 120)
  ) {
    return false
  }
  if (value.images !== undefined && !isMessageImages(value.images)) {
    return false
  }
  if (value.localFilePaths !== undefined) {
    if (!Array.isArray(value.localFilePaths) || value.localFilePaths.length > 6) {
      return false
    }
    if (
      !value.localFilePaths.every(
        (item) => typeof item === 'string' && item !== '' && item.length <= 4096
      )
    ) {
      return false
    }
  }
  return (
    isUuid(value.id) &&
    isUuid(value.conversationId) &&
    typeof value.text === 'string' &&
    value.text.length <= MAX_TEXT_LENGTH &&
    // 纯图消息允许没有文字，但必须真的带图；纯文件消息同理。
    (value.text.trim() !== '' ||
      (Array.isArray(value.images) && value.images.length > 0) ||
      (Array.isArray(value.localFilePaths) && value.localFilePaths.length > 0))
  )
}

const MAX_IMAGES_PER_MESSAGE = 6
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** 附图元数据的运行时形状：数量、UUID、MIME 白名单、sizeBytes 合法性。 */
export function isMessageImages(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IMAGES_PER_MESSAGE) {
    return false
  }
  for (const item of value) {
    if (!isObject(item)) {
      return false
    }
    if (!isUuid(item.id)) {
      return false
    }
    if (typeof item.mimeType !== 'string' || !IMAGE_MIMES.includes(item.mimeType)) {
      return false
    }
    if (typeof item.name !== 'string' || item.name.length > 200) {
      return false
    }
    if (
      typeof item.sizeBytes !== 'number' ||
      !Number.isFinite(item.sizeBytes) ||
      item.sizeBytes <= 0
    ) {
      return false
    }
  }
  return true
}

export function isCreateConversationRequest(
  value: unknown
): value is CreateConversationRequest | undefined {
  if (value === undefined) {
    return true
  }
  if (!isObject(value)) {
    return false
  }
  const optionalId = (field: unknown): boolean =>
    field === undefined || field === null || typeof field === 'string'
  return (
    (value.title === undefined || typeof value.title === 'string') &&
    optionalId(value.assistantId) &&
    optionalId(value.workspaceId) &&
    optionalId(value.groupId) &&
    (value.isHome === undefined || typeof value.isHome === 'boolean') &&
    (value.isHome !== true ||
      (typeof value.assistantId === 'string' &&
        value.assistantId !== '' &&
        (value.groupId === undefined || value.groupId === null)))
  )
}

export function isAssistantDraft(value: unknown): value is AssistantDraft {
  if (!isObject(value) || typeof value.name !== 'string') {
    return false
  }
  if (value.systemPrompt !== undefined && typeof value.systemPrompt !== 'string') {
    return false
  }
  if (value.modelId !== undefined && value.modelId !== null && typeof value.modelId !== 'string') {
    return false
  }
  if (
    value.providerId !== undefined &&
    value.providerId !== null &&
    typeof value.providerId !== 'string'
  ) {
    return false
  }
  if (value.params !== undefined && !isObject(value.params)) {
    return false
  }
  if (value.params !== undefined) {
    const effort = (value.params as Record<string, unknown>)['effort']
    if (
      effort !== undefined &&
      effort !== null &&
      (typeof effort !== 'string' ||
        !['low', 'mid', 'high', 'xhigh', 'max'].includes(effort))
    ) {
      return false
    }
  }
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    return false
  }
  if (
    value.permissionMode !== undefined &&
    !AGENT_PERMISSION_MODES.includes(value.permissionMode as AgentPermissionMode)
  ) {
    return false
  }
  if (value.avatar !== undefined && value.avatar !== null && typeof value.avatar !== 'string') {
    return false
  }
  return true
}

export function isProviderSettingsDraft(
  value: unknown
): value is ProviderSettingsDraftRequest {
  if (!isObject(value)) {
    return false
  }
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') {
    return false
  }
  if (
    value.providerId !== undefined &&
    value.providerId !== 'deepseek' &&
    value.providerId !== 'ollama'
  ) {
    return false
  }
  if (value.baseUrl !== undefined && typeof value.baseUrl !== 'string') {
    return false
  }
  if (value.model !== undefined && typeof value.model !== 'string') {
    return false
  }
  if (value.params !== undefined) {
    if (!isObject(value.params)) {
      return false
    }
    for (const key of ['temperature', 'maxTokens', 'topP']) {
      const item = value.params[key]
      if (item !== undefined && typeof item !== 'number') {
        return false
      }
    }
  }
  return true
}

export function isAgentRunRequest(value: unknown): value is AgentRunRequest {
  if (!isObject(value)) {
    return false
  }
  if (!isUuid(value.id) || typeof value.goal !== 'string' || value.goal.trim() === '') {
    return false
  }
  const confirmed = value.confirmedStepIds
  if (confirmed !== undefined) {
    if (!Array.isArray(confirmed) || !confirmed.every((item) => typeof item === 'string')) {
      return false
    }
  }
  if (
    value.permissionMode !== undefined &&
    !AGENT_PERMISSION_MODES.includes(value.permissionMode as AgentPermissionMode)
  ) {
    return false
  }
  if (
    value.workspaceId !== undefined &&
    value.workspaceId !== null &&
    !isUuid(value.workspaceId)
  ) {
    return false
  }
  return true
}

export function isBranchConversationRequest(value: unknown): value is {
  conversationId: string
  upToMessageId: string
  title?: string
} {
  if (!isObject(value)) {
    return false
  }
  return (
    isUuid(value.conversationId) &&
    isUuid(value.upToMessageId) &&
    (value.title === undefined || typeof value.title === 'string')
  )
}

export function isWorkspaceImportPath(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** 会话级模型设置：model 允许 null / 字符串；params 只允许三个数字字段。 */
export function isConversationModelPatch(value: unknown): value is {
  model?: string | null
  providerId?: string | null
  params?: { temperature?: number; maxTokens?: number; topP?: number }
} {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const input = value as Record<string, unknown>

  if ('model' in input && input['model'] !== null && typeof input['model'] !== 'string') {
    return false
  }

  if (
    'providerId' in input &&
    input['providerId'] !== null &&
    typeof input['providerId'] !== 'string'
  ) {
    return false
  }

  if ('params' in input && input['params'] !== undefined) {
    const params = input['params']
    if (typeof params !== 'object' || params === null) {
      return false
    }
    for (const key of ['temperature', 'maxTokens', 'topP']) {
      const raw = (params as Record<string, unknown>)[key]
      if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw))) {
        return false
      }
    }
    const effort = (params as Record<string, unknown>)['effort']
    if (
      effort !== undefined &&
      effort !== null &&
      (typeof effort !== 'string' ||
        !['low', 'mid', 'high', 'xhigh', 'max'].includes(effort))
    ) {
      return false
    }
  }

  return true
}

function isAccountParams(value: unknown): value is ProviderAccountParams {
  if (!isObject(value)) {
    return false
  }
  for (const key of ['temperature', 'maxTokens', 'topP']) {
    const item = value[key]
    if (item !== undefined && (typeof item !== 'number' || !Number.isFinite(item))) {
      return false
    }
  }
  return true
}

/** 多服务商账户保存请求：只做形状校验，范围校验在领域层。 */
export function isSaveProviderAccountRequest(
  value: unknown
): value is SaveProviderAccountRequest {
  if (!isObject(value)) {
    return false
  }
  if (!isProviderAccountId(value.providerId)) {
    return false
  }
  if (value.protocol !== undefined && !isWireProtocol(value.protocol)) {
    return false
  }
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') {
    return false
  }
  if (typeof value.baseUrl !== 'string') {
    return false
  }
  if (value.defaultModel !== undefined && typeof value.defaultModel !== 'string') {
    return false
  }
  if (value.params !== undefined && !isAccountParams(value.params)) {
    return false
  }
  return true
}

const USAGE_RANGES: readonly UsageRangeDto[] = ['today', '7d', '30d', 'all']

export function isUsageRange(value: unknown): value is UsageRangeDto {
  return typeof value === 'string' && (USAGE_RANGES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------- 反重力（Antigravity）

/** Profile id 会被拼进目录名与文件名：只允许安全字符。 */
const ANTIGRAVITY_PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function isAntigravityProfileId(value: unknown): value is string {
  return typeof value === 'string' && ANTIGRAVITY_PROFILE_ID.test(value)
}

const ANTIGRAVITY_AUTH_METHODS: readonly AntigravityAuthMethod[] = [
  'oauth-personal',
  'oauth-business',
  'gemini-api-key',
  'agent-platform'
]

/**
 * 读一个「可选字符串」字段。三态必须分开：
 *   未传（键不存在）→ `{ ok: true, value: undefined }`：合法省略，保留原值
 *   显式 null       → `{ ok: true, value: null }`：显式清空
 *   其它类型 / 超长  → `{ ok: false }`：真正的走私，整单拒绝
 *
 * 把「未传」也当错误（PR #33 的 P0）会让渲染层只传两三个字段时整单 100% 失败。
 */
function readOptionalString(
  record: Record<string, unknown>,
  key: string
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (!(key in record)) {
    return { ok: true, value: undefined }
  }
  const raw = record[key]
  if (raw === undefined || raw === null) {
    return { ok: true, value: null }
  }
  if (typeof raw !== 'string' || raw.length > 4096) {
    return { ok: false }
  }
  return { ok: true, value: raw }
}

export function isAntigravityAuthConfigRequest(
  value: unknown
): value is AntigravityAuthConfigRequest {
  if (!isObject(value)) {
    return false
  }
  if (!isAntigravityProfileId(value.profileId)) {
    return false
  }
  if (
    typeof value.authMethod !== 'string' ||
    !ANTIGRAVITY_AUTH_METHODS.includes(value.authMethod as AntigravityAuthMethod)
  ) {
    return false
  }
  const record = value as unknown as Record<string, unknown>
  for (const key of ['gcpProject', 'gcpLocation', 'apiKey', 'label']) {
    if (!readOptionalString(record, key).ok) {
      return false
    }
  }
  return true
}

/**
 * 把已校验的请求归一成 DTO。
 *
 * 与校验分开是因为「省略」与「null」在类型上都可空，但语义不同，
 * 调用方需要拿到 `undefined` 才能判断「保留原值」。
 */
export function toAntigravityAuthConfig(value: unknown): AntigravityAuthConfigRequest | null {
  if (!isAntigravityAuthConfigRequest(value)) {
    return null
  }
  // 已经过 `isAntigravityAuthConfigRequest`：这里只需要按键名读数，不走类型系统。
  const record = value as unknown as Record<string, unknown>
  const gcpProject = readOptionalString(record, 'gcpProject')
  const gcpLocation = readOptionalString(record, 'gcpLocation')
  const apiKey = readOptionalString(record, 'apiKey')
  const label = readOptionalString(record, 'label')
  if (!gcpProject.ok || !gcpLocation.ok || !apiKey.ok || !label.ok) {
    return null
  }
  return {
    profileId: record['profileId'] as string,
    authMethod: record['authMethod'] as AntigravityAuthMethod,
    gcpProject: gcpProject.value,
    gcpLocation: gcpLocation.value,
    apiKey: apiKey.value,
    label: label.value
  }
}
