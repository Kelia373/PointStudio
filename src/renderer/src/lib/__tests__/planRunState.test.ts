// 契约测试：Agent 事件 → 计划面板状态的归约。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { reduceAgentEvent, type PlanRunState } from '../planRunState.ts'
import type { AgentEventDto, PlanViewDto, ToolCallTraceDto } from '../../../../shared/types/ipc.ts'

function plan(goal: string): PlanViewDto {
  return {
    goal,
    assumptions: [],
    stopConditions: [],
    steps: [],
    progress: { total: 0, pending: 0, running: 0, success: 0, failed: 0, skipped: 0 }
  }
}

const idle: PlanRunState = { id: 'r1', plan: null, status: 'running' }

test('plan 事件：填充计划并进入运行中', () => {
  const next = reduceAgentEvent(idle, { type: 'plan', plan: plan('目标') })
  assert.equal(next?.status, 'running')
  assert.equal(next?.plan?.goal, '目标')
})

test('done 事件：带上最终状态与步骤详情', () => {
  const event: AgentEventDto = {
    type: 'done',
    status: 'completed',
    plan: plan('完成的目标'),
    details: [{ id: '1', status: 'success', tool: 'now', durationMs: 12 }]
  }
  const next = reduceAgentEvent(idle, event)

  assert.equal(next?.status, 'completed')
  assert.equal(next?.plan?.goal, '完成的目标')
  assert.equal(next?.details?.[0].tool, 'now')
})

test('error 事件：标记失败但保留已有计划', () => {
  const withPlan = reduceAgentEvent(idle, { type: 'plan', plan: plan('中途失败') })
  const next = reduceAgentEvent(withPlan, { type: 'error', code: 'E_INTERNAL' })

  assert.equal(next?.status, 'failed')
  assert.equal(next?.plan?.goal, '中途失败', '已经显示的计划不该被清空')
})

test('replan 事件不改变面板状态（仍在跑）', () => {
  const withPlan = reduceAgentEvent(idle, { type: 'plan', plan: plan('重规划中') })
  const next = reduceAgentEvent(withPlan, {
    type: 'replan',
    failedStepId: '1',
    errorCode: 'E_TOOL_FAILED'
  })

  assert.equal(next?.status, 'running')
  assert.equal(next?.plan?.goal, '重规划中')
})

test('没有在跑的任务时，事件被忽略（返回原值）', () => {
  const next = reduceAgentEvent(null, { type: 'plan', plan: plan('不该出现') })
  assert.equal(next, null)
})

test('不修改入参（React 依赖引用变化）', () => {
  const original: PlanRunState = { ...idle }
  const next = reduceAgentEvent(original, { type: 'plan', plan: plan('新的') })

  assert.equal(original.plan, null)
  assert.notEqual(next, original)
})

test('sessionId 跟着计划走：归约任何事件都不丢发起会话', () => {
  const withSession: PlanRunState = { ...idle, sessionId: 'session-a' }
  const next = reduceAgentEvent(withSession, { type: 'plan', plan: plan('目标') })
  assert.equal(next?.sessionId, 'session-a')
  const done = reduceAgentEvent(next, {
    type: 'done',
    status: 'completed',
    plan: plan('目标'),
    details: []
  })
  assert.equal(done?.sessionId, 'session-a')
})

test('done 的 reason 会被保留：E_WORKSPACE_REQUIRED 供界面渲染引导卡', () => {
  const running = {
    id: 'r1',
    plan: null,
    status: 'running' as const,
    sessionId: 'c1'
  }
  const next = reduceAgentEvent(running, {
    type: 'done',
    status: 'stopped',
    reason: 'E_WORKSPACE_REQUIRED',
    plan: {
      goal: '读项目',
      assumptions: [],
      steps: [],
      stopConditions: [],
      rollback: '',
      costEstimate: { tokens: 0, wallClockSec: 0 },
      createdAt: '2026-01-01T00:00:00.000Z'
    } as never
  })
  assert.equal(next?.status, 'stopped')
  assert.equal(next?.reason, 'E_WORKSPACE_REQUIRED')
})

// ---------------------------------------------------------------- 工具调用轨迹

function trace(id: string, overrides: Partial<ToolCallTraceDto> = {}): ToolCallTraceDto {
  return { id, name: 'read_text_file', status: 'running', ...overrides }
}

test('工具调用：start 新增一行，done 按同一 id 原地更新（不追加第二行）', () => {
  const started = reduceAgentEvent(idle, {
    type: 'tool-start',
    toolCall: trace('1:0', { target: 'a.ts' })
  })
  assert.equal(started?.toolCalls?.length, 1)
  assert.equal(started?.toolCalls?.[0].status, 'running')

  const done = reduceAgentEvent(started, {
    type: 'tool-done',
    toolCall: trace('1:0', { target: 'a.ts', status: 'success', durationMs: 12 })
  })
  assert.equal(done?.toolCalls?.length, 1, '同一次调用不该出现两行')
  assert.equal(done?.toolCalls?.[0].status, 'success')
  assert.equal(done?.toolCalls?.[0].durationMs, 12)
})

test('工具调用：失败收尾写 failed，并带上错误码', () => {
  const started = reduceAgentEvent(idle, { type: 'tool-start', toolCall: trace('1:0') })
  const failed = reduceAgentEvent(started, {
    type: 'tool-done',
    toolCall: trace('1:0', { status: 'failed', error: 'E_TOOL_FAILED', durationMs: 5 })
  })
  assert.equal(failed?.toolCalls?.[0].status, 'failed')
  assert.equal(failed?.toolCalls?.[0].error, 'E_TOOL_FAILED')
})

test('工具调用：多次调用按发生顺序排列', () => {
  let state: PlanRunState | null = reduceAgentEvent(idle, {
    type: 'tool-start',
    toolCall: trace('1:0')
  })
  state = reduceAgentEvent(state, { type: 'tool-start', toolCall: trace('2:1') })
  state = reduceAgentEvent(state, { type: 'tool-start', toolCall: trace('3:2') })
  assert.deepEqual(
    state?.toolCalls?.map((item) => item.id),
    ['1:0', '2:1', '3:2']
  )
})

test('工具调用：done 事件带全量轨迹时以它为准（落盘回放口径）', () => {
  const started = reduceAgentEvent(idle, { type: 'tool-start', toolCall: trace('1:0') })
  const done = reduceAgentEvent(started, {
    type: 'done',
    status: 'completed',
    plan: plan('完了'),
    toolCalls: [trace('1:0', { status: 'success', durationMs: 8 })]
  })
  assert.equal(done?.toolCalls?.length, 1)
  assert.equal(done?.toolCalls?.[0].status, 'success')
})

test('工具调用：没有轨迹时保持 undefined，不伪造空数组假通过', () => {
  const next = reduceAgentEvent(idle, { type: 'plan', plan: plan('无工具') })
  assert.equal(next?.toolCalls, undefined)
})
