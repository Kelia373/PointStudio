// 契约测试：Agent Bench 的单层扁平行。
//
// 施工单要求「删掉多层折叠、所有 Agent 与小组平铺为单层行、右侧只留一个状态」。
// 这一层是那次改动的全部判断逻辑，所以逐条钉住：
// 1. 小组与未入组 Agent 同层，组内成员不再单独成行（否则同一 Agent 出现两次）；
// 2. 右侧只有一个状态位：非空闲给胶囊，空闲给极淡时间或会话数；
// 3. 时间格式化不编数字：解析不了或来自未来一律 null。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BENCH_BADGE_LABEL, benchBadge, buildBenchRows, formatRelativeAge } from '../benchRows.ts'
import type { AssistantDto, ConversationDto } from '../../../../shared/types/ipc.ts'

const NOW = Date.parse('2026-12-04T12:00:00.000Z')

function agent(id: string, name: string, overrides: Partial<AssistantDto> = {}): AssistantDto {
  return {
    id,
    name,
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  } as AssistantDto
}

function conversation(
  id: string,
  assistantId: string | null,
  overrides: Partial<ConversationDto> = {}
): ConversationDto {
  return {
    id,
    title: id,
    assistantId,
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T11:00:00.000Z',
    ...overrides
  } as ConversationDto
}

const groups = [
  { id: 'g1', name: '研发组', memberIds: ['a1', 'a3'], leadAgentId: 'a1', collapsed: false },
  { id: 'g2', name: '写作组', memberIds: ['a2'], leadAgentId: 'a2', collapsed: false }
] as never

const assistants = [agent('a1', '架构Bot'), agent('a2', '写作Bot'), agent('a3', '测试Bot'), agent('a4', '独立Bot')]

test('单层扁平：小组在前、未入组 Agent 在后，总行数 = 小组数 + 独立 Agent 数', () => {
  const rows = buildBenchRows({
    assistants,
    groups,
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW
  })
  assert.deepEqual(
    rows.map((row) => `${row.kind}:${row.id}`),
    ['group:g1', 'group:g2', 'agent:a4'],
    '组内成员（a1/a2/a3）不得再单独成行，否则同一个 Agent 出现两次'
  )
})

test('没有任何嵌套字段：行是平的，没有 children / topics / members', () => {
  const rows = buildBenchRows({
    assistants,
    groups,
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW
  })
  for (const row of rows) {
    assert.equal('children' in row, false, '行不该有 children')
    assert.equal('topics' in row, false, '行不该有 topics')
    assert.equal('members' in row, false, '行不该有 members')
  }
})

test('右侧只有一个状态：运行中 / 待审批 / 待确认 给胶囊，且不叠加副信息', () => {
  const rows = buildBenchRows({
    assistants,
    groups: [],
    conversations: [conversation('c1', 'a1')],
    sessionsByAgentId: { a1: ['c1'] },
    inflightConversationId: 'c1',
    nowMs: NOW
  })
  const row = rows.find((item) => item.id === 'a1')!
  assert.equal(row.badge, BENCH_BADGE_LABEL.working)
  assert.equal(row.meta, null, '有胶囊时不该再显示时间/计数，那是两个状态位')
})

test('空闲行显示极淡的最近活跃时间，而不是一堆圆点', () => {
  const rows = buildBenchRows({
    assistants: [agent('a1', '架构Bot')],
    groups: [],
    conversations: [
      conversation('c1', 'a1', { updatedAt: '2026-12-04T11:58:00.000Z' })
    ],
    sessionsByAgentId: { a1: ['c1'] },
    inflightConversationId: null,
    nowMs: NOW
  })
  const row = rows[0]!
  assert.equal(row.badge, null)
  assert.equal(row.meta, '2m')
})

test('空闲但没有任何时间可用时退回会话数；两者都没有就不显示', () => {
  const withSessions = buildBenchRows({
    assistants: [agent('a1', '架构Bot')],
    groups: [],
    conversations: [conversation('c1', 'a1', { createdAt: 'bad', updatedAt: 'bad' })],
    sessionsByAgentId: { a1: ['c1'] },
    inflightConversationId: null,
    nowMs: NOW
  })
  assert.equal(withSessions[0]!.meta, '1')

  const empty = buildBenchRows({
    assistants: [agent('a1', '架构Bot')],
    groups: [],
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW
  })
  assert.equal(empty[0]!.meta, null)
})

test('已停用的 Agent：显示「已停用」，不显示胶囊', () => {
  const rows = buildBenchRows({
    assistants: [agent('a1', '架构Bot', { enabled: false } as never)],
    groups: [],
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW
  })
  assert.equal(rows[0]!.tone, 'disabled')
  assert.equal(rows[0]!.badge, null)
  assert.equal(rows[0]!.meta, '已停用')
})

test('hideDisabled：整行消失，而不是留一个点不动的空壳', () => {
  const rows = buildBenchRows({
    assistants: [agent('a1', '架构Bot', { enabled: false } as never), agent('a2', '写作Bot')],
    groups: [],
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW,
    hideDisabled: true
  })
  assert.deepEqual(
    rows.map((row) => row.id),
    ['a2']
  )
})

test('小组行：成员数作说明，点得进去看有没有会话', () => {
  const rows = buildBenchRows({
    assistants,
    groups,
    conversations: [conversation('c1', 'a1')],
    sessionsByAgentId: { a1: ['c1'] },
    inflightConversationId: null,
    nowMs: NOW
  })
  const group = rows.find((row) => row.id === 'g1')!
  assert.equal(group.hint, '2 个成员')
  assert.equal(group.hasSession, true, '成员有会话时小组行应可点进')
})

test('小组全员停用且开启隐藏时整行消失', () => {
  const rows = buildBenchRows({
    assistants: [agent('a1', '架构Bot', { enabled: false } as never)],
    groups: [{ id: 'g1', name: '研发组', memberIds: ['a1'], leadAgentId: 'a1', collapsed: false }] as never,
    conversations: [],
    sessionsByAgentId: {},
    inflightConversationId: null,
    nowMs: NOW,
    hideDisabled: true
  })
  assert.deepEqual(rows, [])
})

test('状态到胶囊的映射是唯一出处：三种非空闲各有词，其余为 null', () => {
  assert.equal(benchBadge('working'), '运行中')
  assert.equal(benchBadge('waiting'), '待审批')
  assert.equal(benchBadge('error'), '待确认')
  assert.equal(benchBadge('idle'), null)
  assert.equal(benchBadge('disabled'), null)
})

test('相对时间：now / 分钟 / 小时 / 天；解析不了或来自未来一律 null', () => {
  assert.equal(formatRelativeAge('2026-12-04T11:59:40.000Z', NOW), 'now')
  assert.equal(formatRelativeAge('2026-12-04T11:58:00.000Z', NOW), '2m')
  assert.equal(formatRelativeAge('2026-12-04T09:00:00.000Z', NOW), '3h')
  assert.equal(formatRelativeAge('2026-12-01T12:00:00.000Z', NOW), '3d')
  // 不编数字：坏值、空值、未来时间都不显示。
  assert.equal(formatRelativeAge('not-a-date', NOW), null)
  assert.equal(formatRelativeAge(null, NOW), null)
  assert.equal(formatRelativeAge('2026-12-05T12:00:00.000Z', NOW), null)
})
