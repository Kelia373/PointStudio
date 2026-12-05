// 设置 → AI Agent → AI 提供商账户。
//
// 结构对齐 Orca AI Provider Accounts：一页管完所有「提供模型、带计费/配额」的账户，
// 按两类清晰分组，每组只放真实接通的链路：
//
// 1. **OAuth / 订阅账户**：反重力（隔离多账号 + 4 种认证方式 + 7 态登录）
// 2. **API Key 与本地模型账户**：DeepSeek / OpenCode Go / Ollama / 自定义 OpenAI 兼容商
//
// 两条硬规矩：
// - **无假开关、无置灰无效表单**：还没接通原生协议的（Anthropic / Gemini 原生）不再占坑。
// - **不自己持有真相**：账户状态来自 `providers.listAccounts()`，登录态来自 useAntigravity。
import { useCallback, useEffect, useMemo, useState } from 'react'

import { describeError } from '../../../shared/i18n/errors.ts'
import type {
  ProviderAccountViewDto,
  ProviderUsageDto
} from '../../../shared/types/ipc.ts'
import AntigravityAccountsSection from './AntigravityAccountsSection'
import Icon from './Icon'
import ProviderLogo from './ProviderLogo'
import {
  addCustomApiProvider,
  providerDisplayName,
  removeCustomApiProvider,
  type ApiProviderProfile,
  type ModelServicesState
} from '../lib/modelServices'
import { mergeDiscoveredIntoServices } from '../lib/modelPicker'
import type { AntigravityController } from '../lib/useAntigravity'

/** 直接连通 API 的服务商（都走真实 `providers.*` IPC）。 */
const API_PROVIDER_IDS = [
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'opencode-go', name: 'OpenCode Go' }
] as const

/** 本地模型账户：只有 Ollama 接通了主进程链路。 */
const LOCAL_PROVIDER_IDS = [{ id: 'ollama', name: 'Ollama（本地）' }] as const

const WINDOW_LABEL: Record<string, string> = {
  rolling: '5h 滚动',
  weekly: '每周',
  monthly: '每月'
}

export default function ProviderAccountsSettings({
  antigravity,
  focusAntigravity,
  services,
  onServicesChange
}: {
  antigravity: AntigravityController
  /** 从「代理」页跳过来时用来滚动到反重力那段。 */
  focusAntigravity: boolean
  /**
   * 模型服务目录由 SettingsPage 持有并持久化。
   *
   * 这里刻意不自己再读一次 localStorage：两个组件各 `useState` + 各写回，
   * 会让「加了自定义服务商、切到别的页、再切回来」出现两边不同步，
   * 也可能让后挂载的那个用旧值覆盖掉前一个的改动。
   */
  services: ModelServicesState
  onServicesChange: (next: ModelServicesState) => void
}) {
  const [accounts, setAccounts] = useState<ProviderAccountViewDto[]>([])
  const [selectedId, setSelectedId] = useState<string>('deepseek')
  const [apiKey, setApiKey] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [usageByProvider, setUsageByProvider] = useState<Record<string, ProviderUsageDto>>({})
  const [addingProvider, setAddingProvider] = useState(false)
  const [newProviderName, setNewProviderName] = useState('')
  const [newProviderBaseUrl, setNewProviderBaseUrl] = useState('')
  const [newProviderModel, setNewProviderModel] = useState('')

  useEffect(() => {
    void window.pointstudio.providers.listAccounts().then(setAccounts)
  }, [])

  /** 目录是受控的：所有改动折成函数式更新再上报，调用点写法保持不变。 */
  const setServices = useCallback(
    (next: ModelServicesState | ((current: ModelServicesState) => ModelServicesState)): void => {
      onServicesChange(typeof next === 'function' ? next(services) : next)
    },
    [onServicesChange, services]
  )

  /** 自定义服务商也归在这一组：它们本来就是「API Key 账户」。 */
  const customProviders = useMemo(
    () => services.api.filter((item) => item.id.startsWith('custom-')),
    [services.api]
  )

  const rows = useMemo(() => {
    const fixed = [...API_PROVIDER_IDS, ...LOCAL_PROVIDER_IDS].map((item) => ({
      id: item.id,
      name: item.name
    }))
    return [...fixed, ...customProviders.map((item) => ({ id: item.id, name: item.name }))]
  }, [customProviders])

  const selected = services.api.find((item) => item.id === selectedId) ?? null
  const selectedLocal = services.local.find((item) => item.id === selectedId) ?? null

  function accountOf(providerId: string): ProviderAccountViewDto | undefined {
    return accounts.find((item) => item.providerId === providerId)
  }

  function patchApi(id: string, patch: Partial<ApiProviderProfile>): void {
    setServices((current) => ({
      ...current,
      api: current.api.map((item) => (item.id === id ? { ...item, ...patch } : item))
    }))
  }

  function patchLocal(id: string, patch: { baseUrl?: string; models?: string[] }): void {
    setServices((current) => ({
      ...current,
      local: current.local.map((item) => (item.id === id ? { ...item, ...patch } : item))
    }))
  }

  async function refreshAccounts(): Promise<void> {
    setAccounts(await window.pointstudio.providers.listAccounts())
  }

  /** 与 services 里同名函数一致：自定义商走 openai-compatible，OpenCode Go 有专属网关。 */
  function wireProtocolOf(
    profile: ApiProviderProfile
  ): 'openai-compatible' | 'deepseek' | 'opencode-go' {
    if (profile.id === 'opencode-go') {
      return 'opencode-go'
    }
    return profile.protocol === 'deepseek' ? 'deepseek' : 'openai-compatible'
  }

  async function saveAccount(): Promise<void> {
    if (selected === null) {
      return
    }
    setBusyKey(`save:${selected.id}`)
    setMessage(null)
    try {
      const saved = await window.pointstudio.providers.saveAccount({
        providerId: selected.id,
        protocol: wireProtocolOf(selected),
        // 只有当前行有 Key 输入；留空表示沿用已保存的 Key。
        apiKey,
        baseUrl: selected.baseUrl,
        defaultModel: selected.defaultModel
      })
      if (!saved.ok) {
        setMessage(describeError(saved.code))
        return
      }
      setApiKey('')
      await refreshAccounts()
      setMessage(
        `${selected.name} 凭据已保存${saved.value.hasKey ? `（${saved.value.maskedKey}）` : ''}`
      )
    } finally {
      setBusyKey(null)
    }
  }

  async function clearAccount(providerId: string): Promise<void> {
    const cleared = await window.pointstudio.providers.clearAccount(providerId)
    if (!cleared.ok) {
      setMessage(describeError(cleared.code))
      return
    }
    await refreshAccounts()
    setMessage(`已清除 ${providerDisplayName(providerId, services)} 的凭据`)
  }

  async function fetchModels(providerId: string): Promise<void> {
    setBusyKey(`models:${providerId}`)
    setMessage(null)
    try {
      const result = await window.pointstudio.providers.fetchModels(providerId)
      if (!result.ok) {
        setMessage(describeError(result.code))
        return
      }
      const discovered = result.value.models
      setServices((current) => mergeDiscoveredIntoServices(current, providerId, discovered))
      setMessage(`✓ 已连通 · 获取 ${discovered.length} 个模型 · ${result.value.latencyMs} ms`)
    } finally {
      setBusyKey(null)
    }
  }

  async function fetchUsage(providerId: string): Promise<void> {
    setBusyKey(`usage:${providerId}`)
    setMessage(null)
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

  function createProvider(): void {
    if (newProviderName.trim() === '' || newProviderBaseUrl.trim() === '') {
      setMessage('自定义服务商需要名称与 Base URL')
      return
    }
    const next = addCustomApiProvider(services, {
      name: newProviderName,
      baseUrl: newProviderBaseUrl,
      model: newProviderModel
    })
    const added = next.api[next.api.length - 1]!
    setServices(next)
    setSelectedId(added.id)
    setAddingProvider(false)
    setNewProviderName('')
    setNewProviderBaseUrl('')
    setNewProviderModel('')
    setMessage(`已添加 ${added.name}，可以继续填模型与凭据`)
  }

  function removeProvider(id: string): void {
    setServices((current) => removeCustomApiProvider(current, id))
    setSelectedId('deepseek')
    setMessage('已删除自定义服务商')
  }

  function renderUsage(providerId: string) {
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
            </div>
          ))}
          {(usage.balances ?? []).length === 0 ? (
            <p className="settings-note">平台未返回余额明细。</p>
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
          </div>
        ))}
        {(usage.windows ?? []).length === 0 ? (
          <p className="settings-note">平台未返回配额窗口。</p>
        ) : null}
      </div>
    )
  }

  return (
    <div className="settings-form">
      {/* ------------------------------------------------------------ OAuth / 订阅 */}
      <section
        className={`accounts-section${focusAntigravity ? ' is-focused' : ''}`}
        id="provider-account-antigravity"
      >
        <header className="accounts-section__head">
          <h3>OAuth / 订阅账户</h3>
          <span className="accounts-section__hint">按账号隔离登录态，互不污染</span>
        </header>
        <p className="settings-note">
          这类账户按「订阅」提供模型，登录后由官方接口发放额度。反重力的运行时安装与
          验活在「代理」页管理，这里只负责账号与登录。
        </p>
        <AntigravityAccountsSection antigravity={antigravity} />
      </section>

      {/* ------------------------------------------------------------ API Key / 本地 */}
      <section className="accounts-section">
        <header className="accounts-section__head">
          <h3>API Key 与本地模型账户</h3>
          <span className="accounts-section__hint">按服务商独立保存凭据</span>
        </header>

        <div className="settings-split">
          <div className="settings-rail">
            <ul className="settings-list">
              {rows.map((row) => (
                <li key={row.id}>
                  <button
                    className={`settings-list__item${row.id === selectedId ? ' is-on' : ''}`}
                    type="button"
                    onClick={() => {
                      setSelectedId(row.id)
                      setApiKey('')
                      setMessage(null)
                    }}
                  >
                    <span className="settings-list__logo">
                      <ProviderLogo providerId={row.id} size={16} />
                    </span>
                    <span className="settings-list__name">{row.name}</span>
                    <span
                      className={`settings-dot${accountOf(row.id)?.hasKey ? ' is-on' : ''}`}
                      title={accountOf(row.id)?.hasKey ? '已配置凭据' : '未配置凭据'}
                    />
                  </button>
                </li>
              ))}
            </ul>

            {addingProvider ? (
              <div className="settings-rail__new">
                <input
                  className="settings__input"
                  value={newProviderName}
                  placeholder="服务商名称"
                  aria-label="服务商名称"
                  onChange={(event) => setNewProviderName(event.target.value)}
                />
                <input
                  className="settings__input"
                  value={newProviderBaseUrl}
                  placeholder="https://api.example.com/v1"
                  aria-label="Base URL"
                  onChange={(event) => setNewProviderBaseUrl(event.target.value)}
                />
                <input
                  className="settings__input"
                  value={newProviderModel}
                  placeholder="首个模型（可选）"
                  aria-label="首个模型"
                  onChange={(event) => setNewProviderModel(event.target.value)}
                />
                <div className="settings-rail__new-actions">
                  <button className="settings__save" type="button" onClick={createProvider}>
                    创建
                  </button>
                  <button
                    className="settings__clear"
                    type="button"
                    onClick={() => setAddingProvider(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="settings-rail__add"
                type="button"
                onClick={() => setAddingProvider(true)}
              >
                <Icon name="plus" size={12} />
                添加自定义 OpenAI 兼容服务商
              </button>
            )}
          </div>

          <div className="settings-form">
            {selected !== null ? (
              <>
                <div className="settings-detail__head">
                  <span className="settings-detail__logo">
                    <ProviderLogo providerId={selected.id} size={28} />
                  </span>
                  <span className="settings-detail__title">
                    <span className="settings-detail__name">{selected.name}</span>
                    <span className="settings-detail__badge">
                      {selected.id === 'opencode-go' ? 'OpenCode Go 网关' : 'OpenAI 兼容 / DeepSeek'}
                    </span>
                  </span>
                </div>

                <label className="settings__row">
                  <span className="settings__label">Base URL</span>
                  <input
                    className="settings__input"
                    value={selected.baseUrl}
                    onChange={(event) => patchApi(selected.id, { baseUrl: event.target.value })}
                  />
                </label>
                <label className="settings__row">
                  <span className="settings__label">默认模型</span>
                  <input
                    className="settings__input"
                    value={selected.defaultModel}
                    onChange={(event) =>
                      patchApi(selected.id, { defaultModel: event.target.value })
                    }
                  />
                </label>
                <label className="settings__row">
                  <span className="settings__label">API Key</span>
                  <input
                    className="settings__input"
                    type="password"
                    value={apiKey}
                    placeholder={
                      accountOf(selected.id)?.hasKey
                        ? `已保存 ${accountOf(selected.id)?.maskedKey}，留空则不修改`
                        : 'sk-…'
                    }
                    autoComplete="off"
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </label>

                <div className="settings__actions">
                  <button
                    className="settings__save"
                    type="button"
                    disabled={busyKey === `save:${selected.id}`}
                    onClick={() => void saveAccount()}
                  >
                    {busyKey === `save:${selected.id}` ? '保存中…' : '保存凭据'}
                  </button>
                  <button
                    className="settings__save"
                    type="button"
                    disabled={busyKey === `models:${selected.id}`}
                    onClick={() => void fetchModels(selected.id)}
                  >
                    {busyKey === `models:${selected.id}` ? '拉取中…' : '拉取模型列表'}
                  </button>
                  <button
                    className="settings__clear"
                    type="button"
                    disabled={busyKey === `usage:${selected.id}`}
                    onClick={() => void fetchUsage(selected.id)}
                  >
                    {busyKey === `usage:${selected.id}` ? '刷新中…' : '刷新余额/配额'}
                  </button>
                  {accountOf(selected.id)?.hasKey ? (
                    <button
                      className="settings__clear"
                      type="button"
                      onClick={() => void clearAccount(selected.id)}
                    >
                      清除凭据
                    </button>
                  ) : null}
                </div>

                {renderUsage(selected.id)}

                {selected.id.startsWith('custom-') ? (
                  <button
                    className="settings__clear"
                    type="button"
                    onClick={() => removeProvider(selected.id)}
                  >
                    删除这个自定义服务商
                  </button>
                ) : null}
              </>
            ) : selectedLocal !== null ? (
              <>
                <div className="settings-detail__head">
                  <span className="settings-detail__logo">
                    <ProviderLogo providerId={selectedLocal.id} size={28} />
                  </span>
                  <span className="settings-detail__title">
                    <span className="settings-detail__name">{selectedLocal.name}</span>
                    <span className="settings-detail__badge">本地运行时 · 不产生 API 费用</span>
                  </span>
                </div>

                <label className="settings__row">
                  <span className="settings__label">Base URL</span>
                  <input
                    className="settings__input"
                    value={selectedLocal.baseUrl}
                    onChange={(event) =>
                      patchLocal(selectedLocal.id, { baseUrl: event.target.value })
                    }
                  />
                </label>
                <label className="settings__row">
                  <span className="settings__label">模型（逗号分隔）</span>
                  <input
                    className="settings__input"
                    value={selectedLocal.models.join(', ')}
                    onChange={(event) =>
                      patchLocal(selectedLocal.id, {
                        models: event.target.value
                          .split(/[,，]/)
                          .map((item) => item.trim())
                          .filter((item) => item !== '')
                      })
                    }
                  />
                </label>

                <div className="settings__actions">
                  <button
                    className="settings__save"
                    type="button"
                    disabled={busyKey === `save:${selectedLocal.id}`}
                    onClick={() => {
                      setBusyKey(`save:${selectedLocal.id}`)
                      void window.pointstudio.providers
                        .saveAccount({
                          providerId: selectedLocal.id,
                          protocol: 'ollama',
                          baseUrl: selectedLocal.baseUrl,
                          defaultModel: selectedLocal.models[0]
                        })
                        .then(async (saved) => {
                          if (!saved.ok) {
                            setMessage(describeError(saved.code))
                            return
                          }
                          await refreshAccounts()
                          setMessage('Ollama 已写入主进程，不影响其它服务商的 Key')
                        })
                        .finally(() => setBusyKey(null))
                    }}
                  >
                    {busyKey === `save:${selectedLocal.id}` ? '保存中…' : '写入主进程'}
                  </button>
                  <button
                    className="settings__clear"
                    type="button"
                    disabled={busyKey === `models:${selectedLocal.id}`}
                    onClick={() => void fetchModels(selectedLocal.id)}
                  >
                    {busyKey === `models:${selectedLocal.id}` ? '拉取中…' : '拉取本地模型'}
                  </button>
                  {accountOf(selectedLocal.id)?.hasKey ? (
                    <button
                      className="settings__clear"
                      type="button"
                      onClick={() => void clearAccount(selectedLocal.id)}
                    >
                      清除配置
                    </button>
                  ) : null}
                </div>
                <p className="settings-note">
                  写入主进程只送 Base URL 与首个模型；本地运行时不需要 API Key。
                </p>
              </>
            ) : (
              <p className="settings-note">选择左侧的服务商来配置凭据。</p>
            )}
          </div>
        </div>
      </section>

      {message ? <div className="settings__message">{message}</div> : null}
    </div>
  )
}
