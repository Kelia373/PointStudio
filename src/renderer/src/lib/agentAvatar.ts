// lib/agentAvatar 是 Agent 头像的**纯数据层**：不引用 React，也不碰文件系统。
//
// 数据库里只存一个字符串（assistant.avatar: string | null），四种写法：
//   null / ''                    自动模式：按 agentId || name 的哈希确定性派生
//   '<variant>'                  指定风格，色盘与种子仍由哈希派生
//   '<variant>:<paletteId>'      指定风格 + 色盘，种子由哈希派生
//   '<variant>:<paletteId>:<seed>' 全指定（「换一个」随机与预设点选走这条）
//
// 旧版本这里存的是 Fluent 3D 的 key（'triangular-ruler' / 'fox' …）。这些字符串
// 现在一律当**确定性种子**用，所以老 Agent 的头像稳定不变，也不需要数据库迁移。
//
// 真正的图形由 boring-avatars 在本地渲染内联 <svg>，不发任何网络请求。
export const BORING_AVATAR_VARIANTS = [
  'beam',
  'marble',
  'bauhaus',
  'ring',
  'sunset',
  'pixel'
] as const

export type BoringAvatarVariant = (typeof BORING_AVATAR_VARIANTS)[number]

export const AVATAR_PALETTE_IDS = ['iris', 'ocean', 'jade', 'amber', 'slate'] as const

export type AvatarPaletteId = (typeof AVATAR_PALETTE_IDS)[number]

/** 5 套克制的 5 色盘：主色 + 亮阶 + 次色 + 深底 + 浅底，深浅主题都不刺眼。 */
export const AVATAR_PALETTES: Record<
  AvatarPaletteId,
  readonly [string, string, string, string, string]
> = {
  iris: ['#6366F1', '#8B8CF8', '#A78BFA', '#312E81', '#E0E7FF'],
  ocean: ['#3B82F6', '#38BDF8', '#0EA5E9', '#1E3A5F', '#DBEAFE'],
  jade: ['#10B981', '#2DD4BF', '#14B8A6', '#134E4A', '#D1FAE5'],
  amber: ['#F59E0B', '#FB923C', '#FBBF24', '#451A03', '#FEF3C7'],
  slate: ['#64748B', '#94A3B8', '#CBD5E1', '#1E293B', '#F1F5F9']
}

export type ResolvedAgentAvatar = {
  variant: BoringAvatarVariant
  paletteId: AvatarPaletteId
  colors: readonly string[]
  seed: string
}

/** 解析出来的写法：每个字段都可缺，缺的那部分由调用方按哈希补全。 */
export type AvatarSpec = {
  variant?: BoringAvatarVariant
  paletteId?: AvatarPaletteId
  seed?: string
}

export type AvatarPreset = {
  value: string
  label: string
  variant: BoringAvatarVariant
  paletteId: AvatarPaletteId
  seed: string
}

export function isAvatarVariant(value: string): value is BoringAvatarVariant {
  return (BORING_AVATAR_VARIANTS as readonly string[]).includes(value)
}

export function isAvatarPaletteId(value: string): value is AvatarPaletteId {
  return (AVATAR_PALETTE_IDS as readonly string[]).includes(value)
}

/** FNV-1a 32 位散列。同输入在任何平台都得到同一值，不需要第三方哈希库。 */
export function hashString(input: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/**
 * 把持久化字符串拆成三段。
 *
 * 容错是必须的：库里可能存着旧 Fluent key、用户手改过的半截值、或者
 * 带冒号的种子。解析不出来就当种子，永远不抛错。
 */
export function parseAvatarSpec(raw: string | null | undefined): AvatarSpec | null {
  if (raw === null || raw === undefined) {
    return null
  }
  const trimmed = raw.trim()
  if (trimmed === '') {
    return null
  }

  const [head = '', ...rest] = trimmed.split(':')
  const variant = head.toLowerCase()

  // 第一段不是已知风格：整串当种子（旧 Fluent key 走这里）
  if (!isAvatarVariant(variant)) {
    return { seed: trimmed }
  }

  const spec: AvatarSpec = { variant }
  const second = (rest[0] ?? '').trim()
  const palette = second.toLowerCase()

  if (isAvatarPaletteId(palette)) {
    spec.paletteId = palette
    // 第三段及以后整体是种子：种子自己可以带冒号
    const seed = rest.slice(1).join(':').trim()
    if (seed !== '') {
      spec.seed = seed
    }
    return spec
  }

  // 第二段空着 = 只有风格 + 种子（formatAvatarSpec 用空段占位）
  if (second === '' && rest.length > 1) {
    const seed = rest.slice(1).join(':').trim()
    if (seed !== '') {
      spec.seed = seed
    }
    return spec
  }

  // 第二段不是色盘：把它（连同后面）当种子，风格仍然生效
  const seed = rest.join(':').trim()
  if (seed !== '') {
    spec.seed = seed
  }
  return spec
}

export function formatAvatarSpec(
  variant: BoringAvatarVariant,
  paletteId?: AvatarPaletteId | null,
  seed?: string | null
): string {
  const trimmedSeed = (seed ?? '').trim()
  if (paletteId && trimmedSeed !== '') {
    return `${variant}:${paletteId}:${trimmedSeed}`
  }
  if (paletteId) {
    return `${variant}:${paletteId}`
  }
  // 没给色盘却给了种子：用空段占住第二位，保证「风格仍然生效」
  if (trimmedSeed !== '') {
    return `${variant}::${trimmedSeed}`
  }
  return variant
}

/** 解析 → 按需补全。这个函数是头像唯一入口，任何输入都返回可渲染的结果。 */
export function resolveAgentAvatar(
  agentId: string,
  name: string,
  preferredAvatar?: string | null
): ResolvedAgentAvatar {
  // 种子基准：id 优先，其次名字；都空也要有个稳定值，否则头像会随机漂移
  const base = (agentId || name || 'agent').trim() || 'agent'
  const spec = parseAvatarSpec(preferredAvatar)

  const hash = hashString(base)
  const variant =
    spec?.variant ?? BORING_AVATAR_VARIANTS[hash % BORING_AVATAR_VARIANTS.length]!
  // 色盘取哈希的另一段：与风格取模互不干扰，120 个 id 能铺满组合
  const paletteId =
    spec?.paletteId ??
    AVATAR_PALETTE_IDS[Math.floor(hash / 0x800) % AVATAR_PALETTE_IDS.length]!
  const seed = spec?.seed ?? base

  return { variant, paletteId, colors: AVATAR_PALETTES[paletteId], seed }
}

/**
 * 「换一个」：同一份熵给出同一个写法（可测），不同熵给出不同写法。
 * 不给熵时用当前时间，因此每次点击都会变。
 */
export function createRandomAvatarSpec(
  variant?: BoringAvatarVariant,
  paletteId?: AvatarPaletteId,
  entropy?: string
): string {
  const source = entropy ?? `${Date.now()}-${Math.random()}`
  const hash = hashString(source)
  const pickedVariant =
    variant ?? BORING_AVATAR_VARIANTS[hash % BORING_AVATAR_VARIANTS.length]!
  const pickedPalette =
    paletteId ?? AVATAR_PALETTE_IDS[Math.floor(hash / 0x9e37) % AVATAR_PALETTE_IDS.length]!
  // 种子由哈希再散一次：保证连点两次不会撞出同一张
  const seed = (hashString(`${source}:${pickedVariant}:${pickedPalette}`) >>> 0)
    .toString(36)
    .padStart(7, '0')
  return formatAvatarSpec(pickedVariant, pickedPalette, seed)
}

/** 18 个精选预设：6 种风格 × 覆盖全部 5 套色盘，视觉层次拉开。 */
export const AVATAR_PRESETS: readonly AvatarPreset[] = [
  { value: 'beam:iris:aurora', label: '极光', variant: 'beam', paletteId: 'iris', seed: 'aurora' },
  { value: 'beam:ocean:drift', label: '洋流', variant: 'beam', paletteId: 'ocean', seed: 'drift' },
  { value: 'beam:slate:graphite', label: '石墨', variant: 'beam', paletteId: 'slate', seed: 'graphite' },
  { value: 'marble:jade:patina', label: '铜绿', variant: 'marble', paletteId: 'jade', seed: 'patina' },
  { value: 'marble:amber:ember', label: '余烬', variant: 'marble', paletteId: 'amber', seed: 'ember' },
  { value: 'marble:iris:veil', label: '薄雾', variant: 'marble', paletteId: 'iris', seed: 'veil' },
  { value: 'bauhaus:amber:sand', label: '细沙', variant: 'bauhaus', paletteId: 'amber', seed: 'sand' },
  { value: 'bauhaus:slate:concrete', label: '混凝土', variant: 'bauhaus', paletteId: 'slate', seed: 'concrete' },
  { value: 'bauhaus:ocean:tide', label: '潮线', variant: 'bauhaus', paletteId: 'ocean', seed: 'tide' },
  { value: 'ring:jade:loop', label: '闭环', variant: 'ring', paletteId: 'jade', seed: 'loop' },
  { value: 'ring:iris:orbit', label: '轨道', variant: 'ring', paletteId: 'iris', seed: 'orbit' },
  { value: 'ring:amber:halo', label: '光晕', variant: 'ring', paletteId: 'amber', seed: 'halo' },
  { value: 'sunset:ocean:dusk', label: '黄昏', variant: 'sunset', paletteId: 'ocean', seed: 'dusk' },
  { value: 'sunset:jade:monsoon', label: '季风', variant: 'sunset', paletteId: 'jade', seed: 'monsoon' },
  { value: 'sunset:slate:ash', label: '灰烬', variant: 'sunset', paletteId: 'slate', seed: 'ash' },
  { value: 'pixel:iris:circuit', label: '电路', variant: 'pixel', paletteId: 'iris', seed: 'circuit' },
  { value: 'pixel:amber:signal', label: '信号', variant: 'pixel', paletteId: 'amber', seed: 'signal' },
  { value: 'pixel:jade:matrix', label: '矩阵', variant: 'pixel', paletteId: 'jade', seed: 'matrix' }
]

/** 风格的可读标签：选择器里不出现裸英文 key。 */
export const AVATAR_VARIANT_LABELS: Record<BoringAvatarVariant, string> = {
  beam: '光束',
  marble: '大理石',
  bauhaus: '包豪斯',
  ring: '环',
  sunset: '日落',
  pixel: '像素'
}

/** 色盘的可读标签：同上。 */
export const AVATAR_PALETTE_LABELS: Record<AvatarPaletteId, string> = {
  iris: '鸢尾',
  ocean: '海洋',
  jade: '翡翠',
  amber: '琥珀',
  slate: '石板'
}

/**
 * 兜底的 5×5 点阵头像（currentColor + 透明度）。
 *
 * boring-avatars 接手后渲染路径已不再用它，保留是为了不断裂极端单测与外部引用。
 * 返回 SVG 字符串，调用方若要注入必须用 innerHTML；应用内已无该路径。
 */
export function seededAvatarSvg(seed: string): string {
  const hash = hashString(seed)
  const shapes: string[] = []
  const size = 8
  let state = hash === 0 ? 0x9e3779b9 : hash

  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      if (((state >>> 16) & 1) === 0) {
        continue
      }
      const opacity = [0.9, 0.55, 0.28][(state >>> 17) % 3]
      const draw = (x: number): string =>
        `<rect x="${x * size}" y="${row * size}" width="${size}" height="${size}" rx="3" ` +
        `fill="currentColor" opacity="${opacity}"/>`
      shapes.push(draw(col))
      if (col < 2) {
        shapes.push(draw(4 - col))
      }
    }
  }

  // 全空会给一个空白头像：至少给中心的补一格
  if (shapes.length === 0) {
    shapes.push(
      '<rect x="16" y="16" width="8" height="8" rx="3" fill="currentColor" opacity="0.55"/>'
    )
  }

  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40" ' +
    'aria-hidden="true" focusable="false">' +
    shapes.join('') +
    '</svg>'
  )
}
