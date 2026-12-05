// 契约测试：计划执行循环（逐步执行、失败策略、确认门、状态推进）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executePlan } from '../executor.ts'
import { createPlan, type Plan, type PlanDraft } from '../plan.ts'
import { ToolRegistry } from '../../tools/registry.ts'
import type { ToolDefinition } from '../../tools/types.ts'
import type { ToolCallTraceDto } from '../../../../shared/types/ipc.ts'

const NOW = '2026-01-01T00:00:00.000Z'

function plan(overrides: Partial<PlanDraft> = {}): Plan {
  return createPlan(
    {
      goal: '做一件事',
      steps: [
        { action: '第一步', tool: 'echo', expect: '有输出', risk: 'low' },
        { action: '第二步', tool: 'echo', expect: '有输出', risk: 'low' }
      ],
      stopConditions: ['出任何错就停'],
      ...overrides
    },
    { now: NOW }
  )
}

function registry(tools: Array<Partial<ToolDefinition> & { name: string }>): ToolRegistry {
  const r = new ToolRegistry()
  for (const tool of tools) {
    r.register({
      description: 'test tool',
      sideEffect: 'read-only',
      params: {},
      async handler() {
        return { ok: true, value: 'done' }
      },
      ...tool
    } as ToolDefinition)
  }
  return r
}

test('全部步骤成功：状态全为 success，按顺序调用工具', async () => {
  const calls: unknown[] = []
  const tools = registry([
    {
      name: 'echo',
      async handler(input) {
        calls.push(input)
        return { ok: true, value: 'ok' }
      }
    }
  ])

  const result = await executePlan(plan(), { tools })

  assert.equal(result.status, 'completed')
  assert.deepEqual(
    result.plan.steps.map((step) => step.status),
    ['success', 'success']
  )
  assert.equal(calls.length, 2)
})

test('步骤的 input 会透传给工具', async () => {
  const received: unknown[] = []
  const tools = registry([
    {
      name: 'echo',
      async handler(input) {
        received.push(input)
        return { ok: true, value: null }
      }
    }
  ])

  await executePlan(
    plan({
      steps: [{ action: '带参数', tool: 'echo', input: { text: '喂进去' }, expect: '收到', risk: 'low' }]
    }),
    { tools }
  )

  assert.deepEqual(received, [{ text: '喂进去' }])
})

test('某步失败时默认停止，后续步骤保持 pending', async () => {
  const tools = registry([
    {
      name: 'echo',
      async handler() {
        return { ok: false, code: 'E_TOOL_FAILED' }
      }
    }
  ])

  const result = await executePlan(plan(), { tools })

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'E_TOOL_FAILED')
  assert.deepEqual(
    result.plan.steps.map((step) => step.status),
    ['failed', 'pending'],
    '第一步失败，第二步不该被执行'
  )
})

test('失败策略为 continue 时继续执行后续步骤', async () => {
  let calls = 0
  const tools = registry([
    {
      name: 'echo',
      async handler() {
        calls += 1
        return calls === 1 ? { ok: false, code: 'E_TOOL_FAILED' } : { ok: true, value: 'ok' }
      }
    }
  ])

  const result = await executePlan(plan(), { tools, onFailure: 'continue' })

  // 原断言写的是 'completed'，那是错的：所有步骤都走完了，但确实有一步失败，
  // 「跑完」不等于「成功」。状态必须是 failed 并把错误码带出来，
  // 否则上层会以为计划顺利结束。
  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'E_TOOL_FAILED')
  assert.deepEqual(
    result.plan.steps.map((step) => step.status),
    ['failed', 'success']
  )
  assert.equal(calls, 2, 'continue 策略下后续步骤必须真的被执行')
})

test('高风险步骤没有确认时，整份计划一步都不执行', async () => {
  let calls = 0
  const tools = registry([
    {
      name: 'echo',
      async handler() {
        calls += 1
        return { ok: true, value: 'ok' }
      }
    }
  ])

  const risky = plan({
    steps: [
      { action: '安全步骤', tool: 'echo', expect: 'ok', risk: 'low' },
      { action: '写文件', tool: 'echo', expect: 'ok', risk: 'high' }
    ]
  })

  const result = await executePlan(risky, { tools })

  assert.equal(result.status, 'stopped')
  assert.equal(result.reason, 'E_STEP_NEEDS_CONFIRMATION')
  assert.equal(calls, 0, '确认门必须在任何副作用之前拦下')
  assert.deepEqual(
    result.plan.steps.map((step) => step.status),
    ['pending', 'pending']
  )
})

test('高风险步骤已确认时正常执行', async () => {
  const tools = registry([{ name: 'echo' }])
  const risky = plan({
    steps: [{ action: '写文件', tool: 'echo', expect: 'ok', risk: 'high' }]
  })

  const result = await executePlan(risky, { tools, confirmedStepIds: ['1'] })

  assert.equal(result.status, 'completed')
  assert.equal(result.plan.steps[0].status, 'success')
})

test('没有工具的步骤标记为 skipped，不算失败', async () => {
  const tools = registry([{ name: 'echo' }])

  const result = await executePlan(
    plan({
      steps: [
        { action: '人来做的一步', expect: '人工完成', risk: 'low' },
        { action: '调工具', tool: 'echo', expect: 'ok', risk: 'low' }
      ]
    }),
    { tools }
  )

  assert.equal(result.status, 'completed')
  assert.deepEqual(
    result.plan.steps.map((step) => step.status),
    ['skipped', 'success']
  )
})

test('引用了不存在的工具时该步失败，并归类为 E_TOOL_NOT_FOUND', async () => {
  const tools = registry([])
  const result = await executePlan(plan({ steps: [{ action: 'x', tool: 'nope', expect: 'y', risk: 'low' }] }), {
    tools
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'E_TOOL_NOT_FOUND')
})

test('每一步状态变化都会回调，拿到的是推进后的计划', async () => {
  const seen: string[][] = []
  const tools = registry([{ name: 'echo' }])

  await executePlan(plan(), {
    tools,
    onStepChange: (current) => {
      seen.push(current.steps.map((step) => step.status))
    }
  })

  assert.deepEqual(seen, [
    ['running', 'pending'],
    ['success', 'pending'],
    ['success', 'running'],
    ['success', 'success']
  ])
})

test('步骤结果里记下用了哪个工具、耗时多少（供界面显示详情）', async () => {
  const tools = registry([
    {
      name: 'echo',
      async handler() {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return { ok: true, value: 'ok' }
      }
    }
  ])

  const result = await executePlan(plan(), { tools })

  assert.equal(result.stepResults.length, 2)
  for (const outcome of result.stepResults) {
    assert.equal(outcome.tool, 'echo')
    assert.ok((outcome.durationMs ?? -1) >= 0, '成功步骤要有耗时')
    assert.equal(outcome.code, undefined)
  }
})

test('失败步骤的详情里带错误码与耗时', async () => {
  const tools = registry([
    {
      name: 'echo',
      async handler() {
        return { ok: false, code: 'E_TOOL_TIMEOUT' }
      }
    }
  ])

  const result = await executePlan(plan(), { tools })
  assert.equal(result.stepResults[0].status, 'failed')
  assert.equal(result.stepResults[0].code, 'E_TOOL_TIMEOUT')
  assert.equal(result.stepResults[0].tool, 'echo')
  assert.ok((result.stepResults[0].durationMs ?? -1) >= 0)
})

test('没有工具的步骤不记工具与耗时', async () => {
  const tools = registry([{ name: 'echo' }])
  const result = await executePlan(
    plan({ steps: [{ action: '人来做', expect: '人工完成', risk: 'low' }] }),
    { tools }
  )

  assert.equal(result.stepResults[0].status, 'skipped')
  assert.equal(result.stepResults[0].tool, undefined)
  assert.equal(result.stepResults[0].durationMs, undefined)
})

test('没有工作区：含读文件步骤的计划直接暂停，工具 0 次调用', async () => {
  let calls = 0
  const tools = registry([
    {
      name: 'read_text_file',
      requiresWorkspace: true,
      async handler() {
        calls += 1
        return { ok: true, value: 'x' }
      }
    }
  ])

  const result = await executePlan(
    plan({ steps: [{ action: '读文件', tool: 'read_text_file', expect: '读到', risk: 'low' }] }),
    { tools, hasWorkspace: false }
  )

  assert.equal(result.status, 'stopped')
  assert.equal(result.reason, 'E_WORKSPACE_REQUIRED')
  assert.equal(calls, 0, '缺工作区时连工具都不该调用')
  assert.equal(result.plan.steps[0].status, 'pending', '不给步骤打 success/skipped')
})

test('没有工作区但不需要工作区的步骤：照常完成', async () => {
  const tools = registry([{ name: 'calc' }])
  const result = await executePlan(
    plan({ steps: [{ action: '算一下', tool: 'calc', expect: '1', risk: 'low' }] }),
    { tools, hasWorkspace: false }
  )
  assert.equal(result.status, 'completed')
})

test('有工作区：读文件步骤正常执行', async () => {
  const tools = registry([{ name: 'read_text_file', requiresWorkspace: true }])
  const result = await executePlan(
    plan({ steps: [{ action: '读文件', tool: 'read_text_file', expect: '读到', risk: 'low' }] }),
    { tools, hasWorkspace: true }
  )
  assert.equal(result.status, 'completed')
})

test('不传 hasWorkspace 时保持旧行为（默认有工作区）', async () => {
  const tools = registry([{ name: 'read_text_file', requiresWorkspace: true }])
  const result = await executePlan(
    plan({ steps: [{ action: '读文件', tool: 'read_text_file', expect: '读到', risk: 'low' }] }),
    { tools }
  )
  assert.equal(result.status, 'completed')
})

// ---------------------------------------------------------------- 工具调用轨迹

test('工具轨迹：每次调用发 start + done，且共用同一个 id', async () => {
  const events: Array<{ phase: 'start' | 'done'; trace: ToolCallTraceDto }> = []
  const tools = registry([
    {
      name: 'echo',
      async handler(input) {
        return { ok: true, value: { seen: input } }
      }
    }
  ])

  const p = plan({ steps: [{ action: '读文件', tool: 'echo', expect: 'ok', risk: 'low' }] })
  const result = await executePlan(p, {
    tools,
    onToolCall: (event) => events.push(event)
  })

  assert.equal(result.status, 'completed')
  assert.equal(events.length, 2, '一次调用应当只有 start + done 两条')
  assert.equal(events[0].phase, 'start')
  assert.equal(events[1].phase, 'done')
  assert.equal(events[0].trace.id, events[1].trace.id, '两条必须共用同一个 id，界面才能原地更新')
  assert.equal(events[0].trace.status, 'running')
  assert.equal(events[1].trace.status, 'success')
  assert.equal(typeof events[1].trace.durationMs, 'number')
})

test('工具轨迹：失败时 done 带 failed 与错误码', async () => {
  const events: Array<{ phase: 'start' | 'done'; trace: ToolCallTraceDto }> = []
  const tools = registry([
    {
      name: 'boom',
      async handler() {
        throw new Error('kaboom')
      }
    }
  ])

  const p = plan({ steps: [{ action: '会失败', tool: 'boom', expect: 'x', risk: 'low' }] })
  await executePlan(p, { tools, onToolCall: (event) => events.push(event) })

  const done = events.find((item) => item.phase === 'done')!
  assert.equal(done.trace.status, 'failed')
  assert.equal(done.trace.error, 'E_TOOL_FAILED')
})

test('工具轨迹：target 取入参里的路径，input 是截断过的 JSON 预览', async () => {
  const events: Array<{ phase: 'start' | 'done'; trace: ToolCallTraceDto }> = []
  const tools = registry([{ name: 'read', async handler() { return { ok: true, value: 'x' } } }])

  const p = plan({
    steps: [{ action: '读', tool: 'read', input: { path: 'src/a.ts' }, expect: 'x', risk: 'low' }]
  })
  await executePlan(p, { tools, onToolCall: (event) => events.push(event) })

  const start = events[0].trace
  assert.equal(start.target, 'src/a.ts')
  assert.match(start.input!, /src\/a\.ts/)
})

test('工具轨迹：没有 onToolCall 时行为完全不变（向后兼容）', async () => {
  const tools = registry([{ name: 'echo', async handler() { return { ok: true, value: 'ok' } } }])
  const result = await executePlan(plan(), { tools })
  assert.equal(result.status, 'completed')
})
