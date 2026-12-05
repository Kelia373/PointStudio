// 跨进程共享的类型与常量。
//
// 只允许放：type / interface / 常量 / 纯函数。不许放状态、单例、可变变量——
// 主进程和渲染进程各加载一次，所谓「共享单例」实际是两份互不相干的实例。
// 见 docs/references/architecture/shared-layer.md

/** 通道名集中在这里：两边引同一份，改名字只改一处。 */
export const CHAT_CHANNELS = {
  send: 'chat:send',
  chunk: 'chat:chunk',
  done: 'chat:done',
  error: 'chat:error',
  notice: 'chat:notice',
  cancel: 'chat:cancel',
  usage: 'chat:usage'
} as const

/** 错误码是稳定契约：渲染进程按码判断，不解析文案、不看堆栈。 */
export type ChatErrorCode =
  | 'E_BAD_INPUT'
  | 'E_INTERNAL'
  | 'E_UPSTREAM'
  | 'E_VISION_UNSUPPORTED'
  | 'E_PATH_BLOCKED'
  | 'E_BAD_PATH'
  | 'E_PATH_NOT_FOUND'
  | 'E_NOT_A_FILE'
  | 'E_BINARY_FILE'
  | 'E_FILE_UNREADABLE'
  | 'E_FILES_TOO_LARGE'

/**
 * `chat:send` 的请求。
 *
 * id 由**渲染进程**生成（crypto.randomUUID），不是主进程。原因：主进程开始推流后，
 * 第一块 chunk 可能比 invoke 的返回值更早到达渲染进程，界面这时还没拿到 id，
 * 就对不上号了。让发起方先定 id，界面可以乐观地先挂一条空消息，chunk 到达即有归属。
 */
export interface ChatSendRequest {
  id: string
  conversationId: string
  text: string
  /** 群聊里被 @ 的成员：本轮由该 Agent 接管回答；缺省用会话绑定的 Agent。 */
  assistantId?: string | null
  /** 本轮附图（最多 6 张）：图片本体在 attachments/ 目录，这里只带元数据。 */
  images?: MessageImageDto[]
  /** 本轮附带的本地文本文件绝对路径（最多 6 个）：主进程零拷贝直读，不进 userData。 */
  localFilePaths?: string[]
}

/**
 * `chat:send` 的返回值。
 *
 * 用「结果对象」而不是 throw：Electron 会把跨 IPC 抛出的 Error 改写成
 * "Error invoking remote method ..."，原始信息全丢。归一成错误码更好维护。
 */
/** mode 告诉界面这次走的是真模型（live）还是本地假回复（local）。 */
export type ChatMode = 'live' | 'local'

export type ChatSendResult = { ok: true; mode: ChatMode } | { ok: false; code: ChatErrorCode }

/** 一块增量文本。 */
export interface ChatChunkEvent {
  id: string
  chunk: string
  /** 缺省为 'content'（正文）；'reasoning' 表示模型的思考增量。 */
  kind?: 'content' | 'reasoning'
}

/** 流结束。 */
export interface ChatDoneEvent {
  id: string
}

/** 上下文被裁剪的提示：告诉用户「前面几条没带上」，而不是静默丢掉。 */
export interface ChatNoticeEvent {
  id: string
  droppedCount: number
}

/** 一轮真实 token 用量（来自平台 usage 尾帧）。 */
export interface ChatUsageEvent {
  id: string
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  totalTokens: number
}

/** 流中途失败。 */
export interface ChatErrorEvent {
  id: string
  code: ChatErrorCode
}

/** preload 暴露给渲染进程的 chat 能力。 */
export interface ChatBridge {
  send(request: ChatSendRequest): Promise<ChatSendResult>
  /** 停止某次生成；返回是否命中在途请求。 */
  cancel(id: string): Promise<IpcResult<true>>
  /** 返回解绑函数：effect 清理时必须调用，否则流式内容会重复追加。 */
  onChunk(listener: (event: ChatChunkEvent) => void): () => void
  onDone(listener: (event: ChatDoneEvent) => void): () => void
  onError(listener: (event: ChatErrorEvent) => void): () => void
  onNotice(listener: (event: ChatNoticeEvent) => void): () => void
  onUsage(listener: (event: ChatUsageEvent) => void): () => void
}

/** preload 暴露到 window.pointstudio 上的完整形态。 */

// ---------------------------------------------------------------- 会话与消息

export const CONVERSATION_CHANNELS = {
  list: 'conversation:list',
  create: 'conversation:create',
  rename: 'conversation:rename',
  remove: 'conversation:remove',
  messages: 'conversation:messages',
  setAssistant: 'conversation:set-assistant',
  setModel: 'conversation:set-model',
  deleteTurn: 'conversation:delete-turn',
  exportMarkdown: 'conversation:export-markdown',
  /** 裁剪：删除指定消息及其后续（用于编辑重发）。 */
  truncateFrom: 'conversation:truncate-from',
  /** 分叉：复制截至某条消息的上下文到新会话。 */
  branch: 'conversation:branch',
  /** 会话绑定 / 解绑本地目录挂载的工作区（单值兼容入口）。 */
  setWorkspace: 'conversation:set-workspace',
  /** 多工作区：首位为 Primary（读写），其余为附挂只读。 */
  setWorkspaces: 'conversation:set-workspaces'
} as const

/** 跨进程传输用的会话形态：只放界面需要显示的字段。 */
/** 会话级采样参数：只有显式设置过的项才出现。 */
export interface ConversationParamsDto {
  temperature?: number
  maxTokens?: number
  topP?: number
  /** 思考强度；缺省 / null 表示跟随模型默认。 */
  effort?: ReasoningEffortDto | null
}

/** 升档梯队中的一棒：候选模型与其预估成功率 / 成本。 */
export interface EscalationStepDto {
  model: string
  providerId?: ProviderIdDto
  pSuccess: number
  estCostUsd?: number
}

/** PandaOrchestrator 协同路由的决策结果：纯 JSON，跨进程与跨语言均可直传。 */
export interface RouteDecisionDto {
  traceId: string
  chosenModel: string
  providerId?: ProviderIdDto
  /** 如 "policy:cheapest_above_threshold" / "static:session"。 */
  decidedBy: string
  /** 预估成功率 0~1。 */
  confidence: number
  difficulty: {
    /** 1~10。 */
    level: number
    /** implementation / debugging / architecture / explanation … */
    category: string
  }
  estCostUsd?: number
  estLatencyMs?: number
  /** 当前处于升档阶梯第几棒，缺省 1。 */
  attempt?: number
  /** 发生失败自动升档时，上一棒失败的模型名。 */
  escalatedFrom?: string
  escalationLadder?: EscalationStepDto[]
}

export interface ConversationDto {
  id: string
  title: string
  assistantId: string | null
  /** 挂载的项目（工作区）；缺省或 null 表示「主聊天（未挂载项目）」。 */
  workspaceId?: string | null
  /** 多工作区挂载集（有序去重）：索引 0 为 Primary（读写），其余为附挂只读参考。 */
  workspaceIds?: string[]
  /**
   * 语义说明（重要）：`workspaceIds` 只影响「这一次会话能读哪些目录」，
   * **不影响归属**。会话在侧栏 Project 区只出现在 Primary（`workspaceIds[0] ?? workspaceId`）下，
   * 不会因为附挂了 w2 就同时出现在 w2 项目里。
   */
  /** 会话级模型覆盖；缺省表示跟随助手 / 全局默认。 */
  model?: string | null
  /** 会话级服务商覆盖；缺省表示跟随助手绑定 / 全局默认。 */
  providerId?: string | null
  /** 小组聊天归属的小组 id；普通会话缺省。 */
  groupId?: string | null
  /** true 表示绑定 Agent 的常驻主聊天（Home Chat）；缺省/false 为普通或专题会话。 */
  isHome?: boolean
  /** 会话级采样参数覆盖，优先级高于助手与全局默认。 */
  params?: ConversationParamsDto
  createdAt: string
  updatedAt: string
}

export interface MessageReferenceDto {
  chunkId: string
  source: string
}

/** 允许的图片类型：白名单之外一律拒收（不做格式嗅探，扩展名与 MIME 同步）。 */
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
] as const

export type ImageMimeTypeDto = (typeof IMAGE_MIME_TYPES)[number]

/** 附图元数据：文件本体在 userData/attachments/<id>.<ext>，绝不塞进 messages.json。 */
export interface MessageImageDto {
  /** UUIDv4，对应 attachments/<id>.<ext> */
  id: string
  mimeType: ImageMimeTypeDto
  /** 展示用文件名；缺省 'image'。 */
  name: string
  sizeBytes: number
}

export interface SaveAttachmentRequest {
  /** data:image/<png|jpeg|webp|gif>;base64,... */
  dataUrl: string
  name?: string
}

export const ATTACHMENT_CHANNELS = {
  save: 'attachments:save',
  readDataUrl: 'attachments:readDataUrl',
  /** 剪贴板兜底：截图工具写 CF_DIB / 资源管理器复制文件时渲染层拿不到 File 列表。 */
  pasteClipboard: 'attachment:paste-clipboard'
} as const

/** 剪贴板落盘结果：图片元数据 + 可直接显示的 data URL。 */
export interface ClipboardImageDraft {
  image: MessageImageDto
  previewUrl: string
}

export interface AttachmentsBridge {
  save: (request: SaveAttachmentRequest) => Promise<IpcResult<MessageImageDto>>
  readDataUrl: (id: string) => Promise<IpcResult<string>>
  pasteClipboard: (limit?: number) => Promise<IpcResult<ClipboardImageDraft[]>>
}

export interface MessageDto {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  status: 'complete' | 'error'
  /** 该轮由协同路由产生的决策；旧消息与直连模型没有这个字段。 */
  route?: RouteDecisionDto
  /** 回答引用的检索片段；旧消息没有这个字段。 */
  references?: MessageReferenceDto[]
  createdAt: string
  /** 归属的任务链；没有就是普通对话。 */
  missionId?: string | null
  /** 交接 / 派单 / 收据卡；有值时主群只渲染一行瘦胶囊。 */
  handoff?: HandoffEnvelopeDto | null
  /** 模型深度思考内容；普通无推理回复缺省。 */
  reasoning?: string
  /** 思考阶段耗时（毫秒）；缺省则不显示秒数。 */
  reasoningMs?: number
  /** 这一轮真实发生的工具调用（按发生顺序）；没有工具的消息缺省。 */
  toolCalls?: ToolCallTraceDto[]
  /** 这条回复由哪个 Agent / 模型产出：写入时定死，供历史归因，别用「当前」值回填。 */
  assistantId?: string
  providerId?: string
  modelId?: string
  /** 这条消息携带的图片（用户提问才有）：只存元数据，本体在 attachments/。 */
  images?: MessageImageDto[]
  /** 本轮附带的本地文件引用（用户提问才有）：只记路径与大小，不复制内容。 */
  attachedFiles?: AttachedFileRefDto[]
}

/**
 * 任务链上的一个交接信封（纯 JSON，跨 IPC 只传这些字段）。
 * 主群只显示 summary；payloadMarkdown 默认折叠，点「右屏盯盘」再展开。
 */
export interface HandoffEnvelopeDto {
  handoffId: string
  missionId: string
  fromAgentId: string | 'owner'
  toAgentId: string
  kind: 'handoff' | 'question' | 'subagent_spawn' | 'receipt'
  /** 一句话摘要（≤60 字），主群胶囊只显示它。 */
  summary: string
  /** 完整施工单 / 对账正文；不在主群展开。 */
  payloadMarkdown: string
  status: 'pending' | 'accepted' | 'running' | 'done' | 'failed'
  targetRunId?: string
}

/**
 * 一个 Agent 小组（纯 UI 数据，渲染层 localStorage 持久化）。
 * 不放进 AssistantDto：一个 Agent 将来可以跨组兼职，单值 groupId 会作废。
 */
export interface AgentGroupDto {
  id: string
  name: string
  /** 组内成员 agentId，有序、去重。 */
  memberIds: string[]
  /** 组长；缺省取 memberIds[0] ?? null。 */
  leadAgentId: string | null
  collapsed?: boolean
  updatedAt: string
}

/**
 * 一个 Agent 分身（主身或 Subagent）手上的一个 Run。
 * 同一 Agent 可以有多条并行，侧栏据此显示并发徽章与子泳道。
 */
export interface AgentWorkerRunDto {
  runId: string
  /** 归属的主智能体 ID。 */
  agentId: string
  /** 子智能体角色名；主身填 null。 */
  subagentRole: string | null
  /** 串联「派单 → 架构 → 开发 → 测试」的根任务链。 */
  missionId: string
  /** 派单方：'owner' 或来源 agentId。 */
  dispatchedBy: string
  /** 一句话任务摘要。 */
  taskTitle: string
  sessionId: string
  status: 'working' | 'waiting' | 'error' | 'completed' | 'queued'
  progress?: { current: number; total: number; stepLabel: string }
  startedAt: string
}

/**
 * 统一的结果形态。code 直接用领域错误码（E_NOT_FOUND / E_TITLE_TOO_LONG …），
 * 界面按码判断，不解析人读文案。
 */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; code: string }

export interface CreateConversationRequest {
  title?: string
  /** 创建时就绑定助手；缺省为裸聊。 */
  assistantId?: string | null
  /** 创建时就挂到某个项目；缺省为未挂载。 */
  workspaceId?: string | null
  /** 创建时挂多个工作区（优先于 workspaceId）：首位为 Primary。 */
  workspaceIds?: string[]
  /** 小组聊天：绑定到侧栏的小组 id。 */
  groupId?: string | null
  /** 创建 Agent 的常驻主聊天；必须同时给 assistantId，且不能是小组会话。 */
  isHome?: boolean
}

export interface ConversationBridge {
  list(): Promise<ConversationDto[]>
  create(request?: CreateConversationRequest): Promise<IpcResult<ConversationDto>>
  rename(id: string, title: string): Promise<IpcResult<ConversationDto>>
  remove(id: string): Promise<IpcResult<true>>
  messages(id: string): Promise<MessageDto[]>
  /** 绑定 / 解绑助手；null 表示退回默认助手。 */
  setAssistant(id: string, assistantId: string | null): Promise<IpcResult<ConversationDto>>
  /** 绑定 / 解绑本地目录挂载的工作区；null 表示不挂工作区。 */
  setWorkspace(id: string, workspaceId: string | null): Promise<IpcResult<ConversationDto>>
  /** 多工作区换绑：空数组表示全部解绑。 */
  setWorkspaces(id: string, workspaceIds: string[]): Promise<IpcResult<ConversationDto>>
  /**
   * 设置会话级模型与采样参数。
   * `model: null` 表示清掉模型覆盖；`params` 不传表示不动，传空对象表示清空覆盖。
   */
  setModel(
    id: string,
    patch: { model?: string | null; providerId?: string | null; params?: ConversationParamsDto }
  ): Promise<IpcResult<ConversationDto>>
  /** 删除「这一轮」：用户消息连同其后的助手回复。 */
  deleteTurn(conversationId: string, messageId: string): Promise<IpcResult<{ removed: number }>>
  /** 导出为 Markdown 文本（界面负责写文件或复制）。 */
  exportMarkdown(conversationId: string): Promise<IpcResult<string>>
  /**
   * 删除 fromMessageId 及其后的所有消息。
   * `keepImageIds`：这一轮马上要重发的附图 id，截断后的孤儿回收必须放过它们。
   */
  truncateFrom(
    conversationId: string,
    fromMessageId: string,
    keepImageIds?: readonly string[]
  ): Promise<IpcResult<{ removed: number }>>
  /** 复制截至 upToMessageId（含）的消息到新会话。 */
  branch(request: BranchConversationRequest): Promise<IpcResult<ConversationDto>>
}

export interface BranchConversationRequest {
  conversationId: string
  upToMessageId: string
  title?: string
}


// ---------------------------------------------------------------- 助手

export const ASSISTANT_CHANNELS = {
  list: 'assistant:list',
  create: 'assistant:create',
  update: 'assistant:update',
  remove: 'assistant:remove'
} as const

/** Agent 权限模式：五档，默认 smart。 */
export type AgentPermissionMode = 'ask' | 'plan-only' | 'auto-edit' | 'smart' | 'full-access'

export const AGENT_PERMISSION_MODES: readonly AgentPermissionMode[] = [
  'ask',
  'plan-only',
  'auto-edit',
  'smart',
  'full-access'
]

/**
 * 内置「通用助手」的固定 id。
 *
 * 为什么写死而不是随机生成：它是每条老自由对话的收编落点，也是启动迁移的
 * 幂等锚点——每次启动都按这个 id 找，找到了就不再新建。取值是合法的 v4 格式，
 * 所以全仓的 `isUuid()` 校验一行都不用放宽。
 */
export const DEFAULT_ASSISTANT_ID = '00000000-0000-4000-8000-000000000001'

export interface AssistantDto {
  id: string
  name: string
  systemPrompt: string
  providerId: string | null
  modelId: string | null
  params: { temperature: number; maxTokens: number; topP: number; effort?: ReasoningEffortDto | null }
  /** 停用后不再出现在派发候选里。老数据没有这个字段时视为启用。 */
  enabled?: boolean
  /** 五档权限模式；老数据缺省按 smart。 */
  permissionMode?: AgentPermissionMode
  /** 手选的 3D 头像 key；null / 缺省表示按名称自动匹配。 */
  avatar?: string | null
  /** true 表示系统内置的常驻「通用助手」：不可删除、不可停用。 */
  builtin?: boolean
  createdAt: string
  updatedAt: string
}

export interface AssistantDraftRequest {
  name: string
  /** 省略表示「不动」：新建按启用处理，更新时保留原状态。 */
  enabled?: boolean
  systemPrompt?: string
  modelId?: string | null
  providerId?: string | null
  params?: {
    temperature?: number
    maxTokens?: number
    topP?: number
    effort?: ReasoningEffortDto | null
  }
  permissionMode?: AgentPermissionMode
  avatar?: string | null
}

export interface AssistantBridge {
  list(): Promise<AssistantDto[]>
  create(request: AssistantDraftRequest): Promise<IpcResult<AssistantDto>>
  update(id: string, request: AssistantDraftRequest): Promise<IpcResult<AssistantDto>>
  remove(id: string): Promise<IpcResult<true>>
}

// ---------------------------------------------------------------- MCP 服务

export const MCP_CHANNELS = {
  list: 'mcp:list',
  add: 'mcp:add',
  remove: 'mcp:remove'
} as const

export interface McpConnectionDto {
  serverName: string
  url: string
}

export interface McpBridge {
  list(): Promise<McpConnectionDto[]>
  add(request: { serverName: string; url: string }): Promise<IpcResult<{ toolNames: string[] }>>
  remove(serverName: string): Promise<IpcResult<true>>
}

// ---------------------------------------------------------------- 备份

export const BACKUP_CHANNELS = {
  exportText: 'backup:export-text',
  importFile: 'backup:import-file'
} as const

export type RestoreModeDto = 'replace' | 'merge'

export interface RestoreCountsDto {
  added: number
  skipped: number
}

export interface BackupBridge {
  /** 整库导出为 JSON 文本（界面负责保存或复制）。 */
  exportText(): Promise<IpcResult<string>>
  /** 弹文件选择框读取备份并恢复；replace 清空后写入，merge 只补新的。 */
  importFile(mode: RestoreModeDto): Promise<IpcResult<RestoreCountsDto | true>>
}

// ---------------------------------------------------------------- 计划 / 过程

export const AGENT_CHANNELS = {
  run: 'agent:run',
  event: 'agent:event'
} as const

export interface PlanStepViewDto {
  id: string
  action: string
  tool: string | null
  expect: string
  risk: 'low' | 'mid' | 'high'
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped'
  requiresConfirmation: boolean
}

export interface PlanViewDto {
  goal: string
  assumptions: string[]
  stopConditions: string[]
  steps: PlanStepViewDto[]
  progress: {
    total: number
    pending: number
    running: number
    success: number
    failed: number
    skipped: number
  }
}

export interface AgentStepDetailDto {
  id: string
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped'
  tool?: string
  durationMs?: number
  code?: string
  /** 该步骤的路由决策；直连模型时缺省。 */
  route?: RouteDecisionDto
}

/**
 * 一次工具调用的可展示轨迹（纯 JSON）。
 *
 * 为什么不复用 AgentStepDetailDto：步骤是「计划里的一格」，工具调用是
 * 「实际发生的一次执行」——同一格可能重试出多次调用，也可能一次都没有
 * （skipped）。混在一起会让「进度」和「过程」互相污染。
 *
 * 三个字符串字段都**必须由主进程截断**：模型可以把整个文件塞进 input，
 * 原样过 IPC 会让单条事件涨到几 MB，界面卡住、日志也没法读。
 */
export interface ToolCallTraceDto {
  id: string
  name: string
  /** 调用对象摘要：文件路径 / 查询词等，便于一眼看出「动了什么」。 */
  target?: string
  status: 'running' | 'success' | 'failed'
  durationMs?: number
  input?: string
  output?: string
  error?: string
}

export type AgentEventDto =
  | { type: 'plan'; plan: PlanViewDto }
  | { type: 'step'; plan: PlanViewDto }
  | { type: 'replan'; failedStepId: string; errorCode: string }
  /**
   * 工具调用增量（纯 JSON，向后兼容：旧渲染层会忽略未知 type）。
   *
   * `tool-start` 发一条 running，`tool-done` 用**同一个 id** 收尾成
   * success / failed。渲染层按 id 原地更新而不是追加——否则一次调用会在
   * 界面上出现两遍。
   */
  | { type: 'tool-start'; toolCall: ToolCallTraceDto }
  | { type: 'tool-done'; toolCall: ToolCallTraceDto }
  | {
      type: 'done'
      status: 'completed' | 'failed' | 'stopped'
      plan: PlanViewDto
      reason?: string
      /** 最后一轮的每步详情（工具、耗时、错误码）。 */
      details?: AgentStepDetailDto[]
      /** 本轮全部工具调用（按发生顺序），供落盘后回放。 */
      toolCalls?: ToolCallTraceDto[]
    }
  | { type: 'error'; code: string }

export interface AgentRunRequest {
  id: string
  goal: string
  /** 用户已确认的高风险步骤 id；不传则遇到高风险步骤会停下。 */
  confirmedStepIds?: string[]
  /** 当前 Agent 的权限模式；缺省 smart，主进程据此决定哪些步骤要确认。 */
  permissionMode?: AgentPermissionMode
  /** 会话绑定的本地目录挂载：给了就把 read_text_file 限制在该 rootPath 内。 */
  workspaceId?: string | null
}

export interface AgentBridge {
  run(request: AgentRunRequest): Promise<IpcResult<true>>
  onEvent(listener: (event: AgentEventDto) => void): () => void
}

// ---------------------------------------------------------------- CLI 引擎

export const CLI_CHANNELS = {
  start: 'cli:start',
  send: 'cli:send',
  stop: 'cli:stop',
  status: 'cli:status',
  event: 'cli:event'
} as const

/**
 * 一次投递的结果。**不是布尔。**
 *
 * 写进终端只证明交出去了，不证明被吃进去；用布尔会把「不知情」当成「成功」。
 * 界面必须能显示这四种差别，否则用户会以为「说了」等于「生效了」。
 */
export type CliPromptDisposalDto =
  | 'journaled'
  | 'handed-to-terminal'
  | 'unconfirmed'
  | 'not-delivered'

export interface CliStartRequest {
  /** 要启动哪个已适配的 CLI。目前只有 'command-code'。 */
  agentId: string
  /** 在哪个目录里跑。必须是绝对路径，且由主进程校验过。 */
  cwd: string
}

export interface CliStartResultDto {
  /** 进程 id，用于界面展示与排错。 */
  pid: number
  /** hook 是否接通。false 时仍然能看输出，但收不到工具事件。 */
  hooksConnected: boolean
}

export interface CliStatusDto {
  running: boolean
  pid: number | null
  hooksConnected: boolean
}

/** 从 CLI 侧收到的反向事件。只有 hook 接通时才可能有。 */
export interface CliHookEventDto {
  event: string
  toolName?: string
  sessionId?: string
  cwd?: string
}

/** 运行态推送。output 是高频繁事件，界面应自己做节流。 */
export type CliRunEventDto =
  | { type: 'output'; data: string }
  | { type: 'hook'; event: CliHookEventDto }
  | { type: 'exited'; code: number | null; reason: string; verified: boolean }

export interface CliBridge {
  start(request: CliStartRequest): Promise<IpcResult<CliStartResultDto>>
  send(text: string): Promise<IpcResult<CliPromptDisposalDto>>
  stop(): Promise<IpcResult<true>>
  status(): Promise<CliStatusDto>
  onEvent(listener: (event: CliRunEventDto) => void): () => void
}

// ---------------------------------------------------------------- 工作区

export const WORKSPACE_CHANNELS = {
  list: 'workspace:list',
  import: 'workspace:import',
  pickAndImport: 'workspace:pick-and-import',
  readChunk: 'workspace:read-chunk',
  remove: 'workspace:remove'
} as const

export interface WorkspaceFileDto {
  id: string
  path: string
  sizeBytes: number
  importedAt: string
}

export interface WorkspaceBridge {
  list(): Promise<WorkspaceFileDto[]>
  /** 传入从系统拿到的绝对路径；落盘与登记都在主进程完成。 */
  importPath(absolutePath: string): Promise<IpcResult<WorkspaceFileDto>>
  /** 弹系统文件选择框并导入；用户取消返回 E_CANCELLED。 */
  pickAndImport(): Promise<IpcResult<WorkspaceFileDto>>
  /** 按引用里的 `path#index` 取回原文片段（点击引用时用）。 */
  readChunk(chunkId: string): Promise<IpcResult<{ path: string; index: number; text: string }>>
  remove(id: string): Promise<IpcResult<true>>
}

// ---------------------------------------------------------------- 目录挂载工作区（Phase 1）

/**
 * 本地目录挂载：只在 userData/workspaces.json 记录 `rootPath` 引用，
 * **零拷贝**——目录内容永远留在用户磁盘上。
 */
export interface WorkspaceMountDto {
  id: string
  name: string
  /** 绝对路径（Windows `D:\...` 或 POSIX `/...`），不含尾部多余分隔符。 */
  rootPath: string
  ignoreGlobs: string[]
  createdAt: string
  updatedAt: string
}

export interface WorkspaceTreeEntryDto {
  name: string
  /** 相对 rootPath 的 POSIX 风格路径（以 `/` 分隔，根为空串）。 */
  relativePath: string
  kind: 'file' | 'dir'
  sizeBytes?: number
}

/** 本轮附带的本地文件元数据：只记引用，不复制内容。 */
export interface AttachedFileRefDto {
  path: string
  name: string
  sizeBytes: number
  /** 超过读取上限时截断；界面需要如实标注。 */
  truncated: boolean
}

export interface LocalFileReadDto {
  path: string
  name: string
  sizeBytes: number
  truncated: boolean
  content: string
  lineCount: number
}

export const WORKSPACE_MOUNT_CHANNELS = {
  list: 'workspaceMount:list',
  pickAndMount: 'workspaceMount:pick-and-mount',
  mount: 'workspaceMount:mount',
  rename: 'workspaceMount:rename',
  unmount: 'workspaceMount:unmount',
  listTree: 'workspaceMount:listTree'
} as const

export const LOCAL_FILE_CHANNELS = {
  /** 弹系统文件选择框并零拷贝读回文本（用于输入框附加）。 */
  pick: 'localFile:pick',
  read: 'localFile:read'
} as const

export interface WorkspaceMountsBridge {
  list(): Promise<WorkspaceMountDto[]>
  pickAndMount(): Promise<IpcResult<WorkspaceMountDto>>
  mount(request: { rootPath: string; name?: string }): Promise<IpcResult<WorkspaceMountDto>>
  rename(id: string, name: string): Promise<IpcResult<WorkspaceMountDto>>
  unmount(id: string): Promise<IpcResult<true>>
  listTree(id: string, relativeDir?: string): Promise<IpcResult<WorkspaceTreeEntryDto[]>>
}

export interface LocalFilesBridge {
  /** 用户显式选择：允许任意路径（敏感路径黑名单拦截），返回截断后的文本预览。 */
  pick(): Promise<IpcResult<LocalFileReadDto>>
  read(absolutePath: string): Promise<IpcResult<LocalFileReadDto>>
}

// ---------------------------------------------------------------- 剪贴板

// 走主进程的 Electron clipboard，而不是浏览器 API：
// `navigator.clipboard.writeText` 在无用户手势 / 权限被拒时可能**永不 resolve**，
// 界面会一直停在「复制中」。主进程这条路没有这些约束。
export const CLIPBOARD_CHANNELS = {
  writeText: 'clipboard:write-text'
} as const

export interface ClipboardBridge {
  /** 返回是否写入成功；失败不抛异常，交给界面提示。 */
  writeText(text: string): Promise<boolean>
}

export interface PointStudioApi {
  electronVersion: string
  chat: ChatBridge
  conversations: ConversationBridge
  assistants: AssistantBridge
  settings: SettingsBridge
  providers: ProvidersBridge
  workspace: WorkspaceBridge
  agent: AgentBridge
  /** 与 agent 并列的第二条执行引擎：托管本机的 Agent CLI。 */
  cli: CliBridge
  /** 反重力：官方 ACP 运行时 + 隔离多账号登录，独立于 CLI 通道。 */
  antigravity: AntigravityBridge
  backup: BackupBridge
  mcp: McpBridge
  clipboard: ClipboardBridge
  attachments: AttachmentsBridge
  workspaceMounts: WorkspaceMountsBridge
  localFiles: LocalFilesBridge
}


// ---------------------------------------------------------------- 设置

export const SETTINGS_CHANNELS = {
  readProvider: 'settings:read-provider',
  saveProvider: 'settings:save-provider',
  clearProvider: 'settings:clear-provider'
} as const

/** 跨进程视图：只有脱敏 Key，明文永不出主进程。 */
export type ProviderIdDto = 'deepseek' | 'ollama'

export interface ProviderParamsDto {
  temperature?: number
  maxTokens?: number
  topP?: number
}

export interface ProviderSettingsViewDto {
  providerId: ProviderIdDto
  params: ProviderParamsDto
  hasKey: boolean
  maskedKey: string
  baseUrl: string
  model: string
  updatedAt: string | null
}

export interface ProviderSettingsDraftRequest {
  providerId?: ProviderIdDto
  params?: ProviderParamsDto
  apiKey?: string
  baseUrl?: string
  model?: string
}

export interface SettingsBridge {
  readProvider(): Promise<ProviderSettingsViewDto>
  saveProvider(request: ProviderSettingsDraftRequest): Promise<IpcResult<ProviderSettingsViewDto>>
  clearProvider(): Promise<IpcResult<true>>
}

// ---------------------------------------------------------------- 多服务商凭据 / 模型 / 用量

export const PROVIDERS_CHANNELS = {
  listAccounts: 'providers:list-accounts',
  saveAccount: 'providers:save-account',
  clearAccount: 'providers:clear-account',
  fetchModels: 'providers:fetch-models',
  fetchUsage: 'providers:fetch-usage',
  readLedger: 'providers:read-ledger'
} as const

/** 发请求时走的线路协议。 */
export type ProviderWireProtocolDto =
  | 'openai-compatible'
  | 'deepseek'
  | 'opencode-go'
  | 'anthropic'
  | 'gemini'
  | 'ollama'

/** 跨进程脱敏账户视图：明文 apiKey 永不出主进程。 */
export interface ProviderAccountViewDto {
  providerId: string
  protocol: ProviderWireProtocolDto
  hasKey: boolean
  maskedKey: string
  baseUrl: string
  defaultModel: string
  params?: ProviderParamsDto
  updatedAt: string | null
}

export interface SaveProviderAccountRequest {
  providerId: string
  protocol?: ProviderWireProtocolDto
  /** 留空或省略表示保留已保存的 Key（改地址 / 模型不丢 Key）。 */
  apiKey?: string
  baseUrl: string
  defaultModel?: string
  params?: ProviderParamsDto
}

/** 思考强度：界面顺序是 默认 · Low · Med · High · XHigh · Max。 */
export type ReasoningEffortDto = 'low' | 'mid' | 'high' | 'xhigh' | 'max'

/** 强度如何落到上游协议：没有 / reasoning_effort / thinking budget / 固定开启。 */
export type EffortWireModeDto = 'none' | 'reasoning_effort' | 'thinking_budget' | 'fixed'

export interface ModelCapabilitiesDto {
  /** 是否支持 Function Calling / MCP 工具。 */
  supportsTools: boolean
  /** 真实支持的档位子集；空数组表示不可调档。 */
  supportedEfforts: ReasoningEffortDto[]
  /** fixed 表示固定开启思考但不可调档（如 deepseek-reasoner）。 */
  effortMode: EffortWireModeDto
  /** 是否吃图。undefined = 未知（放行，交给上游判），false = 明确不支持。 */
  supportsVision?: boolean
}

export interface DiscoveredModelDto {
  id: string
  /** OpenCode Go 等平台可能分线路由。 */
  wire?: 'openai' | 'anthropic' | 'google'
  /** `-free` 模型仅官方客户端可用，标记为不可直选。 */
  selectable: boolean
  note?: string
  /** 真实能力画像；拉取时推断，界面据此只亮可用档位。 */
  capabilities?: ModelCapabilitiesDto
}

export interface FetchModelsResultDto {
  providerId: string
  models: DiscoveredModelDto[]
  latencyMs: number
  fetchedAt: string
}

export interface QuotaWindowDto {
  window: 'rolling' | 'weekly' | 'monthly'
  percent: number
  resetsAt: string | null
  status?: string
}

export interface BalanceInfoDto {
  currency: string
  totalBalance: string
  grantedBalance?: string
  toppedUpBalance?: string
}

export interface ProviderUsageDto {
  providerId: string
  kind: 'balance' | 'quota-windows' | 'unsupported'
  available?: boolean
  balances?: BalanceInfoDto[]
  windows?: QuotaWindowDto[]
  fetchedAt: string
  note?: string
}

export type UsageRangeDto = 'today' | '7d' | '30d' | 'all'

export interface UsageBucketDto {
  key: string
  calls: number
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  totalTokens: number
}

export interface UsageLedgerSummaryDto {
  range: UsageRangeDto
  totalCalls: number
  totalPromptTokens: number
  totalCompletionTokens: number
  totalCacheHitTokens: number
  totalTokens: number
  byProvider: UsageBucketDto[]
  byAssistant: UsageBucketDto[]
}

export interface ProvidersBridge {
  listAccounts(): Promise<ProviderAccountViewDto[]>
  saveAccount(request: SaveProviderAccountRequest): Promise<IpcResult<ProviderAccountViewDto>>
  clearAccount(providerId: string): Promise<IpcResult<true>>
  fetchModels(providerId: string): Promise<IpcResult<FetchModelsResultDto>>
  fetchUsage(providerId: string): Promise<IpcResult<ProviderUsageDto>>
  readLedger(range: UsageRangeDto): Promise<UsageLedgerSummaryDto>
}

// ---------------------------------------------------------------- 反重力 Antigravity（ACP 运行时）

/**
 * Google Antigravity 的 ACP 接入通道。
 *
 * 与 CLI 通道的区别：CLI 通道是「一个进程、一段终端」，这里多了三样东西——
 * 运行时安装（官方 ACP Registry 下载与校验）、多账号隔离（每个 Profile 独占目录与环境）、
 * 以及浏览器登录状态机（7 态）。所以不复用 `cli:*`，另起一组。
 *
 * 凭据红线：这里所有 DTO 只能出现脱敏状态（hasApiKey / apiKeyHint / email），
 * 明文 Key、OAuth token、refresh token 只留在主进程的加密存储里。
 */
export const ANTIGRAVITY_CHANNELS = {
  status: 'antigravity:status',
  installRuntime: 'antigravity:installRuntime',
  setCustomRuntimePath: 'antigravity:setCustomRuntimePath',
  createProfile: 'antigravity:createProfile',
  switchProfile: 'antigravity:switchProfile',
  removeProfile: 'antigravity:removeProfile',
  saveAuthConfig: 'antigravity:saveAuthConfig',
  startAuth: 'antigravity:startAuth',
  submitCallbackUrl: 'antigravity:submitCallbackUrl',
  /** 重新打开当前登录的授权页（浏览器没弹出来时的手动补救）。 */
  reopenAuthUrl: 'antigravity:reopenAuthUrl',
  cancelAuth: 'antigravity:cancelAuth',
  signOut: 'antigravity:signOut',
  event: 'antigravity:event'
} as const

/** 官方支持的四种认证方式。 */
export type AntigravityAuthMethod =
  | 'oauth-personal'
  | 'oauth-business'
  | 'gemini-api-key'
  | 'agent-platform'

/** 登录状态机的 7 态。每一态在界面上都有不同的可操作项，所以不能合并成布尔。 */
export type AntigravityAuthPhase =
  | 'idle'
  | 'starting'
  | 'waiting'
  | 'verifying'
  | 'signedIn'
  | 'failed'
  | 'cancelled'
  | 'expired'

/** 运行时来源：我们自建的托管安装 / 系统 PATH / 用户自定义 / 缺失。 */
export type AntigravityRuntimeSource = 'managed' | 'path' | 'custom' | 'missing'

export interface AntigravityRuntimeDto {
  installed: boolean
  source: AntigravityRuntimeSource
  version: string | null
  /** 可执行文件的绝对路径；未安装时为 null。 */
  executablePath: string | null
  /** 是否已用 ACP `initialize` 验活通过。仅安装不等于可用。 */
  verified: boolean
  lastError: string | null
}

/**
 * 配额条目。官方 ACP 当前未开放配额查询，故通常为空数组、
 * `quotaSource` 为 'unavailable'——诚实告诉界面「没有这个能力」，而不是编一个数字。
 */
export interface AntigravityQuotaItemDto {
  id: string
  label: string
  remainingPercent: number | null
  resetAt: string | null
}

export interface AntigravityProfileDto {
  id: string
  label: string
  email: string | null
  authMethod: AntigravityAuthMethod
  signedIn: boolean
  /** 企业 / GCP 模式才会有的项目与区域。 */
  gcpProject: string | null
  gcpLocation: string | null
  hasApiKey: boolean
  /** 脱敏提示，如 `AIza****7f2c`；没有 Key 时为 null。 */
  apiKeyHint: string | null
  planLabel: string | null
  lastVerifiedAt: string | null
  lastError: string | null
  quotas: AntigravityQuotaItemDto[]
  quotaSource: 'official-acp' | 'unavailable'
}

export interface AntigravityAuthFlowDto {
  /** 发起登录的 Profile；空闲时为 null。 */
  profileId: string | null
  phase: AntigravityAuthPhase
  /** `waiting` 态才有：需要在系统浏览器打开的授权地址。 */
  authUrl: string | null
  /** 收尾 / 失败时给用户看的一句话。 */
  message: string | null
  startedAt: string | null
}

export interface AntigravityStatusDto {
  runtime: AntigravityRuntimeDto
  activeProfileId: string | null
  profiles: AntigravityProfileDto[]
  authFlow: AntigravityAuthFlowDto
}

/** 安装进度与状态变化都走一条事件通道，界面不必自己轮询。 */
export type AntigravityEventDto =
  | {
      type: 'install-progress'
      stage: 'fetching-registry' | 'downloading' | 'verifying' | 'extracting' | 'probing' | 'done' | 'error'
      percent: number | null
      message: string
    }
  | { type: 'auth-flow'; flow: AntigravityAuthFlowDto }
  | { type: 'status-changed'; status: AntigravityStatusDto }

/** 新建 Profile 的请求：只需要一个展示名，认证方式与凭据随后再填。 */
export interface AntigravityCreateProfileRequest {
  label: string
}

export interface AntigravityAuthConfigRequest {
  profileId: string
  authMethod: AntigravityAuthMethod
  /** 企业 / GCP 模式必填。 */
  gcpProject?: string | null
  gcpLocation?: string | null
  /**
   * 仅 gemini-api-key 模式使用。三种语义刻意分开：
   * 省略 → 保留原值；`''` → 显式清除；非空 → 写入新 Key。
   */
  apiKey?: string | null
  /** 省略表示保留原标签。 */
  label?: string | null
}

export interface AntigravityBridge {
  status(): Promise<AntigravityStatusDto>
  /** 下载并安装官方 ACP 运行时；进度通过 onEvent 的 install-progress 推送。 */
  installRuntime(): Promise<IpcResult<AntigravityStatusDto>>
  /** 指向用户自备的 agy 可执行文件；传 null 清除自定义路径。 */
  setCustomRuntimePath(path: string | null): Promise<IpcResult<AntigravityStatusDto>>
  createProfile(request: AntigravityCreateProfileRequest): Promise<IpcResult<AntigravityProfileDto>>
  switchProfile(profileId: string): Promise<IpcResult<AntigravityStatusDto>>
  removeProfile(profileId: string): Promise<IpcResult<AntigravityStatusDto>>
  saveAuthConfig(request: AntigravityAuthConfigRequest): Promise<IpcResult<AntigravityProfileDto>>
  startAuth(profileId: string): Promise<IpcResult<AntigravityAuthFlowDto>>
  /** 兜底：浏览器跳转被拦时，把回环回调地址粘回来由主进程转发。 */
  submitCallbackUrl(url: string): Promise<IpcResult<AntigravityAuthFlowDto>>
  /**
   * 重新用系统浏览器打开当前授权页。零入参：主进程取活跃 flow 里的 authUrl，
   * 所以渲染层永远没法借这个通道打开任意 URL（不用再校验一遍入参）。
   */
  reopenAuthUrl(): Promise<IpcResult<AntigravityAuthFlowDto>>
  cancelAuth(): Promise<IpcResult<AntigravityAuthFlowDto>>
  signOut(profileId: string): Promise<IpcResult<AntigravityStatusDto>>
  onEvent(listener: (event: AntigravityEventDto) => void): () => void
}
