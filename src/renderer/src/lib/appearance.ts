// lib/appearance —— 外观状态（主题 / 色盘 / 光效档位 / 密度）的纯逻辑层。
//
// 四轴是**正交**的：明暗决定中性面与文字阶梯，色盘只换 accent，
// 光效是纯叠加层，密度只缩放间距。所以它们存四个字段，不存一个「主题名」。
//
// 这个文件不 import React、不碰布局，只做三件事：
// 1. 把任意输入收敛成合法状态（脏 localStorage 不能让界面起不来）；
// 2. 落盘（顺带把 theme 镜像到旧键，回退到旧版本时主题不会被重置）；
// 3. 投影到根元素的 data-* 属性上，让 CSS 去决定长什么样。
//
// 换肤动画走 ViewTransition：不支持、或用户开了「减少动效」，一律同步直切——
// 不能把换肤挂在一个永远不会 resolve 的 Promise 上。

export type ThemeMode = 'dark' | 'light'
export type AccentPalette = 'iris' | 'cobalt' | 'teal'
export type LightTier = 'off' | 'soft' | 'standard' | 'vivid'
export type DensityScale = 'compact' | 'default' | 'cozy'

export interface AppearanceState {
  theme: ThemeMode
  palette: AccentPalette
  lightTier: LightTier
  density: DensityScale
}

export const APPEARANCE_STORAGE_KEY = 'pointstudio.appearance'

/** 旧版本只有明暗，没有色盘 / 光效 / 密度。升级时把它的值迁进来。 */
export const LEGACY_THEME_STORAGE_KEY = 'pointstudio.theme'

export const THEME_MODES = ['dark', 'light'] as const
export const ACCENT_PALETTES = ['iris', 'cobalt', 'teal'] as const
export const LIGHT_TIERS = ['off', 'soft', 'standard', 'vivid'] as const
export const DENSITY_SCALES = ['compact', 'default', 'cozy'] as const

export const DEFAULT_APPEARANCE: AppearanceState = {
  theme: 'dark',
  palette: 'iris',
  lightTier: 'standard',
  density: 'default'
}

/** 只依赖 localStorage 的两个方法：测试传假对象即可。 */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** applyAppearance 的目标：真实环境是 document.documentElement。 */
export interface AppearanceRoot {
  dataset: { [key: string]: string | undefined }
  style?: { setProperty(name: string, value: string): void }
  classList?: { add(...tokens: string[]): void; remove(...tokens: string[]): void }
}

export interface RevealOrigin {
  x: number
  y: number
}

/** 换肤动画的环境依赖：默认取全局，测试传受控假对象。 */
export interface RevealEnvironment {
  /** 具备 startViewTransition 的文档；null 表示不支持。 */
  doc?: { startViewTransition?: (callback: () => void) => unknown } | null
  /** 覆盖 prefers-reduced-motion 探测结果。 */
  reducedMotion?: boolean
  /** 写 --reveal-x / --reveal-y 的根元素。 */
  root?: AppearanceRoot | null
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

/** 把任意输入收敛成合法状态。逐项回退：一项脏了不影响其它三项。 */
export function resolveAppearance(
  input: Partial<Record<keyof AppearanceState, unknown>> | null | undefined
): AppearanceState {
  return {
    theme: pick(input?.['theme'], THEME_MODES, DEFAULT_APPEARANCE.theme),
    palette: pick(input?.['palette'], ACCENT_PALETTES, DEFAULT_APPEARANCE.palette),
    lightTier: pick(input?.['lightTier'], LIGHT_TIERS, DEFAULT_APPEARANCE.lightTier),
    density: pick(input?.['density'], DENSITY_SCALES, DEFAULT_APPEARANCE.density)
  }
}

/**
 * 解析存储值。
 *
 * legacyTheme 是旧键的值：新键缺失时用它兜底，但**只兜 theme**——
 * 旧版本没有色盘 / 光效 / 密度，那三项必须取默认，不能瞎猜。
 */
export function parseAppearance(
  raw: string | null | undefined,
  legacyTheme?: string | null
): AppearanceState {
  const fromLegacy = resolveAppearance({ theme: legacyTheme })
  if (!raw || raw.trim() === '') {
    return legacyTheme === undefined ? DEFAULT_APPEARANCE : fromLegacy
  }
  try {
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return legacyTheme === undefined ? DEFAULT_APPEARANCE : fromLegacy
    }
    const record = data as Record<string, unknown>
    return resolveAppearance({
      theme: record['theme'],
      palette: record['palette'],
      lightTier: record['lightTier'],
      density: record['density']
    })
  } catch {
    // 脏 JSON：整份不可信，回默认（若有旧键则用它兜 theme）
    return legacyTheme === undefined ? DEFAULT_APPEARANCE : fromLegacy
  }
}

export function serializeAppearance(state: AppearanceState): string {
  return JSON.stringify(resolveAppearance(state))
}

export function loadAppearance(storage: KeyValueStorage): AppearanceState {
  return parseAppearance(
    storage.getItem(APPEARANCE_STORAGE_KEY),
    storage.getItem(LEGACY_THEME_STORAGE_KEY)
  )
}

/** 落盘。theme 同时写回旧键：降级到旧版本时主题不会被重置成深色。 */
export function saveAppearance(state: AppearanceState, storage: KeyValueStorage): AppearanceState {
  const resolved = resolveAppearance(state)
  storage.setItem(APPEARANCE_STORAGE_KEY, serializeAppearance(resolved))
  storage.setItem(LEGACY_THEME_STORAGE_KEY, resolved.theme)
  return resolved
}

/** 投影到根元素：CSS 只读 data-*，组件里不出现主题分支。 */
export function applyAppearance(state: AppearanceState, root: AppearanceRoot): AppearanceState {
  const resolved = resolveAppearance(state)
  root.dataset['theme'] = resolved.theme
  root.dataset['palette'] = resolved.palette
  root.dataset['light'] = resolved.lightTier
  root.dataset['density'] = resolved.density
  return resolved
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function isFinitePoint(origin: RevealOrigin | undefined): origin is RevealOrigin {
  return (
    origin !== undefined && Number.isFinite(origin.x) && Number.isFinite(origin.y)
  )
}

/**
 * 换肤：优先走 ViewTransition 的圆形扩散，否则同步直切。
 *
 * nextTheme 只用于标记扩散方向（旧主题 → 新主题），真正落状态的是 onApply：
 * 状态归调用方所有，这里不替它改 React state，避免两处真相分叉。
 *
 * env 是测试注入点；生产调用只给前三个参数。
 */
export function toggleThemeWithReveal(
  nextTheme: ThemeMode,
  onApply: () => void,
  origin?: RevealOrigin,
  env: RevealEnvironment = {}
): void {
  const to: ThemeMode = nextTheme === 'light' ? 'light' : 'dark'
  const doc = env.doc === undefined ? (typeof document === 'undefined' ? null : document) : env.doc
  const root =
    env.root === undefined
      ? typeof document === 'undefined'
        ? null
        : document.documentElement
      : env.root
  const reduced = env.reducedMotion ?? prefersReducedMotion()
  const start = doc?.startViewTransition

  // 不支持视图转场 / 用户要求减少动效：立即换肤，不留过渡。
  if (typeof start !== 'function' || reduced) {
    onApply()
    return
  }

  // 坐标进 CSS 变量：扩散圆心跟着点击位置，键盘 / 快捷键切换落窗口中心。
  if (root?.style) {
    const point = isFinitePoint(origin) ? `${origin.x}px` : '50%'
    const other = isFinitePoint(origin) ? `${origin.y}px` : '50%'
    root.style.setProperty('--reveal-x', point)
    root.style.setProperty('--reveal-y', other)
  }

  root?.classList?.add('is-theme-revealing', `is-theme-revealing--to-${to}`)
  const cleanup = (): void => {
    root?.classList?.remove('is-theme-revealing', `is-theme-revealing--to-${to}`)
  }

  try {
    const transition = start.call(doc, () => {
      onApply()
    })
    // finished / ready 都可能是 undefined（测试替身），统一兜一下再收尾。
    const done = (transition as { finished?: Promise<unknown> } | undefined)?.finished
    if (done && typeof done.finally === 'function') {
      void done.finally(cleanup).catch(() => cleanup())
    } else {
      cleanup()
    }
  } catch {
    // 转场启动失败不能挡住换肤本身。
    cleanup()
    onApply()
  }
}
