// lib/useAntigravity.ts —— 反重力状态的唯一持有者（渲染层）。
//
// 设置页现在有两块界面要用同一份状态（「代理」显示运行时，「AI 提供商账户」
// 管理账号与登录）。各自 `useState` + 各自订阅事件会出现「一边刚登录、另一边
// 还显示未登录」，所以状态与动作集中在这里，两个视图都从同一个实例读。
//
// 两条自守规则：
// 1. **不自己持有真相**：状态全部来自 `antigravity.status()` 与事件流；本 hook 只做落地。
// 2. **动作只发请求**：每个动作都真的调一个 bridge 方法，不做乐观更新。
import { useCallback, useEffect, useRef, useState } from 'react'

import { describeError } from '../../../shared/i18n/errors.ts'
import type {
  AntigravityAuthFlowDto,
  AntigravityAuthMethod,
  AntigravityProfileDto,
  AntigravityStatusDto
} from '../../../shared/types/ipc.ts'

/** 安装进度：stage 只有 done 之后才算成功，error 要红色。 */
export interface InstallProgressView {
  stage: string
  percent: number | null
  message: string
}

export interface AntigravityState {
  status: AntigravityStatusDto | null
  flow: AntigravityAuthFlowDto | null
  progress: InstallProgressView | null
  /** 正在执行的动作 key（用于禁用按钮），不是业务状态。 */
  busy: string | null
  message: string | null
}

export interface AntigravityActions {
  install(): void
  setCustomRuntimePath(path: string | null, done?: () => void): void
  createProfile(label: string, done?: () => void): void
  switchProfile(profileId: string): void
  removeProfile(profile: AntigravityProfileDto): void
  signOut(profile: AntigravityProfileDto): void
  saveAuthConfig(input: {
    profileId: string
    authMethod: AntigravityAuthMethod
    gcpProject?: string | null
    gcpLocation?: string | null
    /** 只有用户真的输入了新 Key 才带这个字段；留空表示保留已存的。 */
    apiKey?: string
  }, done?: () => void): void
  /** 显式清空 Key：唯一传空串的入口。 */
  clearApiKey(profile: AntigravityProfileDto): void
  startAuth(profileId: string): void
  cancelAuth(): void
  submitCallbackUrl(url: string): void
  reopenAuthUrl(): void
  copyAuthUrl(): void
  clearMessage(): void
}

export interface AntigravityController extends AntigravityState, AntigravityActions {
  /** 当前激活账号（DTO 里没有直接给对象，这里算一次给视图用）。 */
  active: AntigravityProfileDto | null
  runtimeReady: boolean
  authPending: boolean
}

export function useAntigravity(): AntigravityController {
  const [status, setStatus] = useState<AntigravityStatusDto | null>(null)
  const [flow, setFlow] = useState<AntigravityAuthFlowDto | null>(null)
  const [progress, setProgress] = useState<InstallProgressView | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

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

  const refresh = useCallback(async (): Promise<void> => {
    const next = await window.pointstudio.antigravity.status()
    setStatus(next)
    setFlow(next.authFlow)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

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

  const active =
    status?.profiles.find((item) => item.id === status.activeProfileId) ?? null
  const runtimeReady = status?.runtime.installed === true
  const phase = flow?.phase ?? 'idle'
  const authPending = phase === 'starting' || phase === 'waiting' || phase === 'verifying'

  const install = useCallback((): void => {
    setProgress({ stage: 'fetching-registry', percent: null, message: '正在获取官方 ACP Registry…' })
    void run('install', () => window.pointstudio.antigravity.installRuntime(), (next) => {
      setStatus(next)
      setFlow(next.authFlow)
    })
  }, [run])

  const setCustomRuntimePath = useCallback(
    (path: string | null, done?: () => void): void => {
      void run(
        'custom-path',
        () => window.pointstudio.antigravity.setCustomRuntimePath(path),
        (next) => {
          setStatus(next)
          setFlow(next.authFlow)
          done?.()
        }
      )
    },
    [run]
  )

  const createProfile = useCallback(
    (label: string, done?: () => void): void => {
      const trimmed = label.trim()
      if (trimmed === '') {
        setMessage(describeError('E_AGY_LABEL_REQUIRED'))
        return
      }
      void run('create', () => window.pointstudio.antigravity.createProfile({ label: trimmed }), () => {
        done?.()
        void refresh()
      })
    },
    [refresh, run]
  )

  const switchProfile = useCallback(
    (profileId: string): void => {
      void run(`switch:${profileId}`, () => window.pointstudio.antigravity.switchProfile(profileId), (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      })
    },
    [run]
  )

  const removeProfile = useCallback(
    (profile: AntigravityProfileDto): void => {
      void run(`remove:${profile.id}`, () => window.pointstudio.antigravity.removeProfile(profile.id), (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      })
    },
    [run]
  )

  const signOut = useCallback(
    (profile: AntigravityProfileDto): void => {
      void run(`signout:${profile.id}`, () => window.pointstudio.antigravity.signOut(profile.id), (next) => {
        setStatus(next)
        setFlow(next.authFlow)
      })
    },
    [run]
  )

  const saveAuthConfig = useCallback(
    (
      input: {
        profileId: string
        authMethod: AntigravityAuthMethod
        gcpProject?: string | null
        gcpLocation?: string | null
        apiKey?: string
      },
      done?: () => void
    ): void => {
      void run(
        'save-config',
        () =>
          window.pointstudio.antigravity.saveAuthConfig({
            profileId: input.profileId,
            authMethod: input.authMethod,
            gcpProject: input.gcpProject ?? null,
            gcpLocation: input.gcpLocation ?? null,
            // 只有真的有草稿才带 apiKey：传空串会被服务层当成「显式清空」。
            ...(typeof input.apiKey === 'string' && input.apiKey !== ''
              ? { apiKey: input.apiKey }
              : {})
          }),
        () => {
          done?.()
          void refresh()
        }
      )
    },
    [refresh, run]
  )

  const clearApiKey = useCallback(
    (profile: AntigravityProfileDto): void => {
      // 这个按钮是**唯一**显式清空 Key 的入口：传空串是故意的。
      void run(
        'clear-key',
        () =>
          window.pointstudio.antigravity.saveAuthConfig({
            profileId: profile.id,
            authMethod: profile.authMethod,
            apiKey: ''
          }),
        () => {
          void refresh()
        }
      )
    },
    [refresh, run]
  )

  const startAuth = useCallback(
    (profileId: string): void => {
      void run('auth', () => window.pointstudio.antigravity.startAuth(profileId), (next) => setFlow(next))
    },
    [run]
  )

  const cancelAuth = useCallback((): void => {
    void run('cancel', () => window.pointstudio.antigravity.cancelAuth(), (next) => setFlow(next))
  }, [run])

  const submitCallbackUrl = useCallback(
    (url: string): void => {
      void run('callback', () => window.pointstudio.antigravity.submitCallbackUrl(url), (next) => setFlow(next))
    },
    [run]
  )

  const reopenAuthUrl = useCallback((): void => {
    // 真的走主进程 openExternal：只复制剪贴板是个假按钮。
    void run('reopen', () => window.pointstudio.antigravity.reopenAuthUrl(), (next) => setFlow(next))
  }, [run])

  const copyAuthUrl = useCallback((): void => {
    const url = flow?.authUrl
    if (!url) {
      return
    }
    // 走主进程剪贴板通道：渲染层 navigator.clipboard 在无用户手势时会挂。
    void window.pointstudio.clipboard.writeText(url).then((ok) => {
      setMessage(ok ? '登录链接已复制，可以粘贴到任意浏览器打开' : '复制失败，请手动选中链接复制')
    })
  }, [flow?.authUrl])

  const clearMessage = useCallback((): void => setMessage(null), [])

  // 切换当前账号时清掉上一次的提示，免得「换了账号还显示上一个的错误」。
  const activeIdRef = useRef<string | null>(null)
  useEffect(() => {
    const nextId = status?.activeProfileId ?? null
    if (nextId === activeIdRef.current) {
      return
    }
    activeIdRef.current = nextId
    setMessage(null)
  }, [status?.activeProfileId])

  return {
    status,
    flow,
    progress,
    busy,
    message,
    active,
    runtimeReady,
    authPending,
    install,
    setCustomRuntimePath,
    createProfile,
    switchProfile,
    removeProfile,
    signOut,
    saveAuthConfig,
    clearApiKey,
    startAuth,
    cancelAuth,
    submitCallbackUrl,
    reopenAuthUrl,
    copyAuthUrl,
    clearMessage
  }
}
