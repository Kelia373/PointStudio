// 契约测试：删除助手时解绑所有引用它的会话。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { JsonFileStore } from '../../data/fileStore.ts'
import { AssistantService } from '../assistantService.ts'
import { ConversationService } from '../conversationService.ts'
import { removeAssistantAndUnbind, adoptUnboundConversations } from '../assistantCleanup.ts'
import { DEFAULT_ASSISTANT_ID, type Assistant } from '../../ai/domain/assistant.ts'
import type { Conversation, Message } from '../../ai/domain/conversation.ts'
import { partitionConversations } from '../../../renderer/src/lib/conversationBuckets.ts'

async function withServices(
  run: (ctx: {
    assistants: AssistantService
    conversations: ConversationService
    assistantId: string
    conversationId: string
  }) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-cleanup-'))
  let seq = 0
  const deps = { newId: () => `id-${++seq}`, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString() }
  const assistants = new AssistantService(new JsonFileStore<Assistant>(join(dir, 'a.json')), deps)
  const conversations = new ConversationService(
    new JsonFileStore<Conversation>(join(dir, 'c.json')),
    new JsonFileStore<Message>(join(dir, 'm.json')),
    deps
  )
  try {
    const assistant = await assistants.create({ name: '要被删的' })
    if (!assistant.ok) throw new Error('assistant create failed')
    const conversation = await conversations.create({ assistantId: assistant.value.id })
    if (!conversation.ok) throw new Error('conversation create failed')

    await run({
      assistants,
      conversations,
      assistantId: assistant.value.id,
      conversationId: conversation.value.id
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('删除助手后，引用它的会话被解绑', async () => {
  await withServices(async ({ assistants, conversations, assistantId, conversationId }) => {
    assert.equal((await conversations.get(conversationId))?.assistantId, assistantId)

    const result = await removeAssistantAndUnbind(assistants, conversations, assistantId)
    assert.equal(result.ok, true)

    assert.equal((await conversations.get(conversationId))?.assistantId, null, '删除 Agent 后会话解绑为 null')
    assert.deepEqual(await assistants.list(), [])
  })
})

test('不影响绑定到其他助手的会话', async () => {
  await withServices(async ({ assistants, conversations, assistantId }) => {
    const other = await assistants.create({ name: '另一个' })
    if (!other.ok) return
    const otherConversation = await conversations.create({ assistantId: other.value.id })
    if (!otherConversation.ok) return

    await removeAssistantAndUnbind(assistants, conversations, assistantId)

    assert.equal((await conversations.get(otherConversation.value.id))?.assistantId, other.value.id)
    assert.equal((await assistants.list()).length, 1)
  })
})

test('助手不存在时返回 E_NOT_FOUND，且不改动任何会话', async () => {
  await withServices(async ({ assistants, conversations, conversationId }) => {
    const result = await removeAssistantAndUnbind(assistants, conversations, 'missing')
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.ok(result.errors.includes('E_NOT_FOUND'))
    }
    assert.ok((await conversations.get(conversationId))?.assistantId, '原有绑定不能被误清')
  })
})

test('删除助手时连带清掉主聊天的 isHome，不留悬挂标记', async () => {
  await withServices(async ({ assistants, conversations, assistantId }) => {
    const home = await conversations.create({
      assistantId,
      isHome: true,
      title: 'A · 主聊天'
    })
    assert.equal(home.ok, true)
    if (!home.ok) return

    const removed = await removeAssistantAndUnbind(assistants, conversations, assistantId)
    assert.equal(removed.ok, true)

    const saved = (await conversations.list()).find((item) => item.id === home.value.id)
    assert.equal(saved?.assistantId, null)
    assert.equal(saved?.isHome, undefined, '解绑后不得保留 isHome')
  })
})

test('启动收编：无主与孤儿单聊挂到通用助手，小组会话不动、排序不变', async () => {
  await withServices(async ({ assistants, conversations, assistantId }) => {
    const free = await conversations.create({ title: '老自由对话' })
    assert.equal(free.ok, true)
    if (!free.ok) return
    const orphan = await conversations.create({ title: '孤儿', assistantId: assistantId })
    const group = await conversations.create({ title: '小组会话', assistantId, groupId: 'g1' })
    assert.equal(orphan.ok && group.ok, true)
    if (!orphan.ok || !group.ok) return

    // 删掉助手 → 这条会话变成孤儿
    await assistants.remove(assistantId)

    const counts = await adoptUnboundConversations(assistants, conversations)
    assert.ok(counts.adopted >= 1, '自由对话 + 孤儿都要收编（withServices 自带的会话也是孤儿）')

    assert.equal((await conversations.get(free.value.id))?.assistantId, null, '无主会话保持 null')
    const adopted = await conversations.get(orphan.value.id)
    assert.equal(adopted?.assistantId, null, '指向已删 Agent 的会话解绑为 null')
    assert.equal(adopted?.isHome, undefined)
    assert.ok(typeof adopted?.updatedAt === 'string', '清理后仍有合法时间戳')
    assert.equal(
      (await conversations.get(group.value.id))?.assistantId,
      assistantId,
      '小组会话的归属是小组成员，不归通用助手'
    )

    // 幂等：同一批数据再收一遍不该有动作
    assert.equal((await adoptUnboundConversations(assistants, conversations)).adopted, 0)
  })
})

test('删除普通助手：会话转给通用助手而不是解绑成空', async () => {
  await withServices(async ({ assistants, conversations, assistantId, conversationId }) => {
    const removed = await removeAssistantAndUnbind(assistants, conversations, assistantId, {
      adoptTo: DEFAULT_ASSISTANT_ID
    })
    assert.equal(removed.ok, true)
    const saved = await conversations.get(conversationId)
    assert.equal(saved?.assistantId, DEFAULT_ASSISTANT_ID, '显式 adoptTo 仍然生效')
    assert.equal(saved?.isHome, undefined)
  })
})

test('普通 Agent 也能删除，其会话解绑为 null（不再收编到通用助手）', async () => {
  await withServices(async ({ assistants, conversations, assistantId, conversationId }) => {
    const result = await removeAssistantAndUnbind(assistants, conversations, assistantId)
    assert.equal(result.ok, true)

    const saved = await conversations.get(conversationId)
    assert.equal(saved?.assistantId, null, '删 Agent 后会话解绑，历史保留')
    assert.equal(saved?.isHome, undefined)
    assert.equal((await assistants.list()).length, 0)
  })
})

test('删掉最后一个 Agent：历史会话解绑为 null，并落进侧栏会渲染的桶', async () => {
  // 走真实的删 Agent 入口（不带 adoptTo）：会话必须解绑，而不是被收编到一个已不存在的 id。
  await withServices(async ({ assistants, conversations, assistantId, conversationId }) => {
    await conversations.appendMessage(conversationId, { role: 'user', content: '历史不能丢' })

    const removed = await removeAssistantAndUnbind(assistants, conversations, assistantId)
    assert.equal(removed.ok, true)
    assert.deepEqual(await assistants.list(), [], '删完就没有任何 Agent 了')

    const saved = await conversations.get(conversationId)
    assert.equal(saved?.assistantId, null, '解绑为 null，不指向已不存在的内置 id')
    assert.equal((await conversations.listMessages(conversationId)).length, 1, '历史消息一条不少')

    // 关键：必须落进侧栏真正渲染的那个桶，而不是没人渲染的角落。
    const buckets = partitionConversations(await conversations.list(), await assistants.list())
    assert.deepEqual(
      buckets.orphanConversations.map((item) => item.id),
      [conversationId],
      '孤儿会话进 orphanConversations（侧栏「未归属会话」分区渲染它）'
    )
    assert.deepEqual(buckets.orphanConversations, buckets.freeChats, 'freeChats 是同一个数组')
    assert.deepEqual(buckets.agentTopicsById, {}, '不存在幽灵 Agent 桶')
    assert.deepEqual(buckets.projectConversationsById, {})
  })
})

test('残留内置助手 id 的脏会话也落进可见的未归属分区', async () => {
  await withServices(async ({ assistants, conversations }) => {
    const stale = await conversations.create({
      assistantId: '00000000-0000-4000-8000-000000000001'
    })
    assert.equal(stale.ok, true)
    if (!stale.ok) return

    const buckets = partitionConversations(await conversations.list(), await assistants.list())
    assert.ok(
      buckets.orphanConversations.some((item) => item.id === stale.value.id),
      '残留内置 id 的会话必须可见'
    )
  })
})
