// 设置 → 模型服务 → 反重力 Antigravity（ACP 运行时接入）。
//
// 这个卡片承担三块，顺序就是用户实际操作的顺序：
//   1. 运行时：装没装、从哪来、验没验活（装之前后面两步都点不动）；
//   2. 账号：多开隔离账号，切换 / 退出 / 删除；
//   3. 认证：选 4 种模式之一，然后走 7 态登录。
//
// 两条自守规则（否则就是「假状态」）：
// 1. **不自己持有真相**：状态全部来自 `antigravity.status()` 与事件；按钮只发请求。
// 2. **不显示不可操作的东西**：运行时缺失时，登录按钮禁用并说明原因，
//    而不是点下去弹一个看不懂的错误码。
import { useCallback, useEffect, useRef, useState } from 'react'

import { describeError } from '../../../shared/i18n/errors.ts'
import type {
  AntigravityAuthFlowDto,
  AntigravityAuthMethod,
  AntigravityProfileDto,
  AntigravityStatusDto
} from '../../../shared/types/ipc.ts'
import Icon from './Icon'

const AUTH_METHOD_LABEL: Record<AntigravityAuthMethod, { label: string; note: string }> = {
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

const SOURCE_LABEL: Record<AntigravityStatusDto['runtime']['source'], string> = {
  managed: 'PointStudio 托管安装',
  path: '系统 PATH',
  custom: '自定义路径',
  missing: '未找到'
}

/** 安装进度：stage 只有 done 之后才算成功，error 要红色。 */
interface InstallProgressView {
  stage: string
  percent: number | null
  message: string
}

export default function AntigravitySettingsCard() {
  const [status, setStatus] = useState<AntigravityStatusDto | null>(null)
  const [flow, setFlow] = useState<AntigravityAuthFlowDto | null>(null)
  const [progress, setProgress] = useState<InstallProgressView | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const [authMethod, setAuthMethod] = useState<AntigravityAuthMethod>('oauth-personal')
  const [gcpProject, setGcpProject] = useState('')
  const [gcpLocation, setGcpLocation] = useState('')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [callbackUrl, setCallbackUrl] = useState('')
  const [showCustomPath, setShowCustomPath] = useState(false)
  const [customPath, setCustomPath] = useState('')

  const active = status?.profiles.find((item) => item.id === status.activeProfileId) ?? null

  /** 统一的「调一个桥、收一个结果」：错误码统一翻成中文，不在各处抄。 */
  const run = useCallback(
    async <T,>(
      key: string,
      action: () => Promise<{ ok: true; value: T } | { ok: false; code: string }>,
      apply: (value: T) => void
    ): Promise<void> => {
      setBusy(key)
      setMessage(null)
      try {
        const result = await action()
        if (result.ok) {
          apply(result.value)
        } else {
          setMessage(describeError(result.code))
        }
      } catch (error) {
        setMessage(error instanceof Error ? error.message : '操作失败')
      } finally {
        setBusy(null)
      }
    },
    []
  )

  useEffect(() => {
    void (async () => {
      const initial = await window.pointstudio.antigravity.status()
      setStatus(initial)
      setFlow(initial.authFlow)
      if (initial.activeProfileId) {
        const profile = initial.profiles.find((item) => item.id === initial.activeProfileId)
        if (profile) {
          setAuthMethod(profile.authMethod)
          setGcpProject(profile.gcpProject ?? '')
          setGcpLocation(profile.gcpLocation ?? '')
        }
      }
    })()
  }, [])

  useEffect(() => {
    // 状态与进度都由主进程推：这里只落地，不轮询。
    return window.pointstudio.antigravity.onEvent((event) => {
      if (event.type === 'install-progress') {
        setProgress({ stage: event.stage, percent: event.percent, message: event.message })
        return
      }
      if (event.type === 'auth-flow') {
        setFlow(event.flow)
        return
      }
      setStatus(event.status)
      setFlow(event.status.authFlow)
    })
  }, [])

  // 切换当前账号时，表单跟着换成该账号已保存的配置。
  const activeIdRef = useRef<string | null>(null)
  useEffect(() => {
    const nextId = status?.activeProfileId ?? null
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
  }, [status?.activeProfileId, active])

  function install(): void {
    setProgress({ stage: 'fetching-registry', percent: null, message: '正在获取官方 ACP Registry…' })
    void run(
      'install',
      () => window.pointstudio.antigravity.installRuntime(),
      (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      }
    )
  }

  function createProfile(): void {
    const label = newLabel.trim()
    if (label === '') {
      setMessage(describeError('E_AGY_LABEL_REQUIRED'))
      return
    }
    void run(
      'create',
      () => window.pointstudio.antigravity.createProfile({ label }),
      () => {
        setNewLabel('')
        void window.pointstudio.antigravity.status().then(setStatus)
      }
    )
  }

  function switchProfile(profileId: string): void {
    void run(
      `switch:${profileId}`,
      () => window.pointstudio.antigravity.switchProfile(profileId),
      (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      }
    )
  }

  function removeProfile(profile: AntigravityProfileDto): void {
    void run(
      `remove:${profile.id}`,
      () => window.pointstudio.antigravity.removeProfile(profile.id),
      (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      }
    )
  }

  function signOut(profile: AntigravityProfileDto): void {
    void run(
      `signout:${profile.id}`,
      () => window.pointstudio.antigravity.signOut(profile.id),
      (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      }
    )
  }

  function saveConfig(): void {
    if (!active) {
      setMessage('先新建或选中一个账号')
      return
    }
    // 只有真的输入了新 Key 才传 apiKey；留空表示「保留已存的 Key」。
    // 传空串会被服务层当成「显式清空」，把用户已保存的 Key 静默删掉。
    const keyDraft = apiKeyDraft.trim()
    void run(
      'save-config',
      () =>
        window.pointstudio.antigravity.saveAuthConfig({
          profileId: active.id,
          authMethod,
          gcpProject: authMethod === 'oauth-business' ? gcpProject : null,
          gcpLocation: authMethod === 'oauth-business' ? gcpLocation : null,
          ...(authMethod === 'gemini-api-key' && keyDraft !== '' ? { apiKey: keyDraft } : {})
        }),
      () => {
        setApiKeyDraft('')
        void window.pointstudio.antigravity.status().then(setStatus)
      }
    )
  }

  function clearApiKey(): void {
    if (!active) {
      return
    }
    // 这个按钮是**唯一**显式清空 Key 的入口：传空串是故意的。
    void run(
      'clear-key',
      () =>
        window.pointstudio.antigravity.saveAuthConfig({
          profileId: active.id,
          authMethod: active.authMethod,
          apiKey: ''
        }),
      () => {
        void window.pointstudio.antigravity.status().then(setStatus)
      }
    )
  }

  function startAuth(): void {
    if (!active) {
      setMessage('先新建或选中一个账号')
      return
    }
    void run(
      'auth',
      () => window.pointstudio.antigravity.startAuth(active.id),
      (next) => setFlow(next)
    )
  }

  function cancelAuth(): void {
    void run(
      'cancel',
      () => window.pointstudio.antigravity.cancelAuth(),
      (next) => setFlow(next)
    )
  }

  function submitCallback(): void {
    const url = callbackUrl.trim()
    if (url === '') {
      return
    }
    void run(
      'callback',
      () => window.pointstudio.antigravity.submitCallbackUrl(url),
      (next) => {
        setFlow(next)
        setCallbackUrl('')
      }
    )
  }

  function applyCustomPath(): void {
    const path = customPath.trim()
    void run(
      'custom-path',
      () => window.pointstudio.antigravity.setCustomRuntimePath(path === '' ? null : path),
      (next) => {
        setStatus(next)
        setFlow(next.authFlow)
        setCustomPath('')
      }
    )
  }

  function copyAuthUrl(): void {
    if (!flow?.authUrl) {
      return
    }
    void window.pointstudio.clipboard.writeText(flow.authUrl).then((ok) => {
      setMessage(ok ? '登录链接已复制，可以粘贴到任意浏览器打开' : '复制失败，请手动选中链接复制')
    })
  }

  function reopenBrowser(): void {
    if (!flow?.authUrl) {
      return
    }
    // 真的走主进程 openExternal：之前只复制剪贴板，是个假按钮。
    void run(
      'reopen',
      () => window.pointstudio.antigravity.reopenAuthUrl(),
      (next) => setFlow(next)
    )
  }

  const runtime = status?.runtime ?? null
  const runtimeReady = runtime?.installed === true
  const phase = flow?.phase ?? 'idle'
  const authPending = phase === 'starting' || phase === 'waiting' || phase === 'verifying'

  return (
    <section className="agy-card" aria-label="反重力 Antigravity">
      <header className="agy-card__head">
        <span className="agy-card__logo" aria-hidden="true">
          <Icon name="gauge" size={14} />
        </span>
        <div className="agy-card__title">
          <h3>反重力 Antigravity</h3>
          <span>Google 官方 ACP 运行时 · 多账号隔离登录</span>
        </div>
      </header>

      <p className="settings-note agy-card__honest">
        由 PointStudio 独立托管官方 ACP 运行时，不依赖任何第三方客户端；
        当前官方 ACP 暂未开放配额查询接口，后续开放将自动显示。
      </p>

      {/* ---------------------------------------------------------------- 运行时 */}
      <section className="agy-section">
        <header className="agy-section__head">
          <h4>运行时</h4>
          {runtime ? (
            <span
              className={`agy-badge${runtime.verified ? ' is-ok' : runtime.installed ? ' is-warn' : ' is-off'}`}
            >
              {runtime.installed ? (runtime.verified ? '已就绪' : '未验活') : '未安装'}
            </span>
          ) : null}
        </header>

        <div className="agy-kv">
          <span className="agy-kv__k">来源</span>
          <span className="agy-kv__v">{SOURCE_LABEL[runtime?.source ?? 'missing']}</span>
          <span className="agy-kv__k">版本</span>
          <span className="agy-kv__v">{runtime?.version ?? '—'}</span>
          <span className="agy-kv__k">路径</span>
          <span className="agy-kv__v agy-kv__v--mono" title={runtime?.executablePath ?? ''}>
            {runtime?.executablePath ?? '—'}
          </span>
        </div>

        {runtime?.lastError ? <p className="agy-note agy-note--warn">{runtime.lastError}</p> : null}

        <div className="agy-actions">
          <button
            className="settings__save"
            type="button"
            disabled={busy === 'install'}
            onClick={install}
          >
            {busy === 'install' ? '安装中…' : runtime?.installed ? '重新下载安装' : '一键下载安装'}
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

        {progress ? (
          <div className="agy-progress" aria-live="polite">
            <div className="agy-progress__bar">
              <span
                className={`agy-progress__fill${progress.stage === 'error' ? ' is-error' : ''}`}
                style={{ width: `${progress.percent ?? 100}%` }}
              />
            </div>
            <span
              className={`agy-progress__text${progress.stage === 'error' ? ' is-error' : ''}`}
            >
              {progress.message}
            </span>
          </div>
        ) : null}

        {showCustomPath ? (
          <div className="agy-inline">
            <input
              className="settings__input"
              value={customPath}
              placeholder="C:\Tools\agy.exe 或留空恢复自动探测"
              aria-label="自定义运行时路径"
              onChange={(event) => setCustomPath(event.target.value)}
            />
            <button
              className="settings__save"
              type="button"
              disabled={busy === 'custom-path'}
              onClick={applyCustomPath}
            >
              应用
            </button>
          </div>
        ) : null}
      </section>

      {/* ---------------------------------------------------------------- 账号 */}
      <section className="agy-section">
        <header className="agy-section__head">
          <h4>账号（{status?.profiles.length ?? 0}）</h4>
          <span className="agy-section__hint">每个账号独占目录与环境变量，互不污染</span>
        </header>

        {status && status.profiles.length > 0 ? (
          <ul className="agy-profiles">
            {status.profiles.map((profile) => {
              const isActive = profile.id === status.activeProfileId
              return (
                <li key={profile.id} className={`agy-profile${isActive ? ' is-active' : ''}`}>
                  <button
                    className="agy-profile__pick"
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => switchProfile(profile.id)}
                  >
                    <span className="agy-profile__name">
                      {profile.label}
                      {isActive ? <span className="agy-badge is-on">当前</span> : null}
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
                        disabled={busy === `signout:${profile.id}`}
                        onClick={() => signOut(profile)}
                      >
                        退出登录
                      </button>
                    ) : null}
                    <button
                      className="agy-mini agy-mini--danger"
                      type="button"
                      disabled={busy === `remove:${profile.id}`}
                      onClick={() => removeProfile(profile)}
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
            disabled={busy === 'create'}
            onClick={createProfile}
          >
            新增隔离账号
          </button>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 认证 */}
      <section className="agy-section">
        <header className="agy-section__head">
          <h4>认证方式</h4>
          <span className={`agy-badge${phase === 'signedIn' ? ' is-ok' : authPending ? ' is-warn' : ''}`}>
            {PHASE_LABEL[phase]}
          </span>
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
                disabled={busy === 'clear-key'}
                onClick={clearApiKey}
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
            disabled={busy === 'save-config'}
            onClick={saveConfig}
          >
            保存认证配置
          </button>
          <button
            className="settings__save agy-primary"
            type="button"
            disabled={!runtimeReady || !active || authPending || busy === 'auth'}
            title={runtimeReady ? undefined : '先安装运行时'}
            onClick={startAuth}
          >
            {active?.signedIn ? '重新登录' : '关联账号 / 登录'}
          </button>
          {authPending ? (
            <button className="settings__clear" type="button" onClick={cancelAuth}>
              取消
            </button>
          ) : null}
        </div>

        {!runtimeReady ? (
          <p className="agy-note agy-note--warn">
            运行时还没就绪，登录按钮暂时不可用。先在上面点「一键下载安装」。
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
              <button className="settings__save" type="button" onClick={reopenBrowser}>
                重新打开浏览器
              </button>
              <button className="settings__clear" type="button" onClick={copyAuthUrl}>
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
                disabled={busy === 'callback' || callbackUrl.trim() === ''}
                onClick={submitCallback}
              >
                手动完成验证
              </button>
            </div>
          </div>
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
                onClick={startAuth}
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

      {message ? <div className="settings__message">{message}</div> : null}
    </section>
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
