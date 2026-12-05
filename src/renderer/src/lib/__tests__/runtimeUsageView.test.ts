// 运行时用量视图模型的契约测试。
//
// 这一层的失败模式不是「算错了」，而是「算得太好看」：
// 1. 上游给的是「已用」，界面按「剩余」展示时没翻过来 —— 用户看到 95% 还剩 5%,
//    以为额度很足，实际已经快没了；
// 2. Antigravity 官方 ACP 现在给不出配额，于是有人先塞一个 78% 让界面别空着 ——
//    这就是假数据，必须被断言挡住；
// 3. 余额型的服务商被硬画一根进度条 —— 余额是绝对金额，画成百分比就是编造；
// 4. 一个 Key 都没配时浮层是空的，用户不知道去哪儿配。
//
// 所以下面的断言一半在验算，一半在「验它没有编」。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildRuntimeUsageSummary,
  formatTokenCount,
  resolveQuotaPercent,
  resolveQuotaTone,
  type BuildRuntimeUsageInput
} from '../runtimeUsageView.ts'
import type {
  AntigravityProfileDto,
  AntigravityStatusDto,
  ProviderAccountViewDto,
  UsageLedgerSummaryDto
} from '../../../../shared/types/ipc.ts'

const NOW = Date.parse('2026-02-01T12:00:00.000Z')

function account(overrides: Partial<ProviderAccountViewDto> = {}): ProviderAccountViewDto {
  return {
    providerId: 'deepseek',
    protocol: 'deepseek',
    hasKey: true,
    maskedKey: 'sk-••••1f2e',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    updatedAt: '2026-01-20T00:00:00.000Z',
    ...overrides
  }
}

function ledger(overrides: Partial<UsageLedgerSummaryDto> = {}): UsageLedgerSummaryDto {
  return {
    range: 'today',
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalCacheHitTokens: 0,
    totalTokens: 0,
    byProvider: [],
    byAssistant: [],
    ...overrides
  }
}

function profile(overrides: Partial<AntigravityProfileDto> = {}): AntigravityProfileDto {
  return {
    id: 'p1',
    label: '主账号',
    email: 'owner@example.com',
    authMethod: 'oauth-personal',
    signedIn: true,
    gcpProject: null,
    gcpLocation: null,
    hasApiKey: false,
    apiKeyHint: null,
    planLabel: 'Pro',
    lastVerifiedAt: '2026-02-01T11:58:00.000Z',
    lastError: null,
    quotas: [],
    quotaSource: 'unavailable',
    ...overrides
  }
}

function antigravity(overrides: Partial<AntigravityStatusDto> = {}): AntigravityStatusDto {
  return {
    runtime: {
      installed: true,
      source: 'managed',
      version: '1.4.0',
      executablePath: 'C:/agy/agy.exe',
      verified: true,
      lastError: null
    },
    activeProfileId: 'p1',
    profiles: [profile()],
    authFlow: {
      profileId: null,
      phase: 'idle',
      authUrl: null,
      message: null,
      startedAt: null
    },
    ...overrides
  }
}

function input(overrides: Partial<BuildRuntimeUsageInput> = {}): BuildRuntimeUsageInput {
  return {
    antigravity: null,
    accounts: [],
    usages: {},
    ledgerToday: ledger(),
    ledger7d: ledger({ range: '7d' }),
    cliStatus: null,
    direction: 'remaining',
    nowMs: NOW,
    ...overrides
  }
}

// ---------------------------------------------------------------- 纯换算

test('formatTokenCount：千分以下原样，k 与 M 各保留合理位数', () => {
  assert.equal(formatTokenCount(0), '0')
  assert.equal(formatTokenCount(412), '412')
  assert.equal(formatTokenCount(1000), '1k')
  assert.equal(formatTokenCount(12_600), '12.6k')
  assert.equal(formatTokenCount(412_600), '412.6k')
  assert.equal(formatTokenCount(2_380_000), '2.38M')
  // 负数与非有限值不许吐 NaN：它们在界面上会变成「NaN tokens」
  assert.equal(formatTokenCount(-5), '0')
  assert.equal(formatTokenCount(Number.NaN), '0')
})

test('resolveQuotaPercent：入参是「已用」，两个方向都要翻对', () => {
  // 上游语义（已用 30%）→ 剩余 70%
  assert.equal(resolveQuotaPercent(30, 'remaining'), 70)
  assert.equal(resolveQuotaPercent(30, 'used'), 30)
  // 边界：0 已用 = 100 剩余；100 已用 = 0 剩余
  assert.equal(resolveQuotaPercent(0, 'remaining'), 100)
  assert.equal(resolveQuotaPercent(0, 'used'), 0)
  assert.equal(resolveQuotaPercent(100, 'remaining'), 0)
  assert.equal(resolveQuotaPercent(100, 'used'), 100)
  // 超界必须 clamp：上游有时会吐 102 或 -1
  assert.equal(resolveQuotaPercent(102, 'used'), 100)
  assert.equal(resolveQuotaPercent(102, 'remaining'), 0)
  assert.equal(resolveQuotaPercent(-1, 'used'), 0)
  assert.equal(resolveQuotaPercent(-1, 'remaining'), 100)
  assert.equal(resolveQuotaPercent(Number.NaN, 'remaining'), 100)
})

test('resolveQuotaTone：按真实剩余分级，阈值边界不能飘', () => {
  // 已用 81% → 剩 19% → 红
  assert.equal(resolveQuotaTone(81), 'red')
  assert.equal(resolveQuotaTone(100), 'red')
  // 已用 80% → 剩 20%，还不算红（<20 才红）
  assert.equal(resolveQuotaTone(80), 'amber')
  // 已用 66% → 剩 34% → 琥珀
  assert.equal(resolveQuotaTone(66), 'amber')
  // 已用 65% → 剩 35%，退出琥珀
  assert.equal(resolveQuotaTone(65), 'accent')
  // 已用 25% → 剩 75% → 绿
  assert.equal(resolveQuotaTone(25), 'green')
  assert.equal(resolveQuotaTone(0), 'green')
  // 已用 26% → 剩 74%，还差一点点才绿
  assert.equal(resolveQuotaTone(26), 'accent')
})

// ---------------------------------------------------------------- Antigravity

test('Antigravity 已登录：如实展示邮箱与账号数，配额为空时绝不编百分比', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      antigravity: antigravity({
        profiles: [
          profile(),
          profile({ id: 'p2', label: '备用', email: 'alt@example.com' }),
          profile({ id: 'p3', label: '未登录小号', email: null, signedIn: false })
        ]
      })
    })
  )

  const card = summary.providers.find((item) => item.id === 'antigravity')!
  assert.equal(card.connected, true)
  // 官方 ACP 未开放配额：没有条，就没有条
  assert.equal(card.barPercent, null)
  assert.equal(card.quotas.length, 0)
  // 诚实说明必须提「未开放配额查询」，不能只说「正常」
  assert.match(card.honestNotice ?? '', /配额查询/)
  // 账号识别文本来自真实 email
  assert.equal(card.accountTitle, 'owner@example.com')
  // 备选账号只列「非当前」的两个
  assert.deepEqual(
    card.savedAccounts.map((item) => [item.id, item.signedIn, item.active]),
    [
      ['p2', true, false],
      ['p3', false, false]
    ]
  )
  // 未登录的账号不可切换：切过去没有可用凭据
  assert.equal(card.savedAccounts[1]!.canSwitch, false)
})

test('Antigravity 有真实配额条时按原型渲染进度条（预留分支必须真的能用）', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      antigravity: antigravity({
        profiles: [
          profile({
            quotaSource: 'official-acp',
            quotas: [
              { id: 'q1', label: '5h 滚动', remainingPercent: 30, resetAt: '2026-02-01T15:00:00.000Z' },
              { id: 'q2', label: '每周', remainingPercent: 82, resetAt: null }
            ]
          })
        ]
      }),
      direction: 'remaining'
    })
  )

  const card = summary.providers.find((item) => item.id === 'antigravity')!
  // 首根是主指标：剩 30% → 显示 30%
  assert.equal(card.barPercent, 30)
  assert.equal(card.heroText, '30%')
  // 剩 30% 落在 20~35 区间 → 琥珀
  assert.equal(card.barTone, 'amber')
  // 视图模型里的 usedPercent 是「已用」：剩 30% → 已用 70%
  assert.equal(card.quotas[0]!.usedPercent, 70)
  assert.equal(card.quotas[1]!.usedPercent, 18)
  // 有真实配额就不该再挂诚实提示
  assert.equal(card.honestNotice, null)
  // 重置时间要说人话，不能是裸 ISO
  assert.match(card.quotas[0]!.resetText ?? '', /小时后重置/)
})

test('Antigravity 未安装：connected=false，且说明指向安装而不是配额', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      antigravity: antigravity({
        runtime: {
          installed: false,
          source: 'missing',
          version: null,
          executablePath: null,
          verified: false,
          lastError: null
        },
        activeProfileId: null,
        profiles: []
      })
    })
  )
  const card = summary.providers.find((item) => item.id === 'antigravity')!
  assert.equal(card.connected, false)
  assert.equal(card.heroText, '未安装')
  assert.equal(card.heroTone, 'muted')
  assert.equal(card.barPercent, null)
  assert.match(card.honestNotice ?? '', /安装/)
})

test('Antigravity 始终置顶（一等运行时），顺序不受 API 服务商影响', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      antigravity: antigravity(),
      accounts: [account({ providerId: 'opencode-go', protocol: 'opencode-go' })],
      usages: {
        'opencode-go': {
          providerId: 'opencode-go',
          kind: 'quota-windows',
          available: true,
          windows: [{ window: 'rolling', percent: 5, resetsAt: null }],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      }
    })
  )
  assert.equal(summary.providers[0]!.id, 'antigravity')
  assert.equal(summary.providers[1]!.id, 'opencode-go')
})

// ---------------------------------------------------------------- API / 订阅

test('OpenCode Go 配额窗口：percent 是已用，剩余方向必须翻成 95%', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      accounts: [account({ providerId: 'opencode-go', protocol: 'opencode-go' })],
      usages: {
        'opencode-go': {
          providerId: 'opencode-go',
          kind: 'quota-windows',
          available: true,
          windows: [
            { window: 'rolling', percent: 5, resetsAt: '2026-02-01T15:00:00.000Z' },
            { window: 'weekly', percent: 12, resetsAt: null },
            { window: 'monthly', percent: 74, resetsAt: null }
          ],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      },
      direction: 'remaining'
    })
  )
  const card = summary.providers[0]!
  assert.equal(card.connected, true)
  // 主指标挑「最紧的一根」：monthly 已用 74% 最紧 → 剩余 26%
  assert.equal(card.heroText, '26%')
  assert.equal(card.barPercent, 26)
  // 剩 26% → 琥珀（<35）
  assert.equal(card.barTone, 'amber')
  assert.equal(card.quotas.length, 3)
  // 副浮层三根条全在，标签是人话
  assert.deepEqual(
    card.quotas.map((item) => [item.label, item.usedPercent]),
    [
      ['5h 滚动', 5],
      ['每周', 12],
      ['每月', 74]
    ]
  )

  // 反过来看「已用」：同一份数据不能变
  const used = buildRuntimeUsageSummary(
    input({
      accounts: [account({ providerId: 'opencode-go', protocol: 'opencode-go' })],
      usages: {
        'opencode-go': {
          providerId: 'opencode-go',
          kind: 'quota-windows',
          available: true,
          windows: [{ window: 'monthly', percent: 74, resetsAt: null }],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      },
      direction: 'used'
    })
  )
  assert.equal(used.providers[0]!.heroText, '74%')
  assert.equal(used.providers[0]!.barPercent, 74)
})

test('DeepSeek 余额：展示真实币种与总额，绝不画进度条', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      accounts: [account()],
      usages: {
        deepseek: {
          providerId: 'deepseek',
          kind: 'balance',
          available: true,
          balances: [
            {
              currency: 'CNY',
              totalBalance: '12.34',
              grantedBalance: '2.00',
              toppedUpBalance: '10.34'
            }
          ],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      }
    })
  )
  const card = summary.providers[0]!
  assert.equal(card.heroText, 'CNY 12.34')
  assert.equal(card.planTag, 'API 余额')
  // 余额是绝对金额：barPercent 必须是 null，否则就是编了一个百分比
  assert.equal(card.barPercent, null)
  assert.equal(card.quotas.length, 0)
  assert.equal(card.connected, true)
  // 赠送 / 充值落在紧凑子指标里
  assert.deepEqual(
    card.subChips.map((chip) => chip.label),
    ['赠金', '充值']
  )
})

test('unsupported：只说「已配置 Key」+ 本地账本，不编金额与百分比', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      accounts: [account({ providerId: 'openai', protocol: 'openai-compatible' })],
      usages: {
        openai: {
          providerId: 'openai',
          kind: 'unsupported',
          available: false,
          note: '该服务商暂未提供官方余额查询接口，请查看下方本地 Token 账本',
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      },
      ledgerToday: ledger({
        totalCalls: 7,
        totalTokens: 12_600,
        byProvider: [
          {
            key: 'openai',
            calls: 7,
            promptTokens: 9000,
            completionTokens: 3600,
            cacheHitTokens: 0,
            totalTokens: 12_600
          }
        ]
      })
    })
  )
  const card = summary.providers[0]!
  assert.equal(card.connected, true)
  assert.equal(card.barPercent, null)
  assert.equal(card.heroText, '已配置')
  // 今天的真实调用量必须出现，这是唯一能拿出来的真数字
  assert.match(card.footLeft, /12\.6k/)
  assert.match(card.footLeft, /7 次/)
  // 诚实说明来自主进程的 note
  assert.match(card.honestNotice ?? '', /Token 账本/)
})

test('从未拉过用量的已配置账号：说「尚未拉取」，不说「未配置」', () => {
  const summary = buildRuntimeUsageSummary(input({ accounts: [account()] }))
  const card = summary.providers[0]!
  assert.equal(card.connected, true)
  assert.equal(card.heroText, '已配置')
  assert.match(card.honestNotice ?? '', /尚未拉取/)
  assert.equal(card.barPercent, null)
})

test('一个 Key 都没配时补一张虚线引导卡，浮层永远不空', () => {
  const summary = buildRuntimeUsageSummary(input())
  assert.equal(summary.providers.length, 1)
  const card = summary.providers[0]!
  assert.equal(card.id, '__unconfigured__')
  assert.equal(card.connected, false)
  assert.equal(card.name, 'API 服务商')
  assert.equal(card.planTag, '未配置')
  assert.equal(card.heroText, '去绑定')
  assert.equal(card.barPercent, null)
  assert.equal(card.settingsSection, 'provider-accounts')
})

test('卡片排序：有配额 > 余额 > 不支持', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      accounts: [
        account({ providerId: 'openai', protocol: 'openai-compatible' }),
        account(),
        account({ providerId: 'opencode-go', protocol: 'opencode-go' })
      ],
      usages: {
        openai: {
          providerId: 'openai',
          kind: 'unsupported',
          available: false,
          fetchedAt: '2026-02-01T11:59:00.000Z'
        },
        deepseek: {
          providerId: 'deepseek',
          kind: 'balance',
          available: true,
          balances: [{ currency: 'CNY', totalBalance: '1.00' }],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        },
        'opencode-go': {
          providerId: 'opencode-go',
          kind: 'quota-windows',
          available: true,
          windows: [{ window: 'rolling', percent: 10, resetsAt: null }],
          fetchedAt: '2026-02-01T11:59:00.000Z'
        }
      }
    })
  )
  assert.deepEqual(
    summary.providers.map((item) => item.id),
    ['opencode-go', 'deepseek', 'openai']
  )
})

// ---------------------------------------------------------------- 底栏触发态与汇总

test('触发态优先级：CLI 运行中 > Antigravity 登录中 > 有已连 > 未连接', () => {
  const running = buildRuntimeUsageSummary(
    input({
      cliStatus: { running: true, pid: 4242, hooksConnected: true },
      antigravity: antigravity({
        authFlow: {
          profileId: 'p1',
          phase: 'waiting',
          authUrl: 'https://example.com/auth',
          message: null,
          startedAt: '2026-02-01T11:59:00.000Z'
        }
      })
    })
  )
  assert.equal(running.triggerDotTone, 'green')
  assert.equal(running.triggerPulse, true)
  assert.equal(running.triggerLabel, 'CLI Runtime 运行中')

  for (const phase of ['starting', 'waiting', 'verifying'] as const) {
    const loggingIn = buildRuntimeUsageSummary(
      input({
        antigravity: antigravity({
          authFlow: {
            profileId: 'p1',
            phase,
            authUrl: null,
            message: null,
            startedAt: '2026-02-01T11:59:00.000Z'
          }
        })
      })
    )
    assert.equal(loggingIn.triggerDotTone, 'amber', `${phase} 必须是琥珀点`)
    assert.equal(loggingIn.triggerPulse, true)
    assert.equal(loggingIn.triggerLabel, 'Antigravity 登录中')
  }

  const connected = buildRuntimeUsageSummary(
    input({
      accounts: [account()],
      // 已登录但流程空闲：不该被误判成「登录中」
      antigravity: antigravity()
    })
  )
  assert.equal(connected.triggerDotTone, 'green')
  assert.equal(connected.triggerPulse, true)
  assert.equal(connected.triggerLabel, 'CLI Runtime 已连接')

  const idle = buildRuntimeUsageSummary(input())
  assert.equal(idle.triggerDotTone, 'idle')
  assert.equal(idle.triggerPulse, false)
  assert.equal(idle.triggerLabel, 'CLI Runtime 未连接')
})

test('今日零调用时显示「今日暂无调用」，不显示 0 次', () => {
  const summary = buildRuntimeUsageSummary(input())
  assert.equal(summary.todayCallsText, '今日暂无调用')
  assert.equal(summary.todayTokensText, '0 tokens')
  assert.match(summary.sevenDayHint, /暂无调用/)
})

test('今日与 7 日汇总取账本真实总量', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      ledgerToday: ledger({ totalCalls: 412, totalTokens: 412_600 }),
      ledger7d: ledger({ range: '7d', totalCalls: 2380, totalTokens: 2_380_000 })
    })
  )
  assert.equal(summary.todayTokensText, '412.6k tokens')
  assert.equal(summary.todayCallsText, '412 次调用')
  assert.equal(summary.sevenDayHint, '7 日 2.38M tokens · 2380 次')
})

test('已连数 / 总数按真实卡片算，不写死分母', () => {
  const summary = buildRuntimeUsageSummary(
    input({
      antigravity: antigravity(),
      accounts: [account(), account({ providerId: 'openai', protocol: 'openai-compatible', hasKey: false })]
    })
  )
  // 没 Key 也没有用量快照的服务商不进列表：列表只列「真的接过」的通道，
  // 否则每一家目录里的预置平台都会挤进来，浮层变成设置页的目录。
  assert.equal(summary.totalCount, 2)
  assert.equal(summary.connectedCount, 2)
})

test('全量视图模型里不出现原型 mock 值（78% / $2.84 / alex@studio.dev）', () => {
  const summary = buildRuntimeUsageSummary(
    input({ antigravity: antigravity(), accounts: [account()] })
  )
  const serialized = JSON.stringify(summary)
  for (const fake of ['alex@studio.dev', '$2.84', '412.6k tokens</code>']) {
    assert.equal(serialized.includes(fake), false, `视图模型里出现了原型假数据 ${fake}`)
  }
})
