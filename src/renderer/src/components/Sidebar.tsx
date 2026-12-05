// 侧栏四段：搜索 / 关键功能 / Agent Bench（驻场工位）/ Project。
// 收起态不再做图标轨，整列由 .shell--collapsed 收掉。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'

import type {
  AssistantDto,
  ConversationDto,
  AgentGroupDto,
  AgentWorkerRunDto,
  WorkspaceMountDto
} from '../../../shared/types/ipc.ts'
import {
  AGENT_GROUPS_KEY,
  addAgentToGroup,
  createGroup,
  filterAgents,
  normalizeGroups,
  parseAgentGroups,
  renameGroup,
  pinBuiltinAgent,
  removeAgentFromGroup,
  removeGroup,
  sortAgents,
  toggleGroupCollapsed,
  type AgentSortMode
} from '../lib/agentGroups'
import {
  AGENT_CLIPBOARD_KEY,
  isAgentNameTaken,
  parseAgentClip,
  serializeAgentClip,
  type AgentClipPayload
} from '../lib/agentClipboard'
import { buildAgentMenuItems, type AgentMenuAction } from '../lib/agentMenu'
import { buildBenchRows, type BenchRow } from '../lib/benchRows'
import type { PlanRunStatus } from '../lib/planRunState'
import { nextActivePage } from '../lib/pageNav'
import { filterBuckets, partitionConversations } from '../lib/conversationBuckets'
import {
  DEFAULT_SIDEBAR_RATIO,
  clampSidebarRatio,
  loadSidebarRatio,
  saveSidebarRatio
} from '../lib/sidebarSplit'
import { registry } from '../runtime/registry'
import { Slot, useRegistryVersion } from '../runtime/SlotRenderer'
import Icon from './Icon'
import SessionItem from './SessionItem'
import AgentAvatar from './AgentAvatar'
import FloatingMenu from './FloatingMenu'
import ConfirmButton from './ConfirmButton'
import SessionCreatePopover, { type SessionCreateDefaults } from './SessionCreatePopover'

export default function Sidebar({
  conversations,
  assistants,
  activeId,
  collapsed,
  onToggleCollapse,
  onSelect,
  onCreate,
  onRemove,
  onAgentSettings,
  onRenameAgent,
  onSetAgentEnabled,
  onRemoveAgent,
  onPasteAgent,
  onOpenWorkspace,
  activePage,
  onNavigate,
  inflightId,
  planStatus,
  planSessionId,
  // workerRuns / onInspectWorkerRun / onCreateAgentTopic 仍在本组件的 props 类型里
  // （对外契约不变，ChatPanel 照旧传），但单层列表没有对应渲染位置，故不解构：
  // 删掉会让「行为变化」和「改上层调用点」混进同一次改动。
  onCreateAgent,
  assistantsLoaded,
  onOpenGroupChat,
  onOpenAgentHome,
  onNewAgentHome,
  onRenameConversation,
  onGroupsChanged,
  workspaceMounts = [],
  onCreateSession,
  onAddProject,
  onRenameProject,
  onUnmountProject,
  onInspectProject
}: {
  conversations: ConversationDto[]
  assistants: AssistantDto[]
  activeId: string | null
  collapsed: boolean
  onToggleCollapse: () => void
  onSelect: (id: string) => void
  onCreate: () => void
  onRemove: (id: string) => void
  /** 打开某个 Agent 的设置（抽屉）。 */
  onAgentSettings: (id: string) => void
  /** 改名；返回错误码，null 表示成功。 */
  onRenameAgent: (id: string, name: string) => Promise<string | null>
  onSetAgentEnabled: (id: string, enabled: boolean) => Promise<void>
  onRemoveAgent: (id: string) => Promise<void>
  /** 粘贴：创建成功后返回新 Agent，界面据此直接进入重命名。 */
  onPasteAgent: (payload: AgentClipPayload) => Promise<{ id: string; name: string } | null>
  /** 打开工作区面板：导入文件供检索引用。 */
  onOpenWorkspace: () => void
  /** 当前主舞台页面，用于高亮功能项。 */
  activePage: string
  onNavigate: (pageId: string) => void
  /** 正在流式输出的会话 id（不是 requestId），用于驻场状态。 */
  inflightId: string | null
  /** 当前会话的 Agent 计划状态；只对绑定在该 Agent 上的会话亮灯。 */
  planStatus?: PlanRunStatus | null
  /** 发起这条计划的会话 id；计划灯只亮在它身上。 */
  planSessionId?: string | null
  /** 真实派生出来的并发 Run（流式 / 计划）。 */
  workerRuns?: AgentWorkerRunDto[]
  /** 点子泳道：打开右侧副画布定位到该 Run 的会话。 */
  onInspectWorkerRun?: (run: AgentWorkerRunDto) => void
  /** 新建 Agent：展开对话区的内联创建表单。 */
  onCreateAgent: () => void
  /** 助手列表是否已从主进程加载完；未加载时不能修剪小组。 */
  assistantsLoaded: boolean
  /** 打开（或创建）该小组的聊天。 */
  onOpenGroupChat: (group: AgentGroupDto) => void
  /** 单击 Agent 行：进它的常驻主聊天（没有就建）。 */
  onOpenAgentHome: (agentId: string) => void
  /** 给 Agent 新开专题子会话。 */
  onCreateAgentTopic: (agentId: string) => void
  /** 右键「开启新主聊天」。 */
  onNewAgentHome: (agentId: string) => void
  /** 行内重命名会话；返回错误码，null 表示成功。 */
  onRenameConversation: (id: string, title: string) => Promise<string | null>
  /** 小组成员变更后通知上层刷新 @ 候选。 */
  onGroupsChanged: () => void
  /** Phase 1.5：已挂载的本地目录（Project）。 */
  workspaceMounts?: WorkspaceMountDto[]
  /** 新建会话：Agent 必选、Project 可选。 */
  onCreateSession?: (defaults: { assistantId?: string; workspaceId?: string | null }) => void
  /** 挂载本地文件夹（Project）；返回新挂载，供新建选框自动选中。 */
  onAddProject?: () => Promise<WorkspaceMountDto | null>
  onRenameProject?: (id: string, name: string) => void
  onUnmountProject?: (id: string) => void
  onInspectProject?: (id: string) => void
}) {
  const [keyword, setKeyword] = useState('')
  // 新建会话时的默认 Agent：跟随当前打开的会话，没有就用内置通用助手。
  // 内置助手契约已移除：默认跟随当前会话的 Agent，没有就留空由选框要求必选。
  const defaultAgentId =
    conversations.find((conversation) => conversation.id === activeId)?.assistantId ?? undefined
  const [moreOpen, setMoreOpen] = useState(false)
  // 固定到侧栏的功能；未固定的收进「更多」。缺省值来自页面自身的 defaultPinned。
  const [pinned, setPinned] = useState<Record<string, boolean>>({})
  const inputRef = useRef<HTMLInputElement>(null)
  // 双轴：点 Agent 行 = 只看它跨项目的记录；点项目 = 看该项目下所有 Agent。
  // 工位区：整段可折叠、行上右键出菜单、改名在行内完成
  const [agentsOpen, setAgentsOpen] = useState(true)
  const [menu, setMenu] = useState<{ agentId: string; x: number; y: number } | null>(null)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  // 重命名失败原因：现在只用于菜单里的即时校验，不再渲染行内提示。
  const [, setRenameError] = useState<string | null>(null)
  // Agent Bench 的搜索 / 筛选 / 小组
  const agentKeyword = ''
  // Phase 1.5：Project 折叠与行内改名。
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [closedProjects, setClosedProjects] = useState<Record<string, boolean>>({})
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null)
  const [projectNameDraft, setProjectNameDraft] = useState('')
  // 新建会话选框：null 表示关闭；有值表示打开时的默认项。
  const [createDefaults, setCreateDefaults] = useState<SessionCreateDefaults | null>(null)
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null)
  const [splitRatio, setSplitRatio] = useState<number>(() =>
    loadSidebarRatio(window.localStorage)
  )
  const splitRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  // 扁平列表不再提供排序/隐藏入口；保留固定值，逻辑与默认行为不变。
  const sortMode: AgentSortMode = 'manual'
  const hideDisabled = false
  const [groups, setGroups] = useState<AgentGroupDto[]>(() =>
    parseAgentGroups(window.localStorage.getItem(AGENT_GROUPS_KEY))
  )
  const [newGroupOpen, setNewGroupOpen] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [draggingAgentId, setDraggingAgentId] = useState<string | null>(null)
  const [dropGroupId, setDropGroupId] = useState<string | null>(null)
  const [groupMenu, setGroupMenu] = useState<{
    groupId: string
    x: number
    y: number
    submenu: 'members' | 'more' | null
  } | null>(null)
  // 应用内剪贴板：只存配置，不存 id 与时间戳
  const [clipboard, setClipboard] = useState<AgentClipPayload | null>(() =>
    parseAgentClip(window.localStorage.getItem(AGENT_CLIPBOARD_KEY))
  )

  const menuAgent = menu ? (assistants.find((item) => item.id === menu.agentId) ?? null) : null



  function commitNewGroup(): void {
    const name = newGroupName.trim()
    setNewGroupOpen(false)
    setNewGroupName('')
    if (name === '') {
      return
    }
    setGroups((current) =>
      createGroup(current, { id: crypto.randomUUID(), name, now: new Date().toISOString() })
    )
  }



  function startAgentDrag(agentId: string, event: ReactDragEvent<HTMLSpanElement>): void {
    event.dataTransfer.setData('text/x-agent-id', agentId)
    event.dataTransfer.effectAllowed = 'copy'
    setDraggingAgentId(agentId)
  }

  function endAgentDrag(): void {
    setDraggingAgentId(null)
    setDropGroupId(null)
  }

  function dragOverGroup(groupId: string, event: ReactDragEvent<HTMLDivElement>): void {
    if (!draggingAgentId) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropGroupId(groupId)
  }

  function dropOnGroup(groupId: string, event: ReactDragEvent<HTMLDivElement>): void {
    event.preventDefault()
    const agentId = event.dataTransfer.getData('text/x-agent-id') || draggingAgentId
    setDropGroupId(null)
    setDraggingAgentId(null)
    if (!agentId) {
      return
    }
    // 多归属：只是「加入」这个组，不把人从别的组或全量池里移走；落组后自动展开
    setGroups((current) =>
      toggleGroupCollapsed(
        addAgentToGroup(current, agentId, groupId, 'multi', new Date().toISOString()),
        groupId,
        false
      )
    )
  }

  async function runMenuAction(action: AgentMenuAction): Promise<void> {
    const agent = menuAgent
    if (!agent) {
      return
    }
    switch (action) {
      case 'rename': {
        // 扁平列表没有行内输入框了：用系统输入框改名，成功后走同一套校验与落库。
        const next = window.prompt('重命名 Agent', agent.name)
        if (next === null) {
          return
        }
        const name = next.trim()
        if (name === '') {
          return
        }
        const others = assistants.filter((item) => item.id !== agent.id).map((item) => item.name)
        if (isAgentNameTaken(name, others)) {
          setRenameError('已有同名 Agent')
          return
        }
        setMenu(null)
        await onRenameAgent(agent.id, name)
        return
      }
      case 'settings':
        onAgentSettings(agent.id)
        setMenu(null)
        return
      case 'copy': {
        const payload: AgentClipPayload = {
          name: agent.name,
          systemPrompt: agent.systemPrompt,
          providerId: agent.providerId,
          modelId: agent.modelId,
          params: agent.params
        }
        window.localStorage.setItem(AGENT_CLIPBOARD_KEY, serializeAgentClip(payload))
        setClipboard(payload)
        setMenu(null)
        return
      }
      case 'paste': {
        if (!clipboard) {
          return
        }
        const created = await onPasteAgent(clipboard)
        setMenu(null)
        if (created) {
          // 粘出来的是副本，名字必须由人定：用系统输入框改名，校验与落库同一条路径。
          const next = window.prompt('为副本命名', created.name)
          if (next !== null && next.trim() !== '') {
            await onRenameAgent(created.id, next.trim())
          }
        }
        return
      }
      case 'toggle-enabled':
        await onSetAgentEnabled(agent.id, agent.enabled === false)
        setMenu(null)
        return
      case 'remove':
        if (confirmRemoveId === agent.id) {
          await onRemoveAgent(agent.id)
          setConfirmRemoveId(null)
          setMenu(null)
          return
        }
        // 删除不可撤销：第一下只把这一项变成确认
        setConfirmRemoveId(agent.id)
        return
      default:
        return
    }
  }

  // 小组只存本机；成员列表跟随助手删除自动修剪。
  // 关键：助手列表没加载完时 assistants=[]，此时修剪会把整组人当幽灵清空并写盘。
  useEffect(() => {
    if (!assistantsLoaded) {
      return
    }
    setGroups((current) => normalizeGroups(current, assistants))
  }, [assistants, assistantsLoaded])

  useEffect(() => {
    if (!assistantsLoaded) {
      return
    }
    window.localStorage.setItem(AGENT_GROUPS_KEY, JSON.stringify(groups))
    // 通知上层刷新群聊 @ 候选（不再每帧解析 localStorage）。
    onGroupsChanged()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, assistantsLoaded])

  // 小组右键菜单：点空白或按 Esc 收起
  useEffect(() => {
    if (!groupMenu) {
      return
    }
    const close = (event: MouseEvent): void => {
      const target = event.target as HTMLElement
      if (target.closest('.side__group-menu') === null) {
        setGroupMenu(null)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setGroupMenu(null)
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [groupMenu])

  const filteredAgents = useMemo(
    () =>
      pinBuiltinAgent(
        sortAgents(filterAgents(assistants, { keyword: agentKeyword, hideDisabled }), sortMode)
      ),
    [assistants, agentKeyword, hideDisabled, sortMode]
  )
  const buckets = useMemo(
    // 全员归属：无主 / 孤儿单聊兜底进通用助手专题，侧栏不再有「自由对话」这一桶。
    () =>
      filterBuckets(
        partitionConversations(conversations, assistants, {
          // 不再传 defaultAssistantId：内置助手已移除，孤儿会话直接进「未归属会话」分区，
          // 不再被静默归到某个不存在的 Agent 名下。
          workspaceIds: workspaceMounts.map((mount) => mount.id)
        }),
        keyword
      ),
    [conversations, assistants, keyword, workspaceMounts]
  )

  /** Agent id → 它名下会话 id（首页 + 专题）；扁平行判断「点进去有没有内容」用。 */
  const sessionsByAgentId = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const [agentId, home] of Object.entries(buckets.agentHomeById)) {
      map[agentId] = home === null ? [] : [home.id]
    }
    for (const [agentId, topics] of Object.entries(buckets.agentTopicsById)) {
      const list = map[agentId] ?? []
      for (const topic of topics) {
        if (!list.includes(topic.id)) {
          list.push(topic.id)
        }
      }
      map[agentId] = list
    }
    return map
  }, [buckets])

  /**
   * 单层扁平行：小组与未入组 Agent 同层，组内成员不再单独成行。
   *
   * 排序仍沿用 user 选的 sortMode（「最近」按活跃时间），但**不再有筛选三段**：
   * 列表本身就是全部，点行即进会话。
   */
  const benchRows = useMemo(
    () =>
      buildBenchRows({
        assistants: filteredAgents,
        groups,
        conversations,
        sessionsByAgentId: sessionsByAgentId,
        inflightConversationId: inflightId,
        planStatus: planStatus ?? null,
        planSessionId: planSessionId ?? null,
        nowMs: Date.now(),
        hideDisabled
      }),
    [
      filteredAgents,
      groups,
      conversations,
      buckets,
      sessionsByAgentId,
      inflightId,
      planStatus,
      planSessionId,
      hideDisabled
    ]
  )

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        if (collapsed) {
          onToggleCollapse()
        }
        window.setTimeout(() => inputRef.current?.focus(), 0)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [collapsed, onToggleCollapse])

  const version = useRegistryVersion()
  const pages = useMemo(() => registry.getPages(), [version])
  const features = pages.filter(
    (entry) => (pinned[entry.def.id] ?? entry.def.defaultPinned ?? false) || moreOpen
  )

  /**
   * 单层扁平行。
   *
   * 结构：头像 + 名称 + 右侧**一个**状态位（胶囊 或 极淡的时间/计数，不并存）。
   * 点击直接切到该 Agent / 小组的当前会话；专题会话走右键菜单，
   * 不再在行下展开一层「专题 N」。
   */
  const renderBenchRow = (row: BenchRow) => {
    const isGroup = row.kind === 'group'
    const group = isGroup ? groups.find((item) => item.id === row.id) ?? null : null
    const members = group === null
      ? []
      : assistants.filter((agent) => group.memberIds.includes(agent.id))
    const sessions = isGroup
      ? [
          ...new Set([
            ...members.flatMap((agent) => sessionsByAgentId[agent.id] ?? []),
            ...conversations.filter((item) => item.groupId === row.id).map((item) => item.id)
          ])
        ]
      : sessionsByAgentId[row.id] ?? []
    // 选中态：该行名下任一会话是当前会话。
    const active = sessions.includes(activeId ?? '')
    const tone = row.tone

    return (
      <li key={`${row.kind}-${row.id}`}>
        <div className={`side__bench-row${active ? ' side__bench-row--active' : ''}`}>
          <button
            className="side__bench-main"
            type="button"
            title={row.name}
            onClick={() => {
              if (isGroup && group !== null) {
                onOpenGroupChat(group)
                return
              }
              onOpenAgentHome(row.id)
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              if (isGroup && group !== null) {
                setGroupMenu({ groupId: group.id, x: event.clientX, y: event.clientY, submenu: null })
                return
              }
              setConfirmRemoveId(null)
              setMenu({
                agentId: row.id,
                x: Math.min(event.clientX, window.innerWidth - 184),
                y: Math.min(event.clientY, window.innerHeight - 216)
              })
            }}
          >
            <span
              className="side__bench-avatar"
              {...(isGroup
                ? {}
                : {
                    draggable: true,
                    title: '按住拖到小组行上加入',
                    onDragStart: (event: ReactDragEvent<HTMLSpanElement>) =>
                      startAgentDrag(row.id, event),
                    onDragEnd: endAgentDrag
                  })}
            >
              {isGroup ? (
                <span className="side__bench-group-icon" aria-hidden="true">
                  <Icon name="users" size={12} />
                </span>
              ) : (
                <AgentAvatar agentId={row.id} name={row.name} avatar={row.avatar} size={20} />
              )}
            </span>
            <span className="side__bench-name">{row.name}</span>
            {row.badge !== null ? (
              <span className={`side__bench-badge side__bench-badge--${tone}`}>{row.badge}</span>
            ) : row.meta !== null ? (
              <span className="side__bench-meta">{row.meta}</span>
            ) : null}
          </button>
        </div>
        {/* 拖放目标：把 Agent 拖到小组行上加入。 */}
        {isGroup && group !== null && dropGroupId === group.id ? (
          <div className="side__drop">+ 加入「{group.name}」</div>
        ) : null}
        {isGroup && group !== null ? (
          <div
            className="side__bench-dropzone"
            aria-hidden="true"
            onDragOver={(event) => dragOverGroup(group.id, event)}
            onDragLeave={() =>
              setDropGroupId((current) => (current === group.id ? null : current))
            }
            onDrop={(event) => dropOnGroup(group.id, event)}
          />
        ) : null}
      </li>
    )
  }

  return (
    <aside className={`side${collapsed ? ' side--collapsed' : ''}`}>
      <div className="side__search">
        <Icon name="search" className="side__search-icon" />
        <input
          ref={inputRef}
          className="side__search-input"
          value={keyword}
          placeholder="搜索会话"
          aria-label="搜索会话"
          onChange={(event) => setKeyword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setKeyword('')
              event.currentTarget.blur()
            }
          }}
        />
        <span className="side__key">⌘F</span>
        <button
          className="side__search-add"
          type="button"
          onClick={() => {
            if (onCreateSession) {
              // 默认 Agent 跟随当前会话；没有则交给选框自己回退内置通用助手。
              setCreateDefaults({ assistantId: defaultAgentId })
            } else {
              onCreate()
            }
          }}
          title="新建会话（可选 Agent 与 Project）"
          aria-label="新建会话"
        >
          <Icon name="plus" />
        </button>
      </div>

      <section className="side__section">
        <ul className="side__plain">
          <li>
            <button
              className="side__feat"
              type="button"
              title="工作区（导入文件供检索）"
              onClick={onOpenWorkspace}
            >
              <Icon name="folder" className="side__feat-icon" size={13} />
              <span className="side__feat-label">工作区</span>
            </button>
          </li>
          <Slot name="sidebar.projects.header" props={{ count: 0 }} />
          {features.map((entry) => {
            const page = entry.def
            const isPinned = pinned[page.id] ?? page.defaultPinned ?? false
            return (
              <li className="side__feat-row" key={page.id}>
                <button
                  className={`side__feat${entry.def.id === activePage ? ' side__feat--active' : ''}`}
                  type="button"
                  title={page.title}
                  // toggle：已经在那一页，再点一次回聊天，否则用户会被功能页困住
                  onClick={() => onNavigate(nextActivePage(activePage, page.id))}
                >
                  <Icon name={(page.icon as 'compass' | 'pen-line') ?? 'compass'} className="side__feat-icon" />
                  <span className="side__feat-label">{page.title}</span>
                </button>
                <button
                  className="side__pin"
                  type="button"
                  aria-pressed={isPinned}
                  title={isPinned ? '取消固定' : '固定到侧栏'}
                  aria-label={isPinned ? '取消固定' : '固定到侧栏'}
                  onClick={() => setPinned((prev) => ({ ...prev, [page.id]: !isPinned }))}
                >
                  <Icon name="pin" size={13} />
                </button>
              </li>
            )
          })}
          <Slot name="sidebar.features" props={{ activePage, navigate: onNavigate }} />
          <li>
            <button
              className="side__more"
              type="button"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((value) => !value)}
            >
              <Icon name="arrow-down" className={`side__more-icon${moreOpen ? ' is-open' : ''}`} size={13} />
              <span>{moreOpen ? '收起更多' : '更多'}</span>
            </button>
          </li>
        </ul>
      </section>

      <section
        className="side__section side__section--grow"
        style={{ flex: `${splitRatio} 1 0%`, minHeight: 0 }}
      >
        {/* 头部只留一行：折叠 + 标题 + 总数 + 一个「＋」。
            搜索、筛选、分组三段胶囊都已删除——单层列表里它们只会制造层级。 */}
        <div className="side__head side__head--lg">
          <button
            className="side__head-btn"
            type="button"
            aria-expanded={agentsOpen}
            title={agentsOpen ? '收起全部 Agent' : '展开 Agent 列表'}
            onClick={() => setAgentsOpen((value) => !value)}
          >
            <Icon
              name="arrow-down"
              className={`side__head-caret${agentsOpen ? ' is-open' : ''}`}
              size={13}
            />
            <span className="side__head-title">Agent Bench</span>
            <span className="side__head-note">{benchRows.length}</span>
          </button>
          <Slot name="sidebar.agents.header" props={{ count: assistants.length }} />
          <div className="side__head-acts">
            <button
              className="side__head-act"
              type="button"
              title="新增智能体或小组"
              aria-label="新增智能体或小组"
              aria-haspopup="menu"
              onClick={(event) => {
                            setAddMenu({
                  x: Math.min(event.clientX, window.innerWidth - 208),
                  y: Math.min(event.clientY, window.innerHeight - 160)
                })
              }}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
        </div>

        {agentsOpen ? (
          <>
            {newGroupOpen ? (
              <div className="side__group-new">
                <input
                  autoFocus
                  value={newGroupName}
                  placeholder="小组名称，回车创建"
                  aria-label="小组名称"
                  onChange={(event) => setNewGroupName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitNewGroup()
                    }
                    if (event.key === 'Escape') {
                      setNewGroupOpen(false)
                      setNewGroupName('')
                    }
                  }}
                  onBlur={commitNewGroup}
                />
              </div>
            ) : null}

            {/* 单层扁平：小组与未入组 Agent 同层排列，点击直接切换到它的会话。
                组内成员不再单独成行（小组行代表它们），专题会话走行右键。 */}
            <ul className="side__plain side__bench">
              {benchRows.map((row) => renderBenchRow(row))}
              {benchRows.length === 0 ? (
                <li className="side__empty">
                  {assistants.length === 0 ? '还没有 Agent' : '没有匹配的 Agent'}
                </li>
              ) : null}
            </ul>

            {buckets.orphanConversations.length > 0 && keyword.trim() === '' ? (
              <div className="side__orphans">
                <div className="side__roster-head">
                  <span>未归属会话</span>
                  <span className="side__head-note">{buckets.orphanConversations.length}</span>
                </div>
                <ul className="side__list">
                  {buckets.orphanConversations.map((conversation) => (
                    <li key={conversation.id}>
                      <SessionItem
                        conversation={conversation}
                        active={conversation.id === activeId}
                        onSelect={() => onSelect(conversation.id)}
                        onRemove={() => onRemove(conversation.id)}
                        onRename={(title: string) => onRenameConversation(conversation.id, title)}
                      />
                    </li>
                  ))}
                </ul>
                <p className="side__group-hint">
                  这些会话的 Agent 已被删除：点开会话后可在顶栏指派一个新 Agent。
                </p>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      <div
        ref={splitRef}
        className="side__splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整 Agent Bench 与 Project 的高度"
        aria-valuenow={Math.round(splitRatio * 100)}
        title="拖动调整高度（双击复位）"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          draggingRef.current = true
        }}
        onPointerMove={(event) => {
          if (!draggingRef.current || splitRef.current === null) {
            return
          }
          const box = splitRef.current.parentElement?.getBoundingClientRect()
          if (box === undefined) {
            return
          }
          const next = clampSidebarRatio((event.clientY - box.top) / box.height)
          setSplitRatio(next)
        }}
        onPointerUp={(event) => {
          draggingRef.current = false
          event.currentTarget.releasePointerCapture(event.pointerId)
          saveSidebarRatio(splitRatio, window.localStorage)
        }}
        onDoubleClick={() => {
          setSplitRatio(DEFAULT_SIDEBAR_RATIO)
          saveSidebarRatio(DEFAULT_SIDEBAR_RATIO, window.localStorage)
        }}
      />

      <section
        className="side__section"
        style={{ flex: `${1 - splitRatio} 1 0%`, minHeight: 0 }}
      >
        <div className="side__head side__head--lg">
          <button
            className="side__head-btn"
            type="button"
            aria-expanded={projectsOpen}
            title={projectsOpen ? '收起 Project' : '展开 Project'}
            onClick={() => setProjectsOpen((value) => !value)}
          >
            <Icon
              name="arrow-down"
              className={`side__head-caret${projectsOpen ? ' is-open' : ''}`}
              size={13}
            />
            <span className="side__head-title">Project</span>
            <span className="side__head-note">{workspaceMounts.length}</span>
          </button>
          <div className="side__head-acts">
            <button
              className="side__head-act"
              type="button"
              aria-label="挂载本地文件夹"
              title="挂载本地文件夹作为工作区"
              onClick={() => void onAddProject?.()}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
        </div>
        {projectsOpen ? (
        <ul className="side__plain">
          {workspaceMounts.map((mount) => {
            const chats = buckets.projectConversationsById[mount.id] ?? []
            const closed = closedProjects[mount.id] === true
            const renaming = renamingProjectId === mount.id
            return (
              <li key={mount.id} className="side__project">
                <div className="side__project-head">
                  <button
                    className="side__project-toggle"
                    type="button"
                    aria-expanded={!closed}
                    title={mount.rootPath}
                    onClick={() =>
                      setClosedProjects((prev) => ({ ...prev, [mount.id]: !closed }))
                    }
                  >
                    <Icon
                      name="arrow-down"
                      className={`side__head-caret${closed ? '' : ' is-open'}`}
                      size={12}
                    />
                    <span className="side__project-name">{mount.name}</span>
                  </button>
                  <span className="side__head-note">{chats.length}</span>
                  <button
                    className="side__pin"
                    type="button"
                    title="在该项目下新建会话"
                    aria-label={`在 ${mount.name} 下新建会话`}
                    onClick={() =>
                      setCreateDefaults({
                        assistantId: defaultAgentId,
                        workspaceId: mount.id
                      })
                    }
                  >
                    ＋
                  </button>
                  <button
                    className="side__pin"
                    type="button"
                    title="在右侧查看目录树"
                    aria-label="查看目录树"
                    onClick={() => onInspectProject?.(mount.id)}
                  >
                    <Icon name="folder" size={12} />
                  </button>
                  <button
                    className="side__pin"
                    type="button"
                    title="重命名项目"
                    aria-label="重命名项目"
                    onClick={() => {
                      setRenamingProjectId(mount.id)
                      setProjectNameDraft(mount.name)
                    }}
                  >
                    改名
                  </button>
                  <ConfirmButton
                    className="workspace__remove"
                    label="卸载"
                    ariaLabel="取消挂载"
                    title="仅取消挂载，不会删除本地原文件夹"
                    confirmLabel="只取消挂载?"
                    onConfirm={() => onUnmountProject?.(mount.id)}
                  />
                </div>
                {renaming ? (
                  <input
                    className="side__rename-input"
                    autoFocus
                    value={projectNameDraft}
                    onChange={(event) => setProjectNameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        const name = projectNameDraft.trim()
                        if (name !== '') {
                          onRenameProject?.(mount.id, name)
                        }
                        setRenamingProjectId(null)
                      }
                      if (event.key === 'Escape') {
                        setRenamingProjectId(null)
                      }
                    }}
                    onBlur={() => setRenamingProjectId(null)}
                  />
                ) : null}
                {closed ? null : (
                  <ul className="side__list side__group-chats">
                    {chats.map((conversation) => {
                      const owner = assistants.find(
                        (assistant) => assistant.id === conversation.assistantId
                      )
                      return (
                        <li key={conversation.id} className="side__project-chat">
                          {owner ? (
                            <AgentAvatar
                              agentId={owner.id}
                              name={owner.name}
                              avatar={owner.avatar ?? null}
                              size={13}
                            />
                          ) : null}
                          <SessionItem
                            conversation={conversation}
                            active={conversation.id === activeId}
                            onSelect={() => onSelect(conversation.id)}
                            onRemove={() => onRemove(conversation.id)}
                            onRename={(title: string) =>
                              onRenameConversation(conversation.id, title)
                            }
                          />
                        </li>
                      )
                    })}
                    {chats.length === 0 ? (
                      <li className="side__empty">这个项目下还没有会话</li>
                    ) : null}
                  </ul>
                )}
              </li>
            )
          })}
          {workspaceMounts.length === 0 ? (
            <li className="side__empty">
              还没有项目。点 ＋ 挂载一个本地文件夹（不复制、不删除原文件）。
            </li>
          ) : null}
        </ul>
        ) : null}
      </section>


      {addMenu ? (
        <>
          <span
            className="ctx-mask"
            role="presentation"
            onClick={() => setAddMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setAddMenu(null)
            }}
          />
          <FloatingMenu
            anchor={{ x: addMenu.x, y: addMenu.y }}
            className="side__filter"
            ariaLabel="新增"
          >
            <button
              className="side__filter-item"
              type="button"
              onClick={() => {
                setAddMenu(null)
                onCreateAgent()
              }}
            >
              新建智能体
            </button>
            <button
              className="side__filter-item"
              type="button"
              onClick={() => {
                setAddMenu(null)
                setNewGroupOpen(true)
              }}
            >
              新建小组
            </button>
          </FloatingMenu>
        </>
      ) : null}

      {menu && menuAgent ? (
        <>
          <span
            className="ctx-mask"
            role="presentation"
            onClick={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu(null)
            }}
          />
          <FloatingMenu anchor={{ x: menu.x, y: menu.y }} className="ctx-menu">
            <span className="ctx-menu__head">{menuAgent.name}</span>
            <button
              className="ctx-menu__item"
              type="button"
              role="menuitem"
              onClick={() => {
                onNewAgentHome(menuAgent.id)
                setMenu(null)
              }}
            >
              开启新主聊天
            </button>
            {buildAgentMenuItems({
              enabled: menuAgent.enabled !== false,
              canPaste: clipboard !== null,
              builtin: menuAgent.builtin === true
            }).map((item) => (
              <button
                key={item.action}
                className={`ctx-menu__item${
                  item.action === 'remove' ? ' ctx-menu__item--danger' : ''
                }`}
                type="button"
                role="menuitem"
                disabled={item.disabled === true}
                onClick={() => void runMenuAction(item.action)}
              >
                {item.action === 'remove' && confirmRemoveId === menuAgent.id
                  ? '再点一次确认删除'
                  : item.label}
              </button>
            ))}
          </FloatingMenu>
        </>
      ) : null}

      {groupMenu
        ? (() => {
            const target = groups.find((group) => group.id === groupMenu.groupId)
            if (!target) {
              return null
            }
            const nowIso = (): string => new Date().toISOString()
            return (
              <FloatingMenu
                anchor={{ x: groupMenu.x, y: groupMenu.y }}
                className="side__group-menu"
                ariaLabel={`小组 ${target.name} 菜单`}
              >
                <button
                  className="side__group-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const next = window.prompt('重命名小组', target.name)
                    setGroupMenu(null)
                    if (next !== null && next.trim() !== '') {
                      setGroups((current) =>
                        renameGroup(current, target.id, next.trim(), new Date().toISOString())
                      )
                    }
                  }}
                >
                  重命名
                </button>
                <button
                  className={`side__group-menu-item${
                    groupMenu.submenu === 'members' ? ' is-open' : ''
                  }`}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={groupMenu.submenu === 'members'}
                  onMouseEnter={() =>
                    setGroupMenu((current) =>
                      current ? { ...current, submenu: 'members' } : current
                    )
                  }
                  onClick={() =>
                    setGroupMenu((current) =>
                      current
                        ? { ...current, submenu: current.submenu === 'members' ? null : 'members' }
                        : current
                    )
                  }
                >
                  成员管理
                  <span className="side__group-menu-arrow">›</span>
                </button>
                <button
                  className={`side__group-menu-item${
                    groupMenu.submenu === 'more' ? ' is-open' : ''
                  }`}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={groupMenu.submenu === 'more'}
                  onMouseEnter={() =>
                    setGroupMenu((current) =>
                      current ? { ...current, submenu: 'more' } : current
                    )
                  }
                  onClick={() =>
                    setGroupMenu((current) =>
                      current
                        ? { ...current, submenu: current.submenu === 'more' ? null : 'more' }
                        : current
                    )
                  }
                >
                  更多
                  <span className="side__group-menu-arrow">›</span>
                </button>

                {groupMenu.submenu === 'members' ? (
                  <div className="side__group-submenu" role="menu" aria-label="成员管理">
                    <span className="side__group-submenu-title">成员（点击切换）</span>
                    {assistants.length === 0 ? (
                      <span className="side__group-submenu-empty">还没有 Agent</span>
                    ) : (
                      assistants.map((agent) => {
                        const member = target.memberIds.includes(agent.id)
                        return (
                          <button
                            key={agent.id}
                            className={`side__group-menu-item${
                              member ? ' side__group-menu-item--checked' : ''
                            }`}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={member}
                            onClick={() =>
                              setGroups((current) =>
                                member
                                  ? removeAgentFromGroup(current, agent.id, target.id, nowIso())
                                  : addAgentToGroup(current, agent.id, target.id, 'multi', nowIso())
                              )
                            }
                          >
                            <span className="side__group-menu-check">{member ? '✓' : ''}</span>
                            {agent.name}
                          </button>
                        )
                      })
                    )}
                  </div>
                ) : null}

                {groupMenu.submenu === 'more' ? (
                  <div className="side__group-submenu" role="menu" aria-label="更多操作">
                    <button
                      className="side__group-menu-item side__group-menu-item--danger"
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setGroups((current) => removeGroup(current, target.id))
                        setGroupMenu(null)
                      }}
                    >
                      删除小组
                    </button>
                  </div>
                ) : null}
              </FloatingMenu>
            )
          })()
        : null}

      <Slot name="sidebar.bottom" props={{}} />

      {createDefaults !== null ? (
        <SessionCreatePopover
          assistants={assistants}
          mounts={workspaceMounts}
          defaults={createDefaults}
          onClose={() => setCreateDefaults(null)}
          onConfirm={(choice) => {
            setCreateDefaults(null)
            onCreateSession?.(choice)
          }}
          onAddProject={async () => (await onAddProject?.()) ?? null}
        />
      ) : null}
    </aside>
  )
}
