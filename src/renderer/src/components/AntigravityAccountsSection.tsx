// 设置 → AI 提供商账户 → 反重力账号段。
//
// 只负责「账号 + 认证 + 登录」，运行时的安装与验活在「代理」页。
// 这样两页的职责不重叠：代理回答「怎么跑」，这里回答「用谁的额度」。
//
// 两条自守规则（和旧卡片一致，不能因为拆分而丢）：
// 1. **不自己持有真相**：状态全部来自 useAntigravity，按钮只发请求。
// 2. **不显示不可操作的东西**：运行时缺失时登录按钮禁用并说明原因，
//    而不是点下去弹一个看不懂的错误码。
import { useEffect, useRef, useState } from 'react'

import { describeError } from '../../../shared/i18n/errors.ts'
import type { AntigravityAuthFlowDto, AntigravityAuthMethod } from '../../../shared/types/ipc.ts'
import type { AntigravityController } from '../lib/useAntigravity'

export const AUTH_METHOD_LABEL: Record<
  AntigravityAuthMethod,
  { label: string; note: string }
> = {
  'oauth-personal': { label: 'Google 个人账号', note: 'OAuth 登录，走你的个人 Google 账号' },
  'oauth-business': { label: 'Google 企业 / GCP', note: '需要填写 GCP 项目与区域' },
  'gemini-api-key': { label: 'Gemini API Key', note: '用 Key 直接认证，不弹浏览器' },
  'agent-platform': { label: 'Agent Platform', note: '走反重力自有平台账号' }
}

const PHASE_LABEL: Record<AntigravityAuthFlowDto['phase'], string> = {
  idle: '未开始',
  starting: '正在启动运行时',
  waiting: '等待浏览器授权',
  verifying: '正在验证账号',
  signedIn: '已登录',
  failed: '登录失败',
  cancelled: '已取消',
  expired: '等待超时'
}

export default function AntigravityAccountsSection({
  antigravity
}: {
  antigravity: AntigravityController
}) {
  const [authMethod, setAuthMethod] = useState<AntigravityAuthMethod>('oauth-personal')
  const [gcpProject, setGcpProject] = useState('')
  const [gcpLocation, setGcpLocation] = useState('')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [callbackUrl, setCallbackUrl] = useState('')

  const active = antigravity.active
  const runtimeReady = antigravity.runtimeReady
  const flow = antigravity.flow
  const phase = flow?.phase ?? 'idle'

  // 切换当前账号时，表单跟着换成该账号已保存的配置。
  const activeIdRef = useRef<string | null>(null)
  useEffect(() => {
    const nextId = active?.id ?? null
    if (nextId === activeIdRef.current) {
      return
    }
    activeIdRef.current = nextId
    if (active) {
      setAuthMethod(active.authMethod)
      setGcpProject(active.gcpProject ?? '')
      setGcpLocation(active.gcpLocation ?? '')
      setApiKeyDraft('')
    }
  }, [active])

  function saveConfig(): void {
    if (!active) {
      return
    }
    // 只有真的输入了新 Key 才传 apiKey；留空表示「保留已存的 Key」。
    // 传空串会被服务层当成「显式清空」，把用户已保存的 Key 静默删掉。
    antigravity.saveAuthConfig(
      {
        profileId: active.id,
        authMethod,
        gcpProject: authMethod === 'oauth-business' ? gcpProject : null,
        gcpLocation: authMethod === 'oauth-business' ? gcpLocation : null,
        ...(authMethod === 'gemini-api-key' ? { apiKey: apiKeyDraft.trim() } : {})
      },
      () => setApiKeyDraft('')
    )
  }

  return (
    <div className="accounts-provider">
      <header className="accounts-provider__head">
        <div className="accounts-provider__title">
          <span className="accounts-provider__name">Google Antigravity</span>
          <span className="accounts-provider__sub">
            隔离账号 · 每个账号独占目录与环境变量
          </span>
        </div>
        <span
          className={`agents-pill ${
            phase === 'signedIn' ? 'is-ok' : antigravity.authPending ? 'is-warn' : 'is-off'
          }`}
        >
          {PHASE_LABEL[phase]}
        </span>
      </header>

      {/* ------------------------------------------------------------ 账号列表 */}
      <section className="accounts-block">
        <header className="accounts-block__head">
          <h4>隔离账号（{antigravity.status?.profiles.length ?? 0}）</h4>
        </header>

        {antigravity.status && antigravity.status.profiles.length > 0 ? (
          <ul className="agy-profiles">
            {antigravity.status.profiles.map((profile) => {
              const isActive = profile.id === antigravity.status?.activeProfileId
              return (
                <li key={profile.id} className={`agy-profile${isActive ? ' is-active' : ''}`}>
                  <button
                    className="agy-profile__pick"
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => antigravity.switchProfile(profile.id)}
                  >
                    <span className="agy-profile__name">
                      {profile.label}
                      {isActive ? <span className="agents-pill is-on">当前</span> : null}
                    </span>
                    <span className="agy-profile__meta">
                      {profile.email ?? '未登录'} · {AUTH_METHOD_LABEL[profile.authMethod].label}
                      {profile.hasApiKey ? ' · 已存 Key' : ''}
                    </span>
                  </button>
                  <div className="agy-profile__ops">
                    {profile.signedIn ? (
                      <button
                        className="agy-mini"
                        type="button"
                        disabled={antigravity.busy === `signout:${profile.id}`}
                        onClick={() => antigravity.signOut(profile)}
                      >
                        退出登录
                      </button>
                    ) : null}
                    <button
                      className="agy-mini agy-mini--danger"
                      type="button"
                      disabled={antigravity.busy === `remove:${profile.id}`}
                      onClick={() => antigravity.removeProfile(profile)}
                    >
                      删除
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="agy-note">还没有账号。新建一个隔离账号后再登录。</p>
        )}

        <div className="agy-inline">
          <input
            className="settings__input"
            value={newLabel}
            placeholder="新账号名字（例如：工作号）"
            aria-label="新账号名字"
            onChange={(event) => setNewLabel(event.target.value)}
          />
          <button
            className="settings__save"
            type="button"
            disabled={antigravity.busy === 'create'}
            onClick={() => antigravity.createProfile(newLabel, () => setNewLabel(''))}
          >
            新增隔离账号
          </button>
        </div>
      </section>

      {/* ------------------------------------------------------------ 认证 */}
      <section className="accounts-block">
        <header className="accounts-block__head">
          <h4>认证方式</h4>
        </header>

        <div className="agy-methods" role="tablist" aria-label="认证方式">
          {(Object.keys(AUTH_METHOD_LABEL) as AntigravityAuthMethod[]).map((method) => (
            <button
              key={method}
              className={`agy-method${authMethod === method ? ' is-on' : ''}`}
              type="button"
              role="tab"
              aria-selected={authMethod === method}
              title={AUTH_METHOD_LABEL[method].note}
              onClick={() => setAuthMethod(method)}
            >
              {AUTH_METHOD_LABEL[method].label}
            </button>
          ))}
        </div>

        {authMethod === 'oauth-business' ? (
          <div className="agy-grid">
            <label className="agy-field">
              <span>GCP 项目 ID</span>
              <input
                className="settings__input"
                value={gcpProject}
                placeholder="my-gcp-project"
                onChange={(event) => setGcpProject(event.target.value)}
              />
            </label>
            <label className="agy-field">
              <span>区域</span>
              <input
                className="settings__input"
                value={gcpLocation}
                placeholder="us-central1"
                onChange={(event) => setGcpLocation(event.target.value)}
              />
            </label>
          </div>
        ) : null}

        {authMethod === 'gemini-api-key' ? (
          <div className="agy-inline">
            <input
              className="settings__input"
              type="password"
              value={apiKeyDraft}
              placeholder={active?.apiKeyHint ?? 'AIza…（保存后只显示提示）'}
              aria-label="Gemini API Key"
              autoComplete="off"
              onChange={(event) => setApiKeyDraft(event.target.value)}
            />
            <button className="settings__save" type="button" onClick={saveConfig}>
              保存 Key
            </button>
            {active?.hasApiKey ? (
              <button
                className="settings__clear"
                type="button"
                disabled={antigravity.busy === 'clear-key'}
                onClick={() => active && antigravity.clearApiKey(active)}
              >
                清除
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="agy-actions">
          <button
            className="settings__save"
            type="button"
            disabled={antigravity.busy === 'save-config' || !active}
            onClick={saveConfig}
          >
            保存认证配置
          </button>
          <button
            className="settings__save agy-primary"
            type="button"
            disabled={!runtimeReady || !active || antigravity.authPending || antigravity.busy === 'auth'}
            title={runtimeReady ? undefined : '先到「代理」页安装运行时'}
            onClick={() => active && antigravity.startAuth(active.id)}
          >
            {active?.signedIn ? '重新登录' : '登录'}
          </button>
          {antigravity.authPending ? (
            <button className="settings__clear" type="button" onClick={antigravity.cancelAuth}>
              取消
            </button>
          ) : null}
        </div>

        {!runtimeReady ? (
          <p className="agy-note agy-note--warn">
            运行时还没就绪，登录按钮暂时不可用。先到「代理」页点「一键下载安装」。
          </p>
        ) : null}

        {/* 7 态里只在 waiting / 失败 / 过期 时才需要额外操作项 */}
        {phase === 'waiting' && flow?.authUrl ? (
          <div className="agy-flow">
            <p className="agy-note">
              已在系统浏览器打开授权页。没看到？可以重新打开，或复制链接手动打开。
            </p>
            <code className="agy-flow__url" title={flow.authUrl}>
              {flow.authUrl}
            </code>
            <div className="agy-actions">
              <button className="settings__save" type="button" onClick={antigravity.reopenAuthUrl}>
                重新打开浏览器
              </button>
              <button className="settings__clear" type="button" onClick={antigravity.copyAuthUrl}>
                复制登录链接
              </button>
            </div>
            <div className="agy-inline">
              <input
                className="settings__input"
                value={callbackUrl}
                placeholder="http://127.0.0.1:端口/…（浏览器跳转被拦时粘贴这里）"
                aria-label="手动粘贴回调链接"
                onChange={(event) => setCallbackUrl(event.target.value)}
              />
              <button
                className="settings__save"
                type="button"
                disabled={antigravity.busy === 'callback' || callbackUrl.trim() === ''}
                onClick={() => {
                  antigravity.submitCallbackUrl(callbackUrl.trim())
                  setCallbackUrl('')
                }}
              >
                手动完成验证
              </button>
            </div>
          </div>
        ) : null}

        {phase === 'starting' ? (
          <p className="agy-note">正在启动运行时并等待授权地址…没反应时可直接点「取消」再重试。</p>
        ) : null}

        {phase === 'verifying' ? (
          <p className="agy-note">正在验证账号，请稍候…</p>
        ) : null}

        {phase === 'failed' || phase === 'expired' || phase === 'cancelled' ? (
          <div className="agy-flow agy-flow--bad">
            <p className="agy-note agy-note--warn">
              {flow?.message ?? describeError('E_AGY_AUTH_FAILED')}
            </p>
            <div className="agy-actions">
              <button
                className="settings__save"
                type="button"
                disabled={!runtimeReady || !active}
                onClick={() => active && antigravity.startAuth(active.id)}
              >
                重试
              </button>
            </div>
          </div>
        ) : null}

        {phase === 'signedIn' ? (
          <p className="agy-note agy-note--ok">
            {flow?.message ?? '已登录'}
            {active?.planLabel ? ` · ${active.planLabel}` : ''}
            {active?.lastVerifiedAt ? ` · 验证于 ${formatTime(active.lastVerifiedAt)}` : ''}
          </p>
        ) : null}

        {active?.lastError ? <p className="agy-note agy-note--warn">{active.lastError}</p> : null}
      </section>

      {antigravity.message ? <div className="settings__message">{antigravity.message}</div> : null}
    </div>
  )
}

/** 只做展示：本地时间到「月-日 时:分」，失败原样返回，不伪造。 */
function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
