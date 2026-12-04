// 外观设置区块的结构红线（Step 4）。
//
// 这块的价值不在「能改」，而在**改完立即生效且与主壳一致**：
// 1. 四轴（明暗 / 色盘 / 光效 / 密度）必须全在，少一轴就等于把已有能力藏起来；
// 2. 必须走 appearance.ts 的 save + apply，不能自己写 localStorage 键名——
//    两处真相必然漂移，用户改完刷新又跳回旧样子；
// 3. 必须与主壳共享同一份状态（onChange 上报），否则设置页改了、顶栏不变。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../AppearanceSettings.tsx', import.meta.url), 'utf8')
const settingsPage = readFileSync(new URL('../SettingsPage.tsx', import.meta.url), 'utf8')

test('四轴全在：明暗 / 色盘 / 光效 / 密度', () => {
  assert.ok(src.includes("'dark'") && src.includes("'light'"), '必须有明暗两档')
  for (const palette of ['iris', 'cobalt', 'teal']) {
    assert.ok(src.includes(palette), `色盘必须含 ${palette}`)
  }
  for (const tier of ['off', 'soft', 'standard', 'vivid']) {
    assert.ok(src.includes(tier), `光效必须含 ${tier}`)
  }
  for (const density of ['compact', 'default', 'cozy']) {
    assert.ok(src.includes(density), `密度必须含 ${density}`)
  }
})

test('走 appearance.ts 的纯函数，不自己写存储键', () => {
  assert.ok(src.includes('saveAppearance'), '必须用 saveAppearance 落盘')
  assert.ok(src.includes('applyAppearance'), '必须用 applyAppearance 投影到 DOM')
  assert.equal(
    /localStorage\.setItem\(\s*['"]pointstudio/.test(src),
    false,
    '不许自己拼存储键：键名只有 appearance.ts 一处真相'
  )
})

test('从 localStorage 读初值也走 loadAppearance（兼容旧键迁移）', () => {
  assert.ok(src.includes('loadAppearance'), '读初值必须走 loadAppearance')
})

test('变更上报主壳，保证设置页与顶栏同源', () => {
  assert.ok(src.includes('onChange'), '必须把变更上报给主壳')
})

test('每个档位都有可读文案（不能只靠颜色点）', () => {
  assert.match(src, /aria-pressed=/, '选项必须暴露选中态')
  assert.ok(src.includes('title=') || src.includes('aria-label'), '选项必须有可读标签')
})

test('设置页把 appearance 分区接到该组件', () => {
  assert.match(settingsPage, /case 'appearance':/, '设置页必须有 appearance 分支')
  assert.ok(settingsPage.includes('AppearanceSettings'), '必须渲染 AppearanceSettings')
})

test('零 dangerouslySetInnerHTML', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(src), false, '不允许注入 HTML')
})
