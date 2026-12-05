// 契约测试：反重力 IPC 的入参校验。
//
// 这组用例存在的直接原因：PR #33 的 P0——`toAntigravityAuthConfig` 把「没传可选字段」
// 当成「类型非法」，于是渲染层只传两三个字段时整单被拒，
// 「保存认证配置 / 保存 Key / 清除 Key」在真窗里 100% 失败。
//
// 校验器的契约必须写成三条，不能揉成一条：
//   1. 省略（键不存在）→ 合法，服务层保留原值；
//   2. 显式 null / 空串 → 合法，服务层按「清空」处理；
//   3. 类型不对 / 超长 → 拒绝整单（半合法请求最容易写出半套配置）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { toAntigravityAuthConfig } from '../validators.ts'

test('省略可选字段是合法的：只传 profileId + authMethod 必须通过', () => {
  const parsed = toAntigravityAuthConfig({ profileId: 'p1', authMethod: 'oauth-personal' })
  assert.ok(parsed, '仅传两个必填字段不该被拒（这就是 P0）')
  assert.equal(parsed?.gcpProject, undefined, '省略要保留「没传」而不是落成 null')
  assert.equal(parsed?.gcpLocation, undefined)
  assert.equal(parsed?.apiKey, undefined)
  assert.equal(parsed?.label, undefined)
})

test('部分传参：传几个就识别几个，其余仍是 undefined', () => {
  const parsed = toAntigravityAuthConfig({
    profileId: 'p1',
    authMethod: 'gemini-api-key',
    apiKey: 'AIza-key'
  })
  assert.ok(parsed)
  assert.equal(parsed?.apiKey, 'AIza-key')
  assert.equal(parsed?.gcpProject, undefined)
  assert.equal(parsed?.label, undefined)
})

test('显式 null 与空串都保留原样（服务层据此判定「清空」）', () => {
  const nulled = toAntigravityAuthConfig({
    profileId: 'p1',
    authMethod: 'oauth-business',
    gcpProject: null,
    gcpLocation: null
  })
  assert.ok(nulled)
  assert.equal(nulled?.gcpProject, null)
  assert.equal(nulled?.gcpLocation, null)

  const cleared = toAntigravityAuthConfig({ profileId: 'p1', authMethod: 'gemini-api-key', apiKey: '' })
  assert.ok(cleared)
  assert.equal(cleared?.apiKey, '', '空串是「显式清空」的信号，不能被当成省略')
})

test('类型非法拒绝整单：数字 / 布尔 / 对象 / 超长字符串', () => {
  for (const bad of [
    { profileId: 'p1', authMethod: 'oauth-personal', label: 42 },
    { profileId: 'p1', authMethod: 'oauth-personal', apiKey: false },
    { profileId: 'p1', authMethod: 'oauth-personal', gcpProject: { id: 'x' } },
    { profileId: 'p1', authMethod: 'oauth-personal', gcpLocation: 'x'.repeat(5000) },
    { profileId: 'p1', authMethod: 'oauth-personal', apiKey: ['a'] }
  ]) {
    assert.equal(toAntigravityAuthConfig(bad), null, `${JSON.stringify(bad).slice(0, 60)} 应该被拒`)
  }
})

test('必填字段缺失 / 非法都拒', () => {
  assert.equal(toAntigravityAuthConfig(null), null)
  assert.equal(toAntigravityAuthConfig('text'), null)
  assert.equal(toAntigravityAuthConfig({}), null)
  assert.equal(toAntigravityAuthConfig({ authMethod: 'oauth-personal' }), null)
  assert.equal(toAntigravityAuthConfig({ profileId: 'p1' }), null)
  // 认证方式必须在白名单里。
  assert.equal(toAntigravityAuthConfig({ profileId: 'p1', authMethod: 'password' }), null)
  // profileId 会被拼进目录名与文件名。
  assert.equal(toAntigravityAuthConfig({ profileId: '../evil', authMethod: 'oauth-personal' }), null)
})

test('四种认证方式都识别', () => {
  for (const method of ['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform']) {
    assert.ok(toAntigravityAuthConfig({ profileId: 'p1', authMethod: method }), `${method} 应该通过`)
  }
})

test('共享契约里 apiKey 的三种语义有注释锁住（防止后人再揉回一条）', () => {
  const ipc = readFileSync(new URL('../../../shared/types/ipc.ts', import.meta.url), 'utf8')
  const at = ipc.indexOf('export interface AntigravityAuthConfigRequest')
  assert.ok(at > 0)
  const block = ipc.slice(at, at + 900)
  assert.match(block, /省略 → 保留原值/, '契约必须写清「省略 = 保留」')
  assert.match(block, /显式清除/, '契约必须写清「空串 = 清除」')
})


