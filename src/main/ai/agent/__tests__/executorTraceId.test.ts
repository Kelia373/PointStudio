// 契约测试：工具轨迹 id 的唯一性（P2-1）。
//
// 复现条件：同一轮 runGoal 里发生重规划，新计划复用了与上一轮相同的步骤 id
// （createPlan 的 step id 是从 1 递增的，所以这是**常态**而不是极端情况）。
// 旧实现用 `${planned.id}:${stepResults.length}` 作轨迹 id，replan 后
// stepResults 是新一轮的数组长度，于是第二轮又生成了 "1:0" ——
// 与第一轮撞车，ipc 层按 id 覆盖，用户看到的结果是「少了一次工具调用」。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executePlan } from '../executor.ts'
import { createPlan } from '../plan.ts'
import { runGoal } from '../../../services/agentLoop.ts'
import { ToolRegistry } from '../../tools/registry.ts'
import type { ToolDefinition } from '../../tools/types.ts'
import type { ToolCallTraceDto } from '../../../../shared/types/ipc.ts'

function planWithStep(action: string) {
  return createPlan(
    {
      goal: 'g',
      steps: [{ action, tool: 'work', expect: 'e', risk: 'low' }],
      stopConditions: ['s']
    },
    { now: '2026-12-04T00:00:00.000Z' }
  )
}

/** 总是先失败一次的探针工具：制造「失败 → 重规划 → 重试」。 */
function flakyRegistry(): { registry: ToolRegistry; callCount: () => number } {
  let calls = 0
  const registry = new ToolRegistry()
  registry.register({
    name: 'work',
    description: '第一次失败，之后成功',
    sideEffect: 'read-only',
    params: {},
    async handler() {
      calls += 1
      if (calls === 1) {
        throw new Error('first attempt fails')
      }
      return { ok: true, value: 'ok' }
    }
  } as ToolDefinition)
  return { registry, callCount: () => calls }
}

test('轨迹 id 跨重规划唯一：两次真实调用必须留下两条记录', async () => {
  const { registry, callCount } = flakyRegistry()
  const traces: ToolCallTraceDto[] = []
  const emit = (event: { phase: 'start' | 'done'; trace: ToolCallTraceDto }): void => {
    // 复刻 ipc/agent.ts 的累积口径：按 id 原地更新。
    const at = traces.findIndex((item) => item.id === event.trace.id)
    if (at === -1) {
      traces.push(event.trace)
    } else {
      traces[at] = event.trace
    }
  }

  await runGoal('g', {
    generate: async () => ({ ok: true, value: planWithStep('第一次') }),
    execute: async (plan, execOptions) =>
      executePlan(plan, {
        tools: registry,
        onToolCall: emit,
        // 与 ipc/agent.ts 同口径：把轮次转成轨迹 id 前缀。
        ...(execOptions.round === undefined ? {} : { traceIdPrefix: `r${execOptions.round}-` })
      }),
    replan: async () => ({ ok: true, value: planWithStep('重试') }),
    maxReplans: 1
  })

  assert.equal(callCount(), 2, '探针前提：工具确实被调用了两次')
  assert.equal(
    traces.length,
    2,
    `两次真实调用必须留下两条轨迹，实际只有 ${traces.length} 条（新计划复用了相同步骤 id，轨迹 id 撞车被覆盖）`
  )
  // 两条记录都该是终态，不能有一条停在 running。
  assert.deepEqual(
    traces.map((item) => item.status),
    ['failed', 'success']
  )
})

test('同一轮计划内的多次调用仍然各自成条（原有行为不变）', async () => {
  const registry = new ToolRegistry()
  registry.register({
    name: 'work',
    description: 'ok',
    sideEffect: 'read-only',
    params: {},
    async handler() {
      return { ok: true, value: 'ok' }
    }
  } as ToolDefinition)

  const plan = createPlan(
    {
      goal: 'g',
      steps: [
        { action: 'a', tool: 'work', expect: 'e', risk: 'low' },
        { action: 'b', tool: 'work', expect: 'e', risk: 'low' }
      ],
      stopConditions: ['s']
    },
    { now: '2026-12-04T00:00:00.000Z' }
  )

  const traces: ToolCallTraceDto[] = []
  await executePlan(plan, {
    tools: registry,
    onToolCall: (event) => {
      const at = traces.findIndex((item) => item.id === event.trace.id)
      if (at === -1) {
        traces.push(event.trace)
      } else {
        traces[at] = event.trace
      }
    }
  })

  assert.equal(traces.length, 2)
  assert.notEqual(traces[0]!.id, traces[1]!.id, '同轮不同步骤的轨迹 id 必须不同')
})

test('轨迹 id 带轮次前缀：重规划后的 id 不与上一轮相同', async () => {
  const { registry } = flakyRegistry()
  const ids: string[] = []
  const emit = (event: { phase: 'start' | 'done'; trace: ToolCallTraceDto }): void => {
    if (!ids.includes(event.trace.id)) {
      ids.push(event.trace.id)
    }
  }

  await runGoal('g', {
    generate: async () => ({ ok: true, value: planWithStep('第一次') }),
    execute: async (plan, execOptions) =>
      executePlan(plan, {
        tools: registry,
        onToolCall: emit,
        ...(execOptions.round === undefined ? {} : { traceIdPrefix: `r${execOptions.round}-` })
      }),
    replan: async () => ({ ok: true, value: planWithStep('重试') }),
    maxReplans: 1
  })

  assert.equal(ids.length, 2, `应有两个不同 id，实际 ${JSON.stringify(ids)}`)
  assert.equal(new Set(ids).size, ids.length, 'id 必须全局唯一')
})
