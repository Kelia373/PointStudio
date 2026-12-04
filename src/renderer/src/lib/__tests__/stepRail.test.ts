// 浮动 Step Rail 的契约测试（Design §6「Floating Step Rail + Composer Dock」）。
//
// 这条胶囊是「现在到底在干嘛」的唯一速读入口。它的失败模式：
// 1. 没有活跃任务时也显示 → 常驻一条灰条，用户学会无视它，真有进度时也不看；
// 2. 只显示计划进度而不显示 CLI 进度 → 用户用 CLI 时这条永远是空的；
// 3. 把「第 N 步」写成静态假数据 → 界面看起来在动，实际是装饰。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildStepRail,
  type StepRailInput
} from '../stepRail.ts'

const EMPTY: StepRailInput = {
  plan: null,
  cli: null,
  changedFiles: 0,
  addedLines: 0,
  removedLines: 0
}

test('没有任何活跃任务时返回 null（胶囊整体隐藏）', () => {
  assert.equal(buildStepRail(EMPTY), null)
})

test('计划在跑：显示第 N/M 步与当前动作', () => {
  const rail = buildStepRail({
    ...EMPTY,
    plan: {
      status: 'running',
      total: 7,
      completed: 3,
      running: 1,
      currentLabel: '正在运行 vitest'
    }
  })
  assert.ok(rail, '有计划在跑就必须返回内容')
  assert.equal(rail!.index, '第 4/7 步')
  assert.equal(rail!.text, '正在运行 vitest')
  assert.equal(rail!.tone, 'green')
})

test('计划等待确认：tone 变 amber（等待不是运行中）', () => {
  const rail = buildStepRail({
    ...EMPTY,
    plan: {
      status: 'stopped',
      total: 7,
      completed: 3,
      running: 0,
      currentLabel: '等待确认后继续'
    }
  })
  assert.equal(rail!.tone, 'amber')
})

test('只有 CLI 在跑时也显示（否则 CLI 用户永远看不到这条）', () => {
  const rail = buildStepRail({
    ...EMPTY,
    cli: { phase: 'running', toolCount: 4, currentTool: 'Bash' }
  })
  assert.ok(rail, 'CLI 运行中必须显示')
  assert.equal(rail!.index, 'CLI 运行中')
  assert.match(rail!.text, /Bash/)
  assert.equal(rail!.tone, 'green')
})

test('CLI 运行但还没收到工具事件：说「等待工具事件」而不是留空', () => {
  const rail = buildStepRail({
    ...EMPTY,
    cli: { phase: 'running', toolCount: 0, currentTool: null }
  })
  assert.equal(rail!.text, '等待工具事件')
})

test('计划与 CLI 都在跑时，计划进度优先（它更具体）', () => {
  const rail = buildStepRail({
    ...EMPTY,
    plan: {
      status: 'running',
      total: 7,
      completed: 3,
      running: 1,
      currentLabel: '正在运行 vitest'
    },
    cli: { phase: 'running', toolCount: 2, currentTool: 'Read' }
  })
  assert.equal(rail!.index, '第 4/7 步')
})

test('改动统计只在有变更时出现，且带正负号', () => {
  const base: StepRailInput = {
    ...EMPTY,
    plan: {
      status: 'running',
      total: 7,
      completed: 3,
      running: 1,
      currentLabel: '运行中'
    }
  }
  assert.equal(buildStepRail(base)!.diff, null, '没有变更就不显示 diff 段')

  const withDiff = buildStepRail({ ...base, changedFiles: 3, addedLines: 124, removedLines: 18 })
  assert.equal(withDiff!.diff!.files, '3 个文件已更改')
  assert.equal(withDiff!.diff!.added, '+124')
  assert.equal(withDiff!.diff!.removed, '-18')
})

test('已完成的计划不再驱动胶囊（避免跑完后一直挂着）', () => {
  const rail = buildStepRail({
    ...EMPTY,
    plan: {
      status: 'completed',
      total: 7,
      completed: 7,
      running: 0,
      currentLabel: '已完成'
    }
  })
  assert.equal(rail, null, 'completed 是终态，胶囊应隐藏')
})

test('buildStepRail 不修改入参', () => {
  const input: StepRailInput = {
    ...EMPTY,
    cli: { phase: 'running', toolCount: 1, currentTool: 'Bash' }
  }
  const snapshot = JSON.stringify(input)
  buildStepRail(input)
  assert.equal(JSON.stringify(input), snapshot)
})
