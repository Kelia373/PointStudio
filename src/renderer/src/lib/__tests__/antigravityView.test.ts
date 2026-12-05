// 契约测试：运行时状态 → 界面文案的映射。
//
// 这一层最容易写成「到处 if」，写进去就没法穷举。这里把四种状态、账号摘要
// 与「可用」判定一起锁住。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  describeActiveAccount,
  describeRuntime,
  isAccountReady,
  runtimeSourceLabel
} from '../antigravityView.ts'
import type {
  AntigravityProfileDto,
  AntigravityRuntimeDto,
  AntigravityStatusDto
} from '../../../../shared/types/ipc.ts'

function runtime(overrides: Partial<AntigravityRuntimeDto> = {}): AntigravityRuntimeDto {
  return {
    installed: true,
    source: 'managed',
    version: '1.5.2',
    executablePath: 'C:\\runtimes\\1.5.2\\agy_acp_server.exe',
    verified: true,
    lastError: null,
    ...overrides
  }
}

function profile(overrides: Partial<AntigravityProfileDto> = {}): AntigravityProfileDto {
  return {
    id: 'p1',
    label: '工作号',
    email: null,
    authMethod: 'oauth-personal',
    signedIn: false,
    gcpProject: null,
    gcpLocation: null,
    hasApiKey: false,
    apiKeyHint: null,
    planLabel: null,
    lastVerifiedAt: null,
    lastError: null,
    quotas: [],
    quotaSource: 'unavailable',
    ...overrides
  }
}

function status(items: AntigravityProfileDto[], activeProfileId: string | null): AntigravityStatusDto {
  return {
    runtime: runtime(),
    activeProfileId,
    profiles: items,
    authFlow: {
      profileId: null,
      phase: 'idle',
      authUrl: null,
      message: null,
      startedAt: null
    }
  }
}

test('读取中：status 还没到时给中性胶囊，不假装已就绪', () => {
  const pill = describeRuntime(null)
  assert.equal(pill.label, '读取中')
  assert.equal(pill.tone, 'off')
  assert.equal(pill.detail, null)
})

test('未安装：胶囊是「未安装」，并给下一步动作', () => {
  const pill = describeRuntime(
    runtime({ installed: false, verified: false, version: null, executablePath: null })
  )
  assert.equal(pill.label, '未安装')
  assert.equal(pill.tone, 'off')
  assert.match(pill.detail ?? '', /一键下载安装/)
})

test('装了没验活：必须显示「异常」，不能让人以为能用', () => {
  const pill = describeRuntime(runtime({ verified: false, lastError: 'initialize 超时' }))
  assert.equal(pill.label, '异常')
  assert.equal(pill.tone, 'warn')
  assert.equal(pill.detail, 'initialize 超时')
})

test('装好且验活：显示「已就绪 v版本」，版本缺失时只说已就绪', () => {
  assert.equal(describeRuntime(runtime()).label, '已就绪 v1.5.2')
  assert.equal(describeRuntime(runtime()).tone, 'ok')
  assert.equal(describeRuntime(runtime({ version: null })).label, '已就绪')
})

test('来源文案与 DTO 的四种 source 一一对应', () => {
  assert.equal(runtimeSourceLabel('managed'), 'PointStudio 托管安装')
  assert.equal(runtimeSourceLabel('path'), '系统 PATH')
  assert.equal(runtimeSourceLabel('custom'), '自定义路径')
  assert.equal(runtimeSourceLabel('missing'), '未找到')
})

test('账号摘要：无账号 / 已登录 / 未登录三种说法不混', () => {
  assert.equal(describeActiveAccount(null), '读取中…')
  assert.equal(describeActiveAccount(status([], null)), '还没有隔离账号')
  assert.equal(
    describeActiveAccount(status([profile({ signedIn: true, email: 'me@example.com' })], 'p1')),
    '已登录 me@example.com'
  )
  assert.equal(
    describeActiveAccount(status([profile({ signedIn: true, email: null })], 'p1')),
    '已登录'
  )
  assert.equal(
    describeActiveAccount(status([profile({ label: '工作号' })], 'p1')),
    '工作号 · 未登录'
  )
})

test('「可用」判定：登录过或配过 Key 才算；没有激活账号一律不算', () => {
  assert.equal(isAccountReady(null), false)
  assert.equal(isAccountReady(status([profile()], 'p1')), false)
  assert.equal(isAccountReady(status([profile({ hasApiKey: true })], 'p1')), true)
  assert.equal(isAccountReady(status([profile({ signedIn: true })], 'p1')), true)
  // 激活 id 指不到任何账号时不能算可用。
  assert.equal(isAccountReady(status([profile({ signedIn: true })], 'missing')), false)
})
