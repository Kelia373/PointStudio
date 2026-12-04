// 设置 → 外观与颜色（Design §2 / §3 / §4 / §5）。
//
// 四轴是正交的，所以分成四组独立选项，而不是一个「主题」下拉：
// 明暗决定中性面与文字阶梯，色盘只换 accent，光效是纯叠加层，密度只缩放间距。
//
// 两个硬性要求：
// 1. 落盘与 DOM 投影都走 appearance.ts 的纯函数。自己拼 localStorage 键名
//    必然与主壳漂移——用户改完刷新又跳回旧样子，这种 bug 极难被复现。
// 2. 变更必须上报主壳（onChange），否则设置页改了、顶栏图标不变。
//
// 组件自身不持有「真相」，只做受控渲染：state 在主壳，这里只显示 + 上报。
import { useCallback, useState } from 'react'

import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  type AccentPalette,
  type AppearanceState,
  type DensityScale,
  type LightTier,
  type ThemeMode
} from '../lib/appearance'

const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; note: string }> = [
  { value: 'dark', label: '深色', note: '冷调石墨，默认' },
  { value: 'light', label: '浅色', note: '瓷器白' }
]

const PALETTE_OPTIONS: ReadonlyArray<{ value: AccentPalette; label: string; note: string }> = [
  { value: 'iris', label: 'Iris', note: '靛紫 · 默认主调' },
  { value: 'cobalt', label: 'Cobalt', note: '冰川电光蓝' },
  { value: 'teal', label: 'Teal', note: '极光翡翠青' }
]

const LIGHT_OPTIONS: ReadonlyArray<{ value: LightTier; label: string; note: string }> = [
  { value: 'off', label: 'Off', note: '纯平面，零光效' },
  { value: 'soft', label: 'Soft', note: '状态点微光 + 绕边流光' },
  { value: 'standard', label: 'Standard', note: '顶内高光 + 双层柔影（推荐）' },
  { value: 'vivid', label: 'Vivid', note: '背景光场慢漂移 + 指针聚光' }
]

const DENSITY_OPTIONS: ReadonlyArray<{ value: DensityScale; label: string; note: string }> = [
  { value: 'compact', label: '紧凑', note: '0.85×' },
  { value: 'default', label: '标准', note: '1×' },
  { value: 'cozy', label: '宽松', note: '1.15×' }
]

export interface AppearanceSettingsProps {
  /** 主壳持有的当前外观状态。不传则回落到 localStorage。 */
  value?: AppearanceState
  /** 变更上报：主壳负责 setState 并重新投影。 */
  onChange?: (next: AppearanceState) => void
}

export default function AppearanceSettings({ value, onChange }: AppearanceSettingsProps) {
  // 受控优先；没有受控来源时自己维护一份（独立打开设置页的场景）
  const [local, setLocal] = useState<AppearanceState>(() => value ?? loadAppearance(window.localStorage))

  const current = value ?? local

  const commit = useCallback(
    (patch: Partial<AppearanceState>) => {
      const next: AppearanceState = { ...current, ...patch }
      // 落盘 + 投影都走同一对纯函数，与 main.tsx 首帧路径完全一致
      const resolved = applyAppearance(saveAppearance(next, window.localStorage), document.documentElement)
      setLocal(resolved)
      onChange?.(resolved)
    },
    [current, onChange]
  )

  return (
    <div className="settings-form appearance-settings">
      <p className="settings-note">
        外观分四层，互不影响：明暗决定表面与文字，色盘只换主色，光效是纯叠加层，
        密度只缩放间距（字号在「字体与字号」里单独设）。
      </p>

      <Group title="明暗模式" note="表面阶梯与文字对比度随之切换">
        {THEME_OPTIONS.map((option) => (
          <Choice
            key={option.value}
            active={current.theme === option.value}
            label={option.label}
            note={option.note}
            onClick={() => commit({ theme: option.value })}
          />
        ))}
      </Group>

      <Group title="主色盘（Accent Palette）" note="只影响主色一族，不动语义色">
        {PALETTE_OPTIONS.map((option) => (
          <Choice
            key={option.value}
            active={current.palette === option.value}
            label={option.label}
            note={option.note}
            swatch={option.value}
            onClick={() => commit({ palette: option.value })}
          />
        ))}
      </Group>

      <Group title="光学光效（data-light）" note="纯叠加层，关掉不影响任何布局">
        {LIGHT_OPTIONS.map((option) => (
          <Choice
            key={option.value}
            active={current.lightTier === option.value}
            label={option.label}
            note={option.note}
            onClick={() => commit({ lightTier: option.value })}
          />
        ))}
      </Group>

      <Group title="界面密度" note="只缩放内边距与间隙，字号不变">
        {DENSITY_OPTIONS.map((option) => (
          <Choice
            key={option.value}
            active={current.density === option.value}
            label={option.label}
            note={option.note}
            onClick={() => commit({ density: option.value })}
          />
        ))}
      </Group>

      <p className="settings-note appearance-settings__hint">
        换肤动画走 ViewTransition：点击顶栏明暗按钮时，会以点击位置为圆心扩散。
        系统开启「减少动效」时自动无动画直切。
      </p>
    </div>
  )
}

function Group({
  title,
  note,
  children
}: {
  title: string
  note: string
  children: React.ReactNode
}) {
  return (
    <section className="appearance-group">
      <header className="appearance-group__head">
        <h3 className="appearance-group__title">{title}</h3>
        <span className="appearance-group__note">{note}</span>
      </header>
      <div className="appearance-group__choices">{children}</div>
    </section>
  )
}

function Choice({
  active,
  label,
  note,
  swatch,
  onClick
}: {
  active: boolean
  label: string
  note: string
  swatch?: AccentPalette
  onClick: () => void
}) {
  return (
    <button
      className={`appearance-choice${active ? ' is-on' : ''}`}
      type="button"
      aria-pressed={active}
      title={note}
      onClick={onClick}
    >
      {swatch !== undefined ? (
        <span className={`appearance-choice__swatch appearance-choice__swatch--${swatch}`} />
      ) : null}
      <span className="appearance-choice__label">{label}</span>
      <span className="appearance-choice__note">{note}</span>
    </button>
  )
}
