// 契约测试：设置导航（AI Agent 组 Orca 化后的结构、兼容映射与搜索）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SETTINGS_SECTION,
  LEGACY_SECTION_ALIASES,
  SETTINGS_GROUPS,
  filterSettingsGroups,
  findSettingsSection,
  normalizeSettingsSectionId
} from '../settingsNav.ts'

test('严格 6 个一级分组，order 1..6 且顺序稳定', () => {
  assert.equal(SETTINGS_GROUPS.length, 6)
  assert.deepEqual(
    SETTINGS_GROUPS.map((group) => group.order),
    [1, 2, 3, 4, 5, 6]
  )
  assert.deepEqual(
    SETTINGS_GROUPS.map((group) => group.id),
    ['ai-agent', 'basic', 'workflow', 'interface', 'experimental', 'privacy-security']
  )
})

test('AI Agent 组：代理 → AI 提供商账户 → 路由 → MCP → Skills → 记忆 → 用量', () => {
  const group = SETTINGS_GROUPS.find((item) => item.id === 'ai-agent')!
  assert.deepEqual(
    group.sections.map((item) => item.id),
    ['agents', 'provider-accounts', 'routing', 'mcp', 'skills', 'memory-rag', 'usage']
  )
  assert.equal(group.sections[0]!.label, '代理')
  assert.equal(group.sections[1]!.label, 'AI 提供商账户')
})

test('AI Agent 组不再有默认模型 / 模型服务 / 本地模型三页', () => {
  const group = SETTINGS_GROUPS.find((item) => item.id === 'ai-agent')!
  const ids = group.sections.map((item) => item.id)
  for (const dead of ['default-models', 'model-services', 'local-models']) {
    assert.equal(ids.includes(dead as never), false, `${dead} 必须从导航里消失`)
  }
  // 整棵树里也不该还有这三个 id。
  const all = SETTINGS_GROUPS.flatMap((item) => item.sections.map((entry) => entry.id))
  for (const dead of ['default-models', 'model-services', 'local-models']) {
    assert.equal(all.includes(dead as never), false)
  }
})

test('默认落点是 AI 提供商账户（不是代理：用户多数时候来配账号）', () => {
  assert.equal(DEFAULT_SETTINGS_SECTION, 'provider-accounts')
  assert.equal(findSettingsSection(undefined).id, 'provider-accounts')
  assert.equal(findSettingsSection(null).id, 'provider-accounts')
})

test('旧 id 兼容映射：三个下线页一律导向 AI 提供商账户', () => {
  assert.deepEqual(LEGACY_SECTION_ALIASES, {
    'default-models': 'provider-accounts',
    'model-services': 'provider-accounts',
    'local-models': 'provider-accounts'
  })
  for (const legacy of ['default-models', 'model-services', 'local-models']) {
    assert.equal(normalizeSettingsSectionId(legacy), 'provider-accounts')
    // findSettingsSection 也要走同一条映射：底边栏入口不能断链。
    assert.equal(findSettingsSection(legacy).id, 'provider-accounts')
    assert.equal(findSettingsSection(legacy).label, 'AI 提供商账户')
  }
})

test('findSettingsSection：未知 id 回退默认模块；合法 id 原样返回', () => {
  assert.equal(findSettingsSection('mcp').label, 'MCP')
  assert.equal(findSettingsSection('agents').label, '代理')
  assert.equal(findSettingsSection('provider-accounts').label, 'AI 提供商账户')
  assert.equal(findSettingsSection('not-a-section').id, DEFAULT_SETTINGS_SECTION)
})

test('基本设置里不再有重复的「显示」；外观归界面、备份归隐私', () => {
  const basic = SETTINGS_GROUPS.find((group) => group.id === 'basic')!
  assert.equal(basic.sections.some((item) => item.label === '显示'), false)

  const interfaceGroup = SETTINGS_GROUPS.find((group) => group.id === 'interface')!
  assert.ok(interfaceGroup.sections.some((item) => item.id === 'appearance'))

  const privacy = SETTINGS_GROUPS.find((group) => group.id === 'privacy-security')!
  assert.ok(privacy.sections.some((item) => item.id === 'data-backup'))
})

test('搜索：空关键字返回完整 6 组', () => {
  assert.equal(filterSettingsGroups('').length, 6)
  assert.equal(filterSettingsGroups('   ').length, 6)
})

test('搜索：按二级名称/描述过滤，命中分组名时保留整组', () => {
  const accounts = filterSettingsGroups('提供商账户')
  assert.equal(accounts.length, 1)
  assert.deepEqual(
    accounts[0]!.sections.map((item) => item.id),
    ['provider-accounts']
  )

  // 「代理」是歧义词（basic 组里还有网络代理 proxy），
  // 所以按它的描述「管理外部智能体运行时」搜索，结果必须唯一落到 agents。
  const agents = filterSettingsGroups('智能体运行时')
  assert.equal(agents.length, 1)
  assert.deepEqual(
    agents[0]!.sections.map((item) => item.id),
    ['agents']
  )
  // 而字面「代理」会同时命中代理与网络代理——这是正确行为，不是 bug。
  const byLabel = filterSettingsGroups('代理').flatMap((group) =>
    group.sections.map((item) => item.id)
  )
  assert.deepEqual(byLabel.sort(), ['agents', 'proxy'])

  const browser = filterSettingsGroups('浏览器')
  assert.equal(browser.length, 1)
  assert.deepEqual(
    browser[0]!.sections.map((item) => item.id),
    ['browser']
  )

  const groupHit = filterSettingsGroups('隐私和安全')
  assert.equal(groupHit.length, 1)
  assert.equal(groupHit[0]!.sections.length, 3)
})

test('搜索：无结果返回空数组，不伪造占位', () => {
  assert.deepEqual(filterSettingsGroups('绝对不存在的设置'), [])
})
