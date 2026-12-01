// 契约测试：CLI 适配配置的形状与校验。
//
// 这些断言固定的是「配置写错了会被发现」，不是「某一行代码长什么样」。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AGENT_CATALOG, DEFAULT_AGENT_ID, findAgentConfig } from '../catalog.ts'
import {
  PROMPT_DISPOSALS,
  PROMPT_INJECTION_MODES,
  validateAgentLaunchConfig,
  type AgentLaunchConfig
} from '../types.ts'

function validConfig(over: Partial<AgentLaunchConfig> = {}): AgentLaunchConfig {
  return {
    id: 'probe',
    detectCmd: 'probe',
    launchCmd: 'probe --yes',
    promptInjectionMode: 'argv',
    expectedProcess: 'probe',
    ...over
  }
}

test('投递结果必须是四态：少一态就会把「不知情」当成「成功」', () => {
  assert.deepEqual([...PROMPT_DISPOSALS].sort(), [
    'handed-to-terminal',
    'journaled',
    'not-delivered',
    'unconfirmed'
  ])
})

test('注入方式固定为六档，顺序即优先顺序', () => {
  assert.equal(PROMPT_INJECTION_MODES.length, 6)
  assert.equal(PROMPT_INJECTION_MODES[0], 'argv')
  assert.equal(PROMPT_INJECTION_MODES[PROMPT_INJECTION_MODES.length - 1], 'hermes-query')
})

test('合法配置通过校验', () => {
  assert.deepEqual(validateAgentLaunchConfig(validConfig()).ok, true)
})

test('id 必须是小写字母开头的短横线标识', () => {
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ id: 'Bad_Id' })).ok, false)
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ id: '' })).ok, false)
  // 起手数字也不合法：它会被当成版本号之类的歧义前缀
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ id: '1st' })).ok, false)
})

test('空白的启动命令会被拒绝，而不是留到运行时才炸', () => {
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ launchCmd: '   ' })).ok, false)
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ detectCmd: '' })).ok, false)
  assert.deepEqual(validateAgentLaunchConfig(validConfig({ expectedProcess: '' })).ok, false)
})

test('非法注入方式被拒绝', () => {
  const bad = validConfig()
  // 故意绕过类型：配置可能来自外部文件，运行时仍需校验
  const patched = { ...bad, promptInjectionMode: 'magic' } as unknown as AgentLaunchConfig
  assert.deepEqual(validateAgentLaunchConfig(patched).ok, false)
})

test('内置清单里每一份配置本身都合法', () => {
  for (const config of AGENT_CATALOG) {
    const result = validateAgentLaunchConfig(config)
    assert.deepEqual(result.ok, true, `${config.id} 配置不合法`)
  }
})

test('Command Code 的适配必须带上两处易错细节', () => {
  const config = findAgentConfig('command-code')
  assert.ok(config, 'Command Code 必须在清单里')
  // argv 是最省事的一档；换成 stdin-after-start 会引入整套等待就绪的时序处理
  assert.equal(config?.promptInjectionMode, 'argv')
  // 不带 --trust，首次启动的信任菜单会吃掉注入的任务文本
  assert.equal(config?.trustFlag, '--trust')
  assert.ok(config?.launchCmd.includes('--trust'))
  // Windows 上只有 .cmd，PTY 要求真可执行文件
  assert.equal(config?.needsWinShim, true)
})

test('默认 CLI 必须能在清单里找到', () => {
  assert.ok(findAgentConfig(DEFAULT_AGENT_ID))
})

test('找不到的 id 返回 undefined 而不是抛错', () => {
  assert.equal(findAgentConfig('not-adapted-yet'), undefined)
})
