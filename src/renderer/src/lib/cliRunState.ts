// lib/cliRunState —— CLI 运行态的纯归约器（界面视角）。
//
// 主进程推三类事件：output（高频字节流）、hook（结构化工具事件）、exited（收尾）。
// 这个文件把它们收敛成一个**不可变的视图状态**，组件只渲染、不做判断。
//
// 四条边界，每条都对应一个真实的坑：
// 1. **输出剥 ANSI**：PTY 吐的是带转义序列的终端字节，不剥就满屏 `[32m`；
//    `\r`（覆盖写）只保留最后一次写，否则进度条会打印一百行。
// 2. **半行要留住**：一个 token 可能被切成两块到达，按块拆行会把词腰斩。
// 3. **上限裁剪**：CLI 可以连跑几小时，输出不封顶会吃穿内存。
// 4. **投递四态文案必须诚实**：写进 PTY 只证明交出去了，不证明被吃进去。

import type {
  CliPromptDisposalDto,
  CliRunEventDto
} from '../../../shared/types/ipc.ts'

/** 最多保留多少行终端输出（约几万字符，够回看、不爆内存）。 */
export const CLI_OUTPUT_MAX_LINES = 2000

/** 最多保留多少张 Hook 工具事件卡。 */
export const CLI_TOOL_EVENT_MAX = 200

export type CliPhase = 'idle' | 'starting' | 'running' | 'stopping' | 'exited'

export interface CliToolEventCard {
  id: string
  event: string
  toolName?: string
  sessionId?: string
  cwd?: string
  timestamp: number
}

export interface CliDisposalRecord {
  id: string
  text: string
  disposal: CliPromptDisposalDto
  timestamp: number
}

export interface CliExitView {
  code: number | null
  reason: string
  verified: boolean
}

export interface CliRunViewState {
  phase: CliPhase
  agentId: string
  cwd: string | null
  pid: number | null
  hooksConnected: boolean
  /** 已换行的完整行。 */
  outputLines: string[]
  /** 尚未换行的尾巴；渲染时接在最后一行后面。 */
  outputTail: string
  toolEvents: CliToolEventCard[]
  disposals: CliDisposalRecord[]
  lastExit: CliExitView | null
  errorCode: string | null
}

/** 只有 hook 事件能让这个状态变真：连接到 hook 服务 ≠ 真的收到事件。 */
export function createInitialCliState(agentId: string): CliRunViewState {
  return {
    phase: 'idle',
    agentId,
    cwd: null,
    pid: null,
    hooksConnected: false,
    outputLines: [],
    outputTail: '',
    toolEvents: [],
    disposals: [],
    lastExit: null,
    errorCode: null
  }
}

// 转义序列：CSI（颜色、清行、光标）、OSC（终端标题）、以及单字符 ESC 序列。
// PTY 里最常见的三类，覆盖 command-code 这类 TUI 的实际输出。
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g

/** 剥掉 ANSI 控制序列并归一换行。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '').replace(/\r\n/g, '\n')
}

/**
 * 处理 `\r` 覆盖写：同一行被重写多次时只保留最后一次。
 * `\r` 在终端里是「光标回行首」，之后的字节覆盖前面的内容。
 */
function collapseCarriageReturns(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) {
        return line
      }
      const segments = line.split('\r')
      // 只保留最后一段非空内容：中间那些已被覆盖掉。
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        if (segments[index] !== '') {
          return segments[index]
        }
      }
      return ''
    })
    .join('\n')
}

/** 追加一块输出，返回新的完整行与剩余尾巴。纯函数，不改入参。 */
export function appendCliOutputChunk(
  tail: string,
  chunk: string
): { lines: string[]; tail: string } {
  const text = collapseCarriageReturns(stripAnsi(`${tail}${chunk}`))
  const parts = text.split('\n')
  const nextTail = parts.pop() ?? ''
  return { lines: parts, tail: nextTail }
}

/** 渲染用：完整行 + 未完成的尾巴（进度输出常常永远不换行）。 */
export function visibleOutputLines(state: CliRunViewState): string[] {
  return state.outputTail === '' ? state.outputLines : [...state.outputLines, state.outputTail]
}

/**
 * 运行条该显示哪个目录。**运行中只信真实运行目录。**
 *
 * 为什么需要这个函数：主进程只允许一个 CLI 运行，而用户可以在运行中切会话。
 * 这时「当前会话的目录」和「进程实际在跑的目录」是两回事。若在运行态回退到
 * 会话目录，用户会看到 B 目录而进程正在改 A 的文件——这是最难察觉的说谎，
 * 因为界面看起来一切正常。
 *
 * 三条规则：
 * 1. 运行中：返回 state.cwd；为 null 就返回 null（界面显示「目录未知」），不兜底。
 * 2. 非运行中：返回 state.cwd ?? sessionCwd——没启动时要让用户知道会在哪跑，
 *    上一轮跑过的目录也留着（用户需要知道上次在哪）。
 * 3. sessionCwd 缺失时统一成 null，不传空串（空串会渲染成一条空路径）。
 */
export function resolveDisplayedCwd(
  runCwd: string | null,
  running: boolean,
  sessionCwd: string | null
): string | null {
  if (running) {
    return runCwd === '' ? null : runCwd
  }
  const fallback = runCwd ?? sessionCwd
  return fallback === '' ? null : fallback
}

function capLines(lines: string[]): string[] {
  return lines.length <= CLI_OUTPUT_MAX_LINES
    ? lines
    : lines.slice(lines.length - CLI_OUTPUT_MAX_LINES)
}

function capEvents(cards: CliToolEventCard[]): CliToolEventCard[] {
  return cards.length <= CLI_TOOL_EVENT_MAX
    ? cards
    : cards.slice(cards.length - CLI_TOOL_EVENT_MAX)
}

/** 带标签的补充事件：启动 / 停止 / 错误不是主进程推的，由界面自己记。 */
export type CliViewEvent =
  | CliRunEventDto
  | { type: 'error'; code: string }
  | { type: 'stop-failed'; code: string }
  /** cwd 为 null 表示「不知道在哪个目录」——不要用空串冒充，那会渲染成一条空路径。 */
  | { type: 'started'; pid: number; cwd: string | null; hooksConnected: boolean }
  | { type: 'stopping' }
  | { type: 'disposed'; text: string; disposal: CliPromptDisposalDto }

/** 归一化目录：空串与纯空白都算「不知道」，统一成 null。 */
function normalizeCwd(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

let eventSeq = 0

/** 事件卡 id：同一毫秒内可能连推多条，必须靠自增序号避免重复 key。 */
function nextId(prefix: string): string {
  eventSeq += 1
  return `${prefix}-${eventSeq}`
}

export function reduceCliEvent(
  state: CliRunViewState,
  event: CliViewEvent,
  now: number
): CliRunViewState {
  switch (event.type) {
    case 'started': {
      // 重新启动要丢掉上一轮的输出与事件，只保留投递历史（那是跨轮的证据）。
      return {
        ...state,
        phase: 'running',
        cwd: normalizeCwd(event.cwd),
        pid: event.pid,
        hooksConnected: event.hooksConnected,
        outputLines: [],
        outputTail: '',
        toolEvents: [],
        lastExit: null,
        errorCode: null
      }
    }
    case 'stopping':
      return { ...state, phase: 'stopping' }
    case 'output': {
      const appended = appendCliOutputChunk(state.outputTail, event.data)
      if (appended.lines.length === 0) {
        return state.outputTail === appended.tail
          ? state
          : { ...state, outputTail: appended.tail }
      }
      return {
        ...state,
        // 第一条输出就是「真的跑起来了」的最强证据，比 pid 更可信。
        phase: state.phase === 'starting' || state.phase === 'idle' ? 'running' : state.phase,
        outputLines: capLines([...state.outputLines, ...appended.lines]),
        outputTail: appended.tail
      }
    }
    case 'hook': {
      // hook 的 cwd 是唯一可信的运行目录来源：主进程 status 不返回它，
      // 挂载时同步来的 started 只能用当前会话路径占位。空串 / 空白不算数，
      // 覆盖过去会让运行条变成一片空白。
      const hookCwd = event.event.cwd
      const realCwd = normalizeCwd(hookCwd) ?? state.cwd
      return {
        ...state,
        // 收到 hook 事件才算接通：服务起来但从没收到事件，界面不该显示绿色。
        hooksConnected: true,
        cwd: realCwd,
        toolEvents: capEvents([
          ...state.toolEvents,
          {
            id: nextId('tool'),
            event: event.event.event,
            ...(event.event.toolName === undefined ? {} : { toolName: event.event.toolName }),
            ...(event.event.sessionId === undefined ? {} : { sessionId: event.event.sessionId }),
            ...(event.event.cwd === undefined ? {} : { cwd: event.event.cwd }),
            timestamp: now
          }
        ])
      }
    }
    case 'exited': {
      // 退出后 pid 必须清掉：留着它运行条会一直显示「在跑」，用户以为还能发消息。
      // hooksConnected 一并复位：进程没了，hook 服务也已关闭，再声称接通就是假的。
      return {
        ...state,
        phase: 'exited',
        pid: null,
        hooksConnected: false,
        lastExit: { code: event.code, reason: event.reason, verified: event.verified }
      }
    }
    case 'error':
      // 不清空输出：排错时最需要看的正是失败前那几行。
      return { ...state, errorCode: event.code }
    case 'stop-failed':
      // 停止没送到：必须退回 running。留在 stopping 的话，停止按钮会消失
      // （running 为 false）、启动按钮又被 canStart 挡住——两头都不通。
      return {
        ...state,
        phase: state.pid === null ? 'exited' : 'running',
        errorCode: event.code
      }
    case 'disposed':
      return {
        ...state,
        disposals: [
          ...state.disposals.slice(-19),
          {
            id: nextId('disposal'),
            text: event.text,
            disposal: event.disposal,
            timestamp: now
          }
        ]
      }
    default:
      return state
  }
}

const PHASE_LABELS: Record<CliPhase, string> = {
  idle: '未启动',
  starting: '正在启动',
  running: '运行中',
  stopping: '正在停止',
  exited: '已退出'
}

export function phaseLabel(phase: CliPhase): string {
  return PHASE_LABELS[phase] ?? PHASE_LABELS.idle
}

/**
 * 投递四态的人话。
 *
 * 关键差别：只有 journaled 是「确认收到」，handed-to-terminal 只是「写进了终端」。
 * 把后者写成「已执行」，用户就会在 Agent 实际没动的时候以为它动了。
 */
const DISPOSAL_LABELS: Record<CliPromptDisposalDto, string> = {
  journaled: '已记录（CLI 侧确认收到）',
  'handed-to-terminal': '已送入终端（无法确认被接收）',
  unconfirmed: '投递结果未确认',
  'not-delivered': '未送达（CLI 未在运行或拒绝接收）'
}

export function formatDisposalLabel(disposal: CliPromptDisposalDto): string {
  return DISPOSAL_LABELS[disposal] ?? DISPOSAL_LABELS['unconfirmed']
}

/** 退出摘要：verified:false 必须显式提示「可能仍在运行」。 */
export function formatExitSummary(exit: CliExitView): string {
  const code = exit.code === null ? '无退出码' : `退出码 ${exit.code}`
  const reason =
    exit.reason === 'stopped' ? '我们主动停止' : exit.reason === 'spawn-failed' ? '启动失败' : '进程自行退出'
  const verified = exit.verified ? '' : ' · 未确认进程已结束，它可能仍在运行'
  return `${code} · ${reason}${verified}`
}
