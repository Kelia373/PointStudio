// 契约测试：会话与消息的持久化与用例。
// 用真实临时目录，覆盖「关掉再打开」这类持久化真问题。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { JsonFileStore } from '../../data/fileStore.ts'
import { ConversationService } from '../conversationService.ts'
import type { Conversation, Message } from '../../ai/domain/conversation.ts'
import { DEFAULT_CONVERSATION_TITLE } from '../../ai/domain/conversation.ts'
import { DEFAULT_ASSISTANT_ID } from '../../ai/domain/assistant.ts'

interface Harness {
  service: ConversationService
  dir: string
  reopen: () => ConversationService
}

async function withService(run: (ctx: Harness) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-conv-'))
  let seq = 0
  let tick = 0
  const build = (): ConversationService => {
    // 每次 now() 递增，才能验证「按最近活动排序」。
    const now = (): string => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString()
    return new ConversationService(
      new JsonFileStore<Conversation>(join(dir, 'conversations.json')),
      new JsonFileStore<Message>(join(dir, 'messages.json')),
      { newId: () => `id-${++seq}`, now }
    )
  }
  try {
    await run({ service: build(), dir, reopen: build })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('新建会话出现在列表，且标题可缺省', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    assert.equal(created.ok, true)
    if (!created.ok) return

    assert.equal(created.value.title, DEFAULT_CONVERSATION_TITLE)
    const list = await service.list()
    assert.equal(list.length, 1)
  })
})

test('关掉再打开，会话与消息都还在', async () => {
  await withService(async ({ service, reopen }) => {
    const created = await service.create({})
    assert.equal(created.ok, true)
    if (!created.ok) return

    await service.appendMessage(created.value.id, { role: 'user', content: '你好' })
    await service.appendMessage(created.value.id, { role: 'assistant', content: '在' })

    const afterRestart = reopen()
    const conversations = await afterRestart.list()
    assert.equal(conversations.length, 1)
    const messages = await afterRestart.listMessages(created.value.id)
    assert.deepEqual(
      messages.map((m) => `${m.role}:${m.content}`),
      ['user:你好', 'assistant:在']
    )
  })
})

test('首条用户消息自动生成标题，之后不再覆盖', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return
    const id = created.value.id

    await service.appendMessage(id, { role: 'user', content: '帮我看看这个报错' })
    let conversations = await service.list()
    assert.equal(conversations[0].title, '帮我看看这个报错')

    await service.appendMessage(id, { role: 'user', content: '第二句话' })
    conversations = await service.list()
    assert.equal(conversations[0].title, '帮我看看这个报错', '标题只由首条消息决定')
  })
})

test('手工命名过的会话不被自动标题覆盖', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({ title: '我的会话' })
    if (!created.ok) return

    await service.appendMessage(created.value.id, { role: 'user', content: '随便说点什么' })
    const conversations = await service.list()
    assert.equal(conversations[0].title, '我的会话')
  })
})

test('新增消息会刷新最近活动时间，列表按它倒序', async () => {
  await withService(async ({ service }) => {
    const first = await service.create({ title: '早' })
    const second = await service.create({ title: '晚' })
    if (!first.ok || !second.ok) return

    await service.appendMessage(first.value.id, { role: 'user', content: '刚说话' })

    const list = await service.list()
    assert.equal(list[0].title, '早', '刚有活动的会话应排在最前')
  })
})

test('会话之间消息不串', async () => {
  await withService(async ({ service }) => {
    const a = await service.create({ title: 'A' })
    const b = await service.create({ title: 'B' })
    if (!a.ok || !b.ok) return

    await service.appendMessage(a.value.id, { role: 'user', content: 'A 的消息' })
    await service.appendMessage(b.value.id, { role: 'user', content: 'B 的消息' })

    assert.deepEqual(
      (await service.listMessages(a.value.id)).map((m) => m.content),
      ['A 的消息']
    )
    assert.deepEqual(
      (await service.listMessages(b.value.id)).map((m) => m.content),
      ['B 的消息']
    )
  })
})

test('向不存在的会话追加消息返回 E_NOT_FOUND', async () => {
  await withService(async ({ service }) => {
    const result = await service.appendMessage('missing', { role: 'user', content: 'x' })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.ok(result.errors.includes('E_NOT_FOUND'))
    }
  })
})

test('空内容消息被拒绝', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return

    const result = await service.appendMessage(created.value.id, { role: 'user', content: '   ' })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.ok(result.errors.includes('E_EMPTY_CONTENT'))
    }
  })
})

test('删除会话会级联删除它的消息', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return
    const id = created.value.id
    await service.appendMessage(id, { role: 'user', content: '会被一起删掉' })

    assert.equal((await service.remove(id)).ok, true)
    assert.deepEqual(await service.list(), [])
    assert.deepEqual(await service.listMessages(id), [])
  })
})

test('编辑与删除单条消息', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return
    const added = await service.appendMessage(created.value.id, {
      role: 'user',
      content: '原内容'
    })
    if (!added.ok) return

    const edited = await service.updateMessage(added.value.id, '改过的内容')
    assert.equal(edited.ok, true)
    const messages = await service.listMessages(created.value.id)
    assert.equal(messages[0].content, '改过的内容')

    assert.equal((await service.removeMessage(added.value.id)).ok, true)
    assert.deepEqual(await service.listMessages(created.value.id), [])
  })
})

test('改名与会话不存在时的错误码', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({ title: '旧名' })
    if (!created.ok) return

    const renamed = await service.rename(created.value.id, '新名')
    assert.equal(renamed.ok, true)
    assert.equal((await service.list())[0].title, '新名')

    const missing = await service.rename('missing', '随便')
    assert.equal(missing.ok, false)
    if (!missing.ok) {
      assert.ok(missing.errors.includes('E_NOT_FOUND'))
    }
  })
})

test('get 能按 id 取回会话，不存在时返回 null', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({ title: '要取的' })
    if (!created.ok) return

    const found = await service.get(created.value.id)
    assert.equal(found?.title, '要取的')
    assert.equal(await service.get('missing'), null)
  })
})

test('绑定与解绑助手', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({ title: '绑助手' })
    if (!created.ok) return
    const id = created.value.id

    const bound = await service.setAssistant(id, 'assistant-1')
    assert.equal(bound.ok, true)
    assert.equal((await service.get(id))?.assistantId, 'assistant-1')

    const unbound = await service.setAssistant(id, null)
    assert.equal(unbound.ok, true)
    // 解绑不再产生裸对话：回退到默认助手。
    assert.equal((await service.get(id))?.assistantId, DEFAULT_ASSISTANT_ID)

    const missing = await service.setAssistant('missing', 'x')
    assert.equal(missing.ok, false)
  })
})

test('消息可以携带引用来源，并能读回', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return

    const added = await service.appendMessage(created.value.id, {
      role: 'assistant',
      content: '根据资料……',
      references: [{ chunkId: 'notes/a.md#0', source: 'notes/a.md' }]
    })
    assert.equal(added.ok, true)

    const messages = await service.listMessages(created.value.id)
    assert.deepEqual(messages[0].references, [{ chunkId: 'notes/a.md#0', source: 'notes/a.md' }])
  })
})

test('没有引用来源的消息保持 undefined，旧数据依然可读', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return
    await service.appendMessage(created.value.id, { role: 'user', content: '普通消息' })

    const messages = await service.listMessages(created.value.id)
    assert.equal(messages[0].references, undefined)
  })
})

test('创建时带 workspaceId 能原样读回，且经磁盘重开仍在', async () => {
  await withService(async ({ service, reopen }) => {
    const created = await service.create({ workspaceId: 'ws-alpha' })
    assert.equal(created.ok, true)
    if (!created.ok) return

    assert.equal(created.value.workspaceId, 'ws-alpha')

    const reloaded = await reopen().get(created.value.id)
    assert.equal(reloaded?.workspaceId, 'ws-alpha')
  })
})

test('不带 workspaceId 时保持缺省，旧数据依然可读', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    if (!created.ok) return

    assert.equal(created.value.workspaceId ?? null, null)
  })
})

test('换服务商但没传新模型时，旧模型被清掉（防跨家漂移）', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    assert.equal(created.ok, true)
    const conversationId = created.value.id
    const first = await service.setModel(conversationId, {
      model: 'deepseek-chat',
      providerId: 'deepseek'
    })
    assert.equal(first.ok, true)

    const switched = await service.setModel(conversationId, { providerId: 'opencode-go' })
    assert.equal(switched.ok, true)
    if (switched.ok) {
      assert.equal(switched.value.providerId, 'opencode-go')
      assert.equal(switched.value.model, undefined)
    }

    const paired = await service.setModel(conversationId, {
      providerId: 'deepseek',
      model: 'deepseek-reasoner'
    })
    assert.equal(paired.ok, true)
    if (paired.ok) {
      assert.equal(paired.value.model, 'deepseek-reasoner')
    }
  })
})

test('小组聊天：创建时带 groupId，读回后仍在', async () => {
  await withService(async ({ service, reopen }) => {
    const created = await service.create({
      title: '小组 · UEAS-DEV1',
      assistantId: 'a1',
      groupId: 'g-1'
    })
    assert.equal(created.ok, true)
    if (created.ok) {
      assert.equal(created.value.groupId, 'g-1')
    }
    const list = await reopen().list()
    assert.equal(list.find((item) => item.title === '小组 · UEAS-DEV1')?.groupId, 'g-1')
  })
})

test('isHome：必须绑定 Agent 且不能是小组会话', async () => {
  await withService(async ({ service }) => {
    const noAgent = await service.create({ isHome: true, title: 'x' })
    assert.equal(noAgent.ok, false)
    const withGroup = await service.create({
      isHome: true,
      assistantId: 'a1',
      groupId: 'g1'
    })
    assert.equal(withGroup.ok, false)
  })
})

test('isHome：同一 Agent 只保留一条主聊天，旧主聊天降级保留消息', async () => {
  await withService(async ({ service }) => {
    const first = await service.create({ assistantId: 'a1', isHome: true, title: 'A · 主聊天' })
    const second = await service.create({ assistantId: 'a1', isHome: true, title: 'A · 主聊天' })
    assert.equal(first.ok && second.ok, true)
    if (!first.ok || !second.ok) return

    const all = await service.list()
    const homes = all.filter((item) => item.isHome === true && item.assistantId === 'a1')
    assert.equal(homes.length, 1)
    assert.equal(homes[0].id, second.value.id)
    const old = all.find((item) => item.id === first.value.id)
    assert.equal(old?.isHome, undefined)
  })
})

test('isHome：换绑或解绑时自动清除主聊天标记', async () => {
  await withService(async ({ service }) => {
    const home = await service.create({ assistantId: 'a1', isHome: true, title: 'A · 主聊天' })
    assert.equal(home.ok, true)
    if (!home.ok) return

    const switched = await service.setAssistant(home.value.id, 'a2')
    assert.equal(switched.ok, true)
    if (switched.ok) {
      assert.equal(switched.value.isHome, undefined)
    }
  })
})

test('isHome：主聊天标题不被首条消息改写，普通会话仍派生标题', async () => {
  await withService(async ({ service }) => {
    const home = await service.create({ assistantId: 'a1', isHome: true, title: 'A · 主聊天' })
    assert.equal(home.ok, true)
    if (!home.ok) return
    await service.appendMessage(home.value.id, { role: 'user', content: '帮我改个登录页' })
    const afterHome = await service.get(home.value.id)
    assert.equal(afterHome?.title, 'A · 主聊天')

    const topic = await service.create({ assistantId: 'a1' })
    assert.equal(topic.ok, true)
    if (!topic.ok) return
    await service.appendMessage(topic.value.id, { role: 'user', content: '专题第一句' })
    const afterTopic = await service.get(topic.value.id)
    assert.equal(afterTopic?.title, '专题第一句')
  })
})

test('adoptMany：一次收编多条，不动 updatedAt，并清掉 isHome', async () => {
  await withService(async ({ service }) => {
    const first = await service.create({ assistantId: null, title: '无主一' })
    const second = await service.create({ assistantId: null, title: '无主二' })
    const home = await service.create({ assistantId: 'a1', isHome: true, title: '主聊天' })
    assert.equal(first.ok && second.ok && home.ok, true)
    if (!first.ok || !second.ok || !home.ok) return

    const before = (await service.get(second.value.id))?.updatedAt
    const result = await service.adoptMany(
      [first.value.id, second.value.id, home.value.id],
      'builtin'
    )
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value, 3)

    assert.equal((await service.get(first.value.id))?.assistantId, 'builtin')
    assert.equal((await service.get(second.value.id))?.updatedAt, before, '迁移不改排序时间')
    assert.equal((await service.get(home.value.id))?.isHome, undefined, '收编后不再占主聊天位')

    const again = await service.adoptMany([first.value.id], 'builtin')
    assert.equal(again.ok, true)
    if (again.ok) assert.equal(again.value, 0, '幂等：已在目标名下不算改动')
  })
})

test('读出口兜底：历史文件里的 assistantId: null 在内存层补成默认助手', async () => {
  await withService(async ({ dir, reopen }) => {
    const now = '2026-01-01T00:00:00.000Z'
    const legacy = {
      version: 1,
      items: [
        { id: 'c-legacy', title: '旧会话', assistantId: null, createdAt: now, updatedAt: now }
      ]
    }
    await writeFile(join(dir, 'conversations.json'), JSON.stringify(legacy), 'utf8')

    const restarted = reopen()
    const list = await restarted.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].assistantId, DEFAULT_ASSISTANT_ID)
    assert.equal((await restarted.get('c-legacy'))?.assistantId, DEFAULT_ASSISTANT_ID)
  })
})

test('工作区绑定：setWorkspace 写入 / 解绑，clearWorkspace 批量解绑且不动 updatedAt', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({ title: 'A' })
    assert.equal(created.ok, true)
    if (!created.ok) return

    const bound = await service.setWorkspace(created.value.id, 'w-1')
    assert.equal(bound.ok, true)
    if (bound.ok) {
      assert.equal(bound.value.workspaceId, 'w-1')
    }

    const updatedAt = (await service.get(created.value.id))?.updatedAt
    const cleared = await service.clearWorkspace('w-1')
    assert.equal(cleared, 1)
    const after = await service.get(created.value.id)
    assert.equal(after?.workspaceId, null)
    assert.equal(after?.updatedAt, updatedAt, '解绑不该改动排序时间')
  })
})

test('本地文件引用：随用户消息落库并原样读回，超过 6 个拒绝', async () => {
  await withService(async ({ service }) => {
    const created = await service.create({})
    assert.equal(created.ok, true)
    if (!created.ok) return

    const file = { path: '/tmp/a.md', name: 'a.md', sizeBytes: 12, truncated: false }
    const saved = await service.appendMessage(created.value.id, {
      role: 'user',
      content: '看看这个',
      attachedFiles: [file]
    })
    assert.equal(saved.ok, true)
    if (saved.ok) {
      assert.deepEqual(saved.value.attachedFiles, [file])
    }
    const listed = await service.listMessages(created.value.id)
    assert.deepEqual(listed[0].attachedFiles, [file])

    const tooMany = await service.appendMessage(created.value.id, {
      role: 'user',
      content: 'x',
      attachedFiles: Array.from({ length: 7 }, (_item, index) => ({
        path: `/tmp/${index}.md`,
        name: `${index}.md`,
        sizeBytes: 1,
        truncated: false
      }))
    })
    assert.equal(tooMany.ok, false)
    if (!tooMany.ok) {
      assert.deepEqual(tooMany.errors, ['E_TOO_MANY_FILES'])
    }
  })
})
