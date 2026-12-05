// renderer/lib/planRunState —— Agent 事件到计划面板状态的归约。
//
// 此前这段判断埋在组件的事件回调里（三层嵌套条件），没有 jsdom 就测不了。
// 抽成纯函数后：事件 → 新状态，组件只负责把结果交给 React。
import type {
  AgentEventDto,
  AgentStepDetailDto,
  PlanViewDto,
  ToolCallTraceDto
} from '../../../shared/types/ipc.ts'

export type PlanRunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'stopped'

export interface PlanRunState {
  id: string
  plan: PlanViewDto | null
  status: PlanRunStatus
  /** done 事件的原因码（如 E_WORKSPACE_REQUIRED / E_STEP_NEEDS_CONFIRMATION）。 */
  reason?: string
  details?: AgentStepDetailDto[]
  /** 本轮工具调用轨迹（按发生顺序）；没有工具的计划缺省。 */
  toolCalls?: ToolCallTraceDto[]
  /**
   * 发起这次计划的会话 id。
   * 计划是全局唯一的一条，但灯必须亮在「真正发起它」的 Agent 上，
   * 不能因为用户切到别的会话就把别人点亮。
   */
  sessionId?: string | null
}

/**
 * 归约一条 Agent 事件。
 *
 * - 没有在跑的任务时忽略事件（返回原值），避免迟到的推送污染界面；
 * - `error` 只把状态改成 failed，**不清空已显示的计划**——用户需要看到它卡在哪；
 * - 一律返回新对象，不修改入参（React 靠引用变化重渲染）。
 */
export function reduceAgentEvent(
  current: PlanRunState | null,
  event: AgentEventDto
): PlanRunState | null {
  if (!current) {
    return current
  }

  switch (event.type) {
    case 'plan':
    case 'step':
      return { ...current, plan: event.plan, status: 'running' }
    case 'tool-start':
    case 'tool-done':
      return { ...current, toolCalls: upsertToolCall(current.toolCalls, event.toolCall) }
    case 'done':
      return {
        ...current,
        plan: event.plan,
        status: event.status,
        ...(event.reason ? { reason: event.reason } : {}),
        details: event.details,
        // done 带的是全量（权威）；已经有增量时不覆盖，避免迟到的增量被旧快照盖掉。
        toolCalls: event.toolCalls ?? current.toolCalls
      }
    case 'error':
      return { ...current, status: 'failed' }
    case 'replan':
      return { ...current, status: 'running' }
    default:
      return current
  }
}

/**
 * 按 id 原地更新轨迹。
 *
 * 为什么不是 append：一次调用会先后发 start / done 两条事件，追加会让界面上
 * 出现「运行中」和「成功」两行同一件事。找不到就新增（start 是第一次见）。
 */
export function upsertToolCall(
  list: ToolCallTraceDto[] | undefined,
  trace: ToolCallTraceDto
): ToolCallTraceDto[] {
  const current = list ?? []
  const index = current.findIndex((item) => item.id === trace.id)
  if (index === -1) {
    return [...current, trace]
  }
  const next = [...current]
  next[index] = trace
  return next
}
