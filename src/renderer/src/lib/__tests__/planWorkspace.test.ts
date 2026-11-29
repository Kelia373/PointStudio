// 契约测试：计划续跑时的工作区解析（防「选完工作区还死循环」回归）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { resolveRunWorkspaceId } from '../planWorkspace.ts'

test('显式 override 优先：刚绑定的工作区能立刻用于续跑', () => {
  assert.equal(resolveRunWorkspaceId('w-new', null), 'w-new')
  assert.equal(resolveRunWorkspaceId('w-new', 'w-old'), 'w-new')
})

test('override 为空串或 null 时视为「明确不绑」，不再回落到会话旧值', () => {
  assert.equal(resolveRunWorkspaceId(null, 'w-old'), null)
  assert.equal(resolveRunWorkspaceId('', 'w-old'), null)
})

test('不传 override 时回落到会话当前值', () => {
  assert.equal(resolveRunWorkspaceId(undefined, 'w-cur'), 'w-cur')
  assert.equal(resolveRunWorkspaceId(undefined, null), null)
  assert.equal(resolveRunWorkspaceId(undefined, undefined), null)
  assert.equal(resolveRunWorkspaceId(undefined, ''), null)
})
