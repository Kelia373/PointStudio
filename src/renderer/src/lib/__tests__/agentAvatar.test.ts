// 契约测试：Agent 头像的字符串持久化契约与 boring-avatars 确定性派生。
//
// 这些断言锁的是「数据库里那一个字符串」的行为，不是某个组件长什么样：
// 1. 同一个 Agent 每次刷新必须拿到同一张头像（确定性）；
// 2. 旧库里的 Fluent 3D key 不能让头像白屏或抛错（零迁移）；
// 3. 三种结构化写法必须往返无损（换风格不丢种子，换种子不丢风格）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  AVATAR_PALETTES,
  AVATAR_PALETTE_IDS,
  AVATAR_PRESETS,
  BORING_AVATAR_VARIANTS,
  createRandomAvatarSpec,
  formatAvatarSpec,
  hashString,
  parseAvatarSpec,
  resolveAgentAvatar,
  seededAvatarSvg
} from '../agentAvatar.ts'

test('自动模式：同样的 (id, name, null) 每次给出完全一致的解析结果', () => {
  const first = resolveAgentAvatar('agent-42', '无名氏', null)
  const second = resolveAgentAvatar('agent-42', '无名氏', null)
  assert.deepEqual(first, second)
  assert.equal(first.variant, second.variant)
  assert.equal(first.paletteId, second.paletteId)
  assert.equal(first.seed, second.seed)
})

test('自动模式：null、undefined 与空字符串等价，都走确定性派生', () => {
  const base = resolveAgentAvatar('agent-7', '巡检', null)
  assert.deepEqual(resolveAgentAvatar('agent-7', '巡检', undefined), base)
  assert.deepEqual(resolveAgentAvatar('agent-7', '巡检', ''), base)
})

test('自动模式：id 为空时退回 name，两者都空也不报错', () => {
  assert.deepEqual(
    resolveAgentAvatar('', 'Architect', null),
    resolveAgentAvatar('', 'Architect', null)
  )
  const empty = resolveAgentAvatar('', '', null)
  assert.ok(BORING_AVATAR_VARIANTS.includes(empty.variant))
  assert.ok(AVATAR_PALETTE_IDS.includes(empty.paletteId))
  assert.ok(empty.seed.length > 0, '种子不能为空，否则 boring-avatars 画不出稳定图形')
})

test('自动模式：120 个不同 id 在 风格 × 色盘 上分布得开（≥12 种组合）', () => {
  const combos = new Set<string>()
  const variants = new Set<string>()
  for (let index = 0; index < 120; index += 1) {
    const spec = resolveAgentAvatar(`agent-${index}`, '无名氏', null)
    combos.add(`${spec.variant}:${spec.paletteId}`)
    variants.add(spec.variant)
  }
  assert.ok(combos.size >= 12, `只用到 ${combos.size} 种组合，哈希分布太差`)
  assert.equal(variants.size, BORING_AVATAR_VARIANTS.length, '6 种风格都该被自动模式用到')
})

test('三种结构化写法往返序列化无损', () => {
  for (const variant of BORING_AVATAR_VARIANTS) {
    const onlyVariant = formatAvatarSpec(variant)
    assert.equal(onlyVariant, variant)
    assert.deepEqual(parseAvatarSpec(onlyVariant), { variant })

    for (const paletteId of AVATAR_PALETTE_IDS) {
      const withPalette = formatAvatarSpec(variant, paletteId)
      assert.equal(withPalette, `${variant}:${paletteId}`)
      assert.deepEqual(parseAvatarSpec(withPalette), { variant, paletteId })

      const full = formatAvatarSpec(variant, paletteId, 'seed-01')
      assert.equal(full, `${variant}:${paletteId}:seed-01`)
      assert.deepEqual(parseAvatarSpec(full), {
        variant,
        paletteId,
        seed: 'seed-01'
      })
    }
  }
})

test('指定变体时色盘与种子仍按 id 确定性派生（换风格不丢人）', () => {
  const a = resolveAgentAvatar('agent-9', '无名氏', 'beam')
  const b = resolveAgentAvatar('agent-9', '无名氏', 'beam')
  assert.equal(a.variant, 'beam')
  assert.equal(a.variant, b.variant)
  assert.equal(a.paletteId, b.paletteId)
  assert.equal(a.seed, b.seed)
  // 显式 seed 与自动派生必须不同，否则「随机换一个」看起来像没生效
  const explicit = resolveAgentAvatar('agent-9', '无名氏', 'beam:jade:other-seed')
  assert.equal(explicit.variant, 'beam')
  assert.equal(explicit.paletteId, 'jade')
  assert.equal(explicit.seed, 'other-seed')
  assert.notEqual(explicit.seed, a.seed)
})

test('旧库兼容：历史 Fluent 3D key 当作确定性种子，绝不抛错也不白屏', () => {
  const legacy = ['triangular-ruler', 'hammer-wrench', 'test-tube', 'fox', 'penguin', 'owl']
  for (const key of legacy) {
    const spec = resolveAgentAvatar('agent-legacy', '架构Bot', key)
    assert.ok(BORING_AVATAR_VARIANTS.includes(spec.variant), `${key} 没解析出合法变体`)
    assert.ok(AVATAR_PALETTE_IDS.includes(spec.paletteId), `${key} 没解析出合法色盘`)
    assert.equal(spec.seed, key, '旧 key 必须原样当种子，保证头像稳定不变')
    assert.deepEqual(resolveAgentAvatar('agent-legacy', '架构Bot', key), spec)
  }
  // 不同旧 key 不能塌成同一张
  assert.notDeepEqual(
    resolveAgentAvatar('x', 'x', 'triangular-ruler'),
    resolveAgentAvatar('x', 'x', 'fox')
  )
})

test('任意脏字符串都不抛错，且落在合法取值域内', () => {
  const dirty = [
    'not-a-key',
    '   ',
    '::',
    ':',
    'beam:',
    'beam::',
    'beam:unknown-palette',
    'beam:iris:',
    'BEAM',
    'beam:iris:seed:with:colons',
    '💡',
    '-'.repeat(200)
  ]
  for (const raw of dirty) {
    const spec = resolveAgentAvatar('agent-dirty', '无名氏', raw)
    assert.ok(BORING_AVATAR_VARIANTS.includes(spec.variant), `${raw} → 非法变体`)
    assert.ok(AVATAR_PALETTE_IDS.includes(spec.paletteId), `${raw} → 非法色盘`)
    assert.equal(typeof spec.seed, 'string')
    assert.equal(spec.colors.length, 5, 'boring-avatars 的色盘必须给满 5 色')
  }
})

test('解析器大小写与空白容错：大写/前后空格按合法写法处理', () => {
  assert.deepEqual(parseAvatarSpec(' BEAM '), { variant: 'beam' })
  assert.deepEqual(parseAvatarSpec('Beam:Jade'), { variant: 'beam', paletteId: 'jade' })
  assert.equal(parseAvatarSpec(null), null)
  assert.equal(parseAvatarSpec(''), null)
})

test('五套调色盘都是克制的中性-彩色混合，不是刺眼荧光', () => {
  assert.deepEqual(Object.keys(AVATAR_PALETTES).sort(), [...AVATAR_PALETTE_IDS].sort())
  for (const id of AVATAR_PALETTE_IDS) {
    const colors = AVATAR_PALETTES[id]
    assert.equal(colors.length, 5, `${id} 必须正好 5 色`)
    for (const color of colors) {
      assert.match(color, /^#[0-9a-f]{6}$/i, `${id} 的 ${color} 不是 6 位十六进制`)
    }
  }
  // 每套色盘首色不同，否则 6 种风格换了色盘也看不出来
  assert.equal(new Set(AVATAR_PALETTE_IDS.map((id) => AVATAR_PALETTES[id][0])).size, 5)
})

test('解析结果里的 colors 就是对应色盘，且与声明顺序一致', () => {
  const spec = resolveAgentAvatar('agent-1', '无名氏', 'marble:amber')
  assert.equal(spec.paletteId, 'amber')
  assert.deepEqual([...spec.colors], [...AVATAR_PALETTES.amber])
})

test('预设：18 个、覆盖 6 风格 × 5 色盘，且每个都能解析回自身', () => {
  assert.equal(AVATAR_PRESETS.length, 18)
  assert.equal(new Set(AVATAR_PRESETS.map((item) => item.value)).size, 18, '预设值不能重复')
  assert.equal(new Set(AVATAR_PRESETS.map((item) => item.variant)).size, 6, '6 种风格都要出现')
  assert.equal(new Set(AVATAR_PRESETS.map((item) => item.paletteId)).size, 5, '5 套色盘都要出现')

  for (const preset of AVATAR_PRESETS) {
    assert.equal(preset.value, formatAvatarSpec(preset.variant, preset.paletteId, preset.seed))
    assert.ok(preset.label.trim() !== '', '预设必须有可读标签')
    const resolved = resolveAgentAvatar('whatever', 'whatever', preset.value)
    assert.equal(resolved.variant, preset.variant)
    assert.equal(resolved.paletteId, preset.paletteId)
    assert.equal(resolved.seed, preset.seed)
  }
})

test('随机换一个：给了熵就确定，没给熵也能产出合法写法', () => {
  const one = createRandomAvatarSpec(undefined, undefined, 'entropy-a')
  const two = createRandomAvatarSpec(undefined, undefined, 'entropy-a')
  assert.equal(one, two, '同一熵必须产出同一写法（可测）')

  const parsed = parseAvatarSpec(one)
  assert.ok(parsed && parsed.variant && parsed.paletteId && parsed.seed, '随机结果必须是完整写法')

  const other = createRandomAvatarSpec(undefined, undefined, 'entropy-b')
  assert.notEqual(one, other)

  // 指定风格时只换种子，风格不跑偏
  const fixedVariant = createRandomAvatarSpec('pixel', 'slate', 'entropy-c')
  assert.equal(parseAvatarSpec(fixedVariant)?.variant, 'pixel')
  assert.equal(parseAvatarSpec(fixedVariant)?.paletteId, 'slate')

  // 非法熵（空串、巨长串）也不能炸
  for (const entropy of ['', ' ', 'x'.repeat(500), '0']) {
    const spec = parseAvatarSpec(createRandomAvatarSpec(undefined, undefined, entropy))
    assert.ok(spec?.variant && spec.paletteId && spec.seed)
  }
})

test('FNV-1a 稳定且在 32 位无符号范围内', () => {
  assert.equal(hashString('abc'), hashString('abc'))
  assert.notEqual(hashString('abc'), hashString('abd'))
  const value = hashString('架构Bot')
  assert.ok(Number.isInteger(value) && value >= 0 && value <= 0xffffffff)
})

test('保留的兜底 SVG 仍然确定性、用 currentColor、没有脚本', () => {
  const one = seededAvatarSvg('agent-1')
  assert.equal(one, seededAvatarSvg('agent-1'))
  assert.match(one, /^<svg/)
  assert.match(one, /currentColor/)
  assert.doesNotMatch(one, /<script/i)
  assert.notEqual(one, seededAvatarSvg('agent-2'))
  assert.match(one, /<rect/)
})
