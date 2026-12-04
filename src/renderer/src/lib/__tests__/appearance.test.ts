// 外观契约测试：主题 / 色盘 / 光效四档 / 密度倍率的解析、落盘与 DOM 投影。
//
// 这层不是「好看」测试。它锁三件容易悄悄坏掉的事：
// 1. 脏 localStorage 不能让界面卡在启动（每一项都要独立回退）；
// 2. 旧键 pointstudio.theme 必须能迁进新键，否则升级后主题会被重置成深色；
// 3. 没有 ViewTransition（或用户开了减少动效）时必须同步直切，
//    不能把主题切换挂在一个永远不会 resolve 的 Promise 上。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ACCENT_PALETTES,
  APPEARANCE_STORAGE_KEY,
  applyAppearance,
  DEFAULT_APPEARANCE,
  DENSITY_SCALES,
  LEGACY_THEME_STORAGE_KEY,
  LIGHT_TIERS,
  parseAppearance,
  resolveAppearance,
  saveAppearance,
  serializeAppearance,
  THEME_MODES,
  toggleThemeWithReveal,
  type AppearanceState
} from '../appearance.ts'
import type { KeyValueStorage } from '../appearance.ts'

function fakeStorage(seed: Record<string, string> = {}): KeyValueStorage & {
  data: Map<string, string>
} {
  const data = new Map(Object.entries(seed))
  return {
    data,
    getItem(key: string) {
      return data.get(key) ?? null
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    }
  }
}

test('默认值是深色 · iris · standard · default，枚举顺序与设计稿一致', () => {
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE)
  assert.deepEqual(DEFAULT_APPEARANCE, {
    theme: 'dark',
    palette: 'iris',
    lightTier: 'standard',
    density: 'default'
  })
  assert.deepEqual([...THEME_MODES], ['dark', 'light'])
  assert.deepEqual([...ACCENT_PALETTES], ['iris', 'cobalt', 'teal'])
  assert.deepEqual([...LIGHT_TIERS], ['off', 'soft', 'standard', 'vivid'])
  assert.deepEqual([...DENSITY_SCALES], ['compact', 'default', 'cozy'])
})

test('脏 JSON / 空串 / 数组 / 非对象一律回默认，不抛异常', () => {
  for (const raw of ['', '   ', '{', '[]', '"dark"', 'null', '42']) {
    assert.deepEqual(parseAppearance(raw), DEFAULT_APPEARANCE, `输入 ${JSON.stringify(raw)} 应回默认`)
  }
})

test('逐项收敛：认识的值保留，不认识的那一项单独回退', () => {
  const state = parseAppearance(
    JSON.stringify({ theme: 'light', palette: 'nope', lightTier: 'vivid', density: 'huge' })
  )
  assert.deepEqual(state, {
    theme: 'light',
    palette: 'iris',
    lightTier: 'vivid',
    density: 'default'
  })
})

test('旧键 pointstudio.theme 能迁进新键；新键非空时旧键不得覆盖', () => {
  assert.equal(parseAppearance(null, 'light').theme, 'light')
  assert.equal(parseAppearance('', 'light').theme, 'light')
  // 旧值是脏的：仍要回默认深色，而不是把它当成 light
  assert.equal(parseAppearance(null, 'purple').theme, 'dark')
  // 新键说话
  const migrated = parseAppearance(JSON.stringify({ ...DEFAULT_APPEARANCE, theme: 'dark' }), 'light')
  assert.equal(migrated.theme, 'dark')
  // 旧键只影响 theme，其余仍取默认
  assert.deepEqual(parseAppearance(null, 'light'), { ...DEFAULT_APPEARANCE, theme: 'light' })
})

test('resolveAppearance 接受 partial，缺项补默认', () => {
  assert.deepEqual(resolveAppearance({ palette: 'cobalt' }), {
    ...DEFAULT_APPEARANCE,
    palette: 'cobalt'
  })
  assert.deepEqual(resolveAppearance(null), DEFAULT_APPEARANCE)
})

test('序列化是纯 JSON，读回来必须等价', () => {
  const state: AppearanceState = {
    theme: 'light',
    palette: 'teal',
    lightTier: 'soft',
    density: 'cozy'
  }
  const raw = serializeAppearance(state)
  assert.equal(typeof raw, 'string')
  assert.deepEqual(JSON.parse(raw), state)
  assert.deepEqual(parseAppearance(raw), state)
})

test('saveAppearance 写新键，并把 theme 镜像回旧键（回退到旧版本时主题不跳）', () => {
  const storage = fakeStorage()
  const saved = saveAppearance({ ...DEFAULT_APPEARANCE, theme: 'light', palette: 'teal' }, storage)
  assert.equal(saved.theme, 'light')
  assert.deepEqual(parseAppearance(storage.data.get(APPEARANCE_STORAGE_KEY) ?? null), saved)
  assert.equal(storage.data.get(LEGACY_THEME_STORAGE_KEY), 'light')
})

test('applyAppearance 把四轴写到 data-* 属性上', () => {
  const root = { dataset: {} as Record<string, string> }
  const applied = applyAppearance({ theme: 'light', palette: 'teal', lightTier: 'vivid', density: 'compact' }, root)
  assert.deepEqual(applied, {
    theme: 'light',
    palette: 'teal',
    lightTier: 'vivid',
    density: 'compact'
  })
  assert.equal(root.dataset['theme'], 'light')
  assert.equal(root.dataset['palette'], 'teal')
  assert.equal(root.dataset['light'], 'vivid')
  assert.equal(root.dataset['density'], 'compact')
})

test('applyAppearance 也吃脏状态：非法值按默认写，不写进 DOM', () => {
  const root = { dataset: {} as Record<string, string> }
  applyAppearance({ theme: 'purple', palette: '', lightTier: 'x', density: 'y' } as never, root)
  assert.equal(root.dataset['theme'], 'dark')
  assert.equal(root.dataset['palette'], 'iris')
  assert.equal(root.dataset['light'], 'standard')
  assert.equal(root.dataset['density'], 'default')
})

test('没有 ViewTransition 时同步直切，onApply 必须被调用一次', () => {
  let applied = 0
  toggleThemeWithReveal('light', () => {
    applied += 1
  }, { x: 10, y: 20 }, { doc: null, reducedMotion: false })
  assert.equal(applied, 1)
})

test('prefers-reduced-motion 命中时即使有 ViewTransition 也不走动画', () => {
  let started = 0
  let applied = 0
  const doc = {
    startViewTransition(callback: () => void) {
      started += 1
      callback()
      return {}
    }
  }
  toggleThemeWithReveal(
    'light',
    () => {
      applied += 1
    },
    { x: 1, y: 2 },
    { doc, reducedMotion: true }
  )
  assert.equal(started, 0)
  assert.equal(applied, 1)
})

test('有 ViewTransition 时把点击坐标落成 CSS 变量，动画期间的换肤回调只跑一次', () => {
  const root = { dataset: {}, style: { setProperty: (name: string, value: string) => vars.set(name, value) } }
  const vars = new Map<string, string>()
  let started = 0
  let applied = 0
  const doc = {
    startViewTransition(callback: () => void) {
      started += 1
      callback()
      return {}
    }
  }
  toggleThemeWithReveal(
    'light',
    () => {
      applied += 1
    },
    { x: 320, y: 74 },
    { doc, reducedMotion: false, root }
  )
  assert.equal(started, 1)
  assert.equal(applied, 1)
  assert.equal(vars.get('--reveal-x'), '320px')
  assert.equal(vars.get('--reveal-y'), '74px')
})

test('没有 origin（快捷键切换）时落成窗口中心，不写 NaN', () => {
  const vars = new Map<string, string>()
  const root = { dataset: {}, style: { setProperty: (name: string, value: string) => vars.set(name, value) } }
  const doc = { startViewTransition: (callback: () => void) => (callback(), {}) }
  toggleThemeWithReveal('dark', () => {}, undefined, { doc, reducedMotion: false, root })
  assert.equal(vars.get('--reveal-x'), '50%')
  assert.equal(vars.get('--reveal-y'), '50%')
})
