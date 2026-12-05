// lib/runtimeUsageView —— 底栏「运行时用量浮层」的纯视图模型。
//
// 这个文件不 import React、不碰 DOM、不读 window：给定真实 IPC 快照，
// 吐出一份可以直接渲染的树。理由和 pointsBoardView 一样——
// 浮层最容易滑向「编几个好看的数字」，而一旦编了，测试也拦不住，
// 因为测试能读到的只是编出来的值。把「数据从哪来」钉在纯函数里，
// 才可能用 node:test 断言「没数据时它必须说没数据」。
//
// 三条硬规则：
// 1. 绝不造假百分比 / 金额 / 邮箱。没有上游配额就 barPercent = null，
//    并在 honestNotice 里说清为什么没有。
// 2. 百分比的方向（剩余 / 已用）只在这里换算一次，组件不再各算一遍。
// 3. 主进程 QuotaWindowDto.percent 的语义是「已用」——
//    OpenCode Go 官方文档写的是 “How much of the limit is used”，
//    主进程只是原样透传。这里统一把外部输入归一成 usedPercent。

import type {
  AntigravityAuthMethod,
  AntigravityStatusDto,
  CliStatusDto,
  ProviderAccountViewDto,
  ProviderUsageDto,
  QuotaWindowDto,
  UsageLedgerSummaryDto
} from '../../../shared/types/ipc.ts'
import { providerIconKey } from './providerIcons.ts'
import { createDefaultModelServicesState, providerDisplayName } from './modelServices.ts'
import type { SettingsSectionId } from './settingsNav.ts'

export type UsageViewMode = 'detailed' | 'compact'
export type UsageDirection = 'remaining' | 'used'
export type MetricTone = 'accent' | 'green' | 'amber' | 'red' | 'muted'

export interface RuntimeQuotaBarVm {
  id: string
  label: string
  /** 规范化后的已用百分比 0..100（真实来源） */
  usedPercent: number
  resetText: string | null
  /** 当为余额类条目时可附带格式化金额文本，否则为空 */
  amountText?: string | null
}

export interface RuntimeSavedAccountVm {
  id: string
  label: string
  subtitle: string
  signedIn: boolean
  active: boolean
  canSwitch: boolean
}

export interface RuntimeProviderCardVm {
  id: string
  iconKey: string
  name: string
  planTag: string
  planVariant: 'pro' | 'api' | 'neutral'
  connected: boolean
  /** 卡片右上角主指标（按 direction 计算或余额/状态文本） */
  heroText: string
  heroTone: MetricTone
  /** 若有真实百分比条则给 0..100，否则 null（绝不造假进度条） */
  barPercent: number | null
  barTone: MetricTone
  /** 精简模式下紧凑时间/类型标签 */
  compactMeta: string
  /** 详细模式底部左侧说明 */
  footLeft: string
  /** 详细模式底部右侧最多 2 个紧凑子指标 */
  subChips: Array<{ label: string; value: string }>
  /** 副浮层顶部更新时间文案 */
  updatedText: string
  /** 副浮层主账号识别文本（email / label / maskedKey） */
  accountTitle: string
  accountSubtitle: string | null
  /** 副浮层完整进度条列表（有真实配额才填；Antigravity 预留此字段） */
  quotas: RuntimeQuotaBarVm[]
  /** 无上游配额接口或未绑定时的诚实提示文案 */
  honestNotice: string | null
  /** Antigravity 多账号列表（非当前账号可点击切换） */
  savedAccounts: RuntimeSavedAccountVm[]
  /** 详情页底部跳转目标 section */
  settingsSection: SettingsSectionId
}

export interface RuntimeUsageSummaryVm {
  /** 底边栏触发按钮状态 */
  triggerDotTone: 'green' | 'amber' | 'idle'
  triggerPulse: boolean
  triggerLabel: string
  connectedCount: number
  totalCount: number
  providers: RuntimeProviderCardVm[]
  todayTokensText: string
  todayCallsText: string
  sevenDayHint: string
}

export interface BuildRuntimeUsageInput {
  antigravity: AntigravityStatusDto | null
  accounts: ProviderAccountViewDto[]
  usages: Record<string, ProviderUsageDto | undefined>
  ledgerToday: UsageLedgerSummaryDto | null
  ledger7d: UsageLedgerSummaryDto | null
  cliStatus: CliStatusDto | null
  direction: UsageDirection
  /** 可选：用于测试确定性时间格式 */
  nowMs?: number
}

/** 登录中的三态：只有这三态才值得在底栏闪一个琥珀点。 */
const AUTH_FLOW_BUSY = new Set(['starting', 'waiting', 'verifying'])

const AUTH_METHOD_LABEL: Record<AntigravityAuthMethod, string> = {
  'oauth-personal': 'OAuth 个人',
  'oauth-business': 'OAuth 企业',
  'gemini-api-key': 'Gemini Key',
  'agent-platform': 'Agent 平台'
}

const WINDOW_LABEL: Record<QuotaWindowDto['window'], string> = {
  rolling: '5h 滚动',
  weekly: '每周',
  monthly: '每月'
}

/** 服务商中文名目录：与设置页同一份来源，避免两处各抄一份名字。 */
const PROVIDER_CATALOG = createDefaultModelServicesState()

/** 卡片排序权重：有真实配额的排前面，余额次之，只能诚实说不支持的排最后。 */
const KIND_ORDER: Record<ProviderUsageDto['kind'], number> = {
  'quota-windows': 0,
  balance: 1,
  unsupported: 2
}

function clamp01to100(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(100, Math.max(0, value))
}

/** 千分位以上才缩写：412 → 412，12600 → 12.6k，2380000 → 2.38M。 */
export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return '0'
  }
  if (tokens < 1000) {
    return String(Math.round(tokens))
  }
  if (tokens < 1_000_000) {
    return `${trimZeros((tokens / 1000).toFixed(1))}k`
  }
  return `${trimZeros((tokens / 1_000_000).toFixed(2))}M`
}

function trimZeros(text: string): string {
  return text.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')
}

/**
 * 已用百分比 ↔ 展示百分比。
 *
 * 入参永远是「已用」（主进程与上游语义），方向只决定吐出去的那个数：
 * remaining 时是 100 - used。两边都 clamp 到 [0, 100]，取整是因为
 * 底栏的百分比没有小数位，留着 33.333% 只会让宽度抖动。
 */
export function resolveQuotaPercent(usedPercent: number, direction: UsageDirection): number {
  const used = clamp01to100(usedPercent)
  return direction === 'used' ? Math.round(used) : Math.round(100 - used)
}

/**
 * 色调只看「真实剩余」：剩得越少越红。
 * 阈值按任务书固定：剩余 <20 红、<35 琥珀、>=75 绿、其余 accent。
 */
export function resolveQuotaTone(usedPercent: number): MetricTone {
  const remaining = 100 - clamp01to100(usedPercent)
  if (remaining < 20) {
    return 'red'
  }
  if (remaining < 35) {
    return 'amber'
  }
  if (remaining >= 75) {
    return 'green'
  }
  return 'accent'
}

/** 重置时间的人话：一小时内说分钟，一天内说小时，一周内说天，再远给日期。 */
function formatResetText(resetsAt: string | null, nowMs: number): string | null {
  if (resetsAt === null || resetsAt.trim() === '') {
    return null
  }
  const target = Date.parse(resetsAt)
  if (!Number.isFinite(target)) {
    return null
  }
  const diff = target - nowMs
  if (diff <= 0) {
    return '即将重置'
  }
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) {
    return `${Math.max(1, minutes)} 分钟后重置`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours} 小时后重置`
  }
  const days = Math.floor(hours / 24)
  if (days <= 7) {
    return `${days} 天后重置`
  }
  return `${new Date(target).toLocaleDateString()} 重置`
}

/** 「更新于 …」：拉过一次就说多久之前，没拉过就直说未拉取。 */
function formatUpdatedText(fetchedAt: string | null | undefined, nowMs: number): string {
  if (!fetchedAt) {
    return '未拉取'
  }
  const at = Date.parse(fetchedAt)
  if (!Number.isFinite(at)) {
    return '未拉取'
  }
  const diff = nowMs - at
  if (diff < 60_000) {
    return '刚刚'
  }
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) {
    return `${minutes} 分钟前`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours} 小时前`
  }
  return `${Math.floor(hours / 24)} 天前`
}

function ledgerBucketTokens(ledger: UsageLedgerSummaryDto | null, providerId: string): number {
  const bucket = (ledger?.byProvider ?? []).find((item) => item.key === providerId)
  return bucket?.totalTokens ?? 0
}

function ledgerBucketCalls(ledger: UsageLedgerSummaryDto | null, providerId: string): number {
  const bucket = (ledger?.byProvider ?? []).find((item) => item.key === providerId)
  return bucket?.calls ?? 0
}

/** Antigravity 卡：把 ACP 运行时状态翻成一张卡，配额永远来自 profile.quotas。 */
function buildAntigravityCard(
  status: AntigravityStatusDto | null,
  direction: UsageDirection,
  nowMs: number
): RuntimeProviderCardVm | null {
  if (status === null) {
    return null
  }
  const profile = status.profiles.find((item) => item.id === status.activeProfileId) ?? null
  const installed = status.runtime.installed
  const signedIn = profile?.signedIn === true

  // 配额条：只有上游真的给了 remainingPercent 才画。官方 ACP 现在给不出，
  // 于是 quotas 为空、barPercent 为 null——界面上就不会出现一根假的进度条。
  const quotas: RuntimeQuotaBarVm[] = (profile?.quotas ?? [])
    .filter((item) => item.remainingPercent !== null)
    .map((item) => ({
      id: item.id,
      label: item.label,
      usedPercent: clamp01to100(100 - (item.remainingPercent ?? 0)),
      resetText: formatResetText(item.resetAt, nowMs),
      amountText: null
    }))

  const primary = quotas.length > 0 ? quotas[0]! : null

  const savedAccounts: RuntimeSavedAccountVm[] = status.profiles
    .filter((item) => item.id !== status.activeProfileId)
    .map((item) => ({
      id: item.id,
      label: item.label,
      subtitle: item.email ?? item.apiKeyHint ?? AUTH_METHOD_LABEL[item.authMethod],
      signedIn: item.signedIn,
      active: false,
      // 未登录的账号切过去也没有凭据可用，不许点。
      canSwitch: item.signedIn
    }))

  // 先算出「一定不是 null」的说明文案，再在真有配额时把它清掉：
  // 这样 signedIn 分支拿到的永远是 string，不用靠非空断言。
  const noticeText = installed
    ? signedIn
      ? '官方 ACP 暂未开放配额查询，这里只展示真实的连接与认证状态'
      : '尚未登录 Antigravity 账号：登录后才会同步账号身份与配额'
    : '尚未安装 Antigravity ACP 运行时：装好并登录后才会显示配额'
  const honestNotice = signedIn && quotas.length > 0 ? null : noticeText

  const planTag = installed ? AUTH_METHOD_LABEL[profile?.authMethod ?? 'oauth-personal'] : '未安装'

  return {
    id: 'antigravity',
    iconKey: providerIconKey('antigravity'),
    name: '反重力 Antigravity',
    planTag,
    planVariant: signedIn ? 'pro' : 'neutral',
    connected: installed && signedIn,
    heroText: signedIn
      ? (primary === null ? '已连接' : `${resolveQuotaPercent(primary.usedPercent, direction)}%`)
      : installed
        ? '未登录'
        : '未安装',
    heroTone: signedIn ? (primary === null ? 'green' : resolveQuotaTone(primary.usedPercent)) : 'muted',
    barPercent: primary === null ? null : resolveQuotaPercent(primary.usedPercent, direction),
    barTone: primary === null ? 'muted' : resolveQuotaTone(primary.usedPercent),
    compactMeta: installed ? (profile === null ? '无账号' : planTag) : '未安装',
    footLeft: signedIn
      ? quotas.length > 0 && primary !== null
        ? `${primary.label} · ${primary.resetText ?? '重置时间未知'}`
        : 'ACP 连接正常 · 配额接口未开放'
      : noticeText,
    subChips: quotas.slice(1, 3).map((item) => ({
      label: item.label,
      value: `${resolveQuotaPercent(item.usedPercent, direction)}%`
    })),
    updatedText: formatUpdatedText(profile?.lastVerifiedAt ?? null, nowMs),
    accountTitle: profile?.email ?? profile?.label ?? '未登录',
    accountSubtitle: profile === null
      ? null
      : [AUTH_METHOD_LABEL[profile.authMethod], profile.planLabel, profile.gcpProject]
          .filter((part): part is string => typeof part === 'string' && part !== '')
          .join(' · ') || null,
    quotas,
    honestNotice,
    savedAccounts,
    settingsSection: 'provider-accounts'
  }
}

/** 从一组配额窗口里挑「最紧的那一根」当主指标：已用最多的就是最该被看见的。 */
function pickUrgentWindow(windows: QuotaWindowDto[]): QuotaWindowDto | null {
  let best: QuotaWindowDto | null = null
  for (const window of windows) {
    if (best === null || clamp01to100(window.percent) > clamp01to100(best.percent)) {
      best = window
    }
  }
  return best
}

function buildApiCard(
  account: ProviderAccountViewDto,
  usage: ProviderUsageDto | undefined,
  direction: UsageDirection,
  ledgerToday: UsageLedgerSummaryDto | null,
  nowMs: number
): RuntimeProviderCardVm {
  const name = providerDisplayName(account.providerId, PROVIDER_CATALOG)
  const base = {
    id: account.providerId,
    iconKey: providerIconKey(account.providerId),
    name,
    connected: account.hasKey,
    updatedText: formatUpdatedText(usage?.fetchedAt ?? null, nowMs),
    accountTitle: account.maskedKey !== '' ? account.maskedKey : account.providerId,
    accountSubtitle: account.baseUrl !== '' ? account.baseUrl : null,
    honestNotice: null as string | null,
    savedAccounts: [] as RuntimeSavedAccountVm[],
    settingsSection: 'provider-accounts' as SettingsSectionId
  }

  const todayTokens = ledgerBucketTokens(ledgerToday, account.providerId)
  const todayCalls = ledgerBucketCalls(ledgerToday, account.providerId)
  const todayFoot = `今日 ${formatTokenCount(todayTokens)} tok · ${todayCalls} 次`

  if (usage !== undefined && usage.kind === 'quota-windows' && (usage.windows ?? []).length > 0) {
    const windows = usage.windows ?? []
    const primary = pickUrgentWindow(windows)!
    const primaryPercent = resolveQuotaPercent(primary.percent, direction)
    const tone = resolveQuotaTone(primary.percent)
    const quotas: RuntimeQuotaBarVm[] = windows.map((window) => ({
      id: window.window,
      label: WINDOW_LABEL[window.window],
      usedPercent: clamp01to100(window.percent),
      resetText: formatResetText(window.resetsAt, nowMs),
      amountText: null
    }))
    const primaryReset = formatResetText(primary.resetsAt, nowMs)
    return {
      ...base,
      planTag: '订阅配额',
      planVariant: 'pro',
      heroText: `${primaryPercent}%`,
      heroTone: tone,
      barPercent: primaryPercent,
      barTone: tone,
      compactMeta: primaryReset === null ? WINDOW_LABEL[primary.window] : primaryReset,
      footLeft: `${WINDOW_LABEL[primary.window]} · ${primaryReset ?? '重置时间未知'}`,
      subChips: quotas
        .filter((item) => item.id !== primary.window)
        .slice(0, 2)
        .map((item) => ({
          label: item.label,
          value: `${resolveQuotaPercent(item.usedPercent, direction)}%`
        })),
      quotas,
      honestNotice: null,
      // 配额只在上游真的返回了窗口时才有；status 为 rate-limited 也要如实说。
      settingsSection: 'usage'
    }
  }

  if (usage !== undefined && usage.kind === 'balance') {
    const balances = usage.balances ?? []
    const main = balances[0] ?? null
    const available = usage.available !== false
    return {
      ...base,
      planTag: 'API 余额',
      planVariant: 'api',
      heroText: main === null ? '未返回余额' : `${main.currency} ${main.totalBalance}`,
      heroTone: main === null ? 'muted' : available ? 'green' : 'amber',
      // 余额是绝对值，不是百分比：这里永远不画进度条。
      barPercent: null,
      barTone: 'muted',
      compactMeta: main === null ? '余额' : main.currency,
      footLeft: main === null ? '平台未返回余额明细' : `余额 ${main.currency} · ${main.totalBalance}`,
      subChips: [
        ...balances
          .slice(1, 2)
          .map((item) => ({ label: item.currency, value: item.totalBalance })),
        ...(main?.grantedBalance !== undefined
          ? [{ label: '赠金', value: main.grantedBalance }]
          : []),
        ...(main?.toppedUpBalance !== undefined
          ? [{ label: '充值', value: main.toppedUpBalance }]
          : [])
      ].slice(0, 2),
      quotas: [],
      honestNotice: available ? null : '账户当前不可用（平台返回 is_available=false）',
      settingsSection: 'provider-accounts'
    }
  }

  // 走到这里：unsupported、没拉过、或拉了但没数据。
  // 只有本地账本是真数字，其余一律如实说「没有」。
  const unsupportedNote =
    usage?.kind === 'unsupported'
      ? (usage.note ?? '该服务商暂未提供官方用量查询接口')
      : usage === undefined
        ? '尚未拉取该服务商的官方用量'
        : '平台未返回可用的配额窗口或余额'

  return {
    ...base,
    planTag: usage?.kind === 'unsupported' ? '未开放查询' : '已配置 Key',
    planVariant: 'neutral',
    heroText: account.hasKey ? '已配置' : '未配置',
    heroTone: 'muted',
    barPercent: null,
    barTone: 'muted',
    compactMeta: todayCalls === 0 ? '无调用' : `${todayCalls} 次`,
    footLeft: todayFoot,
    subChips: [],
    quotas: [],
    honestNotice: unsupportedNote,
    settingsSection: 'provider-accounts'
  }
}

/** 一个账号都没有时也要给张卡，否则浮层是空的，用户不知道去哪儿配。 */
function buildPlaceholderCard(): RuntimeProviderCardVm {
  return {
    id: '__unconfigured__',
    iconKey: providerIconKey(null),
    name: 'API 服务商',
    planTag: '未配置',
    planVariant: 'neutral',
    connected: false,
    heroText: '去绑定',
    heroTone: 'muted',
    barPercent: null,
    barTone: 'muted',
    compactMeta: '未配置',
    footLeft: '还没有任何 API Key 或订阅账号',
    subChips: [],
    updatedText: '未拉取',
    accountTitle: '未配置',
    accountSubtitle: null,
    quotas: [],
    honestNotice: '还没有绑定任何 API 服务商：需要在设置里填入 Key 才能读取官方用量。',
    savedAccounts: [],
    settingsSection: 'provider-accounts'
  }
}

export function buildRuntimeUsageSummary(input: BuildRuntimeUsageInput): RuntimeUsageSummaryVm {
  const nowMs = input.nowMs ?? Date.now()
  const direction = input.direction

  const antigravityCard = buildAntigravityCard(input.antigravity, direction, nowMs)

  const configured = input.accounts.filter(
    (account) => account.hasKey || input.usages[account.providerId] !== undefined
  )
  const weighted = configured
    .map((account) => ({
      account,
      usage: input.usages[account.providerId],
      rank: KIND_ORDER[input.usages[account.providerId]?.kind ?? 'unsupported']
    }))
    .sort((left, right) =>
      left.rank === right.rank
        ? left.account.providerId.localeCompare(right.account.providerId)
        : left.rank - right.rank
    )

  const apiCards = weighted.map((item) =>
    buildApiCard(item.account, item.usage, direction, input.ledgerToday, nowMs)
  )

  const providers: RuntimeProviderCardVm[] = [
    ...(antigravityCard === null ? [] : [antigravityCard]),
    ...(apiCards.length > 0 ? apiCards : [buildPlaceholderCard()])
  ]

  const connectedCount = providers.filter((card) => card.connected).length
  const totalCount = providers.length

  const flowPhase = input.antigravity?.authFlow.phase ?? 'idle'
  const trigger =
    input.cliStatus?.running === true
      ? { tone: 'green' as const, pulse: true, label: 'CLI Runtime 运行中' }
      : AUTH_FLOW_BUSY.has(flowPhase)
        ? { tone: 'amber' as const, pulse: true, label: 'Antigravity 登录中' }
        : connectedCount > 0
          ? { tone: 'green' as const, pulse: true, label: 'CLI Runtime 已连接' }
          : { tone: 'idle' as const, pulse: false, label: 'CLI Runtime 未连接' }

  const todayTokens = input.ledgerToday?.totalTokens ?? 0
  const todayCalls = input.ledgerToday?.totalCalls ?? 0
  const sevenDayTokens = input.ledger7d?.totalTokens ?? 0
  const sevenDayCalls = input.ledger7d?.totalCalls ?? 0

  return {
    triggerDotTone: trigger.tone,
    triggerPulse: trigger.pulse,
    triggerLabel: trigger.label,
    connectedCount,
    totalCount,
    providers,
    todayTokensText: `${formatTokenCount(todayTokens)} tokens`,
    todayCallsText: todayCalls === 0 ? '今日暂无调用' : `${todayCalls} 次调用`,
    sevenDayHint:
      sevenDayCalls === 0
        ? '7 日暂无调用'
        : `7 日 ${formatTokenCount(sevenDayTokens)} tokens · ${sevenDayCalls} 次`
  }
}
