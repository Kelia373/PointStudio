// 契约测试：Agent Bench 三段快筛与智能展平。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildAgentBenchView } from '../agentGroups.ts'

const agents = [
  { id: 'a1', name: '架构助手' },
  { id: 'a2', name: '写作助手' },
  { id: 'a3', name: '代码助手' }
] as never

const groups = [
  { id: 'g1', name: '研发组', memberIds: ['a1', 'a3'], leadAgentId: 'a1' },
  { id: 'g2', name: '内容组', memberIds: ['a2'], leadAgentId: 'a2' }
] as never

test('all：Agent 与小组都返回（同级混排由渲染层负责）', () => {
  const view = buildAgentBenchView(agents, groups, 'all')
  assert.equal(view.agents.length, 3)
  assert.equal(view.groups.length, 2)
})

test('agent：智能展平，组内成员也在列表里，并带组名微标', () => {
  const view = buildAgentBenchView(agents, groups, 'agent')
  assert.deepEqual(
    view.agents.map((agent: { id: string }) => agent.id),
    ['a1', 'a2', 'a3']
  )
  assert.deepEqual(view.groups, [], '展平视图不渲染小组卡片')
  assert.equal(view.groupNameByAgentId.a1, '研发组')
  assert.equal(view.groupNameByAgentId.a3, '研发组')
  assert.equal(view.groupNameByAgentId.a2, '内容组')
})

test('group：只返回小组，Agent 为空', () => {
  const view = buildAgentBenchView(agents, groups, 'group')
  assert.deepEqual(view.agents, [])
  assert.equal(view.groups.length, 2)
})

test('关键字同时过滤 Agent 名与小组名；也匹配组内成员名', () => {
  assert.deepEqual(
    buildAgentBenchView(agents, groups, 'agent', '写作').agents.map((agent: { id: string }) => agent.id),
    ['a2']
  )
  assert.deepEqual(
    buildAgentBenchView(agents, groups, 'group', '研发').groups.map((group: { id: string }) => group.id),
    ['g1']
  )
  // 搜「代码」应命中研发组（成员 a3 叫代码助手）
  assert.deepEqual(
    buildAgentBenchView(agents, groups, 'group', '代码').groups.map((group: { id: string }) => group.id),
    ['g1']
  )
})
