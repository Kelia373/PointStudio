import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type {
  AgentGroupDto,
  ConversationDto,
  ProviderAccountViewDto,
  ReasoningEffortDto
} from '../../../shared/types/ipc.ts'
import { DEFAULT_ASSISTANT_ID } from '../../../shared/types/ipc.ts'
import { describeError } from '../../../shared/i18n/errors.ts'
import { splitMessages, studioStore, useField, useStudioSlice } from '../store/studioStore.ts'
import {
  appendChunk,
  appendReasoning,
  markStatus,
  startTurn,
  storedToUiMessages,
  type UiMessage
} from '../lib/chatState'
import { copyToClipboard } from '../lib/clipboard'
import {
  AUTO_ROUTE_MODEL,
  EFFORT_MAX_TOKENS,
  effortFromMaxTokens,
  modelChoices,
  modelSelectOptions,
  type Effort
} from '../lib/modelOptions'
import {
  autoConfirmedStepIdsForMode,
  stepsRequiringApproval
} from '../lib/planConfirm'
import { reduceAgentEvent } from '../lib/planRunState'
import { resolveRunWorkspaceId } from '../lib/planWorkspace'
import type { ComponentType } from 'react'

import { registerBuiltinPages } from '../runtime/builtinPages'
import { PluginErrorBoundary } from '../runtime/guard'
import { registry } from '../runtime/registry'
import { Overridable, Slot } from '../runtime/SlotRenderer'
import Annotate from './Annotate'
import AgentCreateDialog from './AgentCreateDialog'
import MemoryWakeBar from './MemoryWakeBar'
import PlanLens from './PlanLens'
import ModelPickerPopover from './ModelPickerPopover'
import ProviderLogo from './ProviderLogo'
import { estimateDifficulty, nextEscalation, planRoute } from '../lib/pandaRouter'
import { loadMemories, matchActiveMemories } from '../lib/memorySpark'
import { copyAgentName, uniqueAgentName, type AgentClipPayload } from '../lib/agentClipboard'
import { downloadText, exportFileName } from '../lib/exportFile'
import {
  MODEL_SERVICES_KEY,
  collectModelPositionOptions,
  parseModelServicesState,
  providerDisplayName
} from '../lib/modelServices'
import { CHAT_PAGE, pageAfterSessionPick } from '../lib/pageNav'
import {
  EFFORT_SHORT_LABEL,
  resolveConversationComposerPolicy,
  resolvePickerModelCapabilities
} from '../lib/modelPicker'
import {
  mergeDraftWithSnapshot,
  pendingImagesFromDtos,
  withImageTokens,
  type PendingImage
} from '../lib/imageTokens'
import type {
  AttachedFileRefDto,
  LocalFileReadDto,
  WorkspaceMountDto
} from '../../../shared/types/ipc.ts'
import type { MessageImageDto } from '../../../shared/types/ipc.ts'
import { AGENT_GROUPS_KEY, parseAgentGroups } from '../lib/agentGroups'
import { findAgentHomeConversation } from '../lib/conversationBuckets'
import { deriveActiveWorkerRuns } from '../lib/workerRuns'
import { buildMissionChains, filterMessagesByMission } from '../lib/missionTrace'
import { buildHandoffEnvelope } from '../lib/handoff'
import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_MARKDOWN_KEY,
  SPLIT_STORAGE_KEY,
  closeCanvasBoard,
  openPointsBoardInCanvas,
  parseSplitState,
  reconcileSplitSession,
  setSecondaryTarget,
  setSplitRatio,
  toggleSecondaryCanvas,
  type CanvasBoardState,
  type SplitPaneState
} from '../lib/splitView'
import {
  closeTab,
  loadTabsState,
  openTab,
  reconcileTabs,
  saveTabsState,
  type WorkspaceTabsState
} from '../lib/workspaceTabs'
import type { RouteDecisionDto, HandoffEnvelopeDto } from '../../../shared/types/ipc.ts'
import Composer from './Composer'
import EmptyState from './EmptyState'
import GlobalStatusBar from './GlobalStatusBar'
import Icon from './Icon'
import SecondaryPane from './SecondaryPane'
import SettingsPage from './SettingsPage'
import MessageBubble from './MessageBubble'
import PlanPanel from './PlanPanel'
import ToolCallList from './ToolCallList'
import SettingsPanel from './SettingsPanel'
import Sidebar from './Sidebar'
import WorkspacePanel from './WorkspacePanel'
import StepRail from './StepRail'
import WorkbenchTopbar from './WorkbenchTopbar'
import type { SettingsSectionId } from '../lib/settingsNav'
import RightContextPanel, { type RightPanelTab } from './RightContextPanel'
import Inspector, { type InspectorTab } from './Inspector'
import PointsBoardFullscreen from './PointsBoardFullscreen'
import { buildStepRail } from '../lib/stepRail'
import {
  buildPointsBoard,
  countByStatus,
  flattenTree
} from '../lib/pointsBoardView'
import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  toggleThemeWithReveal,
  type AppearanceState,
  type ThemeMode
} from '../lib/appearance'

type Drawer = 'settings' | 'workspace' | 'plan' | null
type Theme = ThemeMode

const HANDOFF_STORAGE_KEY = 'pointstudio.handoffs'

interface StoredHandoff {
  sessionId: string
  /** 交接发生在哪条消息之后：刷新/落库后插回原位，而不是永远漂在末尾。 */
  afterMessageId?: string | null
  message: UiMessage
}

/** 交接记录只存在本机：主进程还没有任务链表，界面不能假装它落库了。 */
function readHandoffs(): StoredHandoff[] {
  try {
    const raw = window.localStorage.getItem(HANDOFF_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) {
      return []
    }
    return capHandoffs(
      parsed.filter(
        (item): item is StoredHandoff =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as StoredHandoff).sessionId === 'string' &&
          typeof (item as StoredHandoff).message?.handoff === 'object' &&
          (item as StoredHandoff).message.handoff !== null
      )
    )
  } catch {
    return []
  }
}

/** 每个会话各留最近 50 条；按整份数组切会把别的会话一起挤掉。 */
function capHandoffs(items: StoredHandoff[]): StoredHandoff[] {
  const kept = new Map<string, number>()
  const out: StoredHandoff[] = []
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const count = kept.get(item.sessionId) ?? 0
    if (count >= 50) {
      continue
    }
    kept.set(item.sessionId, count + 1)
    out.unshift(item)
  }
  return out
}

function readAppearance(): AppearanceState {
  // 新键优先，旧键 pointstudio.theme 兜底：升级用户的浅色不会被重置成深色。
  return loadAppearance(window.localStorage)
}

function readModelServices() {
  return parseModelServicesState(window.localStorage.getItem(MODEL_SERVICES_KEY))
}

/**
 * 工作台外壳：侧栏 + 对话流 + 检查器。
 *
 * 真相在磁盘上，不在组件里：发送结束后统一从主进程重新拉取会话与消息，
 * 组件只保留一个「正在流式」的临时气泡。这样界面永远不会和数据分叉。
 */
export default function ChatPanel() {
  const [conversations, setConversations] = useField('conversations')
  const [activeId, setActiveId] = useField('activeId')
  const [draft, setDraft] = useState('')
  // 待发图片：与 Composer 受控共享，切会话清空。
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  /** Phase 1：待发送的本地文件（只存引用 + 预览内容，零拷贝）。 */
  const [pendingFiles, setPendingFiles] = useState<LocalFileReadDto[]>([])
  // 本轮快照：onError 兜底回滚时用（后端未落库时把内容还回输入框）。
  const inflightSnapshot = useRef<{ text: string; images: PendingImage[]; files: LocalFileReadDto[] } | null>(null)
  // onError 的订阅闭包会用到「最新」草稿，用 ref 避开展示层陈旧闭包。
  const draftRef = useRef(draft)
  draftRef.current = draft
  const pendingImagesRef = useRef(pendingImages)
  pendingImagesRef.current = pendingImages
  const pendingFilesRef = useRef(pendingFiles)
  pendingFilesRef.current = pendingFiles
  // 群聊里被 @ 的成员：发送时只有恰好一个时由该成员接管本轮。
  const [mentionedIds, setMentionedIds] = useState<string[]>([])
  // 小组增删改成员后自增，避免 @ 候选每帧去 localStorage 解析一次。
  const [groupsVersion, setGroupsVersion] = useState(0)
  // 最近一轮真实用量与首字延迟（给右侧检查器）。
  const [lastUsage, setLastUsage] = useState<{
    promptTokens: number
    completionTokens: number
    cacheHitTokens: number
    totalTokens: number
  } | null>(null)
  const [firstTokenMs, setFirstTokenMs] = useState<number | null>(null)
  // 双击 / 连点的 in-flight 守卫：create 的 IPC 还没回来时，第二次点击不能再建一条。
  const creatingRef = useRef<Set<string>>(new Set())
  const [busy, setBusy] = useField('busy')
  const [inflightId, setInflightId] = useField('inflightId')
  // 流式时正在输出的是哪条会话（inflightId 是 requestId，不能拿来比会话）
  const [inflightConversationId, setInflightConversationId] = useState<string | null>(null)
  const [mode, setMode] = useField('mode')
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  // 上下文裁剪只是提醒，不是错误——用单独的 warn 通道，别染成红色
  const [warn, setWarn] = useState<string | null>(null)
  // 用户往上滚时暂停自动滚底，否则生成过程中根本读不了前文
  const [pinnedToBottom, setPinnedToBottom] = useState(true)
  const [assistants, setAssistants] = useField('assistants')
  // 助手列表是异步拉的：没加载完之前不能拿空数组去修剪小组归属
  const [assistantsLoaded, setAssistantsLoaded] = useState(false)
  const [agentDialogOpen, setAgentDialogOpen] = useState(false)
  const [drawer, setDrawer] = useState<Drawer>(null)
  const [chunkPreview, setChunkPreview] = useState<{
    path: string
    index: number
    text: string
  } | null>(null)
  const [planRun, setPlanRun] = useField('planRun')
  // Phase 1.5：已挂载的本地目录（Project），单一数据源供侧栏 / 顶栏 / 抽屉共用。
  const [workspaceMounts, setWorkspaceMounts] = useState<WorkspaceMountDto[]>([])
  // 标注模式：开关在主画布顶部画布条上，注释掉就能整块移除（见下方 ANNOTATE 注释）
  const [annotate, setAnnotate] = useState(false)

  // 外壳状态
  const [sideCollapsed, setSideCollapsed] = useState(false)
  const [inspCollapsed, setInspCollapsed] = useState(false)
  // 旧 Inspector 的分段状态仍驱动「智能体」Tab 的内部视图
  const [inspTab, setInspTab] = useState<InspectorTab>('context')
  // 右栏「智能体」是上下文 tab：只有从 Agent Bench 进来才出现
  const [agentTabOpen, setAgentTabOpen] = useState(false)
  // 设置页：null = 关闭；否则是「打开并落到哪个二级页」。
  // 底栏的两个入口各自带明确目标，所以这里存 section 而不只是一个布尔。
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null)
  // 主舞台页面：'chat' 或注册表里的页面 id（插件页 / 内置功能页）
  const [activePage, setActivePage] = useState(CHAT_PAGE)
  // 顶部浏览器式页签：开/关/激活都在 lib/workspaceTabs 的纯函数里
  const [tabs, setTabs] = useState<WorkspaceTabsState>(() => loadTabsState(window.localStorage))
  // 会话列表拉过一次没有：没拉到之前不能拿空数组去裁剪页签
  const [conversationsLoaded, setConversationsLoaded] = useState(false)
  // 右栏分段 Tab 与选中节点：纯 UI 状态
  const [rightTab, setRightTab] = useState<RightPanelTab>('points')
  const [pointSelectedId, setPointSelectedId] = useState<string | null>(null)
  // 输入栏选中的是「协同路由」这条策略，而不是某个真实模型名
  const [autoRoute, setAutoRoute] = useState(false)
  // 从右键菜单点「智能体设置」时要定位到的 Agent
  const [agentFocus, setAgentFocus] = useState<string | null>(null)
  // 主群按任务链过滤：null = 全部
  const [missionFilter, setMissionFilter] = useState<string | null>(null)
  // 本机交接记录：主进程还没有任务链表，先按会话存 localStorage
  const [handoffs, setHandoffs] = useState<StoredHandoff[]>(readHandoffs)
  // 主副画布：状态留在渲染层，只持久化形态与比例；Markdown 草稿单独存一份
  const [split, setSplit] = useState<CanvasBoardState>(() => {
    const stored = parseSplitState(window.localStorage.getItem(SPLIT_STORAGE_KEY))
    return { ...stored, markdownText: window.localStorage.getItem(SPLIT_MARKDOWN_KEY) ?? '' }
  })
  const [splitDragging, setSplitDragging] = useState(false)
  const splitRef = useRef<HTMLElement>(null)

  useEffect(() => {
    registerBuiltinPages()
  }, [])

  const activePageEntry = activePage === 'chat' ? null : registry.getPage(activePage)
  const ActivePageComponent = activePageEntry
    ? (activePageEntry.def.component as ComponentType<{ navigate: (pageId: string) => void }>)
    : null
  const [appearance, setAppearance] = useState<AppearanceState>(readAppearance)
  const theme = appearance.theme
  const [provider, setProvider] = useField('provider')
  const [accounts, setAccounts] = useState<ProviderAccountViewDto[]>([])
  const [mcpConnections, setMcpConnections] = useField('mcpConnections')
  const [lastRunMs, setLastRunMs] = useField('lastRunMs')
  // 内容列宽：消息流与输入框共用，拖拽右边界调整，存 local storage。
  const [contentWidth, setContentWidth] = useState<number>(() => {
    const stored = Number(window.localStorage.getItem('pointstudio.contentWidth'))
    return Number.isFinite(stored) && stored >= 480 && stored <= 1400 ? stored : 720
  })
  const historyMessages = useStudioSlice((state) => state.historyMessages)
  const inflightMessage = useStudioSlice((state) => state.inflightMessage)
  const messages = useMemo(
    () => (inflightMessage ? [...historyMessages, inflightMessage] : historyMessages),
    [historyMessages, inflightMessage]
  )
  const setMessages = (next: UiMessage[] | ((prev: UiMessage[]) => UiMessage[])): void => {
    const state = studioStore.getState()
    const current =
      state.inflightMessage === null
        ? state.historyMessages
        : [...state.historyMessages, state.inflightMessage]
    const resolved = typeof next === 'function' ? next(current) : next
    const split = splitMessages(resolved, state.inflightId)
    studioStore.setState({ historyMessages: split.history, inflightMessage: split.inflight })
  }

  const runStartedAt = useRef<number | null>(null)
  const resizeStart = useRef<{ x: number; width: number } | null>(null)

  /**
   * 内容列最宽能拉到多少：不超过消息区实际宽度（减去两侧留白）。
   * 以前硬编码 1400，窗口不够宽时把内容推出视口，逼出一条横向滚动条，
   * 左侧的行号/序号还会被卷出去看不见。
   */
  function clampContentWidth(next: number, separator: HTMLElement): number {
    const stream = separator.closest('.stream') as HTMLElement | null
    const available = (stream?.clientWidth ?? window.innerWidth) - 2 * 24
    const cap = Math.max(320, Math.min(1400, available))
    return Math.round(Math.min(cap, Math.max(360, next)))
  }

  /** 副画布的所有变更都从这里过：保持纯函数语义，内容没变就不造新对象。 */
  const updateSplit = useCallback(
    (
      patch: Partial<
        Pick<SplitPaneState, 'kind' | 'sessionId' | 'pageId' | 'markdownText' | 'traceMissionId'>
      >
    ): void => {
      setSplit((current) => {
        const withText =
          patch.markdownText !== undefined && patch.markdownText !== current.markdownText
            ? { ...current, markdownText: patch.markdownText }
            : current
        return setSecondaryTarget(withText, patch)
      })
    },
    []
  )

  const listRef = useRef<HTMLDivElement>(null)
  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = activeId

  useEffect(() => {
    window.localStorage.setItem('pointstudio.contentWidth', String(contentWidth))
  }, [contentWidth])

  useEffect(() => {
    // 落盘 + 投影到 data-*：组件不做主题分支，CSS 只读属性。
    // 首帧由 main.tsx 投影，这里负责后续每一次变更。
    applyAppearance(saveAppearance(appearance, window.localStorage), document.documentElement)
  }, [appearance])

  /** 换肤：坐标进 CSS 变量，扩散形状与羽化全在 light.css。 */
  const switchTheme = useCallback((next: Theme, origin?: { x: number; y: number }) => {
    toggleThemeWithReveal(
      next,
      () => setAppearance((current) => ({ ...current, theme: next })),
      origin
    )
  }, [])

  /** 色盘 / 光效 / 密度：同一入口，保证落盘与投影不会漏。 */

  // 画布形态与比例落盘；Markdown 草稿单独一个键，拖分隔条时不必反复写大段文本
  useEffect(() => {
    window.localStorage.setItem(SPLIT_MARKDOWN_KEY, split.markdownText)
  }, [split.markdownText])

  useEffect(() => {
    window.localStorage.setItem(
      SPLIT_STORAGE_KEY,
      JSON.stringify({
        enabled: split.enabled,
        kind: split.kind,
        sessionId: split.sessionId,
        pageId: split.pageId,
        traceMissionId: split.traceMissionId,
        ratio: split.ratio,
        primaryBoardOpen: split.primaryBoardOpen
      })
    )
  }, [
    split.enabled,
    split.kind,
    split.sessionId,
    split.pageId,
    split.traceMissionId,
    split.ratio,
    split.primaryBoardOpen
  ])

  // 页签落盘：只存 id 与激活项，标题每次都从会话列表取，改名后不会残留旧名
  useEffect(() => {
    saveTabsState(tabs, window.localStorage)
  }, [tabs])

  useEffect(() => {
    window.localStorage.setItem(
      HANDOFF_STORAGE_KEY,
      // 落盘也按会话裁剪：全局 slice(-50) 会把别的会话的旧记录一起切掉
      JSON.stringify(capHandoffs(handoffs))
    )
  }, [handoffs])

  // 会话被删或切换后，副画布不能停在一条不存在的会话上
  useEffect(() => {
    setSplit((current) => reconcileSplitSession(current, conversations, activeId))
  }, [conversations, activeId])

  // 会话被删 → 同步剔除对应页签；这条只做剔除，不新增。
  // 必须等会话列表真的拉过一次再裁剪：首帧 conversations 是空数组，
  // 直接裁剪会把从 localStorage 恢复的页签全部抹掉（刷新后页签全没了）。
  useEffect(() => {
    if (!conversationsLoaded) {
      return
    }
    setTabs((current) =>
      reconcileTabs(
        current,
        conversations.map((item) => item.id)
      )
    )
  }, [conversations, conversationsLoaded])

  // 选中会话（侧栏 / 新建 / 接管）都要在页签栏里有位置：
  // 唯一的「打开页签」入口，避免各处分别调 openTab 而漏掉某一处。
  useEffect(() => {
    if (activeId === null) {
      return
    }
    setTabs((current) => openTab(current, activeId))
  }, [activeId])

  const reloadConversations = useCallback(async (): Promise<ConversationDto[]> => {
    const items = await window.pointstudio.conversations.list()
    setConversations(items)
    setConversationsLoaded(true)
    return items
  }, [])

  const reloadWorkspaceMounts = useCallback(async (): Promise<WorkspaceMountDto[]> => {
    const items = await window.pointstudio.workspaceMounts.list()
    setWorkspaceMounts(items)
    return items
  }, [])

  useEffect(() => {
    void reloadWorkspaceMounts()
  }, [reloadWorkspaceMounts])

  /** 挂载本地文件夹（Project）；返回新挂载，供新建选框自动选中。 */
  async function addProject(): Promise<WorkspaceMountDto | null> {
    const result = await window.pointstudio.workspaceMounts.pickAndMount()
    if (!result.ok) {
      if (result.code !== 'E_CANCELLED') {
        setError(describeError(result.code))
      }
      return null
    }
    await reloadWorkspaceMounts()
    return result.value
  }

  async function renameProject(id: string, name: string): Promise<void> {
    const result = await window.pointstudio.workspaceMounts.rename(id, name)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    await reloadWorkspaceMounts()
  }

  async function unmountProject(id: string): Promise<void> {
    const result = await window.pointstudio.workspaceMounts.unmount(id)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    // 主进程已把关联会话的 workspaceId 置空，这里同步刷新两处数据。
    await Promise.all([reloadWorkspaceMounts(), reloadConversations()])
  }

  /** 缺工作区被暂停后：选一个 Project（或新挂载）绑定到当前会话，并续跑刚才的目标。 */
  async function resumeWithWorkspace(target: string): Promise<void> {
    if (!activeId) {
      return
    }
    let workspaceId = target
    if (target === '__add__') {
      const picked = await window.pointstudio.workspaceMounts.pickAndMount()
      if (!picked.ok) {
        if (picked.code !== 'E_CANCELLED') {
          setError(describeError(picked.code))
        }
        return
      }
      workspaceId = picked.value.id
      await reloadWorkspaceMounts()
    }
    const bound = await window.pointstudio.conversations.setWorkspace(activeId, workspaceId)
    if (!bound.ok) {
      setError(describeError(bound.code))
      return
    }
    await reloadConversations()
    const goal = planRun?.plan?.goal
    if (goal) {
      // 显式传刚绑上的 workspaceId：闭包里的 activeConversation 还没更新。
      await runPlan(goal, [], workspaceId)
    }
  }

  /** 新建会话：Agent 必选（缺省跟随当前会话 / 通用助手），Project 可选。 */
  async function createSessionWith(defaults: {
    assistantId?: string
    workspaceId?: string | null
  }): Promise<void> {
    const assistantId = defaults.assistantId ?? activeConversation?.assistantId ?? null
    const created = await window.pointstudio.conversations.create({
      ...(assistantId ? { assistantId } : {}),
      ...(defaults.workspaceId ? { workspaceId: defaults.workspaceId } : {})
    })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    setActivePage(pageAfterSessionPick())
  }

  const refreshAssistants = useCallback(async (): Promise<void> => {
    const list = await window.pointstudio.assistants.list()
    // 收编失败时主进程可能没有内置助手：渲染层兜底合成一条，
    // 否则它名下的会话没有 Agent 行可挂，侧栏整块看不见。
    setAssistants(list)
    setAssistantsLoaded(true)
  }, [])

  const refreshProvider = useCallback(async (): Promise<void> => {
    const [view, accountList] = await Promise.all([
      window.pointstudio.settings.readProvider(),
      window.pointstudio.providers.listAccounts()
    ])
    setProvider(view)
    setAccounts(accountList)
  }, [])

  const refreshMcp = useCallback(async (): Promise<void> => {
    setMcpConnections(await window.pointstudio.mcp.list())
  }, [])

  const loadMessages = useCallback(async (conversationId: string): Promise<void> => {
    const stored = await window.pointstudio.conversations.messages(conversationId)
    setMessages(storedToUiMessages(stored))
  }, [])

  // 订阅主进程推回来的流式事件。返回的清理函数必须调用，否则会重复追加。
  useEffect(() => {
    const offChunk = window.pointstudio.chat.onChunk(({ id, chunk, kind }) => {
      // 首字延迟按「任何 kind 的第一个 chunk」算：推理模型先吐思考也算已响应。
      if (runStartedAt.current !== null) {
        setFirstTokenMs((current) => current ?? Date.now() - (runStartedAt.current ?? Date.now()))
      }
      if (kind === 'reasoning') {
        setMessages((prev) => appendReasoning(prev, id, chunk))
        return
      }
      setMessages((prev) => appendChunk(prev, id, chunk))
    })

    const offUsage = window.pointstudio.chat.onUsage((usage) => {
      setLastUsage({
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        cacheHitTokens: usage.cacheHitTokens,
        totalTokens: usage.totalTokens
      })
    })

    const offDone = window.pointstudio.chat.onDone(({ id }) => {
      // 真正有产出/结束才丢弃快照；error 分支需要它回滚。
      inflightSnapshot.current = null
      setMessages((prev) => markStatus(prev, id, 'complete'))
      setBusy(false)
      setInflightId(null)
      setInflightConversationId(null)
      if (runStartedAt.current !== null) {
        setLastRunMs(Date.now() - runStartedAt.current)
        runStartedAt.current = null
      }
      // 落库完成，用磁盘上的版本覆盖界面。
      const current = activeIdRef.current
      if (current) {
        void loadMessages(current)
        void reloadConversations()
      }
    })

    const offAgent = window.pointstudio.agent.onEvent((event) => {
      setPlanRun((current) => reduceAgentEvent(current, event))
    })

    const offNotice = window.pointstudio.chat.onNotice(({ droppedCount }) => {
      setWarn(`已省略较早的 ${droppedCount} 条消息（超出上下文窗口）`)
    })

    const offError = window.pointstudio.chat.onError(({ id, code }) => {
      if (code === 'E_VISION_UNSUPPORTED') {
        // 视觉拦截发生在落库前：撤掉本轮乐观气泡，把草稿与图片还回输入框。
        const snapshot = inflightSnapshot.current
        inflightSnapshot.current = null
        setMessages((prev) =>
          prev.filter((message) => message.id !== id && message.id !== `local-${id}`)
        )
        if (snapshot !== null) {
          restoreSnapshot(snapshot.text, snapshot.images, snapshot.files)
        }
        setError(describeError(code))
      } else {
        setMessages((prev) => markStatus(prev, id, 'error', `（${describeError(code)}）`))
      }
      setBusy(false)
      setInflightId(null)
      setInflightConversationId(null)
      runStartedAt.current = null
    })

    return () => {
      offChunk()
      offDone()
      offNotice()
      offError()
      offUsage()
      offAgent()
    }
  }, [loadMessages, reloadConversations])

  // 首次进入：优先落在「通用助手 · 主聊天」，没有会话就为它建一条。
  useEffect(() => {
    void (async () => {
      await Promise.all([refreshAssistants(), refreshProvider(), refreshMcp()])
      const items = await reloadConversations()
      // 内置助手契约已移除：没有会话就停在空态，由界面引导「先建 Agent 再开聊」。
      if (items.length > 0) {
        setActiveId(items[0].id)
      }
    })()
  }, [refreshAssistants, refreshProvider, refreshMcp, reloadConversations])

  // 切换会话就重新读消息——界面不缓存历史，避免分叉。
  useEffect(() => {
    if (activeId) {
      void loadMessages(activeId)
    } else {
      setMessages([])
    }
  }, [activeId, loadMessages])

  useEffect(() => {
    const list = listRef.current
    if (list && pinnedToBottom) {
      list.scrollTop = list.scrollHeight
    }
  }, [messages, pinnedToBottom])

  // info 只是「做成了」的提示，3 秒自己消失，不用人点
  useEffect(() => {
    if (info === null) {
      return
    }
    const timer = window.setTimeout(() => setInfo(null), 3000)
    return () => window.clearTimeout(timer)
  }, [info])

  // Esc：关抽屉 / 关引用预览 / 收起内联助手表单
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') {
        return
      }
      if (drawer !== null) {
        setDrawer(null)
        return
      }
      if (chunkPreview !== null) {
        setChunkPreview(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawer, chunkPreview])

  /**
   * 当前选中的模型是否明确不吃图。
   *
   * 发送与「编辑重发」共用同一条判断：编辑重发必须在截断之前就问，否则原消息已经删了，
   * submit 再拦下来，用户只剩一条「当前模型不支持识图」，图也变成孤儿。
   */
  function visionBlocked(images: readonly MessageImageDto[]): boolean {
    if (images.length === 0) {
      return false
    }
    const caps = resolvePickerModelCapabilities(
      readModelServices(),
      activeProviderId ?? provider?.providerId ?? '',
      activeModelLabel
    )
    return caps.supportsVision === false
  }

  /**
   * 发送一轮。
   *
   * routeOverride：升档重试时直接给定下一棒决策；
   * 没给就看输入栏是不是选了 🐼 Auto，是就现场算一条本地启发式决策。
   * 决策只挂在气泡与 store 上，不会写进会话的 model 字段。
   */
  async function submit(
    textOverride?: string,
    routeOverride?: RouteDecisionDto | null,
    imagesOverride?: MessageImageDto[]
  ): Promise<void> {
    const text = (textOverride ?? draft).trim()
    const conversationId = activeId
    // 唯一快照。历史重发（给了 textOverride）不读输入框里的待发图，
    // 否则会把用户正在打的图片偷塞进历史请求。
    const snapshot =
      textOverride === undefined
        ? { text: textOverride ?? draft, images: pendingImages, files: pendingFiles }
        : {
            text: textOverride,
            images: pendingImagesFromDtos(imagesOverride ?? []),
            files: [] as LocalFileReadDto[]
          }
    const outgoingImages = snapshot.images.map((image) => image.dto)
    // 本地文件只带引用；内容在主进程零拷贝读取，不进历史。
    const outgoingFiles: AttachedFileRefDto[] = snapshot.files.map((file) => ({
      path: file.path,
      name: file.name,
      sizeBytes: file.sizeBytes,
      truncated: file.truncated
    }))
    if (
      (text === '' && outgoingImages.length === 0 && outgoingFiles.length === 0) ||
      busy ||
      !conversationId
    ) {
      return
    }

    // 前置视觉拦截：明确不吃图的模型，不落库、不乐观渲染、不清输入框。
    if (visionBlocked(outgoingImages)) {
      setError(describeError('E_VISION_UNSUPPORTED'))
      return
    }

    const route =
      routeOverride ??
      (autoRoute
        ? planRoute(
            text,
            modelChoices(provider?.providerId ?? null, activeConversation?.model ?? null).filter(
              (item) => item !== ''
            )
          )
        : null)
    if (route) {
      studioStore.setState({ lastRouteDecision: route })
    }

    // 只认当前候选里的成员：成员被移出组后，残留的 id 不再参与路由。
    const validMentionIds = mentionedIds.filter((id) =>
      mentionCandidates.some((candidate) => candidate.id === id)
    )
    // 群聊只 @ 一个成员时本轮由他接管；归因也要跟着他，而不是组长。
    const replyOwnerId =
      validMentionIds.length === 1 ? validMentionIds[0] : boundAssistant?.id

    const requestId = crypto.randomUUID()
    // 记快照：后端拦截（自动路由 / catalog 未命中）时用 onError 回滚。
    // 只有普通发送才记快照：历史重发的图片是列表里现成的（previewUrl 为空），
    // 若错误回填会把破图塞回输入框，而历史消息本来就在列表里。
    inflightSnapshot.current = textOverride === undefined ? snapshot : null
    // 乐观渲染：用户消息（含附图缩略图）与空气泡先上屏，chunk 到达即可追加。
    // 空气泡带上「这一轮的真实作者」，否则流式全程身份栏都是中性品牌标。
    setMessages((prev) =>
      startTurn(prev, {
        requestId,
        text,
        route,
        ...(outgoingImages.length > 0 ? { images: outgoingImages } : {}),
        ...(outgoingFiles.length > 0 ? { attachedFiles: outgoingFiles } : {}),
        attribution: {
          ...(replyOwnerId ? { assistantId: replyOwnerId } : {}),
          ...(activeProviderId ? { providerId: activeProviderId } : {}),
          ...(activeModelLabel ? { modelId: activeModelLabel } : {})
        }
      })
    )
    if (textOverride === undefined) {
      setDraft('')
      setPendingImages([])
      setPendingFiles([])
    }
    setBusy(true)
    setInflightId(requestId)
    setInflightConversationId(conversationId)
    // 发新消息时退出任务链过滤，否则刚发的这句会被过滤掉
    setMissionFilter(null)
    runStartedAt.current = Date.now()
    setFirstTokenMs(null)
    setLastUsage(null)
    setError(null)

    // 只认当前候选里的成员：成员被移出组后，残留的 id 不再参与路由。
    const result = await window.pointstudio.chat.send({
      id: requestId,
      conversationId,
      text,
      // 群聊只 @ 了一个成员时，由该成员接管本轮；多 @/未 @ 仍由会话绑定的组长回答。
      ...(validMentionIds.length === 1 ? { assistantId: validMentionIds[0] } : {}),
      // 无图时省略字段（isMessageImages 拒收空数组）。
      ...(outgoingImages.length > 0 ? { images: outgoingImages } : {}),
      ...(outgoingFiles.length > 0 ? { localFilePaths: outgoingFiles.map((file) => file.path) } : {})
    })
    if (result.ok) {
      setMode(result.mode)
      setMentionedIds([])
      // 不能在这里清快照：主进程先同步返回 ok，再异步推 error（视觉拦截走这条），
      // 提前清会让 onError 的回滚拿不到内容。清空点放在 onDone / 首个 chunk。
      return
    }
    setMessages((prev) => markStatus(prev, requestId, 'error', `（${describeError(result.code)}）`))
    restoreSnapshot(snapshot.text, snapshot.images, snapshot.files)
    setBusy(false)
    setInflightId(null)
    setInflightConversationId(null)
    runStartedAt.current = null
  }

  /**
   * 失败回填：不覆盖用户新输入。
   * - 输入框空 → 直接放回；
   * - 已有新内容 → 原文本前插（附图的快照在前，保证旧胶囊仍指旧图），整体重排编号。
   */
  function restoreSnapshot(
    text: string,
    images: PendingImage[],
    files: LocalFileReadDto[] = []
  ): void {
    if (text.trim() === '' && images.length === 0 && files.length === 0) {
      return
    }
    const latestDraft = draftRef.current
    const latestImages = pendingImagesRef.current
    const latestFiles = pendingFilesRef.current
    const hasNewContent =
      latestDraft.trim() !== '' || latestImages.length > 0 || latestFiles.length > 0
    if (!hasNewContent) {
      // 纯图消息（发送时没打字）的快照没有占位符，直接放回会在下一次输入时被清掉。
      const seeded = withImageTokens(text, images)
      setDraft(seeded.text)
      setPendingImages(seeded.images)
      setPendingFiles(files)
      return
    }
    // 两批图各自从 1 编号，先错开槽位再重排，否则后一批会被当成重复吃掉。
    const merged = mergeDraftWithSnapshot(text, images, latestDraft, latestImages)
    const seen = new Set(files.map((file) => file.path))
    const mergedFiles = [...files, ...latestFiles.filter((file) => !seen.has(file.path))]
    setDraft(merged.text)
    setPendingImages(merged.images)
    setPendingFiles(mergedFiles)
    setWarn('上一条未发出，内容已放回输入框顶部')
  }

  async function editAndResend(
    messageId: string,
    text: string,
    images: MessageImageDto[]
  ): Promise<void> {
    // 生成中不裁剪历史：否则删完消息却因 busy 不重发，会留下没有问题的助手回复。
    if (!activeId || busy) {
      return
    }
    // 先问视觉拦截再截断：模型不吃图时原消息必须原样留着，不能删了才失败。
    if (visionBlocked(images)) {
      setError(describeError('E_VISION_UNSUPPORTED'))
      return
    }
    // 重发要带上原图：截断会触发孤儿附件回收，这里把这一轮要用的图报给主进程保留，
    // 否则文件在重发前就被删掉，回读只会拿到 E_IMAGE_UNREADABLE。
    const keepImageIds = images.map((image) => image.id)
    const cut = await window.pointstudio.conversations.truncateFrom(
      activeId,
      messageId,
      keepImageIds
    )
    if (!cut.ok) {
      setError(describeError(cut.code))
      return
    }
    await loadMessages(activeId)
    await submit(text, null, images)
  }

  async function branchFrom(messageId: string): Promise<void> {
    if (!activeId) {
      return
    }
    const branched = await window.pointstudio.conversations.branch({
      conversationId: activeId,
      upToMessageId: messageId
    })
    if (!branched.ok) {
      setError(describeError(branched.code))
      return
    }
    await reloadConversations()
    setActiveId(branched.value.id)
    setActivePage(CHAT_PAGE)
  }

  async function bindAssistant(assistantId: string): Promise<void> {
    if (!activeId) {
      return
    }
    const bound = await window.pointstudio.conversations.setAssistant(
      activeId,
      assistantId === '' ? null : assistantId
    )
    if (!bound.ok) {
      setError(describeError(bound.code))
      return
    }
    setError(null)
    await reloadConversations()
  }

  async function runPlan(
    goalOverride?: string,
    confirmedStepIds?: string[],
    workspaceIdOverride?: string | null
  ): Promise<void> {
    const goal = (goalOverride ?? draft).trim()
    if (goal === '' || planRun?.status === 'running') {
      return
    }
    // 续跑时刚 setWorkspace 完，React 还没重渲染，闭包里的 activeConversation 仍是旧的；
    // 用显式 override 才能让这一轮真的带上刚绑的工作区，否则会原地死循环。
    const workspaceId = resolveRunWorkspaceId(
      workspaceIdOverride,
      activeConversation?.workspaceId ?? null
    )
    const id = crypto.randomUUID()
    setPlanRun({ id, plan: null, status: 'running', sessionId: activeId })
    setDraft('')
    setInspTab('run')
    setInspCollapsed(false)
    // 不再弹遮罩抽屉：计划在消息流里原地展开，检查器要一直看得见
    const result = await window.pointstudio.agent.run({
      id,
      goal,
      confirmedStepIds,
      permissionMode: boundAssistant?.permissionMode ?? 'smart',
      // 会话绑定了本地目录时，Agent 的 read_text_file 收在该目录内。
      ...(workspaceId ? { workspaceId } : {})
    })
    if (!result.ok) {
      setPlanRun({ id, plan: null, status: 'failed', sessionId: activeId })
    }
  }

  /**
   * 带着「确认结果」重跑。
   * 注意：会重新生成计划（模型可能给出与上次不同的步骤），
   * 真正的"断点续跑"需要把计划快照持久化，属后续工作。
   */
  async function confirmAndResume(): Promise<void> {
    const plan = planRun?.plan
    if (!plan) {
      return
    }
    const mode = boundAssistant?.permissionMode ?? 'smart'
    // 「仅规划」不给执行入口：只允许看计划，不把写操作放过去
    if (mode === 'plan-only') {
      return
    }
    const required = stepsRequiringApproval(plan, mode)
    const ids =
      mode === 'full-access'
        ? autoConfirmedStepIdsForMode(plan, mode)
        : mode === 'ask'
          ? // 逐次确认：一次只放行当前第一个受阻步骤，点一下前进一格
            required.slice(0, 1)
          : required
    await runPlan(plan.goal, ids)
  }

  /** 会话级模型 / 参数：只改当前会话，新会话仍继承全局默认。 */
  async function applyComposerSelection(selection: {
    providerId: string | null
    modelId: string | null
    effort: ReasoningEffortDto | null
  }): Promise<void> {
    if (selection.modelId === AUTO_ROUTE_MODEL) {
      setAutoRoute(true)
      return
    }
    setAutoRoute(false)
    // params 是整组替换：先把会话已有参数带上，再改 effort
    await applyModel({
      model: selection.modelId,
      providerId: selection.providerId,
      params: { ...(activeConversation?.params ?? {}), effort: selection.effort }
    })
  }

  async function applyModel(patch: {
    model?: string | null
    providerId?: string | null
    params?: { maxTokens?: number; effort?: ReasoningEffortDto | null }
  }): Promise<void> {
    if (!activeId) {
      return
    }
    const saved = await window.pointstudio.conversations.setModel(activeId, patch)
    if (!saved.ok) {
      setError(describeError(saved.code))
      return
    }
    setError(null)
    await reloadConversations()
  }

  async function openReference(chunkId: string): Promise<void> {
    const result = await window.pointstudio.workspace.readChunk(chunkId)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    setError(null)
    setChunkPreview(result.value)
  }

  async function copyText(text: string): Promise<void> {
    const ok = await copyToClipboard(text)
    if (!ok) {
      setError('复制失败（剪贴板不可用）')
    }
  }

  async function removeTurn(messageId: string): Promise<void> {
    if (!activeId) {
      return
    }
    const result = await window.pointstudio.conversations.deleteTurn(activeId, messageId)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    setError(null)
    await loadMessages(activeId)
  }

  /**
   * 改一个 Agent 的局部字段：update 是整条替换，所以其余字段要原样带回去，
   * 否则「改个名字」会把提示词与参数一起清空。
   */
  async function updateAgent(
    id: string,
    patch: { name?: string; enabled?: boolean }
  ): Promise<string | null> {
    const current = assistants.find((item) => item.id === id)
    if (!current) {
      return 'E_NOT_FOUND'
    }
    const result = await window.pointstudio.assistants.update(id, {
      name: patch.name ?? current.name,
      systemPrompt: current.systemPrompt,
      providerId: current.providerId,
      modelId: current.modelId,
      params: current.params,
      enabled: patch.enabled ?? current.enabled ?? true,
      permissionMode: current.permissionMode ?? 'smart',
      avatar: current.avatar ?? null
    })
    if (!result.ok) {
      setError(describeError(result.code))
      return result.code
    }
    setError(null)
    await refreshAssistants()
    return null
  }

  async function removeAgent(id: string): Promise<void> {
    const result = await window.pointstudio.assistants.remove(id)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    setError(null)
    await refreshAssistants()
  }

  /** 粘贴：名字先按「xx 副本」去重，建好后由侧栏接着让用户改名。 */
  async function pasteAgent(payload: AgentClipPayload): Promise<{ id: string; name: string } | null> {
    const name = uniqueAgentName(
      copyAgentName(payload.name),
      assistants.map((item) => item.name)
    )
    const created = await window.pointstudio.assistants.create({
      name,
      systemPrompt: payload.systemPrompt,
      providerId: payload.providerId,
      modelId: payload.modelId,
      params: payload.params
    })
    if (!created.ok) {
      setError(describeError(created.code))
      return null
    }
    setError(null)
    await refreshAssistants()
    return { id: created.value.id, name: created.value.name }
  }

  /** 导出当前会话 Markdown：主进程只回文本，落盘交给系统下载目录。 */
  async function exportConversation(): Promise<void> {
    if (!activeId) {
      return
    }
    const result = await window.pointstudio.conversations.exportMarkdown(activeId)
    if (!result.ok) {
      setError(describeError(result.code))
      return
    }
    const title = conversations.find((item) => item.id === activeId)?.title ?? null
    if (!downloadText(exportFileName(title), result.value)) {
      setError('导出失败（下载不可用）')
      return
    }
    setError(null)
    setInfo('已导出当前会话（Markdown）')
  }

  /** ⚡ 升档重试：拿这一轮的用户提问，换更强的一棒重发。 */
  async function escalateFrom(index: number): Promise<void> {
    const next = nextEscalation(messages[index]?.route ?? null)
    if (!next) {
      return
    }
    let prompt = ''
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (messages[cursor].role === 'user') {
        prompt = messages[cursor].content
        break
      }
    }
    if (prompt.trim() === '') {
      return
    }
    // 真的换一棒再发：chat.send 的契约里没有 model 参数，模型只能落在会话上。
    // 不写这一步，「升档重试」就只是个换了徽章的假动作。
    if (next.chosenModel !== '') {
      await applyModel({ model: next.chosenModel })
      setAutoRoute(false)
    }
    await submit(prompt, next)
  }

  /** 打开（或首次创建）小组聊天：一个小组一条会话，首次绑定组长。 */
  async function openGroupChat(group: AgentGroupDto): Promise<void> {
    const existing = conversations.find((item) => item.groupId === group.id)
    if (existing) {
      setActiveId(existing.id)
      setActivePage(CHAT_PAGE)
      return
    }
    const lead = group.leadAgentId ?? group.memberIds[0] ?? null
    // 标题上限 30 字符，给「小组 · 」留位置。
    const title = `小组 · ${Array.from(group.name).slice(0, 24).join('')}`
    const created = await window.pointstudio.conversations.create({
      title,
      assistantId: lead,
      groupId: group.id
    })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    setActivePage(CHAT_PAGE)
  }

  /** 单击 Agent 行：进它的常驻主聊天；没有就建一条 isHome。 */
  async function openAgentHome(agentId: string): Promise<void> {
    const key = `home:${agentId}`
    if (creatingRef.current.has(key)) {
      return
    }
    creatingRef.current.add(key)
    try {
      await openAgentHomeInner(agentId)
    } finally {
      creatingRef.current.delete(key)
    }
  }

  async function openAgentHomeInner(agentId: string): Promise<void> {
    const existing = findAgentHomeConversation(agentId, conversations)
    if (existing) {
      setActiveId(existing.id)
      setActivePage(CHAT_PAGE)
      return
    }
    const agent = assistants.find((item) => item.id === agentId)
    const created = await window.pointstudio.conversations.create({
      assistantId: agentId,
      isHome: true,
      title: `${Array.from(agent?.name ?? 'Agent').slice(0, 20).join('')} · 主聊天`
    })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    setActivePage(CHAT_PAGE)
  }

  /** 给 Agent 新开专题子会话（不抢主聊天）。 */
  async function createAgentTopic(agentId: string): Promise<void> {
    const key = `topic:${agentId}`
    if (creatingRef.current.has(key)) {
      return
    }
    creatingRef.current.add(key)
    try {
      await createAgentTopicInner(agentId)
    } finally {
      creatingRef.current.delete(key)
    }
  }

  async function createAgentTopicInner(agentId: string): Promise<void> {
    const created = await window.pointstudio.conversations.create({ assistantId: agentId })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    setActivePage(CHAT_PAGE)
  }

  /** 右键「开启新主聊天」：旧主聊天自动降级为专题，消息保留。 */
  async function newAgentHome(agentId: string): Promise<void> {
    const key = `newhome:${agentId}`
    if (creatingRef.current.has(key)) {
      return
    }
    creatingRef.current.add(key)
    try {
      await newAgentHomeInner(agentId)
    } finally {
      creatingRef.current.delete(key)
    }
  }

  async function newAgentHomeInner(agentId: string): Promise<void> {
    const agent = assistants.find((item) => item.id === agentId)
    const created = await window.pointstudio.conversations.create({
      assistantId: agentId,
      isHome: true,
      title: `${Array.from(agent?.name ?? 'Agent').slice(0, 20).join('')} · 主聊天`
    })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    setActivePage(CHAT_PAGE)
  }

  async function renameConversation(id: string, title: string): Promise<string | null> {
    const result = await window.pointstudio.conversations.rename(id, title)
    if (!result.ok) {
      return result.code
    }
    await reloadConversations()
    return null
  }

  async function createConversation(): Promise<void> {
    // 全员归属后，「新建会话」= 给当前 Agent（没有就通用助手）开一条专题。
    const target = activeConversation?.assistantId ?? assistants[0]?.id ?? null
    if (target === null) {
      // 没有任何 Agent：引导先去建一个，而不是偷偷塞一个内置助手。
      setError('还没有 Agent：先建一个，再开新会话')
      return
    }
    const created = await window.pointstudio.conversations.create({ assistantId: target })
    if (!created.ok) {
      setError(describeError(created.code))
      return
    }
    await reloadConversations()
    setActiveId(created.value.id)
    // 新建即回聊天：否则新会话建在功能页背后，用户根本看不见
    setActivePage(pageAfterSessionPick())
  }

  async function removeConversation(id: string): Promise<void> {
    const removed = await window.pointstudio.conversations.remove(id)
    if (!removed.ok) {
      setError(describeError(removed.code))
      return
    }
    const items = await reloadConversations()
    if (id === activeId) {
      setActiveId(items[0]?.id ?? null)
    }
  }

  function closeDrawer(): void {
    // 设置可能改了模型与参数，关掉时刷新检查器里的值。
    if (drawer === 'settings') {
      void refreshProvider()
    }
    setAgentFocus(null)
    setDrawer(null)
  }

  /** 点交接胶囊的「副画布盯盘」：直接开副画布并切到这条任务链。 */
  function openHandoff(handoff: HandoffEnvelopeDto): void {
    setSplit((current) =>
      setSecondaryTarget(toggleSecondaryCanvas(current, activeId, true), {
        kind: 'trace',
        traceMissionId: handoff.missionId
      })
    )
  }

  /** 把 Points Board 摊到一张画布上：单画布占主画布，已开副画布则占副画布。 */
  function openPointsBoard(): void {
    setSplit(openPointsBoardInCanvas)
  }

  /** 「收起」画布里的 Points Board：回到单张对话主画布。 */
  function closePointsBoard(): void {
    setSplit(closeCanvasBoard)
  }

  /** 点页签：切会话并回聊天页，与侧栏点击同一条路径。 */
  function selectTab(id: string): void {
    setTabs((current) => openTab(current, id))
    openConversation(id)
  }

  /**
   * 切会话：主画布必须回到对话。
   * Points Board 要是正占着主画布，先把它收起来——用户点会话就是想聊天，
   * 不能点了没反应（板子把画布占死）。
   */
  function openConversation(id: string | null): void {
    setActiveId(id)
    setActivePage(pageAfterSessionPick())
    setSplit((current) => (current.primaryBoardOpen ? closeCanvasBoard(current) : current))
  }

  /** 主画布切到功能页：同上，板子占着就先收起。 */
  function navigateToPage(pageId: string): void {
    setActivePage(pageId)
    setSplit((current) => (current.primaryBoardOpen ? closeCanvasBoard(current) : current))
  }

  // 会话或页面一变，主画布就该回到「正经内容」：
  // 新建会话 / 侧栏切换 / 打开功能页都不会自己去关板子，
  // 统一在这里收口，避免每处 setActiveId 都要记得补一句。
  useEffect(() => {
    setSplit((current) => (current.primaryBoardOpen ? closeCanvasBoard(current) : current))
  }, [activeId, activePage])

  /**
   * 关页签只关标签、不删会话。
   * 关的是当前页签时必须把主画布切到相邻页签上，否则标签没了画布还停在旧会话。
   */
  function closeTabById(id: string): void {
    const next = closeTab(tabs, id)
    setTabs(next)
    if (id === activeId) {
      openConversation(next.activeId)
    }
  }

  const activeConversation = conversations.find((item) => item.id === activeId) ?? null
  const boundAssistant =
    assistants.find((item) => item.id === activeConversation?.assistantId) ?? null

  // 只有真正的小组会话（会话级 groupId）才锁模型；Agent 属于某个小组不影响
  // 它的一对一会话 —— agentGroups 只是侧栏分组，不是会话绑定。
  // 每次都从 localStorage 解析：侧栏刚改完成员，已打开的群聊也能立刻刷新候选。
  const activeGroup = useMemo(() => {
    const groupId = activeConversation?.groupId
    if (!groupId) {
      return null
    }
    return (
      parseAgentGroups(window.localStorage.getItem(AGENT_GROUPS_KEY)).find(
        (group) => group.id === groupId
      ) ?? null
    )
  }, [activeConversation?.groupId, groupsVersion])
  const mentionCandidates = useMemo(
    () =>
      (activeGroup?.memberIds ?? [])
        .map((id) => assistants.find((agent) => agent.id === id))
        .filter((agent): agent is NonNullable<typeof agent> => agent !== undefined)
        .filter((agent) => agent.enabled !== false)
        .map((agent) => ({ id: agent.id, name: agent.name })),
    [activeGroup, assistants]
  )
  const prevActiveIdRef = useRef<string | null>(null)
  useEffect(() => {
    setMentionedIds([])
    // 切会话必须清掉待发图，否则 A 会话贴了图没发、切到 B 会串进去；
    // 草稿里残留的孤立 [Image #N] 也一并剥掉（首次挂载不清，避免抹掉恢复的草稿）。
    if (prevActiveIdRef.current !== null && prevActiveIdRef.current !== activeId) {
      setPendingImages([])
      setDraft((current) => current.replace(/\[Image #\d+\]\s*/g, ''))
    }
    prevActiveIdRef.current = activeId
  }, [activeId])
  const composerModelPolicy = resolveConversationComposerPolicy({
    assistantId: activeConversation?.assistantId ?? null,
    groupId: activeConversation?.groupId ?? null,
    // 未归属会话（Agent 被删）仍锁一个默认模型，避免下一轮「没有模型可用」；
    // 这不代表存在内置助手——那个 id 已不再被创建，用户指派 Agent 后即按新 Agent 的模型走。
    defaultAssistantId: DEFAULT_ASSISTANT_ID
  })
  const permissionMode = boundAssistant?.permissionMode ?? 'smart'
  const canConfirmPlan = permissionMode !== 'plan-only'

  // full-access：主进程已对它全部放行，正常不会停；这段仅防御旧版主进程或未来门控变化
  const autoResume = useRef<{ goal: string; count: number }>({ goal: '', count: 0 })
  useEffect(() => {
    if (permissionMode !== 'full-access' || planRun?.status !== 'stopped' || !planRun.plan) {
      return
    }
    if (autoResume.current.goal !== planRun.plan.goal) {
      autoResume.current = { goal: planRun.plan.goal, count: 0 }
    }
    if (autoResume.current.count >= 2) {
      setWarn('完全访问已自动放行两次，计划仍未通过；请检查步骤或降低权限模式。')
      return
    }
    autoResume.current.count += 1
    void confirmAndResume()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permissionMode, planRun?.id, planRun?.status])


  // 真实并发泳道：只从「正在流式」与「计划在跑/停/失败」派生，没有活跃就是空
  const workerRuns = useMemo(
    () => deriveActiveWorkerRuns({ conversations, inflightConversationId, planRun }),
    [conversations, inflightConversationId, planRun]
  )
  // 任务链只由真实消息里的 handoff / missionId 聚合；普通单聊这里是空的
  const mergedMessages = useMemo(() => {
    const extras = handoffs.filter((item) => item.sessionId === activeId)
    if (extras.length === 0) {
      return messages
    }
    // 主进程将来也写 handoff 时，按 handoffId 去重，避免同一条渲染两次
    const onDisk = new Set(
      messages
        .map((message) => message.handoff?.handoffId)
        .filter((id): id is string => typeof id === 'string')
    )
    const merged = [...messages]
    for (const extra of extras) {
      const handoff = extra.message.handoff
      if (handoff && onDisk.has(handoff.handoffId)) {
        continue
      }
      const anchor = extra.afterMessageId ?? null
      const index = anchor === null ? -1 : merged.findIndex((item) => item.id === anchor)
      if (index >= 0) {
        merged.splice(index + 1, 0, extra.message)
      } else {
        merged.push(extra.message)
      }
    }
    return merged
  }, [messages, handoffs, activeId])
  const missionChains = useMemo(
    () => buildMissionChains(mergedMessages, workerRuns).filter((chain) => chain.messageCount > 0),
    [mergedMessages, workerRuns]
  )
  const visibleMessages = useMemo(
    () => filterMessagesByMission(mergedMessages, missionFilter),
    [mergedMessages, missionFilter]
  )
  const agentNameOf = useCallback(
    (agentId: string): string =>
      agentId === 'owner'
        ? '主人'
        : assistants.find((item) => item.id === agentId)?.name ?? agentId,
    [assistants]
  )

  // 私域记忆：钉入后 memoryTick 变化，唤醒条立刻刷新。
  const [memoryTick, setMemoryTick] = useState(0)
  const [wakeDismissed, setWakeDismissed] = useState(false)
  useEffect(() => {
    setWakeDismissed(false)
  }, [activeId])

  // 切会话就退出任务链过滤：否则新会话里一条消息都不显示
  useEffect(() => {
    setMissionFilter(null)
  }, [activeId])

  /**
   * Points Board 的本地视图模型。
   *
   * 数据只来自真实来源：会话标题、计划步骤、挂载工作区。
   * CLI 工具事件主壳拿不到（在 CliRunStage 的 reducer 里），所以这里留空数组——
   * 宁可没有这一支，也不编造一个「CLI 工具调用 ×N」的假节点。
   */
  const pointsBoard = useMemo(
    () =>
      buildPointsBoard({
        conversationTitle: activeConversation?.title ?? null,
        plan:
          planRun?.plan !== null && planRun?.plan !== undefined
            ? {
                total: planRun.plan.progress.total,
                steps: planRun.plan.steps.map((step) => ({
                  id: step.id,
                  action: step.action,
                  status: step.status
                }))
              }
            : null,
        cliToolEvents: [],
        workspaces: workspaceMounts.map((mount) => ({
          id: mount.id,
          name: mount.name,
          // Primary 只看会话首位挂载，与侧栏归属规则一致
          primary:
            mount.id ===
            (activeConversation?.workspaceIds?.[0] ?? activeConversation?.workspaceId ?? null)
        }))
      }),
    [
      activeConversation?.title,
      activeConversation?.workspaceIds,
      activeConversation?.workspaceId,
      planRun?.plan,
      workspaceMounts
    ]
  )
  const pointRows = useMemo(
    () => flattenTree(pointsBoard.nodes, pointsBoard.rootId),
    [pointsBoard]
  )
  const pointCounts = useMemo(() => countByStatus(pointsBoard.nodes), [pointsBoard])

  /**
   * 接管本轮的 Agent 候选。顶栏不再有 Agent 胶囊/弹窗，入口搬到右栏「设置」里，
   * 换人接力写交接记录的既有能力不能随换壳消失。
   */
  const agentSwitchOptions = useMemo(
    () =>
      assistants
        .filter((assistant) => assistant.enabled !== false)
        .map((assistant) => ({ id: assistant.id, name: assistant.name })),
    [assistants]
  )

  /** 主聊天 / 群聊的接管 Agent 由会话绑定决定，不能在这里换。 */
  const canSwitchAgent =
    activeConversation !== null &&
    activeConversation.isHome !== true &&
    activeConversation.groupId == null
  /** 选中某个 Agent：绑定 + 写一条交接记录（沿用原先的 Handoff 逻辑）。 */
  const pickAgentForTurn = useCallback(
    (agentId: string) => {
      if (!activeId) {
        return
      }
      void (async () => {
        const previous = boundAssistant
        const missionId = activeId
        await bindAssistant(agentId)
        const picked = assistants.find((assistant) => assistant.id === agentId) ?? null
        setInfo(picked ? `已交接给 ${picked.name} 继续处理` : '已交接')
        if (!picked || picked.id === previous?.id) {
          return
        }
        const handoff = buildHandoffEnvelope({
          handoffId: crypto.randomUUID(),
          missionId,
          previous: previous ? { id: previous.id, name: previous.name } : null,
          next: { id: picked.id, name: picked.name },
          messages
        })
        setHandoffs((prev) =>
          capHandoffs([
            ...prev,
            {
              sessionId: missionId,
              afterMessageId: messages.length > 0 ? messages[messages.length - 1].id : null,
              message: {
                id: `local-handoff-${handoff.handoffId}`,
                content: '',
                role: 'assistant',
                status: 'complete',
                missionId,
                handoff
              }
            }
          ])
        )
        setMissionFilter(null)
      })()
    },
    [activeId, assistants, boundAssistant, messages]
  )

  const wakeMemories = useMemo(
    () => matchActiveMemories(loadMemories(), boundAssistant?.id ?? null, null, draft),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memoryTick, boundAssistant, draft]
  )

  /**
   * 浮动 Step Rail 的视图模型。
   *
   * 只喂真实数据：计划进度来自 planRun，CLI 工具事件数来自已渲染的消息里
   * 带 missionId 的条目数无法代表 CLI——这里 CLI 部分只在 CLI 模式下有意义，
   * 用 planRun 的进度作为唯一可信源；没有活跃计划时由 buildStepRail 返回 null。
   */
  const stepRailView = useMemo(() => {
    const plan = planRun?.plan
    const runningStep = plan?.steps.find((step) => step.status === 'running') ?? null
    return buildStepRail({
      plan:
        plan && (planRun?.status === 'running' || planRun?.status === 'stopped')
          ? {
              status: planRun!.status,
              total: plan.progress.total,
              completed: plan.progress.success,
              running: plan.progress.running,
              currentLabel:
                runningStep?.action ??
                (planRun?.status === 'stopped' ? '等待确认后继续' : '计划执行中')
            }
          : null,
      // CLI 的精细进度在 CliRunStage 内部（它自己的 reducer），主壳拿不到工具条数。
      // 这里不编造：宁可没有 CLI 段，也不显示一个假的「CLI 运行中」。
      cli: null,
      // 改动统计暂无真实来源（没有 git diff IPC），如实置零 → 整段不渲染
      changedFiles: 0,
      addedLines: 0,
      removedLines: 0
    })
  }, [planRun])
  const referenceCount = messages.reduce((sum, message) => sum + (message.references?.length ?? 0), 0)
  // parse 按原始字符串缓存：这里每帧只做一次 getItem + 字符串比较，不会重复 JSON.parse
  const modelServicesView = readModelServices()
  // 这条链当前**不可达**：Composer 的 modelPolicy 恒为 locked-*，输入栏渲染的是 modelBadge
  // （文字走 activeModelLabel），model / models 只服务于老 select 分支。
  // 保留它只是清掉 slots.primaryModel 这个后门，并在将来 editable 复活时别踩「chip 报服务商默认」的坑。
  // 三档全空时回退 Auto，别留空串。
  const defaultModelValue =
    activeConversation?.model ??
    boundAssistant?.modelId ??
    provider?.model ??
    (AUTO_ROUTE_MODEL as string)
  // 只有主进程里真正配通（有 Key / 本地协议）的服务商模型才能选。
  const readyProviderIds = accounts
    .filter((account) => account.hasKey || account.protocol === 'ollama')
    .map((account) => account.providerId)
  const externalModelValues = collectModelPositionOptions(
    modelServicesView,
    readyProviderIds
  ).map((option) => option.value)
  const activeProviderId =
    boundAssistant?.providerId ?? activeConversation?.providerId ?? provider?.providerId ?? null
  const activeModelLabel =
    activeConversation?.model ?? boundAssistant?.modelId ?? provider?.model ?? ''

  // 顶栏页签渲染用的「id + 标题」：标题每次从会话列表取，改名后不会残留旧名。
  // 会话已被删除的 id 不出现在这里（reconcileTabs 已按会话列表裁剪）。
  const browserTabs = useMemo(
    () =>
      tabs.openIds.flatMap((id) => {
        const conversation = conversations.find((item) => item.id === id)
        return conversation ? [{ id, title: conversation.title }] : []
      }),
    [tabs.openIds, conversations]
  )

  // 当前会话挂载的工作区：Primary（可读写）与只读附挂分开，设置页里逐条列出。
  const attachedMounts = useMemo(() => {
    const ids = activeConversation?.workspaceIds ?? []
    const primaryId = ids[0] ?? activeConversation?.workspaceId ?? null
    return {
      primary: workspaceMounts.find((mount) => mount.id === primaryId) ?? null,
      attached: workspaceMounts.filter((mount) => mount.id !== primaryId && ids.includes(mount.id))
    }
  }, [
    activeConversation?.workspaceIds,
    activeConversation?.workspaceId,
    workspaceMounts
  ])

  return (
    <div className="app">
      <WorkbenchTopbar
        appearance={appearance}
        tabs={browserTabs}
        activeTabId={activeId}
        onSelectTab={selectTab}
        onCloseTab={closeTabById}
        onCreateTab={() => void createConversation()}
        sidebarCollapsed={sideCollapsed}
        onToggleSidebar={() => setSideCollapsed((value) => !value)}
        onToggleTheme={(origin) => switchTheme(theme === 'dark' ? 'light' : 'dark', origin)}
        pluginSlotLeft={{ mode: mode ?? '', busy }}
        centerExtras={<Slot name="topbar.right" props={{ sessionId: activeId }} />}
      />

        <div className="workbench-body">
          <Sidebar
            conversations={conversations}
            activeId={activeId}
            collapsed={sideCollapsed}
            onToggleCollapse={() => setSideCollapsed((value) => !value)}
            onSelect={(id) => {
              // 点会话永远回聊天：主画布不能停在功能页或 Points Board 上
              openConversation(id)
            }}
            onCreate={() => void createConversation()}
            onRemove={(id) => void removeConversation(id)}
            assistants={assistants}
            onAgentSettings={(id) => {
              // 不再弹遮罩抽屉：把右侧检查器切到「智能体」视图，原地编辑
              setAgentFocus(id)
              setAgentTabOpen(true)
              setInspCollapsed(false)
              setInspTab('agent')
            }}
            onRenameAgent={(id, name) => updateAgent(id, { name })}
            onSetAgentEnabled={async (id, enabled) => {
              await updateAgent(id, { enabled })
            }}
            onRemoveAgent={removeAgent}
            onPasteAgent={pasteAgent}
            onOpenWorkspace={() => setDrawer('workspace')}
            activePage={activePage}
            onNavigate={navigateToPage}
            inflightId={inflightConversationId}
            planStatus={planRun?.status ?? null}
            planSessionId={planRun?.sessionId ?? null}
            workerRuns={workerRuns}
            onInspectWorkerRun={(run) => {
              // 子泳道 → 副画布定位到对应会话，主画布的主群不跳
              setSplit((current) =>
                setSecondaryTarget(toggleSecondaryCanvas(current, activeId, true), {
                  kind: 'session',
                  sessionId: run.sessionId
                })
              )
            }}
            onCreateAgent={() => setAgentDialogOpen(true)}
            assistantsLoaded={assistantsLoaded}
            workspaceMounts={workspaceMounts}
            onCreateSession={(defaults) => void createSessionWith(defaults)}
            onAddProject={() => addProject()}
            onRenameProject={(id, name) => void renameProject(id, name)}
            onUnmountProject={(id) => void unmountProject(id)}
            onInspectProject={() => setDrawer('workspace')}
          onOpenGroupChat={(group) => void openGroupChat(group)}
          onOpenAgentHome={(agentId) => void openAgentHome(agentId)}
          onCreateAgentTopic={(agentId) => void createAgentTopic(agentId)}
          onNewAgentHome={(agentId) => void newAgentHome(agentId)}
          onRenameConversation={renameConversation}
          onGroupsChanged={() => setGroupsVersion((value) => value + 1)}
          />

          <main
            ref={splitRef}
            className={`main${split.enabled ? ' main--split' : ''}`}
            style={{
              ['--content-w' as string]: `${contentWidth}px`,
              ['--split-ratio' as string]: String(split.ratio)
            }}
          >
            <div className="pane pane--main">
        {/* 画布工具条：与副画布 .secondary__bar 等高，承载主副画布与标注开关。
            右栏折叠后这里还留一个「重新展开」，否则折叠了就再也找不回来。 */}
        <div className="canvas-bar">
          {/* 画布条永远标识「这是主画布」；Architecture 树自己的名字与本地视图提示
              留在它自己的 .fs-board-bar 里，避免同一条信息在两行上重复。 */}
          <span className="canvas-bar__name">主画布</span>
          <span className="canvas-bar__spacer" />
          {inspCollapsed ? (
            <button
              className="canvas-bar__btn"
              type="button"
              onClick={() => setInspCollapsed(false)}
              title="重新展开右侧上下文面板"
              aria-label="展开右侧上下文面板"
            >
              <Icon name="panel-right" size={13} />
            </button>
          ) : null}
          <button
            className={`canvas-bar__btn${annotate ? ' is-on' : ''}`}
            type="button"
            data-annot-skip=""
            onClick={() => setAnnotate((value) => !value)}
            title={annotate ? '退出标注模式' : '标注模式：点界面元素写意见'}
            aria-label="切换标注模式"
          >
            <Icon name="pen-line" size={13} />
            标注
          </button>
          <button
            className={`canvas-bar__btn${split.enabled ? ' is-on' : ''}`}
            type="button"
            aria-pressed={split.enabled}
            data-annot-skip=""
            onClick={() =>
              setSplit((current) => {
                const next = toggleSecondaryCanvas(current, activeId)
                // 首次打开时给一个有意义的兜底会话；空选择由用户显式挑，不自动回填
                if (next.enabled && next.sessionId === null && conversations.length > 0) {
                  const pick =
                    conversations.find((conversation) => conversation.id !== activeId) ??
                    conversations[0]
                  return setSecondaryTarget(next, { sessionId: pick.id })
                }
                return next
              })
            }
            title={split.enabled ? '关闭副画布' : '开启副画布'}
            aria-label={split.enabled ? '关闭副画布' : '开启副画布'}
          >
            <Icon name="panel-left" size={13} />
            {split.enabled ? '关闭副画布' : '开启副画布'}
          </button>
        </div>

        {split.primaryBoardOpen ? (
          <PointsBoardFullscreen
            board={pointsBoard}
            rows={pointRows}
            selectedId={pointSelectedId}
            onSelect={setPointSelectedId}
            onClose={closePointsBoard}
          />
        ) : ActivePageComponent && activePageEntry ? (
          <PluginErrorBoundary pluginId={activePageEntry.pluginId}>
            <ActivePageComponent navigate={setActivePage} />
          </PluginErrorBoundary>
        ) : (
          <>
        <div className="stage stage--chat">
        <Slot name="chat.banner" props={{ sessionId: activeId }} />

        {missionChains.length > 0 ? (
          <div className="mission-bar" role="group" aria-label="任务链过滤">
            <button
              className={`mission-chip${missionFilter === null ? ' is-on' : ''}`}
              type="button"
              onClick={() => setMissionFilter(null)}
            >
              全部
            </button>
            {missionChains.map((chain) => (
              <button
                key={chain.missionId}
                className={`mission-chip${missionFilter === chain.missionId ? ' is-on' : ''}`}
                type="button"
                title={chain.title}
                aria-pressed={missionFilter === chain.missionId}
                onClick={() =>
                  setMissionFilter(missionFilter === chain.missionId ? null : chain.missionId)
                }
              >
                <span className="mission-chip__title">{chain.title}</span>
                <span className="mission-chip__meta">
                  {chain.status === 'working'
                    ? `${chain.activeRunCount} 个在跑`
                    : chain.status === 'waiting'
                      ? '等待确认'
                      : chain.status === 'error'
                        ? '异常'
                        : chain.status === 'queued'
                          ? '排队中'
                          : '已完成'}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {info ? (
          <div className="banner banner--info">
            <span className="banner__text">{info}</span>
            <button className="banner__close" type="button" aria-label="关闭提示" onClick={() => setInfo(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ) : null}
        {warn ? (
          <div className="banner banner--warn">
            <span className="banner__text">{warn}</span>
            <button className="banner__close" type="button" aria-label="关闭提示" onClick={() => setWarn(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ) : null}
        {error ? (
          <div className="banner banner--error">
            <span className="banner__text">{error}</span>
            <button className="banner__close" type="button" aria-label="关闭提示" onClick={() => setError(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ) : null}

        {mergedMessages.length === 0 ? (
          <div className="stream stream--empty">
            <div className="stream__inner stream__inner--empty">
              <div
                className="stream__resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整内容宽度"
                title="拖动调整宽度（双击复位）"
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId)
                  resizeStart.current = { x: event.clientX, width: contentWidth }
                }}
                onPointerMove={(event) => {
                  const start = resizeStart.current
                  if (!start) {
                    return
                  }
                  const next = start.width + (event.clientX - start.x) * 2
                  setContentWidth(clampContentWidth(next, event.currentTarget))
                }}
                onPointerUp={(event) => {
                  resizeStart.current = null
                  event.currentTarget.releasePointerCapture(event.pointerId)
                }}
                onDoubleClick={() => setContentWidth(720)}
              />
              <Overridable
                name="chat.empty"
                fallback={EmptyState}
                props={{ mode, onPick: (text: string) => setDraft(text) }}
              />
            </div>
          </div>
        ) : (
          <>
          <div
            className="stream"
            ref={listRef}
            onScroll={(event) => {
              const el = event.currentTarget
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
              setPinnedToBottom(nearBottom)
            }}
          >
            <div className="stream__inner">
              <div
                className="stream__resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整内容宽度"
                title="拖动调整宽度（双击复位）"
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId)
                  resizeStart.current = { x: event.clientX, width: contentWidth }
                }}
                onPointerMove={(event) => {
                  const start = resizeStart.current
                  if (!start) {
                    return
                  }
                  // 内容列是居中的：往右拖等于两侧同时变宽，所以按 2 倍位移换算。
                  const next = start.width + (event.clientX - start.x) * 2
                  setContentWidth(clampContentWidth(next, event.currentTarget))
                }}
                onPointerUp={(event) => {
                  resizeStart.current = null
                  event.currentTarget.releasePointerCapture(event.pointerId)
                }}
                onDoubleClick={() => setContentWidth(720)}
              />
              {visibleMessages.length === 0 ? (
                <div className="mission-empty">
                  <span>这条任务链在当前会话里没有消息。</span>
                  <button className="mission-chip" type="button" onClick={() => setMissionFilter(null)}>
                    看全部
                  </button>
                </div>
              ) : null}
              {visibleMessages.map((message, index) => (
                <Overridable
                  key={message.id}
                  name="chat.bubble"
                  fallback={MessageBubble}
                  props={{
                    index,
                    role: message.role,
                    content: message.content,
                    streaming: message.status === 'streaming',
                    streamingReasoning:
                      message.status === 'streaming' && message.content === '',
                    reasoning: message.reasoning,
                    reasoningMs: message.reasoningMs,
                    failed: message.status === 'error',
                    references: message.references,
                    onReference: (chunkId: string) => void openReference(chunkId),
                    onCopy: () => void copyText(message.content),
                    onDelete: () => void removeTurn(message.id),
                    ...(message.role === 'user'
                      ? {
                          onResend: () =>
                            void submit(message.content, null, message.images ?? []),
                          onEdit: (next: string) =>
                            void editAndResend(message.id, next, message.images ?? [])
                        }
                      : {}),
                    onBranch: () => void branchFrom(message.id),
                    actionsDisabled: busy,
                    route: message.route ?? null,
                    ...(nextEscalation(message.route ?? null)
                      ? { onEscalate: () => void escalateFrom(index) }
                      : {}),
                    handoff: message.handoff ?? null,
                    ...(message.handoff
                      ? {
                          handoffFrom: agentNameOf(message.handoff.fromAgentId),
                          handoffTo: agentNameOf(message.handoff.toAgentId),
                          onOpenInSplit: () => openHandoff(message.handoff!)
                        }
                      : {}),
                    memory: {
                      agentId: boundAssistant?.id ?? null,
                      // Phase 1：记忆作用域跟随会话真实挂载的工作区，不再写死 null。
                      workspaceId: activeConversation?.workspaceId ?? null,
                      sessionId: activeId,
                      agentName: boundAssistant?.name ?? 'PointStudio',
                      onChanged: () => setMemoryTick((value) => value + 1)
                    },
                    // 助手身份栏：用**这条消息写入时**的归因，别拿「当前」绑定去改写历史。
                    // 没有归因的老消息退回中性品牌标（不声称是当前 Agent 说的）。
                    assistantMeta: (() => {
                      if (message.role !== 'assistant') {
                        return null
                      }
                      const ownerId = message.assistantId
                      if (typeof ownerId !== 'string') {
                        return null
                      }
                      const agent = assistants.find((item) => item.id === ownerId)
                      return {
                        agentId: ownerId,
                        name: agent?.name ?? 'Agent',
                        avatar: agent?.avatar ?? null,
                        providerId: message.providerId ?? null,
                        modelLabel: message.modelId ?? null
                      }
                    })(),
                    images: message.images ?? [],
                    attachedFiles: message.attachedFiles ?? []
                  }}
                />
              ))}
            </div>
            {!pinnedToBottom ? (
              <button
                className="jump-latest"
                type="button"
                aria-label="回到底部"
                title="回到底部"
                onClick={() => {
                  const el = listRef.current
                  if (el) {
                    el.scrollTop = el.scrollHeight
                  }
                  setPinnedToBottom(true)
                }}
              >
                <Icon name="arrow-down" size={14} />
              </button>
            ) : null}
          </div>
          </>
        )}

        <PlanLens
          run={planRun}
          elapsedMs={lastRunMs}
          canConfirm={canConfirmPlan}
          modeHint={
            permissionMode === 'plan-only'
              ? '仅规划模式不会执行工具步骤；切换到其它权限模式后可继续。'
              : null
          }
          onConfirm={() => void confirmAndResume()}
        />

        {planRun?.status === 'stopped' && planRun.reason === 'E_WORKSPACE_REQUIRED' ? (
          <div className="workspace-gate" role="alert">
            <div className="workspace-gate__head">
              <strong>需要工作区才能继续</strong>
              <span>这个计划要读取项目文件。给当前会话选一个本地文件夹，选完自动续跑。</span>
            </div>
            <div className="workspace-gate__acts">
              {workspaceMounts.map((mount) => (
                <button
                  key={mount.id}
                  className="workspace-gate__pick"
                  type="button"
                  onClick={() => void resumeWithWorkspace(mount.id)}
                >
                  <Icon name="folder" size={12} />
                  {mount.name}
                </button>
              ))}
              <button
                className="workspace-gate__pick"
                type="button"
                onClick={() => void resumeWithWorkspace('__add__')}
              >
                ＋ 选择本地文件夹
              </button>
              <button
                className="workspace-gate__skip"
                type="button"
                onClick={() => setPlanRun(null)}
              >
                先不继续
              </button>
            </div>
          </div>
        ) : null}

        {wakeDismissed ? null : (
          <MemoryWakeBar
            agentName={boundAssistant?.name ?? null}
            memories={wakeMemories}
            onManage={() => {
              setAgentFocus(boundAssistant?.id ?? null)
              setAgentTabOpen(true)
              setInspCollapsed(false)
              setInspTab('agent')
            }}
            onDismiss={() => setWakeDismissed(true)}
          />
        )}

        {/* 浮动 Step Rail：让它与输入栏共处一个 dock 区、宽度跟阅读列对齐 */}
        <div className="dock-region">
        <StepRail view={stepRailView} />

        <Overridable
          name="chat.composer"
          fallback={Composer}
          props={{
          draft,
          busy,
          canSend:
            !busy &&
            (draft.trim() !== '' || pendingImages.length > 0 || pendingFiles.length > 0) &&
            activeId !== null,
          model: autoRoute ? AUTO_ROUTE_MODEL : defaultModelValue,
          models: modelSelectOptions(
            provider?.providerId ?? null,
            defaultModelValue,
            externalModelValues
          ),
          effort: effortFromMaxTokens(
            activeConversation?.params?.maxTokens ?? provider?.params?.maxTokens
          ),
          onDraftChange: setDraft,
          images: pendingImages,
          onImagesChange: setPendingImages,
          localFiles: pendingFiles,
          onLocalFilesChange: setPendingFiles,
          onModelChange: (next: string) => {
            if (next === AUTO_ROUTE_MODEL) {
              // 协同路由是策略不是模型：不落库，只影响这一轮怎么走
              setAutoRoute(true)
              return
            }
            setAutoRoute(false)
            void applyModel({ model: next === '' ? null : next })
          },
          onEffortChange: (level: Effort) =>
            void applyModel({ params: { maxTokens: EFFORT_MAX_TOKENS[level] } }),
          modelPolicy: composerModelPolicy,
          modelPicker: (
            <ModelPickerPopover
              services={modelServicesView}
              accounts={accounts}
              providerId={
                autoRoute
                  ? null
                  : (activeConversation?.providerId ??
                    boundAssistant?.providerId ??
                    provider?.providerId ??
                    null)
              }
              modelId={autoRoute ? AUTO_ROUTE_MODEL : defaultModelValue || null}
              effort={
                activeConversation?.params?.effort ??
                boundAssistant?.params?.effort ??
                null
              }
              topOption={{ value: AUTO_ROUTE_MODEL, label: '🐼 Auto · 协同路由' }}
              compact
              onChange={(selection) => void applyComposerSelection(selection)}
              onOpenSettings={() => setSettingsSection('model-services')}
            />
          ),
          mentionCandidates: composerModelPolicy.mode === 'locked-group' ? mentionCandidates : [],
          mentionedIds,
          onMentionedChange: setMentionedIds,
          modelBadge:
            composerModelPolicy.mode === 'locked-group' ? (
              <span>群聊 · @ 成员接管</span>
            ) : (
              <button
                className="composer__model-badge-btn"
                type="button"
                title="模型由该 Agent 的绑定决定，点此去检查器修改"
                onClick={() => {
                  setAgentFocus(boundAssistant?.id ?? null)
                  setAgentTabOpen(true)
                  setInspCollapsed(false)
                  setInspTab('agent')
                }}
              >
                {activeProviderId ? (
                  <ProviderLogo providerId={activeProviderId} size={14} />
                ) : null}
                <span>
                  {activeProviderId
                    ? providerDisplayName(activeProviderId, modelServicesView)
                    : '默认服务商'}
                  {activeModelLabel === '' ? '' : ` · ${activeModelLabel}`}
                  {activeConversation?.params?.effort
                    ? ` · ${EFFORT_SHORT_LABEL[activeConversation.params.effort]}`
                    : ''}
                </span>
              </button>
            ),
          onSend: () => void submit(),
          onStop: () => {
            if (inflightId) {
              void window.pointstudio.chat.cancel(inflightId)
            }
          },
          onPlan: (goal?: string) => void runPlan(goal),
          routePreview: draft.trim() === '' ? null : `预计 L${estimateDifficulty(draft).level} · ${estimateDifficulty(draft).category}`
          }}
        />
        </div>
        </div>
          </>
        )}
            </div>

            {split.enabled ? (
              <>
                <div
                  className="split-divider"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖动调整主副画布比例"
                  aria-valuemin={25}
                  aria-valuemax={75}
                  aria-valuenow={Math.round(split.ratio * 100)}
                  tabIndex={0}
                  title="拖动调整比例（双击复位到一半，方向键微调）"
                  onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId)
                    setSplitDragging(true)
                  }}
                  onPointerMove={(event) => {
                    if (!splitDragging) {
                      return
                    }
                    const rect = splitRef.current?.getBoundingClientRect()
                    if (!rect || rect.width === 0) {
                      return
                    }
                    setSplit((current) =>
                      setSplitRatio(current, (event.clientX - rect.left) / rect.width)
                    )
                  }}
                  onPointerUp={(event) => {
                    setSplitDragging(false)
                    event.currentTarget.releasePointerCapture(event.pointerId)
                  }}
                  onPointerCancel={() => setSplitDragging(false)}
                  onLostPointerCapture={() => setSplitDragging(false)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                      return
                    }
                    event.preventDefault()
                    const step = event.key === 'ArrowLeft' ? -0.02 : 0.02
                    setSplit((current) => setSplitRatio(current, current.ratio + step))
                  }}
                  onDoubleClick={() =>
                    setSplit((current) => setSplitRatio(current, SPLIT_DEFAULT_RATIO))
                  }
                />
                <SecondaryPane
                  state={split}
                  conversations={conversations}
                  messages={mergedMessages}
                  workerRuns={workerRuns}
                  agentNameOf={agentNameOf}
                  primarySessionId={activeId}
                  onChange={updateSplit}
                  onClose={() =>
                    setSplit((current) => toggleSecondaryCanvas(current, activeId, false))
                  }
                  onInsertToComposer={(text) =>
                    setDraft((current) =>
                      current.trim() === '' ? text : `${current}\n\n${text}`
                    )
                  }
                  onNavigate={navigateToPage}
                  board={pointsBoard}
                  boardRows={pointRows}
                  boardSelectedId={pointSelectedId}
                  onBoardSelect={setPointSelectedId}
                />
              </>
            ) : null}
      </main>

      <Overridable
        name="chat.inspector"
        fallback={RightContextPanel}
        props={{
          tab: rightTab,
          onTab: setRightTab,
          collapsed: inspCollapsed,
          board: pointsBoard,
          rows: pointRows,
          counts: pointCounts,
          selectedId: pointSelectedId,
          onSelect: setPointSelectedId,
          onOpenFullscreen: openPointsBoard,
          onToggleCollapse: () => setInspCollapsed(true),
          agentTabOpen,
          onOpenWorkspaces: () => setDrawer('workspace'),
          onExportConversation: () => void exportConversation(),
          exportDisabled: activeId === null,
          primaryWorkspace: attachedMounts.primary,
          attachedWorkspaces: attachedMounts.attached,
          agentOptions: agentSwitchOptions,
          canSwitchAgent,
          activeAgentId: activeConversation?.assistantId ?? null,
          onSwitchAgent: pickAgentForTurn,
          filesContent: (
            <>
              {/* 文件与变更：完整承接原有内容，零功能丢失 */}
              <div className="rp-files-actions">
                <button
                  className="rp-btn"
                  type="button"
                  onClick={() => setDrawer('workspace')}
                  title="打开工作区文件管理"
                >
                  <Icon name="folder" size={12} />
                  工作区文件
                </button>
                <button
                  className="rp-btn"
                  type="button"
                  onClick={() => setDrawer('plan')}
                  title="打开计划面板"
                >
                  <Icon name="chart-no-axes-gantt" size={12} />
                  计划面板
                </button>
              </div>
              {/* 上下文遥测：承接旧 Inspector 的「这条会话花了多少」信息 */}
              <dl className="rp-stats">
                <div className="rp-stat">
                  <dt>消息</dt>
                  <dd>{mergedMessages.length}</dd>
                </div>
                <div className="rp-stat">
                  <dt>引用片段</dt>
                  <dd>{referenceCount}</dd>
                </div>
                <div className="rp-stat">
                  <dt>上一轮耗时</dt>
                  <dd>{lastRunMs === null ? '—' : `${Math.round(lastRunMs)}ms`}</dd>
                </div>
                <div className="rp-stat">
                  <dt>首字延迟</dt>
                  <dd>{firstTokenMs === null ? '—' : `${Math.round(firstTokenMs)}ms`}</dd>
                </div>
                <div className="rp-stat">
                  <dt>上一轮 token</dt>
                  <dd>{lastUsage === null ? '—' : lastUsage.totalTokens.toLocaleString()}</dd>
                </div>
                <div className="rp-stat">
                  <dt>MCP 连接</dt>
                  <dd>{mcpConnections.length}</dd>
                </div>
              </dl>

              {planRun?.plan ? (
                <PlanPanel
                  plan={planRun.plan}
                  status={planRun.status}
                  details={planRun.details}
                  onClose={() => setPlanRun(null)}
                />
              ) : (
                <p className="pb-empty">
                  还没有运行中的计划。发出一个 /plan 目标，步骤会在这里逐条出现。
                </p>
              )}

              {/* 工具调用过程挂在计划旁边：它描述的是「计划执行时实际做了什么」，
                  与步骤进度是两件事（一步可能重试出多次调用）。 */}
              {planRun?.toolCalls && planRun.toolCalls.length > 0 ? (
                <section className="plan-tools" aria-label="工具调用过程">
                  <span className="plan-tools__title">工具调用</span>
                  <ToolCallList calls={planRun.toolCalls} />
                </section>
              ) : null}
            </>
          ),
          agentContent: (
            <Inspector
              tab={inspTab}
              onTab={(next: InspectorTab) => {
                setInspTab(next)
                if (next !== 'agent') {
                  setAgentTabOpen(false)
                  setAgentFocus(null)
                }
              }}
              agentTabOpen={agentTabOpen}
              collapsed={false}
              conversationTitle={activeConversation?.title ?? null}
              assistantName={boundAssistant?.name ?? null}
              mode={mode}
              messageCount={mergedMessages.length}
              referenceCount={referenceCount}
              provider={provider}
              effectiveModel={activeConversation?.model ?? provider?.model ?? ''}
              effectiveMaxTokens={
                activeConversation?.params?.maxTokens ?? provider?.params?.maxTokens
              }
              modelFromSession={(activeConversation?.model ?? '') !== ''}
              lastRunMs={lastRunMs}
              firstTokenMs={firstTokenMs}
              lastUsage={lastUsage}
              onOpenPlan={() => setDrawer('plan')}
              onConfirmPlan={() => void confirmAndResume()}
              canConfirmPlan={canConfirmPlan}
              planRun={planRun}
              mcpConnections={mcpConnections}
              focusAgentId={agentFocus}
              onAssistantsChanged={() => void refreshAssistants()}
            />
          )
        }}
      />
        </div>
      {/* ---- 三栏结束（workbench-body 闭合）---- */}

      {/* 全局 32px 底栏：顶栏 + 三栏主体 + 底栏 = 100vh，页面本身不滚动。
          它必须在这里而不是三栏里面，否则折叠左栏时它会跟着一起消失。 */}
      <GlobalStatusBar
        sessionCount={conversations.length}
        appVersion={`Electron ${window.pointstudio.electronVersion}`}
        onOpenSettings={(section) => setSettingsSection(section ?? 'model-services')}
      />

      {/* ---- 以下为覆盖层，不参与三栏布局 ---- */}

      <Slot name="shell.overlay" props={{}} />

      {settingsSection !== null ? (
        <SettingsPage
          onClose={() => setSettingsSection(null)}
          appearance={appearance}
          onAppearanceChange={setAppearance}
          initialSection={settingsSection}
        />
      ) : null}

      {agentDialogOpen ? (
        <AgentCreateDialog
          accounts={accounts}
          existingNames={assistants.map((item) => item.name)}
          onClose={() => setAgentDialogOpen(false)}
          onCreated={(assistant) => {
            setAgentDialogOpen(false)
            void refreshAssistants()
            if (activeId) {
              void bindAssistant(assistant.id)
            }
            setInfo(`已创建 ${assistant.name}`)
          }}
        />
      ) : null}

      {chunkPreview ? (
        <div className="chunk-preview">
          <div className="chunk-preview__head">
            <span className="chunk-preview__path">
              {chunkPreview.path} · 第 {chunkPreview.index + 1} 段
            </span>
            <button
              className="chunk-preview__close"
              type="button"
              onClick={() => setChunkPreview(null)}
            >
              关闭
            </button>
          </div>
          <pre className="chunk-preview__text">{chunkPreview.text}</pre>
        </div>
      ) : null}

      {/* ANNOTATE：标注层与开关同生共死，注释掉上面按钮时这里也可一并注释 */}
      <Annotate enabled={annotate} onClose={() => setAnnotate(false)} />

      {drawer ? (
        <>
          <div className="drawer-mask" onClick={closeDrawer} />
          <div className="drawer" role="dialog" aria-modal="true">
            {drawer === 'settings' ? <SettingsPanel onClose={closeDrawer} /> : null}
            {drawer === 'workspace' ? (
              <WorkspacePanel
                onClose={closeDrawer}
                conversationId={activeId}
                boundWorkspaceId={activeConversation?.workspaceId ?? null}
                onBound={() => void reloadConversations()}
              />
            ) : null}
            {drawer === 'plan' ? (
              planRun?.plan ? (
                <PlanPanel
                  plan={planRun.plan}
                  status={planRun.status}
                  details={planRun.details}
                  onClose={() => setDrawer(null)}
                  onConfirm={
                    planRun.status === 'stopped' && canConfirmPlan
                      ? () => void confirmAndResume()
                      : undefined
                  }
                />
              ) : (
                <div className="plan">
                  <div className="plan__head">
                    <span className="plan__goal">正在生成计划…</span>
                    <button className="plan__close" type="button" onClick={() => setDrawer(null)}>
                      关闭
                    </button>
                  </div>
                  <p className="plan__note">
                    模型正在拆解目标。进度与每一步的结果会同步到右侧检查器的「运行」。
                  </p>
                </div>
              )
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
