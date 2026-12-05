// ai/agent/executor —— 计划的执行循环。
//
// 只做编排，不实现具体能力：每一步要么委托给工具注册表，要么标记为
// 「这步得人或模型自己来」（无 tool 的步骤 → skipped）。
//
// 两道闸门写在这里，因为它们比"跑得快"更重要：
// 1. **确认门**：含高风险步骤且未被确认时，整份计划一步都不执行——
//    检查必须在任何副作用发生之前，不能边跑边问。
// 2. **失败即停**（默认）：一步失败就停下来，后续步骤保持 pending。
//    让用户看到"卡在哪，而不是继续制造半成品"。
import type { ToolRegistry } from '../tools/registry.ts'
import { deriveToolTarget, previewToolInput, sanitizeTrace } from '../tools/trace.ts'
import { markStep, needsConfirmation, type Plan, type PlanStep } from './plan.ts'
import type { AgentPermissionMode, ToolCallTraceDto } from '../../../shared/types/ipc.ts'

export type ExecuteStatus = 'completed' | 'failed' | 'stopped'

export interface StepOutcome {
  id: string
  status: PlanStep['status']
  /** 失败时的错误码。 */
  code?: string
  /** 这一步实际调用的工具（无工具步骤不填）。 */
  tool?: string
  /** 这一步花了多久（无工具步骤不填）。 */
  durationMs?: number
}

export interface ExecuteResult {
  /** 执行后的计划（原计划不被修改）。 */
  plan: Plan
  status: ExecuteStatus
  /** 非 completed 时的原因码。 */
  reason?: string
  stepResults: StepOutcome[]
}

export interface ExecuteOptions {
  tools: ToolRegistry
  /** 已被用户确认的高风险步骤 id。 */
  confirmedStepIds?: string[]
  /** 权限模式：决定哪些步骤需要确认；缺省 smart。 */
  permissionMode?: AgentPermissionMode
  /** 失败后是否继续，默认 stop。 */
  onFailure?: 'stop' | 'continue'
  /** 每次状态推进后回调，供界面显示「走到哪一步」。 */
  onStepChange?: (plan: Plan) => void
  /**
   * 一次工具调用开始 / 结束时回调（纯 JSON 轨迹）。
   *
   * 两次回调共用同一个 `id`：渲染层据此原地更新那一行，而不是追加第二行。
   * 由这里发出而不是在 ToolRegistry 里发——注册表是被到处复用的底层，
   * 不该知道「界面上怎么展示」。
   */
  onToolCall?: (event: { phase: 'start' | 'done'; trace: ToolCallTraceDto }) => void
  /**
   * 当前会话是否绑定了有效工作区。
   * 缺省 `true`：兼容既有调用方与单测，不引入行为变化。
   */
  hasWorkspace?: boolean
}

export async function executePlan(plan: Plan, options: ExecuteOptions): Promise<ExecuteResult> {
  // 工作区门禁：需要读项目文件的步骤，在没绑定工作区时一次都不执行。
  // 放在确认门禁之前：不能先让人确认一堆根本跑不了的步骤。
  if (options.hasWorkspace === false) {
    const blocked = plan.steps.some((step) => {
      if (step.tool === null) {
        return false
      }
      return options.tools.get(step.tool)?.requiresWorkspace === true
    })
    if (blocked) {
      return {
        plan,
        status: 'stopped',
        reason: 'E_WORKSPACE_REQUIRED',
        stepResults: plan.steps.map((step) => ({ id: step.id, status: step.status }))
      }
    }
  }

  const confirmed = new Set(options.confirmedStepIds ?? [])
  const unconfirmed = needsConfirmation(plan, options.permissionMode ?? 'smart').filter(
    (step) => !confirmed.has(step.id)
  )
  if (unconfirmed.length > 0) {
    return {
      plan,
      status: 'stopped',
      reason: 'E_STEP_NEEDS_CONFIRMATION',
      stepResults: plan.steps.map((step) => ({ id: step.id, status: step.status }))
    }
  }

  let current = plan
  const stepResults: StepOutcome[] = []
  const failureMode = options.onFailure ?? 'stop'

  for (const planned of plan.steps) {
    if (planned.tool === null) {
      current = markStep(current, planned.id, 'skipped')
      options.onStepChange?.(current)
      stepResults.push({ id: planned.id, status: 'skipped' })
      continue
    }

    current = markStep(current, planned.id, 'running')
    options.onStepChange?.(current)

    // 轨迹 id 用「步骤 id + 第几次尝试」，重跑同一计划时不会串上上一次的记录。
    const traceId = `${planned.id}:${stepResults.length}`
    const startTrace: ToolCallTraceDto = sanitizeTrace({
      id: traceId,
      name: planned.tool,
      status: 'running',
      ...(deriveToolTarget(planned.input) ? { target: deriveToolTarget(planned.input)! } : {}),
      ...(previewToolInput(planned.input) ? { input: previewToolInput(planned.input)! } : {})
    })
    options.onToolCall?.({ phase: 'start', trace: startTrace })

    const startedAt = Date.now()
    const result = await options.tools.run(planned.tool, planned.input)
    const durationMs = Date.now() - startedAt

    if (result.ok) {
      current = markStep(current, planned.id, 'success')
      options.onStepChange?.(current)
      options.onToolCall?.({
        phase: 'done',
        trace: sanitizeTrace({
          ...startTrace,
          status: 'success',
          durationMs,
          ...(result.value === undefined ? {} : { output: previewToolInput(result.value) ?? undefined })
        })
      })
      stepResults.push({
        id: planned.id,
        status: 'success',
        tool: planned.tool,
        durationMs
      })
      continue
    }

    current = markStep(current, planned.id, 'failed')
    options.onStepChange?.(current)
    options.onToolCall?.({
      phase: 'done',
      trace: sanitizeTrace({
        ...startTrace,
        status: 'failed',
        durationMs,
        error: result.code
      })
    })
    stepResults.push({
      id: planned.id,
      status: 'failed',
      code: result.code,
      tool: planned.tool,
      durationMs
    })

    if (failureMode === 'stop') {
      return { plan: current, status: 'failed', reason: result.code, stepResults }
    }
  }

  const anyFailed = stepResults.some((outcome) => outcome.status === 'failed')
  return {
    plan: current,
    status: anyFailed ? 'failed' : 'completed',
    reason: anyFailed ? stepResults.find((o) => o.code)?.code : undefined,
    stepResults
  }
}
