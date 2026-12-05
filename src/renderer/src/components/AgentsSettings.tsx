// 设置 → AI Agent → 代理（Agents）。
//
// 结构对齐 Orca Agents：只列**真实接通主进程**的代理运行时，一个卡片一个代理。
// 当前有且只有反重力（官方 ACP）一家的运行时管理是真的接通了，
// 所以这里就只出现它——不摆 13 个 localStorage 假 CLI 充数。
//
// 卡片上不放任何「点下去没有链路」的按钮：
// - 运行时：安装 / 重新安装、验活状态、路径与来源、自定义路径
// - 账号：当前关联账号的一行摘要 + 「管理账号 →」（切到 AI 提供商账户并聚焦反重力）
import { useState } from 'react'

import { describeActiveAccount, describeRuntime, runtimeSourceLabel } from '../lib/antigravityView'
import type { AntigravityController } from '../lib/useAntigravity'
import ProviderLogo from './ProviderLogo'
import Icon from './Icon'

export default function AgentsSettings({
  antigravity,
  onManageAccounts
}: {
  antigravity: AntigravityController
  /** 跳到「AI 提供商账户」并把焦点落在反重力上。 */
  onManageAccounts: () => void
}) {
  const [showCustomPath, setShowCustomPath] = useState(false)
  const [customPath, setCustomPath] = useState('')

  const runtime = antigravity.status?.runtime ?? null
  const pill = describeRuntime(runtime)
  const progress = antigravity.progress

  return (
    <div className="settings-form">
      <p className="settings-note">
        代理是能替你在本机执行任务的智能体运行时，与「AI 提供商账户」里的模型账号分开管理：
        运行时负责怎么跑，账户负责用谁的额度。
      </p>

      <ul className="agents-list">
        <li className="agents-card">
          <div className="agents-card__head">
            <span className="agents-card__logo" aria-hidden="true">
              <ProviderLogo providerId="antigravity" size={28} />
            </span>
            <div className="agents-card__title">
              <span className="agents-card__name">
                Google Antigravity
                <span className="agents-tag">ACP</span>
              </span>
              <span className="agents-card__sub">Google 官方 ACP 运行时 · 多账号隔离登录</span>
            </div>
            <span className={`agents-pill is-${pill.tone}`}>{pill.label}</span>
          </div>

          {pill.detail ? (
            <p className={`agents-note${pill.tone === 'warn' ? ' is-warn' : ''}`}>{pill.detail}</p>
          ) : null}

          <div className="agents-kv">
            <span className="agents-kv__k">来源</span>
            <span className="agents-kv__v">{runtimeSourceLabel(runtime?.source ?? 'missing')}</span>
            <span className="agents-kv__k">版本</span>
            <span className="agents-kv__v">{runtime?.version ?? '—'}</span>
            <span className="agents-kv__k">路径</span>
            <span className="agents-kv__v agents-kv__v--mono" title={runtime?.executablePath ?? ''}>
              {runtime?.executablePath ?? '—'}
            </span>
          </div>

          {progress ? (
            <div className="agents-progress" aria-live="polite">
              <div className="agents-progress__bar">
                <span
                  className={`agents-progress__fill${progress.stage === 'error' ? ' is-error' : ''}`}
                  style={{ width: `${progress.percent ?? 100}%` }}
                />
              </div>
              <span className={`agents-progress__text${progress.stage === 'error' ? ' is-error' : ''}`}>
                {progress.message}
              </span>
            </div>
          ) : null}

          <div className="agents-actions">
            <button
              className="settings__save"
              type="button"
              disabled={antigravity.busy === 'install'}
              onClick={antigravity.install}
            >
              {antigravity.busy === 'install'
                ? '安装中…'
                : runtime?.installed
                  ? '重新下载安装'
                  : '一键下载安装'}
            </button>
            <button
              className="settings__clear"
              type="button"
              aria-expanded={showCustomPath}
              onClick={() => setShowCustomPath((value) => !value)}
            >
              自定义路径
            </button>
          </div>

          {showCustomPath ? (
            <div className="agents-inline">
              <input
                className="settings__input"
                value={customPath}
                placeholder="C:\Tools\agy_acp_server.exe（留空恢复自动探测）"
                aria-label="自定义运行时路径"
                onChange={(event) => setCustomPath(event.target.value)}
              />
              <button
                className="settings__save"
                type="button"
                disabled={antigravity.busy === 'custom-path'}
                onClick={() =>
                  antigravity.setCustomRuntimePath(customPath.trim() === '' ? null : customPath.trim(), () =>
                    setCustomPath('')
                  )
                }
              >
                应用
              </button>
            </div>
          ) : null}

          <div className="agents-account">
            <span className="agents-account__text">
              <span className="agents-account__k">当前关联账号</span>
              <span className="agents-account__v">{describeActiveAccount(antigravity.status)}</span>
            </span>
            <button className="agents-account__go" type="button" onClick={onManageAccounts}>
              管理账号
              <Icon name="chevron-right" size={13} />
            </button>
          </div>
        </li>
      </ul>

      {antigravity.message ? <div className="settings__message">{antigravity.message}</div> : null}
    </div>
  )
}
