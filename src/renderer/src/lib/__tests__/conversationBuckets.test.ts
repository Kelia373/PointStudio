// 契约测试：会话四路分桶与主聊天查找。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ConversationDto } from '../../../../shared/types/ipc.ts'
import {
  filterBuckets,
  findAgentHomeConversation,
  partitionConversations
} from '../conversationBuckets.ts'

function conversation(
  id: string,
  overrides: Partial<ConversationDto> = {}
): ConversationDto {
  return {
    id,
    title: id,
    assistantId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

const agents = [{ id: 'a1' }, { id: 'a2' }]

test('四路精确分桶：自由 / 主聊天 / 专题 / 小组', () => {
  const conversations = [
    conversation('free-1', { assistantId: null }),
    conversation('home-a1', { assistantId: 'a1', isHome: true }),
    conversation('topic-a1', { assistantId: 'a1' }),
    conversation('home-a2', { assistantId: 'a2', isHome: true }),
    conversation('group-1', { assistantId: 'a1', groupId: 'g1', isHome: false })
  ]
  const buckets = partitionConversations(conversations, agents)
  assert.deepEqual(buckets.freeChats.map((item) => item.id), ['free-1'])
  assert.equal(buckets.agentHomeById.a1?.id, 'home-a1')
  assert.equal(buckets.agentHomeById.a2?.id, 'home-a2')
  assert.deepEqual(buckets.agentTopicsById.a1?.map((item) => item.id), ['topic-a1'])
  assert.deepEqual(buckets.groupChatsById.g1?.map((item) => item.id), ['group-1'])
})

test('指向不存在 Agent 的孤儿会话归入自由对话，不丢', () => {
  const buckets = partitionConversations(
    [conversation('orphan', { assistantId: 'gone' })],
    agents
  )
  assert.deepEqual(buckets.freeChats.map((item) => item.id), ['orphan'])
  assert.equal(buckets.agentTopicsById.gone, undefined)
})

test('同一 Agent 多条无 isHome 历史全部保留，按 updatedAt 倒序', () => {
  const buckets = partitionConversations(
    [
      conversation('old', { assistantId: 'a1', updatedAt: '2026-01-01T00:00:00.000Z' }),
      conversation('new', { assistantId: 'a1', updatedAt: '2026-03-01T00:00:00.000Z' }),
      conversation('mid', { assistantId: 'a1', updatedAt: '2026-02-01T00:00:00.000Z' })
    ],
    agents
  )
  assert.deepEqual(
    buckets.agentTopicsById.a1.map((item) => item.id),
    ['new', 'mid', 'old']
  )
  assert.equal(buckets.agentHomeById.a1, undefined)
})

test('同一 Agent 出现两条 isHome 时取最新，旧的一条降级为专题', () => {
  const buckets = partitionConversations(
    [
      conversation('home-old', {
        assistantId: 'a1',
        isHome: true,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }),
      conversation('home-new', {
        assistantId: 'a1',
        isHome: true,
        updatedAt: '2026-02-01T00:00:00.000Z'
      })
    ],
    agents
  )
  assert.equal(buckets.agentHomeById.a1?.id, 'home-new')
  assert.deepEqual(buckets.agentTopicsById.a1.map((item) => item.id), ['home-old'])
})

test('findAgentHomeConversation 忽略小组会话与别人的会话', () => {
  const conversations = [
    conversation('home-a1', { assistantId: 'a1', isHome: true }),
    conversation('group-home', {
      assistantId: 'a1',
      groupId: 'g1',
      isHome: true,
      updatedAt: '2026-05-01T00:00:00.000Z'
    }),
    conversation('home-a2', { assistantId: 'a2', isHome: true })
  ]
  assert.equal(findAgentHomeConversation('a1', conversations)?.id, 'home-a1')
  assert.equal(findAgentHomeConversation('a3', conversations), null)
})

test('空输入返回空桶，不抛错', () => {
  const buckets = partitionConversations([], agents)
  assert.deepEqual(buckets.freeChats, [])
  assert.deepEqual(buckets.agentTopicsById, {})
  assert.deepEqual(buckets.groupChatsById, {})
})

test('收编模式：无主 / 孤儿单聊进兜底 Agent 专题，小组仍进小组桶', () => {
  const conversations = [
    conversation('free-1', { assistantId: null }),
    conversation('orphan', { assistantId: 'gone' }),
    conversation('group-1', { assistantId: 'a1', groupId: 'g1' })
  ]
  const buckets = partitionConversations(conversations, [...agents, { id: 'builtin' }], {
    defaultAssistantId: 'builtin'
  })
  assert.deepEqual(buckets.freeChats, [], '不再有自由对话桶')
  assert.deepEqual(
    buckets.agentTopicsById.builtin.map((item) => item.id).sort(),
    ['free-1', 'orphan']
  )
  assert.deepEqual(buckets.groupChatsById.g1.map((item) => item.id), ['group-1'])
})

test('兜底 Agent 不存在时：无主会话回自由桶，不凭空消失', () => {
  const buckets = partitionConversations(
    [conversation('orphan', { assistantId: null })],
    agents,
    { defaultAssistantId: 'missing-builtin' }
  )
  assert.deepEqual(buckets.agentTopicsById, {}, '不能塞进查不到的桶')
  assert.deepEqual(buckets.freeChats.map((item) => item.id), ['orphan'])
})

test('侧栏搜索：只过滤专题与小组标题，主聊天保留', () => {
  const buckets = partitionConversations(
    [
      conversation('home-a1', { assistantId: 'a1', isHome: true, title: '主聊天' }),
      conversation('topic-keep', { assistantId: 'a1', title: 'TS 函数进阶' }),
      conversation('topic-drop', { assistantId: 'a1', title: '别的题目' }),
      conversation('group-keep', { assistantId: 'a1', groupId: 'g1', title: '组内 TS 讨论' })
    ],
    agents
  )
  const view = filterBuckets(buckets, 'ts')
  assert.equal(view.agentHomeById.a1?.id, 'home-a1', '主聊天不过滤')
  assert.deepEqual(view.agentTopicsById.a1.map((item) => item.id), ['topic-keep'])
  assert.deepEqual(view.groupChatsById.g1.map((item) => item.id), ['group-keep'])
  assert.deepEqual(filterBuckets(buckets, '  ').agentTopicsById.a1.length, 2, '空串原样返回')
})

test('项目分桶：绑定有效工作区的专题只进 Project，不重复进 Agent 专题', () => {
  const conversations = [
    conversation('topic-plain', { assistantId: 'a1' }),
    conversation('topic-proj', { assistantId: 'a1', workspaceId: 'w1' }),
    conversation('home-a1', { assistantId: 'a1', isHome: true, workspaceId: 'w1' })
  ]
  const buckets = partitionConversations(conversations, agents, {
    workspaceIds: new Set(['w1'])
  })
  assert.deepEqual(buckets.projectConversationsById.w1?.map((item) => item.id), ['topic-proj'])
  assert.deepEqual(buckets.agentTopicsById.a1?.map((item) => item.id), ['topic-plain'])
  assert.equal(buckets.agentHomeById.a1?.id, 'home-a1', '主聊天始终留在 Agent 下')
})

test('项目分桶：卸载后（workspaceId 不在集合）平滑回流 Agent 专题', () => {
  const conversations = [conversation('topic-proj', { assistantId: 'a1', workspaceId: 'w1' })]
  const buckets = partitionConversations(conversations, agents, { workspaceIds: [] })
  assert.deepEqual(buckets.projectConversationsById, {})
  assert.deepEqual(buckets.agentTopicsById.a1?.map((item) => item.id), ['topic-proj'])
})

test('项目分桶：不传 workspaceIds 时行为与旧版一致', () => {
  const conversations = [conversation('topic-proj', { assistantId: 'a1', workspaceId: 'w1' })]
  const buckets = partitionConversations(conversations, agents)
  assert.deepEqual(buckets.projectConversationsById, {})
  assert.deepEqual(buckets.agentTopicsById.a1?.map((item) => item.id), ['topic-proj'])
})

test('项目分桶：搜索过滤对 Project 桶同样生效', () => {
  const conversations = [
    conversation('甲项目-架构', { assistantId: 'a1', workspaceId: 'w1', title: '架构讨论' }),
    conversation('甲项目-文风', { assistantId: 'a1', workspaceId: 'w1', title: '文风尝试' })
  ]
  const buckets = partitionConversations(conversations, agents, { workspaceIds: ['w1'] })
  const filtered = filterBuckets(buckets, '架构')
  assert.deepEqual(filtered.projectConversationsById.w1?.map((item) => item.id), ['甲项目-架构'])
})

test('孤儿会话：assistantId 为 null 时进 orphanConversations（侧栏会渲染的桶）', () => {
  const buckets = partitionConversations(
    [
      { id: 'c-orphan', title: '删了 Agent 的会话', assistantId: null } as never,
      { id: 'c-ok', title: '正常', assistantId: 'a1' } as never
    ],
    [{ id: 'a1' }] as never
  )
  assert.deepEqual(
    buckets.orphanConversations.map((item: { id: string }) => item.id),
    ['c-orphan'],
    '孤儿会话必须有一个真正会被渲染的桶'
  )
  assert.deepEqual(
    buckets.agentTopicsById.a1?.map((item: { id: string }) => item.id),
    ['c-ok']
  )
  // freeChats 是兼容别名，内容一致
  assert.deepEqual(
    buckets.freeChats.map((item: { id: string }) => item.id),
    ['c-orphan']
  )
})

test('孤儿会话：指向已删除 Agent 的 id 也进 orphanConversations', () => {
  const buckets = partitionConversations(
    [{ id: 'c-stale', title: 'agent 已删', assistantId: 'ghost' } as never],
    [{ id: 'a1' }] as never
  )
  assert.deepEqual(
    buckets.orphanConversations.map((item: { id: string }) => item.id),
    ['c-stale']
  )
})

test('多工作区：只按 Primary 归属，附挂的 w2 下看不到（语义写死）', () => {
  const buckets = partitionConversations(
    [
      {
        id: 'c-multi',
        title: '主 w1 附 w2',
        assistantId: 'a1',
        workspaceId: 'w1',
        workspaceIds: ['w1', 'w2']
      } as never
    ],
    [{ id: 'a1' }] as never,
    { workspaceIds: ['w1', 'w2'] }
  )
  assert.deepEqual(
    buckets.projectConversationsById.w1?.map((item: { id: string }) => item.id),
    ['c-multi'],
    '出现在 Primary 下'
  )
  assert.equal(buckets.projectConversationsById.w2, undefined, '附挂项目下不重复出现')
})

test('filterBuckets：未归属会话也要参与搜索（且别名同源）', () => {
  const buckets = partitionConversations(
    [
      { id: 'c-keep', title: '写得好的文档', assistantId: null, updatedAt: '2026-01-02T00:00:00.000Z' } as never,
      { id: 'c-drop', title: '别的东西', assistantId: null, updatedAt: '2026-01-01T00:00:00.000Z' } as never
    ],
    [] as never
  )
  const filtered = filterBuckets(buckets, '文档')
  assert.deepEqual(
    filtered.orphanConversations.map((item: { id: string }) => item.id),
    ['c-keep']
  )
  assert.deepEqual(filtered.freeChats, filtered.orphanConversations, '别名必须一起换')
})
