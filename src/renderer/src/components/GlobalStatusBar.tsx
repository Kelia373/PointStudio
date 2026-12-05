// 全局 32px 底边栏。
//
// 原先是 Sidebar 底部的 .side__foot（设置 / CLI 运行时 / 会话数与版本），
// 现在独立成一条贯穿全宽的常驻栏：左段是入口，右段是只读元信息。
// 好处不只是「省出左栏底部空间」——底栏是三栏共用的，折叠左栏时它不会跟着消失。
//
// 数据分工：
// - 挂载时只拉轻量状态（antigravity.status / providers.listAccounts / cli.status），
//   否则一进应用就打上游接口，既不礼貌也慢；
// - 只有打开浮层或点刷新时才 fetchUsage + readLedger，单路失败不影响其它路；
// - antigravity.onEvent / cli.onEvent 让状态点自己活起来，不用轮询。
import { useCallback, useEffect, useRef, useState } from 'react'

import Icon from './Icon'
import RuntimeUsagePopover from './RuntimeUsagePopover'
import { appbarRight } from '../lib/appbarStatus'
import type {
  AntigravityStatusDto,
  CliStatusDto,
  ProviderAccountViewDto,
  ProviderUsageDto,
  UsageLedgerSummaryDto
} from '../../../shared/types/ipc.ts'
import type { SettingsSectionId } from '../lib/settingsNav'
import {
  buildRuntimeUsageSummary,
  type UsageDirection,
  type UsageViewMode
} from '../lib/runtimeUsageView'

export interface GlobalStatusBarProps {
  /** 会话总数：与版本一起显示在底栏右段。 */
  sessionCount: number
  appVersion: string | null
  /** 打开设置；带二级页则直接定位过去。 */
  onOpenSettings: (section?: SettingsSectionId) => void
}

export default function GlobalStatusBar({
  sessionCount,
  appVersion,
  onOpenSettings
}: GlobalStatusBarProps) {
  const [antigravity, setAntigravity] = useState<AntigravityStatusDto | null>(null)
  const [accounts, setAccounts] = useState<ProviderAccountViewDto[]>([])
  const [cliStatus, setCliStatus] = useState<CliStatusDto | null>(null)
  const [usages, setUsages] = useState<Record<string, ProviderUsageDto | undefined>>({})
  const [ledgerToday, setLedgerToday] = useState<UsageLedgerSummaryDto | null>(null)
  const [ledger7d, setLedger7d] = useState<UsageLedgerSummaryDto | null>(null)

  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState<UsageDirection>('remaining')
  const [mode, setMode] = useState<UsageViewMode>('detailed')
  const [refreshing, setRefreshing] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // 卸载后异步回调不许再 setState：用 ref 而不是在每处 catch 里判断。
  const mountedRef = useRef(true)
  // 刷新去重：打开浮层与点刷新都会拉，两次并发请求没有意义，还会互相覆盖结果。
  const refreshingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  /** 轻量快照：只读状态，不打上游。挂载与刷新时都会走。 */
  const loadSnapshot = useCallback(async (): Promise<ProviderAccountViewDto[]> => {
    const [antigravityStatus, accountList, cli] = await Promise.allSettled([
      window.pointstudio.antigravity.status(),
      window.pointstudio.providers.listAccounts(),
      window.pointstudio.cli.status()
    ])
    if (!mountedRef.current) {
      return []
    }
    if (antigravityStatus.status === 'fulfilled') {
      setAntigravity(antigravityStatus.value)
    }
    if (cli.status === 'fulfilled') {
      setCliStatus(cli.value)
    }
    const list = accountList.status === 'fulfilled' ? accountList.value : []
    setAccounts(list)
    return list
  }, [])

  /**
   * 完整刷新：先重拉三路轻量快照（Antigravity 状态 / 账户列表 / CLI 状态），
   * 再按**新的**账户列表拉官方用量与账本。
   *
   * 顺序是必须的：用户在设置页新增或删除 API Key 后点刷新，
   * 如果沿用旧的 accounts，新 Key 刷不出来、已删的 Key 还会继续报错——
   * 这正是「刷新按钮只刷了半程」的缺陷。所以入口只暴露 refreshAll，
   * 不单独暴露「拉用量」这一步，避免以后又被接错。
   */
  const refreshAll = useCallback(async (): Promise<void> => {
    if (refreshingRef.current) {
      return
    }
    refreshingRef.current = true
    setRefreshing(true)
    setErrorText(null)
    try {
      const list = await loadSnapshot()
      const configured = list.filter((account) => account.hasKey)
      const usageResults = await Promise.allSettled(
        configured.map((account) => window.pointstudio.providers.fetchUsage(account.providerId))
      )
      const ledgerResults = await Promise.allSettled([
        window.pointstudio.providers.readLedger('today'),
        window.pointstudio.providers.readLedger('7d')
      ])
      if (!mountedRef.current) {
        return
      }

      const nextUsages: Record<string, ProviderUsageDto | undefined> = {}
      const failures: string[] = []
      usageResults.forEach((result, index) => {
        const account = configured[index]!
        if (result.status === 'rejected') {
          failures.push(account.providerId)
          return
        }
        if (!result.value.ok) {
          // 真正的失败才记一笔；`kind: 'unsupported'` 会以 ok:true 正常返回，
          // 由视图模型诚实呈现「未开放查询」，不该被算成错误。
          failures.push(account.providerId)
          return
        }
        nextUsages[account.providerId] = result.value.value
      })
      setUsages(nextUsages)

      const [today, week] = ledgerResults
      if (today?.status === 'fulfilled') {
        setLedgerToday(today.value)
      }
      if (week?.status === 'fulfilled') {
        setLedger7d(week.value)
      }

      if (failures.length > 0) {
        setErrorText(`${failures.length} 个服务商的官方用量拉取失败，其余数据仍然有效`)
      }
    } finally {
      refreshingRef.current = false
      if (mountedRef.current) {
        setRefreshing(false)
      }
    }
  }, [loadSnapshot])

  useEffect(() => {
    void loadSnapshot()
  }, [loadSnapshot])

  // 主进程推过来的状态：登录流程 / 安装进度 / CLI 生命周期都从这里进界面。
  useEffect(() => {
    const offAntigravity = window.pointstudio.antigravity.onEvent((event) => {
      if (event.type === 'status-changed') {
        setAntigravity(event.status)
        return
      }
      if (event.type === 'auth-flow') {
        // auth-flow 只带流程，不带 profiles；用现有的镜像一下 phase 即可，
        // 真正的 profiles 更新由随后那次 status-changed 补齐。
        setAntigravity((current) => (current === null ? current : { ...current, authFlow: event.flow }))
      }
    })
    const offCli = window.pointstudio.cli.onEvent((event) => {
      if (event.type === 'exited') {
        setCliStatus({ running: false, pid: null, hooksConnected: false })
        return
      }
      setCliStatus((current) =>
        // 拿到输出/钩子事件说明进程一定在跑：这是比轮询更准的在线证据。
        current === null ? current : { ...current, running: true }
      )
    })
    return () => {
      offAntigravity()
      offCli()
    }
  }, [])

  // 点外部 / Escape 关浮层。用 mousedown 而不是 click：
  // 拖拽选中文字后松开不该被当成「点了外面」。
  useEffect(() => {
    if (!open) {
      return
    }
    function onPointerDown(event: MouseEvent): void {
      const root = rootRef.current
      if (root !== null && event.target instanceof Node && root.contains(event.target)) {
        return
      }
      setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function togglePopover(): Promise<void> {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    // 打开与手动刷新走同一条完整链路，避免两条路径行为分叉。
    await refreshAll()
  }

  const summary = buildRuntimeUsageSummary({
    antigravity,
    accounts,
    usages,
    ledgerToday,
    ledger7d,
    cliStatus,
    direction
  })

  return (
    <footer className="statusbar" ref={rootRef}>
      <div className="statusbar-left">
        <button
          className="sb-footer-btn"
          type="button"
          title="设置：模型服务、用量与外观"
          onClick={() => onOpenSettings('provider-accounts')}
        >
          <Icon name="settings" size={13} />
          <span>设置</span>
        </button>
        <span className="statusbar-divider" aria-hidden="true" />
        <button
          className={`runtime-status-btn${open ? ' active' : ''}`}
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          title="订阅与 API 使用量"
          onClick={() => void togglePopover()}
        >
          <span
            className={`status-dot ${summary.triggerDotTone}${summary.triggerPulse ? ' pulse' : ''}`}
            aria-hidden="true"
          />
          <span className="runtime-status-label">{summary.triggerLabel}</span>
          <Icon name="chevron-down" size={12} className="rt-chev" />
        </button>
      </div>

      <div className="statusbar-right">
        <span className="statusbar-meta" title="会话总数与应用版本">
          {appbarRight({ sessionCount, version: appVersion })}
        </span>
      </div>

      {open ? (
        <RuntimeUsagePopover
          summary={summary}
          direction={direction}
          mode={mode}
          refreshing={refreshing}
          errorText={errorText}
          onDirectionChange={setDirection}
          onModeChange={setMode}
          onRefresh={() => void refreshAll()}
          onOpenSettings={(section) => {
            setOpen(false)
            onOpenSettings(section)
          }}
          triggerRef={triggerRef}
        />
      ) : null}
    </footer>
  )
}
