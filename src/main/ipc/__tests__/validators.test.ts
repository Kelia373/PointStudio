// 契约测试：IPC 边界的运行时校验。
//
// 这些函数此前散在五个 handler 文件里（各自复制同一份 UUID 正则），
// 一行都测不到。抽到无 electron 依赖的模块后即可直接测。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  isAgentRunRequest,
  isAssistantDraft,
  isChatSendRequest,
  isConversationModelPatch,
  isCreateConversationRequest,
  isMessageImages,
  isProviderSettingsDraft,
  isSaveProviderAccountRequest,
  isUsageRange,
  isUuid,
  isWorkspaceImportPath
} from '../validators.ts'

const UUID = '123e4567-e89b-12d3-a456-426614174000'

test('isUuid：接受标准 UUID（大小写不敏感），拒绝其它', () => {
  assert.equal(isUuid(UUID), true)
  assert.equal(isUuid(UUID.toUpperCase()), true)
  for (const value of ['', 'abc', UUID + 'x', '123e4567-e89b-12d3-a456-42661417400', 42, null, undefined]) {
    assert.equal(isUuid(value), false, String(value))
  }
})

test('isChatSendRequest：id/conversationId 必须是 UUID，text 长度受限', () => {
  assert.equal(isChatSendRequest({ id: UUID, conversationId: UUID, text: '你好' }), true)
  assert.equal(isChatSendRequest({ id: 'x', conversationId: UUID, text: '你好' }), false)
  assert.equal(isChatSendRequest({ id: UUID, conversationId: 'x', text: '你好' }), false)
  assert.equal(isChatSendRequest({ id: UUID, conversationId: UUID, text: 42 }), false)
  assert.equal(isChatSendRequest(null), false)
})

test('isChatSendRequest：超长文本被拒（防一次塞爆上下文）', () => {
  const long = 'x'.repeat(8001)
  assert.equal(isChatSendRequest({ id: UUID, conversationId: UUID, text: long }), false)
})

test('isCreateConversationRequest：缺省允许，title 必须是字符串', () => {
  assert.equal(isCreateConversationRequest(undefined), true)
  assert.equal(isCreateConversationRequest({}), true)
  assert.equal(isCreateConversationRequest({ title: '标题' }), true)
  assert.equal(isCreateConversationRequest({ title: 1 }), false)
  assert.equal(isCreateConversationRequest('x'), false)
})

test('isAssistantDraft：name 必填，可选字段类型要对', () => {
  assert.equal(isAssistantDraft({ name: '助手' }), true)
  assert.equal(isAssistantDraft({ name: '助手', modelId: null }), true)
  assert.equal(isAssistantDraft({ name: 1 }), false)
  assert.equal(isAssistantDraft({}), false)
  assert.equal(isAssistantDraft({ name: 'a', systemPrompt: 2 }), false)
  assert.equal(isAssistantDraft({ name: 'a', params: 'x' }), false)
})

test('isProviderSettingsDraft：apiKey 可省，params 只认数字字段', () => {
  assert.equal(isProviderSettingsDraft({ providerId: 'ollama' }), true)
  assert.equal(isProviderSettingsDraft({ apiKey: 'k', params: { temperature: 0.2 } }), true)
  assert.equal(isProviderSettingsDraft({ providerId: 'openai' }), false)
  assert.equal(isProviderSettingsDraft({ params: { temperature: '热' } }), false)
  assert.equal(isProviderSettingsDraft(null), false)
})

test('isAgentRunRequest：goal 非空，confirmedStepIds 只能是字符串数组', () => {
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事' }), true)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', confirmedStepIds: ['1'] }), true)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '   ' }), false)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', confirmedStepIds: [1] }), false)
  assert.equal(isAgentRunRequest({ id: 'x', goal: '做事' }), false)
})

test('isWorkspaceImportPath：只接受非空字符串', () => {
  assert.equal(isWorkspaceImportPath('D:/a/b.md'), true)
  assert.equal(isWorkspaceImportPath('   '), false)
  assert.equal(isWorkspaceImportPath(42), false)
  assert.equal(isWorkspaceImportPath(null), false)
})

test('isAssistantDraft：enabled 可选，但给了就必须是布尔', () => {
  assert.equal(isAssistantDraft({ name: 'x' }), true)
  assert.equal(isAssistantDraft({ name: 'x', enabled: true }), true)
  assert.equal(isAssistantDraft({ name: 'x', enabled: false }), true)
  assert.equal(isAssistantDraft({ name: 'x', enabled: 'no' }), false)
  assert.equal(isAssistantDraft({ name: 'x', enabled: 0 }), false)
})

test('isAssistantDraft：permissionMode 只认五档，avatar 只认字符串或 null', () => {
  assert.equal(isAssistantDraft({ name: 'x', permissionMode: 'smart' }), true)
  assert.equal(isAssistantDraft({ name: 'x', permissionMode: 'full-access' }), true)
  assert.equal(isAssistantDraft({ name: 'x', permissionMode: 'root' }), false)
  assert.equal(isAssistantDraft({ name: 'x', permissionMode: 1 }), false)
  assert.equal(isAssistantDraft({ name: 'x', avatar: 'fox' }), true)
  assert.equal(isAssistantDraft({ name: 'x', avatar: null }), true)
  assert.equal(isAssistantDraft({ name: 'x', avatar: 2 }), false)
})

test('isAgentRunRequest：permissionMode 只认五档，缺省允许', () => {
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', permissionMode: 'ask' }), true)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', permissionMode: 'full-access' }), true)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', permissionMode: 'root' }), false)
  assert.equal(isAgentRunRequest({ id: UUID, goal: '做事', permissionMode: 1 }), false)
})

test('isSaveProviderAccountRequest：形状校验，非法 providerId / protocol 拒绝', () => {
  assert.equal(
    isSaveProviderAccountRequest({
      providerId: 'opencode-go',
      protocol: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1'
    }),
    true
  )
  assert.equal(isSaveProviderAccountRequest(null), false)
  assert.equal(isSaveProviderAccountRequest({ providerId: 'Bad Id', baseUrl: 'https://x/v1' }), false)
  assert.equal(
    isSaveProviderAccountRequest({ providerId: 'deepseek', protocol: 'nope', baseUrl: 'https://x/v1' }),
    false
  )
  assert.equal(
    isSaveProviderAccountRequest({ providerId: 'deepseek', baseUrl: 'https://x/v1', params: { temperature: 'x' } }),
    false
  )
})

test('isUsageRange：只认四档时间窗', () => {
  assert.equal(isUsageRange('today'), true)
  assert.equal(isUsageRange('7d'), true)
  assert.equal(isUsageRange('30d'), true)
  assert.equal(isUsageRange('all'), true)
  assert.equal(isUsageRange('1y'), false)
  assert.equal(isUsageRange(null), false)
})

test('effort 参数：合法五档通过，非法值被拒', () => {
  assert.equal(isConversationModelPatch({ params: { effort: 'xhigh' } }), true)
  assert.equal(isConversationModelPatch({ params: { effort: null } }), true)
  assert.equal(isConversationModelPatch({ params: { effort: 'ultra' } }), false)
  assert.equal(
    isAssistantDraft({ name: 'A', params: { effort: 'max' } }),
    true
  )
  assert.equal(
    isAssistantDraft({ name: 'A', params: { effort: 'huge' } }),
    false
  )
})

test('isCreateConversationRequest：groupId 可选，给了必须是字符串或 null', () => {
  assert.equal(isCreateConversationRequest({ groupId: 'g-1' }), true)
  assert.equal(isCreateConversationRequest({ groupId: null }), true)
  assert.equal(isCreateConversationRequest({ groupId: 42 }), false)
})

test('isChatSendRequest：assistantId 可选，给了必须是字符串或 null', () => {
  const base = {
    id: '11111111-1111-4111-8111-111111111111',
    conversationId: '22222222-2222-4222-8222-222222222222',
    text: 'hi'
  }
  assert.equal(isChatSendRequest(base), true)
  assert.equal(isChatSendRequest({ ...base, assistantId: 'agent-b' }), true)
  assert.equal(isChatSendRequest({ ...base, assistantId: null }), true)
  assert.equal(isChatSendRequest({ ...base, assistantId: 42 }), false)
})

test('isCreateConversationRequest：isHome 必须与 assistantId 成对且不是小组', () => {
  assert.equal(isCreateConversationRequest({ isHome: true, assistantId: 'a1' }), true)
  assert.equal(isCreateConversationRequest({ isHome: true }), false)
  assert.equal(
    isCreateConversationRequest({ isHome: true, assistantId: 'a1', groupId: 'g1' }),
    false
  )
  assert.equal(isCreateConversationRequest({ isHome: 'yes', assistantId: 'a1' }), false)
})
test('isMessageImages：数量 / UUID / MIME 白名单 / sizeBytes 逐项拦', () => {
  const ok = { id: '11111111-1111-4111-8111-111111111111', mimeType: 'image/png', name: 'a.png', sizeBytes: 12 }
  assert.equal(isMessageImages([ok]), true)
  assert.equal(isMessageImages([]), false, '空数组不算合法 images')
  assert.equal(isMessageImages([{ ...ok, mimeType: 'image/svg+xml' }]), false)
  assert.equal(isMessageImages([{ ...ok, id: '../../x' }]), false)
  assert.equal(isMessageImages([{ ...ok, sizeBytes: 0 }]), false)
  assert.equal(
    isMessageImages(Array.from({ length: 7 }, () => ok)),
    false,
    '单条最多 6 张'
  )
})

test('isChatSendRequest：纯图消息允许无文字，纯文字无图也照旧', () => {
  const images = [{ id: '11111111-1111-4111-8111-111111111111', mimeType: 'image/png', name: 'a.png', sizeBytes: 12 }]
  const base = {
    id: '22222222-2222-4222-8222-222222222222',
    conversationId: '33333333-3333-4333-8333-333333333333'
  }
  assert.equal(isChatSendRequest({ ...base, text: 'hi' }), true)
  assert.equal(isChatSendRequest({ ...base, text: '', images }), true)
  assert.equal(isChatSendRequest({ ...base, text: '' }), false, '既没字也没图要拒')
  assert.equal(isChatSendRequest({ ...base, text: 'hi', images: [{ ...images[0], mimeType: 'x' }] }), false)
})

test('isChatSendRequest：localFilePaths 可选、最多 6 个、必须是非空字符串', () => {
  const base = { id: UUID, conversationId: UUID, text: 'x' }
  assert.equal(isChatSendRequest({ ...base, localFilePaths: ['C:\\a.md'] }), true)
  assert.equal(isChatSendRequest({ ...base, localFilePaths: [] }), true)
  assert.equal(isChatSendRequest({ ...base, localFilePaths: [''] }), false)
  assert.equal(isChatSendRequest({ ...base, localFilePaths: [42] }), false)
  assert.equal(
    isChatSendRequest({ ...base, localFilePaths: Array.from({ length: 7 }, (_i, n) => `/f${n}.md`) }),
    false
  )
})

test('isChatSendRequest：只附带本地文件、不打字也放行', () => {
  assert.equal(
    isChatSendRequest({ id: UUID, conversationId: UUID, text: '', localFilePaths: ['/w/a.md'] }),
    true
  )
  assert.equal(isChatSendRequest({ id: UUID, conversationId: UUID, text: '' }), false)
})
