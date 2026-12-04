import { contextBridge, ipcRenderer } from 'electron'

// 预加载层是 renderer 与 main 之间唯一的桥。
// 所有 IPC 能力都必须从这里白名单式导出，不允许在 renderer 里直接 import electron。
//
// 每个订阅方法都返回「解绑函数」：React 的 effect 清理阶段必须调用，
// 否则每渲染一次就多挂一个监听，流式内容会被重复追加。

import {
  ASSISTANT_CHANNELS,
  CHAT_CHANNELS,
  CONVERSATION_CHANNELS,
  PROVIDERS_CHANNELS,
  type AssistantBridge,
  type AssistantDto,
  type BranchConversationRequest,
  type AssistantDraftRequest,
  type ChatBridge,
  type ChatChunkEvent,
  type ChatDoneEvent,
  type ChatErrorEvent,
  type ChatNoticeEvent,
  type ChatSendRequest,
  type ChatSendResult,
  type ChatUsageEvent,
  type ConversationBridge,
  type ConversationDto,
  type ConversationParamsDto,
  type CreateConversationRequest,
  type FetchModelsResultDto,
  type IpcResult,
  type MessageDto,
  type PointStudioApi,
  type ProviderAccountViewDto,
  type ProviderUsageDto,
  type ProvidersBridge,
  type SaveProviderAccountRequest,
  type UsageLedgerSummaryDto,
  type UsageRangeDto,
  SETTINGS_CHANNELS,
  WORKSPACE_CHANNELS,
  AGENT_CHANNELS,
  CLI_CHANNELS,
  BACKUP_CHANNELS,
  MCP_CHANNELS,
  type McpBridge,
  type McpConnectionDto,
  type BackupBridge,
  type RestoreCountsDto,
  type RestoreModeDto,
  type AgentBridge,
  type AgentEventDto,
  type CliBridge,
  type CliPromptDisposalDto,
  type CliRunEventDto,
  type CliStartRequest,
  type CliStartResultDto,
  type CliStatusDto,
  ANTIGRAVITY_CHANNELS,
  type AntigravityAuthConfigRequest,
  type AntigravityAuthFlowDto,
  type AntigravityBridge,
  type AntigravityCreateProfileRequest,
  type AntigravityEventDto,
  type AntigravityProfileDto,
  type AntigravityStatusDto,
  type AgentRunRequest,
  type WorkspaceBridge,
  type WorkspaceFileDto,
  type ProviderSettingsDraftRequest,
  type ProviderSettingsViewDto,
  type SettingsBridge,
  CLIPBOARD_CHANNELS,
  type ClipboardBridge,
  type ClipboardImageDraft,
  ATTACHMENT_CHANNELS,
  type AttachmentsBridge,
  type MessageImageDto,
  type SaveAttachmentRequest,
  WORKSPACE_MOUNT_CHANNELS,
  LOCAL_FILE_CHANNELS,
  type WorkspaceMountsBridge,
  type WorkspaceMountDto,
  type WorkspaceTreeEntryDto,
  type LocalFilesBridge,
  type LocalFileReadDto
} from '../shared/types/ipc.ts'

type Unsubscribe = () => void

function subscribe<TPayload>(
  channel: string,
  listener: (payload: TPayload) => void
): Unsubscribe {
  // 包一层：渲染进程只能拿到 payload，拿不到 IpcRendererEvent（里面有权能信息）。
  const handler = (_event: unknown, payload: TPayload): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const chat: ChatBridge = {
  send: (request: ChatSendRequest): Promise<ChatSendResult> =>
    ipcRenderer.invoke(CHAT_CHANNELS.send, request) as Promise<ChatSendResult>,
  cancel: (id: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(CHAT_CHANNELS.cancel, id) as Promise<IpcResult<true>>,
  onChunk: (listener: (event: ChatChunkEvent) => void): Unsubscribe =>
    subscribe(CHAT_CHANNELS.chunk, listener),
  onDone: (listener: (event: ChatDoneEvent) => void): Unsubscribe =>
    subscribe(CHAT_CHANNELS.done, listener),
  onError: (listener: (event: ChatErrorEvent) => void): Unsubscribe =>
    subscribe(CHAT_CHANNELS.error, listener),
  onNotice: (listener: (event: ChatNoticeEvent) => void): Unsubscribe =>
    subscribe(CHAT_CHANNELS.notice, listener),
  onUsage: (listener: (event: ChatUsageEvent) => void): Unsubscribe =>
    subscribe(CHAT_CHANNELS.usage, listener)
}

const conversations: ConversationBridge = {
  list: (): Promise<ConversationDto[]> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.list) as Promise<ConversationDto[]>,
  create: (request?: CreateConversationRequest): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.create, request) as Promise<IpcResult<ConversationDto>>,
  rename: (id: string, title: string): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.rename, id, title) as Promise<IpcResult<ConversationDto>>,
  remove: (id: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.remove, id) as Promise<IpcResult<true>>,
  messages: (id: string): Promise<MessageDto[]> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.messages, id) as Promise<MessageDto[]>,
  setAssistant: (id: string, assistantId: string | null): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(
      CONVERSATION_CHANNELS.setAssistant,
      id,
      assistantId
    ) as Promise<IpcResult<ConversationDto>>,
  setWorkspace: (id: string, workspaceId: string | null): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(
      CONVERSATION_CHANNELS.setWorkspace,
      id,
      workspaceId
    ) as Promise<IpcResult<ConversationDto>>,
  setWorkspaces: (id: string, workspaceIds: string[]): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(
      CONVERSATION_CHANNELS.setWorkspaces,
      id,
      workspaceIds
    ) as Promise<IpcResult<ConversationDto>>,
  setModel: (
    id: string,
    patch: { model?: string | null; params?: ConversationParamsDto }
  ): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.setModel, id, patch) as Promise<
      IpcResult<ConversationDto>
    >,
  deleteTurn: (
    conversationId: string,
    messageId: string
  ): Promise<IpcResult<{ removed: number }>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.deleteTurn, conversationId, messageId) as Promise<
      IpcResult<{ removed: number }>
    >,
  exportMarkdown: (conversationId: string): Promise<IpcResult<string>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.exportMarkdown, conversationId) as Promise<
      IpcResult<string>
    >,
  truncateFrom: (
    conversationId: string,
    fromMessageId: string,
    keepImageIds?: readonly string[]
  ): Promise<IpcResult<{ removed: number }>> =>
    ipcRenderer.invoke(
      CONVERSATION_CHANNELS.truncateFrom,
      conversationId,
      fromMessageId,
      keepImageIds
    ) as Promise<IpcResult<{ removed: number }>>,
  branch: (request: BranchConversationRequest): Promise<IpcResult<ConversationDto>> =>
    ipcRenderer.invoke(CONVERSATION_CHANNELS.branch, request) as Promise<
      IpcResult<ConversationDto>
    >
}

const assistants: AssistantBridge = {
  list: (): Promise<AssistantDto[]> =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.list) as Promise<AssistantDto[]>,
  create: (request: AssistantDraftRequest): Promise<IpcResult<AssistantDto>> =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.create, request) as Promise<IpcResult<AssistantDto>>,
  update: (id: string, request: AssistantDraftRequest): Promise<IpcResult<AssistantDto>> =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.update, id, request) as Promise<IpcResult<AssistantDto>>,
  remove: (id: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.remove, id) as Promise<IpcResult<true>>
}

const providers: ProvidersBridge = {
  listAccounts: (): Promise<ProviderAccountViewDto[]> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.listAccounts) as Promise<ProviderAccountViewDto[]>,
  saveAccount: (request: SaveProviderAccountRequest): Promise<IpcResult<ProviderAccountViewDto>> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.saveAccount, request) as Promise<
      IpcResult<ProviderAccountViewDto>
    >,
  clearAccount: (providerId: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.clearAccount, providerId) as Promise<IpcResult<true>>,
  fetchModels: (providerId: string): Promise<IpcResult<FetchModelsResultDto>> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.fetchModels, providerId) as Promise<
      IpcResult<FetchModelsResultDto>
    >,
  fetchUsage: (providerId: string): Promise<IpcResult<ProviderUsageDto>> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.fetchUsage, providerId) as Promise<
      IpcResult<ProviderUsageDto>
    >,
  readLedger: (range: UsageRangeDto): Promise<UsageLedgerSummaryDto> =>
    ipcRenderer.invoke(PROVIDERS_CHANNELS.readLedger, range) as Promise<UsageLedgerSummaryDto>
}

const settings: SettingsBridge = {
  readProvider: (): Promise<ProviderSettingsViewDto> =>
    ipcRenderer.invoke(SETTINGS_CHANNELS.readProvider) as Promise<ProviderSettingsViewDto>,
  saveProvider: (request: ProviderSettingsDraftRequest): Promise<IpcResult<ProviderSettingsViewDto>> =>
    ipcRenderer.invoke(SETTINGS_CHANNELS.saveProvider, request) as Promise<
      IpcResult<ProviderSettingsViewDto>
    >,
  clearProvider: (): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(SETTINGS_CHANNELS.clearProvider) as Promise<IpcResult<true>>
}

const workspace: WorkspaceBridge = {
  list: (): Promise<WorkspaceFileDto[]> =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.list) as Promise<WorkspaceFileDto[]>,
  importPath: (absolutePath: string): Promise<IpcResult<WorkspaceFileDto>> =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.import, absolutePath) as Promise<IpcResult<WorkspaceFileDto>>,
  pickAndImport: (): Promise<IpcResult<WorkspaceFileDto>> =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.pickAndImport) as Promise<IpcResult<WorkspaceFileDto>>,
  remove: (id: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.remove, id) as Promise<IpcResult<true>>,
  readChunk: (
    chunkId: string
  ): Promise<IpcResult<{ path: string; index: number; text: string }>> =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.readChunk, chunkId) as Promise<
      IpcResult<{ path: string; index: number; text: string }>
    >
}

const workspaceMounts: WorkspaceMountsBridge = {
  list: (): Promise<WorkspaceMountDto[]> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.list) as Promise<WorkspaceMountDto[]>,
  pickAndMount: (): Promise<IpcResult<WorkspaceMountDto>> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.pickAndMount) as Promise<
      IpcResult<WorkspaceMountDto>
    >,
  mount: (request: { rootPath: string; name?: string }): Promise<IpcResult<WorkspaceMountDto>> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.mount, request) as Promise<
      IpcResult<WorkspaceMountDto>
    >,
  rename: (id: string, name: string): Promise<IpcResult<WorkspaceMountDto>> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.rename, id, name) as Promise<
      IpcResult<WorkspaceMountDto>
    >,
  unmount: (id: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.unmount, id) as Promise<IpcResult<true>>,
  listTree: (
    id: string,
    relativeDir?: string
  ): Promise<IpcResult<WorkspaceTreeEntryDto[]>> =>
    ipcRenderer.invoke(WORKSPACE_MOUNT_CHANNELS.listTree, id, relativeDir) as Promise<
      IpcResult<WorkspaceTreeEntryDto[]>
    >
}

const localFiles: LocalFilesBridge = {
  pick: (): Promise<IpcResult<LocalFileReadDto>> =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.pick) as Promise<IpcResult<LocalFileReadDto>>,
  read: (absolutePath: string): Promise<IpcResult<LocalFileReadDto>> =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.read, absolutePath) as Promise<
      IpcResult<LocalFileReadDto>
    >
}

const agent: AgentBridge = {
  run: (request: AgentRunRequest): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(AGENT_CHANNELS.run, request) as Promise<IpcResult<true>>,
  onEvent: (listener: (event: AgentEventDto) => void): Unsubscribe =>
    subscribe(AGENT_CHANNELS.event, listener)
}

const cli: CliBridge = {
  start: (request: CliStartRequest): Promise<IpcResult<CliStartResultDto>> =>
    ipcRenderer.invoke(CLI_CHANNELS.start, request) as Promise<IpcResult<CliStartResultDto>>,
  send: (text: string): Promise<IpcResult<CliPromptDisposalDto>> =>
    ipcRenderer.invoke(CLI_CHANNELS.send, text) as Promise<IpcResult<CliPromptDisposalDto>>,
  stop: (): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(CLI_CHANNELS.stop) as Promise<IpcResult<true>>,
  status: (): Promise<CliStatusDto> =>
    ipcRenderer.invoke(CLI_CHANNELS.status) as Promise<CliStatusDto>,
  onEvent: (listener: (event: CliRunEventDto) => void): Unsubscribe =>
    subscribe(CLI_CHANNELS.event, listener)
}

const antigravity: AntigravityBridge = {
  status: (): Promise<AntigravityStatusDto> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.status) as Promise<AntigravityStatusDto>,
  installRuntime: (): Promise<IpcResult<AntigravityStatusDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.installRuntime) as Promise<
      IpcResult<AntigravityStatusDto>
    >,
  setCustomRuntimePath: (path: string | null): Promise<IpcResult<AntigravityStatusDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.setCustomRuntimePath, path) as Promise<
      IpcResult<AntigravityStatusDto>
    >,
  createProfile: (
    request: AntigravityCreateProfileRequest
  ): Promise<IpcResult<AntigravityProfileDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.createProfile, request) as Promise<
      IpcResult<AntigravityProfileDto>
    >,
  switchProfile: (profileId: string): Promise<IpcResult<AntigravityStatusDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.switchProfile, profileId) as Promise<
      IpcResult<AntigravityStatusDto>
    >,
  removeProfile: (profileId: string): Promise<IpcResult<AntigravityStatusDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.removeProfile, profileId) as Promise<
      IpcResult<AntigravityStatusDto>
    >,
  saveAuthConfig: (
    request: AntigravityAuthConfigRequest
  ): Promise<IpcResult<AntigravityProfileDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.saveAuthConfig, request) as Promise<
      IpcResult<AntigravityProfileDto>
    >,
  startAuth: (profileId: string): Promise<IpcResult<AntigravityAuthFlowDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.startAuth, profileId) as Promise<
      IpcResult<AntigravityAuthFlowDto>
    >,
  submitCallbackUrl: (url: string): Promise<IpcResult<AntigravityAuthFlowDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.submitCallbackUrl, url) as Promise<
      IpcResult<AntigravityAuthFlowDto>
    >,
  reopenAuthUrl: (): Promise<IpcResult<AntigravityAuthFlowDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.reopenAuthUrl) as Promise<
      IpcResult<AntigravityAuthFlowDto>
    >,
  cancelAuth: (): Promise<IpcResult<AntigravityAuthFlowDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.cancelAuth) as Promise<IpcResult<AntigravityAuthFlowDto>>,
  signOut: (profileId: string): Promise<IpcResult<AntigravityStatusDto>> =>
    ipcRenderer.invoke(ANTIGRAVITY_CHANNELS.signOut, profileId) as Promise<
      IpcResult<AntigravityStatusDto>
    >,
  onEvent: (listener: (event: AntigravityEventDto) => void): Unsubscribe =>
    subscribe(ANTIGRAVITY_CHANNELS.event, listener)
}

const backup: BackupBridge = {  exportText: (): Promise<IpcResult<string>> =>
    ipcRenderer.invoke(BACKUP_CHANNELS.exportText) as Promise<IpcResult<string>>,
  importFile: (mode: RestoreModeDto): Promise<IpcResult<RestoreCountsDto | true>> =>
    ipcRenderer.invoke(BACKUP_CHANNELS.importFile, mode) as Promise<
      IpcResult<RestoreCountsDto | true>
    >
}

const attachments: AttachmentsBridge = {
  save: (request: SaveAttachmentRequest): Promise<IpcResult<MessageImageDto>> =>
    ipcRenderer.invoke(ATTACHMENT_CHANNELS.save, request) as Promise<IpcResult<MessageImageDto>>,
  readDataUrl: (id: string): Promise<IpcResult<string>> =>
    ipcRenderer.invoke(ATTACHMENT_CHANNELS.readDataUrl, id) as Promise<IpcResult<string>>,
  pasteClipboard: (limit?: number): Promise<IpcResult<ClipboardImageDraft[]>> =>
    ipcRenderer.invoke(ATTACHMENT_CHANNELS.pasteClipboard, limit) as Promise<
      IpcResult<ClipboardImageDraft[]>
    >
}

const mcp: McpBridge = {
  list: (): Promise<McpConnectionDto[]> =>
    ipcRenderer.invoke(MCP_CHANNELS.list) as Promise<McpConnectionDto[]>,
  add: (request: { serverName: string; url: string }): Promise<IpcResult<{ toolNames: string[] }>> =>
    ipcRenderer.invoke(MCP_CHANNELS.add, request) as Promise<IpcResult<{ toolNames: string[] }>>,
  remove: (serverName: string): Promise<IpcResult<true>> =>
    ipcRenderer.invoke(MCP_CHANNELS.remove, serverName) as Promise<IpcResult<true>>
}

const clipboardBridge: ClipboardBridge = {
  // 主进程写入可能失败（非字符串 / 超长），失败只回 false，不抛给界面。
  writeText: (text: string): Promise<boolean> =>
    ipcRenderer.invoke(CLIPBOARD_CHANNELS.writeText, text) as Promise<boolean>
}

const api: PointStudioApi = {
  electronVersion: process.versions.electron,
  chat,
  conversations,
  assistants,
  settings,
  providers,
  workspace,
  agent,
  cli,
  antigravity,
  backup,
  mcp,
  clipboard: clipboardBridge,
  attachments,
  workspaceMounts,
  localFiles
}

contextBridge.exposeInMainWorld('pointstudio', api)
