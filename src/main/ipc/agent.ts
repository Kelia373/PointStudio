// ipc/agent —— 目标推进的跨进程边界。
//
// 一次「跑一个目标」会经历：生成计划 → 执行 → 失败重规划 → 再执行。
// 过程用事件推给界面（plan / step / replan / done），界面据此显示，
// 不需要轮询、也不需要猜当前在哪一步。
import { ipcMain } from 'electron'

import {
  AGENT_CHANNELS,
  type AgentEventDto,
  type AgentPermissionMode,
  type IpcResult,
  type PlanViewDto,
  type ToolCallTraceDto
} from '../../shared/types/ipc.ts'
import { executePlan } from '../ai/agent/executor.ts'
import type { Plan } from '../ai/agent/plan.ts'
import { ToolRegistry } from '../ai/tools/registry.ts'
import { createBuiltinTools } from '../ai/tools/builtin/index.ts'
import type { LocalFileReadService } from '../services/localFileReadService.ts'
import type { WorkspaceMountService } from '../services/workspaceMountService.ts'
import { runGoal } from '../services/agentLoop.ts'
import { toPlanView } from '../services/agentRunService.ts'
import type { ChatEngineDeps } from '../services/chatEngine.ts'
import { generatePlan, replanAfterFailure } from '../services/planService.ts'
import { isAgentRunRequest } from './validators.ts'

export interface AgentIpcOptions {
  engine: ChatEngineDeps
  tools: ToolRegistry
  /** 最多重规划几次。 */
  maxReplans?: number
  /** 目录挂载（可选）：会话绑定了工作区时，read_text_file 收在该目录内。 */
  mounts?: WorkspaceMountService
  files?: LocalFileReadService
}

/**
 * 给「绑定了本地目录」的一轮 Agent 造一份工具表：
 * 内置 read_text_file 换成受控版本（rootPath 内 + 敏感文件黑名单 + 截断），
 * 其它工具（MCP 等）原样带过去。
 */
function buildWorkspaceTools(
  rootPath: string,
  base: ToolRegistry,
  files: LocalFileReadService
): ToolRegistry {
  const registry = new ToolRegistry()
  for (const tool of createBuiltinTools({
    readTextFile: async (relativePath: string) => {
      // 走 root 内受控读法：软链真身跑到 root 外一律拒。
      const result = await files.readTextFileInRoot(rootPath, relativePath)
      if (!result.ok) {
        throw new Error(result.errors[0] ?? 'E_FILE_UNREADABLE')
      }
      return result.value.content
    }
  })) {
    registry.register(tool)
  }
  for (const tool of base.list()) {
    if (!['calc', 'now', 'read_text_file'].includes(tool.name)) {
      registry.register(tool)
    }
  }
  return registry
}

function toDto(plan: Plan, mode: AgentPermissionMode): PlanViewDto {
  return toPlanView(plan, mode)
}
export function registerAgentIpc(options: AgentIpcOptions): void {
  ipcMain.handle(
    AGENT_CHANNELS.run,
    async (event, request: unknown): Promise<IpcResult<true>> => {
      if (!isAgentRunRequest(request)) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      const { goal, confirmedStepIds, permissionMode } = request
      const mode: AgentPermissionMode = permissionMode ?? 'smart'

      const emit = (payload: AgentEventDto): void => {
        if (!event.sender.isDestroyed()) {
          event.sender.send(AGENT_CHANNELS.event, payload)
        }
      }

      // 会话绑定了本地目录时，read_text_file 收在该目录内；否则沿用旧的导入目录。
      const mount =
        request.workspaceId !== undefined &&
        request.workspaceId !== null &&
        options.mounts !== undefined &&
        options.files !== undefined
          ? await options.mounts.get(request.workspaceId)
          : null
      const runTools =
        mount !== null && options.files !== undefined
          ? buildWorkspaceTools(mount.rootPath, options.tools, options.files)
          : options.tools

      // 后台跑，立刻返回——过程靠事件推。
      void (async () => {
        // 本轮全部工具调用：runtime 累积、done 时一并交给渲染层落盘回放。
        const toolCalls: ToolCallTraceDto[] = []
        const recordToolCall = (event: {
          phase: 'start' | 'done'
          trace: ToolCallTraceDto
        }): void => {
          const existing = toolCalls.findIndex((item) => item.id === event.trace.id)
          if (existing === -1) {
            toolCalls.push(event.trace)
          } else {
            toolCalls[existing] = event.trace
          }
          emit(
            event.phase === 'start'
              ? { type: 'tool-start', toolCall: event.trace }
              : { type: 'tool-done', toolCall: event.trace }
          )
        }

        try {
          const result = await runGoal(goal, {
            generate: (target) =>
              generatePlan(target, { engine: options.engine, tools: runTools, now: () => new Date().toISOString() }),
            execute: (plan, execOptions) =>
              executePlan(plan, {
                tools: runTools,
                hasWorkspace: mount !== null,
                confirmedStepIds: execOptions.confirmedStepIds,
                permissionMode: mode,
                onToolCall: recordToolCall,
                // 重规划后新计划的步骤 id 会从 1 重新递增，加轮次前缀避免轨迹撞 id。
                ...(execOptions.round === undefined ? {} : { traceIdPrefix: `r${execOptions.round}-` }),
                onStepChange: (current) => emit({ type: 'step', plan: toDto(current, mode) })
              }),
            replan: (request_) =>
              replanAfterFailure(request_, {
                engine: options.engine,
                tools: runTools,
                now: () => new Date().toISOString()
              }),
            maxReplans: options.maxReplans ?? 1,
            confirmedStepIds,
            onPlan: (plan) => emit({ type: 'plan', plan: toDto(plan, mode) }),
            onReplan: (request_) =>
              emit({ type: 'replan', failedStepId: request_.failedStepId, errorCode: request_.errorCode })
          })

          emit({
            type: 'done',
            status: result.status,
            plan: toDto(result.plan, mode),
            ...(result.reason ? { reason: result.reason } : {}),
            details: result.history.at(-1)?.result.stepResults ?? [],
            ...(toolCalls.length > 0 ? { toolCalls: [...toolCalls] } : {})
          })
        } catch (error) {
          console.error('[agent] 目标推进失败', error)
          emit({ type: 'error', code: 'E_INTERNAL' })
        }
      })()

      return { ok: true, value: true }
    }
  )
}
