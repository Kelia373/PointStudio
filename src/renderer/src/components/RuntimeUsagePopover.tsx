// 运行时用量浮层：主浮层（364px）+ 右侧二级详情浮层（372px）。
//
// 界面照 .stitch/preview/index.html 的 .runtime-popover / .runtime-flyout 结构走，
// 数据一律来自真实 IPC：antigravity.status()、providers.listAccounts()、
// providers.fetchUsage()、providers.readLedger()、cli.status()。
//
// 两条纪律：
// 1. 没有上游配额就不画进度条。barPercent === null 时渲染的是说明文字，
//    而不是一根 0% 或 100% 的假条。
// 2. 二级浮层的关闭是 220ms 延迟，移入副浮层立刻取消——否则鼠标从卡片
//    挪到右浮层的斜向移动过程中浮层会闪一下消失，看起来像坏了。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import Icon from './Icon'
import ProviderLogo from './ProviderLogo'
import { describeError } from '../../../shared/i18n/errors.ts'
import type { SettingsSectionId } from '../lib/settingsNav'
import {
  resolveQuotaTone,
  type RuntimeProviderCardVm,
  type RuntimeUsageSummaryVm,
  type UsageDirection,
  type UsageViewMode
} from '../lib/runtimeUsageView'

/** 浮层与底栏入口的间距：对齐原型的 `calc(var(--statusbar-h) + 6px)`。 */
const POPOVER_GAP = 6
/** 主浮层与副浮层之间的水平缝：原型是 8px。 */
const FLYOUT_GAP = 8
const POPOVER_W = 364
const FLYOUT_W = 372
/** 拿不到触发按钮时的默认落点（原型写死的 left: 100px）。 */
const POPOVER_LEFT_FALLBACK = 100
/** 移开卡片后允许的宽限：够鼠标斜着走进副浮层。 */
const FLYOUT_CLOSE_DELAY = 220
/** 视口太窄时的保底左边距。 */
const VIEWPORT_PAD = 8

export interface RuntimeUsagePopoverProps {
  /** 由底栏统一算好的视图模型：浮层不再自己算一遍，避免两处结果分叉。 */
  summary: RuntimeUsageSummaryVm
  direction: UsageDirection
  mode: UsageViewMode
  /** 刷新进行中：驱动刷新图标的旋转态，并挡住重复点击。 */
  refreshing: boolean
  /** 最近一次刷新失败的真实原因；成功时为 null。 */
  errorText: string | null
  onDirectionChange: (next: UsageDirection) => void
  onModeChange: (next: UsageViewMode) => void
  onRefresh: () => void
  /** 关闭浮层并跳到设置的某个二级页。 */
  onOpenSettings: (section: SettingsSectionId) => void
  /** 底栏上的触发按钮：主浮层的左边界对齐到它，视口太窄时向内收。 */
  triggerRef: React.RefObject<HTMLButtonElement | null>
}

export default function RuntimeUsagePopover({
  summary,
  direction,
  mode,
  refreshing,
  errorText,
  onDirectionChange,
  onModeChange,
  onRefresh,
  onOpenSettings,
  triggerRef
}: RuntimeUsagePopoverProps) {
  const [openCardId, setOpenCardId] = useState<string | null>(null)
  const [popoverLeft, setPopoverLeft] = useState<number>(POPOVER_LEFT_FALLBACK)
  const [flyoutLeft, setFlyoutLeft] = useState<number>(POPOVER_LEFT_FALLBACK + POPOVER_W + FLYOUT_GAP)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)

  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flyoutRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  const openCard = summary.providers.find((card) => card.id === openCardId) ?? null

  const clearCloseTimer = useCallback((): void => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  // 卸载时必须把定时器收干净：否则组件走了之后还会 setState。
  useEffect(() => clearCloseTimer, [clearCloseTimer])

  /**
   * 主浮层锚在底栏触发按钮上。
   * 用固定定位 + 手算 left，是因为底栏本身有 overflow 语义（横向会被窄窗口裁切），
   * 绝对定位的浮层会被祖先裁掉一半。这里统一夹进视口，再留 8px 呼吸位。
   */
  const measurePopover = useCallback((): number => {
    const trigger = triggerRef.current
    const wanted = trigger === null ? POPOVER_LEFT_FALLBACK : trigger.getBoundingClientRect().left
    const maxLeft = window.innerWidth - POPOVER_W - VIEWPORT_PAD
    const left = Math.max(VIEWPORT_PAD, Math.min(Math.round(wanted), maxLeft))
    setPopoverLeft(left)
    return left
  }, [triggerRef])

  // 打开即量一次；窗口缩放时重量，否则窄屏下浮层会一半在窗外。
  // 用 layout effect：在首帧绘制前就把 left 定下来，避免浮层先从 100px 跳一下。
  useLayoutEffect(() => {
    measurePopover()
    function onResize(): void {
      measurePopover()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [measurePopover])

  const measureFlyout = useCallback(
    (cardId: string, popoverLeftPx: number): void => {
      // 必须先取消待关闭的定时器。
      // 从卡片 A 移到卡片 B 时，A 的 onMouseLeave 已经排了一个 220ms 的关闭任务；
      // 这里若不清掉，B 刚打开的副浮层会在 220ms 后被 A 留下的定时器关掉，
      // 表现就是「鼠标明明还停在行上，浮层却凭空消失了」。
      clearCloseTimer()
      const wanted = Math.round(popoverLeftPx + POPOVER_W + FLYOUT_GAP)
      // 窄屏时副浮层会超出窗口：夹到 viewport 内，并留出 8px 呼吸位。
      const maxLeft = window.innerWidth - FLYOUT_W - VIEWPORT_PAD
      setFlyoutLeft(Math.max(VIEWPORT_PAD, Math.min(wanted, maxLeft)))
      setOpenCardId(cardId)
      setSwitchError(null)
    },
    [clearCloseTimer]
  )

  const scheduleFlyoutClose = useCallback((): void => {
    clearCloseTimer()
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      setOpenCardId(null)
    }, FLYOUT_CLOSE_DELAY)
  }, [clearCloseTimer])

  async function switchAntigravityProfile(profileId: string): Promise<void> {
    setSwitchingId(profileId)
    setSwitchError(null)
    try {
      // 不在成功回调里手动刷状态：主进程会在切换后 emit status-changed，
      // 底栏的订阅统一落地。两处都写会出现「谁最后返回算谁」的竞态。
      const result = await window.pointstudio.antigravity.switchProfile(profileId)
      if (!result.ok) {
        setSwitchError(describeError(result.code))
      }
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : '切换账号失败')
    } finally {
      setSwitchingId(null)
    }
  }

  function renderQuotaRow(card: RuntimeProviderCardVm, index: number) {
    const quota = card.quotas[index]!
    // 方向在视图模型里已经换算过：这里只按 position 还原百分比。
    const percent =
      direction === 'used' ? Math.round(quota.usedPercent) : Math.round(100 - quota.usedPercent)
    // 每根条自己判色：一根 90% 已用、一根 5% 已用，不应该同色。
    const tone = resolveQuotaTone(quota.usedPercent)
    return (
      <div key={quota.id} className="rf-bar-item">
        <div className="rf-bar-head">
          <span>
            <span className="rf-bar-title">{quota.label}</span>
            {quota.resetText !== null ? (
              <span className="rf-bar-reset"> · {quota.resetText}</span>
            ) : null}
          </span>
          <span className={`rf-bar-num ${tone}`}>{quota.amountText ?? `${percent}%`}</span>
        </div>
        <div className="rf-bar-track">
          <div
            className={`rt-bar-fill ${tone}`}
            style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
          />
        </div>
      </div>
    )
  }

  function renderFlyout(card: RuntimeProviderCardVm) {
    return (
      <div
        ref={flyoutRef}
        className="runtime-flyout elevated-float open"
        role="dialog"
        aria-label={`${card.name} 详情`}
        style={{ left: flyoutLeft, bottom: `calc(var(--statusbar-h) + ${POPOVER_GAP}px)` }}
        onMouseEnter={clearCloseTimer}
        onMouseLeave={scheduleFlyoutClose}
      >
        <div className="rf-head">
          <div className="rf-head-left">
            <span className="rt-logo">
              <ProviderLogo providerId={card.iconKey} size={16} />
            </span>
            <span>{card.name}</span>
            <span className={`rt-plan-tag ${card.planVariant === 'neutral' ? '' : card.planVariant}`}>
              {card.planTag}
            </span>
          </div>
          <span className="rf-updated">{card.updatedText}</span>
        </div>

        <div className="rf-body">
          {card.connected ? (
            <>
              <div className="rf-active-card elevated-card">
                <div className="rf-account-top">
                  <div className="rf-account-id">
                    <span className="status-dot green pulse" aria-hidden="true" />
                    <span className="email">{card.accountTitle}</span>
                  </div>
                  <span className="rf-bar-reset">{card.accountSubtitle ?? ''}</span>
                </div>
                {card.quotas.length > 0 ? (
                  <div className="rf-bars">
                    {card.quotas.map((_, index) => renderQuotaRow(card, index))}
                  </div>
                ) : (
                  // 没有配额条时这张卡不能是空壳。
                  // 余额型通道（DeepSeek 等）的核心信息是「多少钱 + 赠金/充值」，
                  // 它没有百分比条，但有真实金额与本地今日消耗，必须照常展示。
                  <div className="rf-summary">
                    <div className="rf-summary-head">
                      <span className="rf-summary-value">{card.heroText}</span>
                      <span className="rf-bar-reset">{card.footLeft}</span>
                    </div>
                    {card.subChips.length > 0 ? (
                      <div className="rf-summary-chips">
                        {card.subChips.map((chip) => (
                          <span key={`${chip.label}:${chip.value}`} className="rt-sub-chip">
                            {chip.label} <strong>{chip.value}</strong>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )}
                {card.honestNotice !== null ? (
                  <p className="rf-honest">{card.honestNotice}</p>
                ) : null}
              </div>

              {card.savedAccounts.length > 0 ? (
                <div className="rf-saved-section">
                  <div className="rf-saved-head">
                    <span>已保存账号 · 点击切换</span>
                    <span className="rf-saved-cols">
                      <span>{direction === 'used' ? '已用' : '剩余'}</span>
                      <span>状态</span>
                    </span>
                  </div>
                  {card.savedAccounts.map((account) => (
                    <button
                      key={account.id}
                      className="rf-saved-row"
                      type="button"
                      disabled={!account.canSwitch || switchingId !== null}
                      title={
                        account.canSwitch
                          ? `切换到 ${account.subtitle}`
                          : '该账号尚未登录，切换过去没有可用凭据'
                      }
                      onClick={() => {
                        // 只认 profile id：备选账号列表里没有 profile 对象时
                        // （例如被删掉了）不该凭空拼一个请求。
                        if (account.canSwitch) {
                          void switchAntigravityProfile(account.id)
                        }
                      }}
                    >
                      <div className="rf-saved-main">
                        <div className="rf-saved-email">{account.label}</div>
                        <div className="rf-saved-sub">{account.subtitle}</div>
                      </div>
                      <div className="rf-saved-metrics">
                        <span>{switchingId === account.id ? '切换中…' : account.canSwitch ? '可切换' : '未登录'}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div className="rf-empty-box">
              <span className="rt-logo rt-logo--lg">
                <ProviderLogo providerId={card.iconKey} size={26} />
              </span>
              <p>{card.honestNotice ?? '尚未配置这个通道的凭据。'}</p>
              <button
                className="rf-empty-btn"
                type="button"
                onClick={() => onOpenSettings(card.settingsSection)}
              >
                前往设置配置
              </button>
            </div>
          )}

          {switchError !== null ? <p className="rf-error">{switchError}</p> : null}
        </div>

        <div className="rf-footer">
          <button
            className="rt-link-row"
            type="button"
            onClick={() => onOpenSettings(card.settingsSection)}
          >
            <span className="rt-link-left">
              <Icon name="settings" size={13} />
              <span>在设置中管理此通道</span>
            </span>
            <Icon name="chevron-right" size={12} className="rt-link-chev" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div
        ref={popoverRef}
        className="runtime-popover elevated-float open"
        data-mode={mode}
        role="dialog"
        aria-label="订阅与 API 使用量"
        style={{ left: popoverLeft, bottom: `calc(var(--statusbar-h) + ${POPOVER_GAP}px)` }}
      >
        <div className="rt-pop-head">
          <div className="rt-pop-top">
            <div className="rt-pop-title">
              <span>使用量</span>
              <span className="rt-count-pill">
                {summary.connectedCount}/{summary.totalCount} 已连
              </span>
              <button
                className={`rt-refresh-btn${refreshing ? ' spinning' : ''}`}
                type="button"
                title="立即刷新各订阅与 API 余额"
                aria-busy={refreshing}
                disabled={refreshing}
                onClick={onRefresh}
              >
                <Icon name="refresh-cw" size={13} />
              </button>
            </div>
            <button
              className="rt-dir-btn"
              type="button"
              title="切换显示「剩余额度」或「已用消耗」"
              onClick={() => onDirectionChange(direction === 'remaining' ? 'used' : 'remaining')}
            >
              <span>{direction === 'remaining' ? '剩余' : '已用'}</span>
              <Icon name="arrow-up-down" size={12} />
            </button>
          </div>

          <div className="rt-seg" role="tablist" aria-label="用量视图密度">
            <button
              className={`rt-seg-btn${mode === 'detailed' ? ' active' : ''}`}
              type="button"
              role="tab"
              aria-selected={mode === 'detailed'}
              onClick={() => onModeChange('detailed')}
            >
              详细
            </button>
            <button
              className={`rt-seg-btn${mode === 'compact' ? ' active' : ''}`}
              type="button"
              role="tab"
              aria-selected={mode === 'compact'}
              onClick={() => onModeChange('compact')}
            >
              精简
            </button>
          </div>
        </div>

        <div className="rt-list">
          {summary.providers.map((card) => (
            <button
              key={card.id}
              className={`rt-item${card.connected ? '' : ' inactive'}${openCardId === card.id ? ' hovered' : ''}`}
              type="button"
              data-rt-provider={card.id}
              onMouseEnter={() => measureFlyout(card.id, popoverLeft)}
              onMouseLeave={scheduleFlyoutClose}
              onClick={() => measureFlyout(card.id, popoverLeft)}
            >
              <div className="rt-row-main">
                <div className="rt-brand">
                  <span className="rt-logo">
                    <ProviderLogo providerId={card.iconKey} size={16} />
                  </span>
                  <div className="rt-name-wrap">
                    <span className="rt-name">{card.name}</span>
                    <span className={`rt-plan-tag ${card.planVariant === 'neutral' ? '' : card.planVariant}`}>
                      {card.planTag}
                    </span>
                    <span className="rt-compact-time">{card.compactMeta}</span>
                  </div>
                </div>
                <div className="rt-hero-right">
                  <span className={`rt-hero-val rt-hero-val-detail ${card.heroTone}`}>
                    {card.heroText}
                  </span>
                  <div className="rt-compact-meter">
                    {card.barPercent === null ? null : (
                      <div className="rt-bar-track">
                        <div
                          className={`rt-bar-fill ${card.barTone}`}
                          style={{ width: `${Math.max(0, Math.min(100, card.barPercent))}%` }}
                        />
                      </div>
                    )}
                    <span className={`rt-pct ${card.heroTone}`}>{card.heroText}</span>
                  </div>
                  <Icon name="chevron-right" size={12} className="rt-item-chev" />
                </div>
              </div>

              <div className="rt-detail-body">
                {card.barPercent === null ? (
                  // 没有真实配额：绝不画进度条。
                  // 但「没有条」不等于「没有信息」——余额型通道的赠金/充值、
                  // 本地账本的今日消耗都算在 subChips 里，必须照常渲染，
                  // 否则这张卡就只剩一句脚注，等于把数据算完又扔掉。
                  card.subChips.length > 0 ? (
                    <div className="rt-detail-foot">
                      <span className="rt-foot-left">{card.footLeft}</span>
                      <span className="rt-sub-chips">
                        {card.subChips.map((chip) => (
                          <span key={`${chip.label}:${chip.value}`} className="rt-sub-chip">
                            {chip.label} <strong>{chip.value}</strong>
                          </span>
                        ))}
                      </span>
                    </div>
                  ) : (
                    <div className="rt-honest">{card.footLeft}</div>
                  )
                ) : (
                  <>
                    <div className="rt-bar-track wide">
                      <div
                        className={`rt-bar-fill ${card.barTone}`}
                        style={{ width: `${Math.max(0, Math.min(100, card.barPercent))}%` }}
                      />
                    </div>
                    <div className="rt-detail-foot">
                      <span className="rt-foot-left">{card.footLeft}</span>
                      <span className="rt-sub-chips">
                        {card.subChips.map((chip) => (
                          <span key={`${chip.label}:${chip.value}`} className="rt-sub-chip">
                            {chip.label} <strong>{chip.value}</strong>
                          </span>
                        ))}
                      </span>
                    </div>
                  </>
                )}
              </div>
            </button>
          ))}
        </div>

        {errorText !== null ? <p className="rt-error">{errorText}</p> : null}

        <div className="rt-summary-strip">
          <span>今日跨代理合计消耗</span>
          <span>
            <code>{summary.todayTokensText}</code> · {summary.todayCallsText}
          </span>
        </div>

        <div className="rt-footer-links">
          <button
            className="rt-link-row"
            type="button"
            onClick={() => onOpenSettings('usage')}
          >
            <span className="rt-link-left">
              <Icon name="chart-no-axes-gantt" size={13} />
              <span>使用详情与历史</span>
            </span>
            <span className="rt-link-right">
              <span>{summary.sevenDayHint}</span>
              <Icon name="chevron-right" size={12} />
            </span>
          </button>
          <button
            className="rt-link-row"
            type="button"
            onClick={() => onOpenSettings('provider-accounts')}
          >
            <span className="rt-link-left">
              <Icon name="lock" size={13} />
              <span>管理账户与 API Key...</span>
            </span>
            <span className="rt-link-right">
              <span>{summary.connectedCount} 已连</span>
              <Icon name="chevron-right" size={12} />
            </span>
          </button>
        </div>
      </div>

      {openCard === null ? null : renderFlyout(openCard)}
    </>
  )
}
