// 全屏设置中心：左侧 6 级导航 + 搜索，右侧按二级模块渲染。
//
// AI Agent 组对齐 Orca：「代理」（运行时）+「AI 提供商账户」（账号/Key/本地模型）。
// 其余模块沿用既有真实数据源：MCP 与备份走 IPC，外观与字体走受控状态，
// 浏览器的四层工作流配置暂存 localStorage（主进程链路未接通，页面上有如实说明）。
import { useEffect, useMemo, useState } from 'react'

import TypographySettings from './TypographySettings'
import AppearanceSettings from './AppearanceSettings'
import AgentsSettings from './AgentsSettings'
import ProviderAccountsSettings from './ProviderAccountsSettings'
import type { AppearanceState } from '../lib/appearance'
import { describeError } from '../../../shared/i18n/errors.ts'
import type {
  McpConnectionDto,
  ProviderAccountViewDto,
  ProviderUsageDto,
  UsageBucketDto,
  UsageLedgerSummaryDto,
  UsageRangeDto
} from '../../../shared/types/ipc.ts'
import Icon from './Icon'
import ProviderLogo from './ProviderLogo'
import {
  MODEL_SERVICES_KEY,
  parseModelServicesState,
  providerDisplayName,
  serializeModelServicesState,
  type ModelServicesState
} from '../lib/modelServices'
import {
  filterSettingsGroups,
  findSettingsSection,
  type SettingsSectionId
} from '../lib/settingsNav'
import { useAntigravity } from '../lib/useAntigravity'

const WINDOW_LABEL: Record<string, string> = {
  rolling: '5h 滚动',
  weekly: '每周',
  monthly: '每月'
}

export default function SettingsPage({
  onClose,
  appearance,
  onAppearanceChange,
  initialSection
}: {
  onClose: () => void
  /** 外观四轴：由主壳持有，设置页只做受控渲染与上报。 */
  appearance?: AppearanceState
  onAppearanceChange?: (next: AppearanceState) => void
  /**
   * 打开时直接落在哪个二级页。
   * 底栏的「使用详情与历史」要进用量页、「管理账户与 API Key…」要进账户页，
   * 否则用户点一个带明确指向的入口，落地后还得自己在 6 组目录里再找一遍。
   * 旧 id（model-services / local-models / default-models）由 settingsNav 兼容映射。
   */
  initialSection?: SettingsSectionId
}) {
  const [sectionId, setSectionId] = useState<SettingsSectionId>(() =>
    findSettingsSection(initialSection).id
  )
  const [query, setQuery] = useState('')
  const [services, setServices] = useState<ModelServicesState>(() =>
    parseModelServicesState(window.localStorage.getItem(MODEL_SERVICES_KEY))
  )
  const [mcp, setMcp] = useState<McpConnectionDto[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<ProviderAccountViewDto[]>([])
  const [usageByProvider, setUsageByProvider] = useState<Record<string, ProviderUsageDto>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [ledgerRange, setLedgerRange] = useState<UsageRangeDto>('7d')
  const [ledger, setLedger] = useState<UsageLedgerSummaryDto | null>(null)
  /** 从「代理」页点「管理账号 →」过来时，把焦点落在反重力那一段。 */
  const [focusAntigravity, setFocusAntigravity] = useState(false)
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')

  const antigravity = useAntigravity()

  const section = findSettingsSection(sectionId)
  const groups = useMemo(() => filterSettingsGroups(query), [query])

  useEffect(() => {
    window.localStorage.setItem(MODEL_SERVICES_KEY, serializeModelServicesState(services))
  }, [services])

  // 底栏可以在设置已打开的情况下再点另一个入口（浮层一直开着）。
  // 那时组件不重新挂载，只换 prop——必须把 sectionId 跟过去，
  // 否则界面上还是上一次那一页，用户以为按钮没反应。
  useEffect(() => {
    if (initialSection !== undefined) {
      setSectionId(findSettingsSection(initialSection).id)
      setFocusAntigravity(false)
    }
  }, [initialSection])

  useEffect(() => {
    void (async () => {
      const [connections, accountList, ledgerView] = await Promise.all([
        window.pointstudio.mcp.list(),
        window.pointstudio.providers.listAccounts(),
        window.pointstudio.providers.readLedger('7d')
      ])
      setMcp(connections)
      setAccounts(accountList)
      setLedger(ledgerView)
    })()
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // 焦点请求只消费一次：跳过来之后用户再点别的导航不该被拉回去。
  useEffect(() => {
    if (!focusAntigravity || sectionId !== 'provider-accounts') {
      return
    }
    const target = document.getElementById('provider-account-antigravity')
    target?.scrollIntoView?.({ block: 'start' })
    setFocusAntigravity(false)
  }, [focusAntigravity, sectionId])

  async function refreshAccounts(): Promise<void> {
    setAccounts(await window.pointstudio.providers.listAccounts())
  }

  function refreshLedger(range: UsageRangeDto): void {
    setLedgerRange(range)
    void window.pointstudio.providers.readLedger(range).then(setLedger)
  }

  async function fetchUsageFor(providerId: string): Promise<void> {
    setBusyKey(`usage:${providerId}`)
    try {
      const result = await window.pointstudio.providers.fetchUsage(providerId)
      if (!result.ok) {
        setMessage(describeError(result.code))
        return
      }
      setUsageByProvider((current) => ({ ...current, [providerId]: result.value }))
      setMessage(
        result.value.kind === 'unsupported'
          ? (result.value.note ?? '该平台暂未提供官方用量接口')
          : '已刷新官方用量'
      )
    } finally {
      setBusyKey(null)
    }
  }

  function renderUsageCard(providerId: string) {
    const usage = usageByProvider[providerId]
    if (!usage) {
      return null
    }
    if (usage.kind === 'unsupported') {
      return <p className="settings-note">{usage.note}</p>
    }
    if (usage.kind === 'balance') {
      return (
        <div className="settings-usage-card">
          {(usage.balances ?? []).map((balance) => (
            <div key={balance.currency} className="settings-usage-card__row">
              <span>余额（{balance.currency}）</span>
              <b>{balance.totalBalance}</b>
              {balance.grantedBalance !== undefined ? (
                <span className="settings-note">赠金 {balance.grantedBalance}</span>
              ) : null}
              {balance.toppedUpBalance !== undefined ? (
                <span className="settings-note">充值 {balance.toppedUpBalance}</span>
              ) : null}
            </div>
          ))}
          {(usage.balances ?? []).length === 0 ? (
            <p className="settings-note">平台未返回余额明细。</p>
          ) : null}
          {usage.available === false ? (
            <p className="settings-note">该账户当前不可用（is_available=false）。</p>
          ) : null}
        </div>
      )
    }
    return (
      <div className="settings-usage-card">
        {(usage.windows ?? []).map((window) => (
          <div key={window.window} className="settings-usage-card__row">
            <span>{WINDOW_LABEL[window.window] ?? window.window}</span>
            <span className="settings-usage-bar">
              <span
                className="settings-usage-bar__fill"
                style={{ width: `${Math.max(0, Math.min(100, window.percent))}%` }}
              />
            </span>
            <b>{window.percent}%</b>
            {window.resetsAt ? (
              <span className="settings-note">
                重置 {new Date(window.resetsAt).toLocaleString()}
              </span>
            ) : null}
          </div>
        ))}
        {(usage.windows ?? []).length === 0 ? (
          <p className="settings-note">平台未返回配额窗口。</p>
        ) : null}
      </div>
    )
  }

  function renderLedgerBuckets(buckets: UsageBucketDto[], emptyText: string) {
    if (buckets.length === 0) {
      return <p className="settings-note">{emptyText}</p>
    }
    return (
      <ul className="settings-list">
        {buckets.map((bucket) => (
          <li key={bucket.key} className="settings-usage-row">
            <span>{bucket.key === 'direct' ? '普通对话' : bucket.key}</span>
            <span className="settings-note">{bucket.calls} 次</span>
            <span>输入 {bucket.promptTokens}</span>
            <span>输出 {bucket.completionTokens}</span>
            <span>缓存命中 {bucket.cacheHitTokens}</span>
            <b>{bucket.totalTokens}</b>
          </li>
        ))}
      </ul>
    )
  }

  async function addMcp(): Promise<void> {
    const name = mcpName.trim()
    const url = mcpUrl.trim()
    if (name === '' || url === '') {
      setMessage('MCP 需要服务名与 URL')
      return
    }
    const result = await window.pointstudio.mcp.add({ serverName: name, url })
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMcp(await window.pointstudio.mcp.list())
    setMcpName('')
    setMcpUrl('')
    setMessage(`已连接 ${name}，工具 ${result.value.toolNames.length} 个`)
  }

  async function removeMcp(serverName: string): Promise<void> {
    const result = await window.pointstudio.mcp.remove(serverName)
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    setMcp(await window.pointstudio.mcp.list())
  }

  async function exportBackup(): Promise<void> {
    const result = await window.pointstudio.backup.exportText()
    if (!result.ok) {
      setMessage(describeError(result.code))
      return
    }
    try {
      await navigator.clipboard.writeText(result.value)
      setMessage('备份已复制到剪贴板，粘贴保存为 .json 即可')
    } catch {
      setMessage('复制失败：剪贴板不可用')
    }
  }

  async function importBackup(mode: 'replace' | 'merge'): Promise<void> {
    const result = await window.pointstudio.backup.importFile(mode)
    if (!result.ok) {
      setMessage(result.code === 'E_CANCELLED' ? '已取消' : describeError(result.code))
      return
    }
    const counts = result.value
    setMessage(
      counts === true
        ? '已按备份恢复数据'
        : `已合并：新增 ${counts.added} 项，跳过 ${counts.skipped} 项`
    )
  }

  function renderSection() {
    switch (sectionId) {
      case 'agents':
        return (
          <AgentsSettings
            antigravity={antigravity}
            onManageAccounts={() => {
              setSectionId('provider-accounts')
              setFocusAntigravity(true)
              setMessage(null)
            }}
          />
        )

      case 'provider-accounts':
        return (
          <ProviderAccountsSettings
            antigravity={antigravity}
            focusAntigravity={focusAntigravity}
            services={services}
            onServicesChange={setServices}
          />
        )

      case 'browser':
        return (
          <div className="settings-form">
            <p className="settings-note">
              浏览器四层工作流（探路 → 固化 Skill → 复用 → 右屏实时预览）的配置
              目前只保存在本机；主进程的联动链路还没接通，改完不会影响 Agent 行为。
            </p>
            <label className="settings__row">
              <span className="settings__label">驱动模式</span>
              <select
                className="settings__input"
                value={services.browser.driver}
                onChange={(event) =>
                  setServices((current) => ({
                    ...current,
                    browser: {
                      ...current.browser,
                      driver: event.target.value as ModelServicesState['browser']['driver']
                    }
                  }))
                }
              >
                <option value="agent-browser-sandbox">agent-browser / CDP 沙箱</option>
                <option value="local-cdp-attach">本机 CDP 端口挂接</option>
              </select>
            </label>
            <label className="settings__row">
              <span className="settings__label">CDP 端口</span>
              <input
                className="settings__input"
                type="number"
                value={services.browser.cdpPort}
                onChange={(event) =>
                  setServices((current) => ({
                    ...current,
                    browser: {
                      ...current.browser,
                      cdpPort: Number(event.target.value) || 0
                    }
                  }))
                }
              />
            </label>
            <label className="settings__row">
              <span className="settings__label">感知模式</span>
              <select
                className="settings__input"
                value={services.browser.perceptionMode}
                onChange={(event) =>
                  setServices((current) => ({
                    ...current,
                    browser: {
                      ...current.browser,
                      perceptionMode: event.target
                        .value as ModelServicesState['browser']['perceptionMode']
                    }
                  }))
                }
              >
                <option value="axtree-first">AXTree @eN</option>
                <option value="som-visual-hybrid">AXTree + SoM 视觉贴纸</option>
              </select>
            </label>
            {(
              [
                ['smartGateOnSubmit', 'smart 权限门拦截提交'],
                ['rightPaneLivePreview', '右屏副驾实时预览'],
                ['autoSolidifySkill', '一次探路自动固化 Skill']
              ] as const
            ).map(([key, label]) => (
              <label className="settings__row" key={key}>
                <span className="settings__label">{label}</span>
                <input
                  type="checkbox"
                  checked={services.browser[key]}
                  onChange={(event) =>
                    setServices((current) => ({
                      ...current,
                      browser: { ...current.browser, [key]: event.target.checked }
                    }))
                  }
                />
              </label>
            ))}
          </div>
        )

      case 'mcp':
        return (
          <div className="settings-form">
            <ul className="settings-list">
              {mcp.map((connection) => (
                <li key={connection.serverName} className="settings-mcp">
                  <span>{connection.serverName}</span>
                  <code>{connection.url}</code>
                  <button
                    className="settings__clear"
                    type="button"
                    onClick={() => void removeMcp(connection.serverName)}
                  >
                    断开
                  </button>
                </li>
              ))}
              {mcp.length === 0 ? <li className="settings-note">还没有连接 MCP 服务。</li> : null}
            </ul>
            <label className="settings__row">
              <span className="settings__label">服务名</span>
              <input
                className="settings__input"
                value={mcpName}
                onChange={(event) => setMcpName(event.target.value)}
              />
            </label>
            <label className="settings__row">
              <span className="settings__label">URL</span>
              <input
                className="settings__input"
                value={mcpUrl}
                placeholder="http://127.0.0.1:3000/mcp"
                onChange={(event) => setMcpUrl(event.target.value)}
              />
            </label>
            <button className="settings__save" type="button" onClick={() => void addMcp()}>
              连接
            </button>
          </div>
        )

      case 'usage':
        return (
          <div className="settings-form">
            <p className="settings-note">
              上半部分是各平台官方余额 / 配额（DeepSeek 余额、OpenCode Go 5h/周/月），
              下半部分是本机真实 Token 账本（来自流式响应的 usage 尾帧）。
            </p>
            <div className="settings-usage-section">
              <span className="settings-usage-section__title">官方余额 / 配额</span>
              {accounts.length === 0 ? (
                <p className="settings-note">还没有保存任何服务商凭据。</p>
              ) : (
                accounts.map((account) => (
                  <div key={account.providerId} className="settings-usage-block">
                    <div className="settings-usage-block__head">
                      <span className="settings-usage-block__logo">
                        <ProviderLogo providerId={account.providerId} size={16} />
                      </span>
                      <span>{providerDisplayName(account.providerId, services)}</span>
                      <span className="settings-note">
                        {account.hasKey ? account.maskedKey : '未配置凭据'}
                      </span>
                      <button
                        className="settings__clear"
                        type="button"
                        disabled={busyKey === `usage:${account.providerId}`}
                        onClick={() => void fetchUsageFor(account.providerId)}
                      >
                        {busyKey === `usage:${account.providerId}` ? '刷新中…' : '刷新'}
                      </button>
                    </div>
                    {renderUsageCard(account.providerId)}
                  </div>
                ))
              )}
              <div className="settings__actions">
                <button
                  className="settings__save"
                  type="button"
                  onClick={() => {
                    void refreshAccounts()
                    setSectionId('provider-accounts')
                  }}
                >
                  添加 / 管理账户
                </button>
              </div>
            </div>

            <div className="settings-usage-section">
              <span className="settings-usage-section__title">本地 Token 账本</span>
              <div className="settings-seg" role="tablist" aria-label="账本时间范围">
                {(['today', '7d', '30d', 'all'] as const).map((range) => (
                  <button
                    key={range}
                    className={`settings-seg__btn${ledgerRange === range ? ' is-on' : ''}`}
                    type="button"
                    role="tab"
                    aria-selected={ledgerRange === range}
                    onClick={() => refreshLedger(range)}
                  >
                    {range === 'today'
                      ? '今日'
                      : range === '7d'
                        ? '7 天'
                        : range === '30d'
                          ? '30 天'
                          : '全部'}
                  </button>
                ))}
              </div>
              {ledger ? (
                <>
                  <p className="settings-note">
                    共 {ledger.totalCalls} 次调用 · 输入 {ledger.totalPromptTokens} · 输出{' '}
                    {ledger.totalCompletionTokens} · 缓存命中 {ledger.totalCacheHitTokens} · 合计{' '}
                    {ledger.totalTokens}
                  </p>
                  <div className="settings-usage-section">
                    <span className="settings-usage-section__title">按服务商</span>
                    {renderLedgerBuckets(ledger.byProvider, '这个时间窗还没有真实调用。')}
                  </div>
                  <div className="settings-usage-section">
                    <span className="settings-usage-section__title">按驻场 Agent</span>
                    {renderLedgerBuckets(ledger.byAssistant, '这个时间窗还没有真实调用。')}
                  </div>
                </>
              ) : (
                <p className="settings-note">正在读取账本…</p>
              )}
            </div>
          </div>
        )

      case 'appearance':
        // 外观四轴：与主壳共享同一份状态，改完立即生效并落盘
        return <AppearanceSettings value={appearance} onChange={onAppearanceChange} />

      case 'typography':
        return <TypographySettings />

      case 'data-backup':
        return (
          <div className="settings-form">
            <p className="settings-note">
              导出为 JSON 文本（含会话、助手与设置）；恢复时可选清空写入或只合并新增。
            </p>
            <div className="settings__actions">
              <button className="settings__save" type="button" onClick={() => void exportBackup()}>
                复制备份
              </button>
              <button
                className="settings__clear"
                type="button"
                onClick={() => void importBackup('merge')}
              >
                合并导入
              </button>
              <button
                className="settings__clear"
                type="button"
                onClick={() => void importBackup('replace')}
              >
                清空并恢复
              </button>
            </div>
          </div>
        )

      case 'credentials':
        // 凭据管理：这里不重复渲染整张卡，只给反重力一个摘要入口——
        // 认证配置与账号统一在「AI 提供商账户」页管理，避免两处都能改、改出不一致。
        return (
          <div className="settings-form">
            <p className="settings-note">
              API Key 与 CLI 凭据按服务商分别保存；反重力的账号与登录统一在
              「AI Agent → AI 提供商账户」里管理，运行时的安装与验活在「AI Agent → 代理」。
            </p>
            <div className="settings__actions">
              <button
                className="settings__save"
                type="button"
                onClick={() => {
                  setSectionId('provider-accounts')
                  setFocusAntigravity(true)
                }}
              >
                打开反重力账号与登录
              </button>
              <button
                className="settings__clear"
                type="button"
                onClick={() => setSectionId('agents')}
              >
                打开代理运行时
              </button>
            </div>
          </div>
        )

      default:
        return (
          <div className="settings-form">
            <p className="settings-note">{section.description}</p>
            <p className="settings-note">这一块还没接入真实数据，先保留结构占位。</p>
          </div>
        )
    }
  }

  return (
    <div className="settings-page" role="dialog" aria-modal="true" aria-label="设置">
      <div className="settings-page__side">
        <div className="settings-page__title">设置</div>
        <div className="settings-search">
          <Icon name="search" size={13} />
          <input
            value={query}
            placeholder="搜索设置"
            aria-label="搜索设置"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <nav className="settings-page__nav">
          {groups.map((group) => (
            <div key={group.id} className="settings-nav-group">
              <span className="settings-nav-group__label">{group.label}</span>
              {group.sections.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={item.id === sectionId}
                  onClick={() => {
                    setSectionId(item.id)
                    setMessage(null)
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
          {groups.length === 0 ? <p className="settings-note">没有匹配的设置项。</p> : null}
        </nav>
      </div>

      <div className="settings-page__main">
        <header className="settings-page__head">
          <h2>{section.label}</h2>
          <span className="topbar__spacer" />
          <button
            className="icon-btn"
            type="button"
            onClick={onClose}
            title="关闭设置"
            aria-label="关闭设置"
          >
            <Icon name="x" />
          </button>
        </header>
        <div className="settings-page__body">
          {message ? <div className="settings__message">{message}</div> : null}
          {renderSection()}
        </div>
      </div>
    </div>
  )
}
