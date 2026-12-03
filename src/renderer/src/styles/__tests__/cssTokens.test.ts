// 契约测试：样式只在 tokens 里取值的纪律。
//
// 这层不是「好看」测试，是回归防线：
// 1) 侧栏的 .side__row 曾经写着 flex: 1，被当成纵向 flex 容器的直接子元素后
//    把「主聊天（未挂载项目）」撑成 200px 的灰块——布局语义写错了只会在大窗口里露馅；
// 2) 新加的弹层又写了裸 rgba 阴影和裸字号，绕开了 tokens.css 这个单一真相源。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8')

/** 取某条选择器的声明块（本仓库的 CSS 是平的，没有嵌套）。 */
function block(selector: string): string {
  const start = css.indexOf(selector)
  assert.notEqual(start, -1, `app.css 里找不到选择器 ${selector}`)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

test('共享行样式不再用 flex: 1（纵向容器里会把行撑满整屏）', () => {
  const shared = block('.side__feat,')
  assert.match(shared, /flex:\s*none/)
  assert.doesNotMatch(shared, /flex:\s*1\b/)
})

test('横向排布的两处显式把 flex 收回 1，等于覆盖共享的 flex: none', () => {
  assert.match(block('.side__agent-row .side__row'), /flex:\s*1\b/)
  assert.match(block('.side__feat-row .side__feat'), /flex:\s*1\b/)
})

test('「主聊天」那一行定高定宽，不再参与纵向分配', () => {
  const axis = block('.side__row--axis')
  assert.match(axis, /flex:\s*none/)
  assert.match(axis, /height:\s*30px/)
})

test('弹层阴影只用 tokens.css 的 --shadow-pop，不写裸 rgba', () => {
  assert.match(block('.dispatch-pill__pop'), /box-shadow:\s*var\(--shadow-pop\)/)
  assert.match(block('.spark-panel'), /box-shadow:\s*var\(--shadow-pop\)/)
  assert.match(block('.route-badge__pop'), /box-shadow:\s*var\(--shadow-pop\)/)
  assert.equal(/box-shadow:[^;]*rgba\(/.test(css), false, 'app.css 里还有裸 rgba 阴影')
})

test('字号一律走 --fs-* 阶梯，不出现裸 px', () => {
  assert.equal(/font-size:\s*\d+px/.test(css), false, 'app.css 里还有裸 px 字号')
})

test('令牌本身存在：tokens.css 定义了 --shadow-pop 与 --fs-xs', () => {
  const tokens = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')
  assert.match(tokens, /--shadow-pop:/)
  assert.match(tokens, /--fs-xs:/)
})

// ---------------------------------------------------------------- F1: 新底座

const tokensCss = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')
const lightCss = readFileSync(new URL('../light.css', import.meta.url), 'utf8')

/** 取 :root 里声明的变量（同名取最后一次声明，等价于层叠结果）。 */
function declaredVars(source: string): Map<string, string> {
  const vars = new Map<string, string>()
  for (const match of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const name = match[1]!
    // 只想要「声明」，不想要 var(--x) 出现在别处；声明后面必然是 ; 或 } 之内
    vars.set(name, match[2]!.trim())
  }
  return vars
}

/** 取某个 data-* 组合的规则块（本仓库 CSS 是平的，选择器 = ... { ... }）。 */
function ruleBlocks(source: string, selectorPattern: RegExp): string[] {
  const blocks: string[] = []
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1]!.replace(/\s+/g, ' ').trim()
    if (selectorPattern.test(selector)) {
      blocks.push(match[2]!)
    }
  }
  return blocks
}

/** 取 @media 的整块内容（含嵌套，按花括号配平）。 */
function mediaBlock(source: string, query: string): string {
  const start = source.indexOf(query)
  if (start === -1) {
    return ''
  }
  const open = source.indexOf('{', start)
  if (open === -1) {
    return ''
  }
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') {
      depth += 1
    } else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(open + 1, i)
      }
    }
  }
  return ''
}

/** 把 @media 块整段挖掉：里面是覆盖值，不该干扰「默认档位」的断言。 */
function withoutMedia(source: string): string {
  return source.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
}

test('F1: tokens.css 三套色盘 × 双明暗都有定义，accent 各不相同', () => {
  for (const palette of ['iris', 'cobalt', 'teal']) {
    for (const theme of ['dark', 'light']) {
      const selector = new RegExp(`html\\[data-theme=['"]${theme}['"]\\].*data-palette=['"]${palette}['"]|data-palette=['"]${palette}['"].*data-theme=['"]${theme}['"]`)
      const blocks = ruleBlocks(tokensCss, selector)
      assert.ok(blocks.length > 0, `缺少 ${theme}/${palette} 的色盘规则`)
      const merged = blocks.join('\n')
      assert.match(merged, /--accent:/, `${theme}/${palette} 缺 --accent`)
      assert.match(merged, /--on-accent:/, `${theme}/${palette} 缺 --on-accent（深色下必须反成深字）`)
      assert.match(merged, /--accent-soft:/, `${theme}/${palette} 缺 --accent-soft`)
    }
  }

  // 三套色盘的主色必须真的不同：复制粘贴写错时这条会红
  const accentOf = (theme: string, palette: string): string => {
    const merged = ruleBlocks(
      tokensCss,
      new RegExp(`data-theme=['"]${theme}['"].*data-palette=['"]${palette}['"]|data-palette=['"]${palette}['"].*data-theme=['"]${theme}['"]`)
    ).join('\n')
    return /--accent:\s*([^;]+);/.exec(merged)?.[1]?.trim() ?? ''
  }
  for (const theme of ['dark', 'light']) {
    const values = ['iris', 'cobalt', 'teal'].map((palette) => accentOf(theme, palette))
    assert.equal(new Set(values).size, 3, `${theme} 下三套色盘的 --accent 必须互不相同`)
  }
})

test('F1: 深色色盘的 --on-accent 必须是深字（亮 accent 上放白字不可读）', () => {
  for (const palette of ['iris', 'cobalt', 'teal']) {
    const merged = ruleBlocks(
      tokensCss,
      new RegExp(`data-theme=['"]dark['"].*data-palette=['"]${palette}['"]|data-palette=['"]${palette}['"].*data-theme=['"]dark['"]`)
    ).join('\n')
    const onAccent = /--on-accent:\s*([^;]+);/.exec(merged)?.[1]?.trim() ?? ''
    assert.ok(onAccent !== '', `${palette} 深色缺 --on-accent`)
    assert.match(onAccent, /^#[0-1][0-9a-f]{5}$/i, `${palette} 深色的 --on-accent 应为深色值，实际 ${onAccent}`)
  }
})

test('F1: 新语义 token 齐备（中性面 / 文字阶梯 / 语义通道 / diff 色 / 密度）', () => {
  const vars = declaredVars(tokensCss)
  const required = [
    '--bg-inset',
    '--bg',
    '--surface',
    '--surface-2',
    '--surface-3',
    '--border',
    '--border-strong',
    '--border-float',
    '--text',
    '--text-2',
    '--text-3',
    '--text-faint',
    '--glyph-faint',
    '--green',
    '--amber',
    '--red',
    '--blue',
    '--danger-orange',
    '--diff-add',
    '--diff-mod',
    '--diff-del',
    '--diff-ren'
  ]
  for (const name of required) {
    assert.ok(vars.has(name), `tokens.css 缺少语义 token ${name}`)
  }
})

test('F1: 旧变量全部保留并映射到新语义 token（现有页面零回归）', () => {
  const vars = declaredVars(tokensCss)
  const legacy = [
    '--panel',
    '--panel-2',
    '--raise',
    '--line',
    '--line-strong',
    '--fg',
    '--fg-2',
    '--fg-3',
    '--on-accent',
    '--danger',
    '--warn',
    '--ok',
    '--dur-1',
    '--dur-2',
    '--dur-3',
    '--dur-4'
  ]
  for (const name of legacy) {
    assert.ok(vars.has(name), `旧变量 ${name} 被删了，现有页面会掉色`)
  }
  // 别名必须是映射，不是新造的一套硬编码色值
  for (const [alias, target] of [
    ['--panel', '--bg-inset'],
    ['--panel-2', '--surface'],
    ['--raise', '--surface-2'],
    ['--line', '--border'],
    ['--line-strong', '--border-strong'],
    ['--fg', '--text'],
    ['--fg-2', '--text-2'],
    ['--fg-3', '--text-3'],
    ['--danger', '--red'],
    ['--warn', '--amber'],
    ['--ok', '--green']
  ] as const) {
    const value = vars.get(alias) ?? ''
    assert.match(
      value,
      new RegExp(`var\\(\\s*${target}\\s*\\)`),
      `${alias} 应映射到 ${target}，实际是 ${value}`
    )
  }
})

test('F1: 六档动效时长齐备，减少动效时全部归零', () => {
  // 只看默认档位：@media 里是覆盖值，不能拿它当基准
  const vars = declaredVars(withoutMedia(tokensCss))
  const ladder = ['--dur-press', '--dur-hover', '--dur-toggle', '--dur-panel', '--dur-page', '--dur-hero']
  for (const name of ladder) {
    assert.ok(vars.has(name), `缺少动效档位 ${name}`)
  }
  const values = ladder.map((name) => vars.get(name) ?? '')
  const ms = values.map((value) => {
    const match = /^(\d+)ms$/.exec(value)
    assert.ok(match, `动效档位必须是纯 ms 值，实际 ${value}`)
    return Number(match![1])
  })
  // 80 / 120 / 180 / 250 / 320 / 480
  assert.deepEqual(ms, [80, 120, 180, 250, 320, 480])

  const reduced = mediaBlock(tokensCss, 'prefers-reduced-motion')
  assert.ok(reduced !== '', '缺少 prefers-reduced-motion 归零规则')
  for (const name of ladder) {
    assert.match(
      reduced,
      new RegExp(`${name}\\s*:\\s*(0ms|1ms)`),
      `减少动效时 ${name} 必须归零`
    )
  }
})

test('F1: 三档密度倍率挂在 data-density 上，且只缩放间距不动字号', () => {
  for (const density of ['compact', 'default', 'cozy']) {
    const blocks = ruleBlocks(tokensCss, new RegExp(`data-density=['"]${density}['"]`))
    assert.ok(blocks.length > 0, `缺少 data-density="${density}" 的规则`)
    const merged = blocks.join('\n')
    assert.match(merged, /--density:\s*[\d.]+/, `${density} 必须定义 --density 倍率`)
  }
  const compact = ruleBlocks(tokensCss, /data-density=['"]compact['"]/).join('\n')
  const cozy = ruleBlocks(tokensCss, /data-density=['"]cozy['"]/).join('\n')
  const num = (block: string): number => Number(/--density:\s*([\d.]+)/.exec(block)?.[1])
  assert.ok(num(compact) < 1, 'compact 必须小于 1')
  assert.ok(num(cozy) > 1, 'cozy 必须大于 1')
  // 密度不允许改字号：那会变成「密度」与「字号设置」两个旋钮打架
  for (const block of [compact, cozy]) {
    assert.equal(/--fs-[a-z0-9]+:/.test(block), false, '密度档不得覆盖字号 token')
  }
})

test('F1: light.css 四档光效都有规则，off 档必须零光效零位移', () => {
  for (const tier of ['off', 'soft', 'standard', 'vivid']) {
    const blocks = ruleBlocks(lightCss, new RegExp(`data-light=['"]${tier}['"]|data-light~=['"]${tier}['"]`))
    assert.ok(blocks.length > 0, `light.css 缺少 data-light="${tier}" 的规则`)
  }

  // 光效落成「重定义阴影 token」而不是在组件选择器上再加一条 box-shadow：
  // main.tsx 的引入顺序是 light.css → app.css，app.css 在后，
  // 同特异性的组件规则会赢。改 token 才不用和 3000 行组件样式抢优先级。
  const off = ruleBlocks(lightCss, /data-light=['"]off['"]/).join('\n')
  for (const token of ['--shadow-pop', '--shadow-card', '--shadow-composer']) {
    assert.match(off, new RegExp(`${token}\\s*:\\s*none`), `off 档必须把 ${token} 关掉`)
  }
  assert.match(off, /translate:\s*none|transform:\s*none|animation:\s*none/, 'off 档不允许任何位移')

  const soft = ruleBlocks(lightCss, /data-light=['"]soft['"]/).join('\n')
  assert.match(soft, /lux-orbit/, 'soft 档必须启用 .lux-orbit 绕边流光')
  assert.match(lightCss, /@keyframes\s+lux-orbit/, '缺少 .lux-orbit 的旋转关键帧')
  assert.match(lightCss, /@keyframes\s+lux-halo/, '缺少等待态 halo 呼吸关键帧')
  assert.match(lightCss, /1400ms/, '等待态呼吸必须是 1400ms')

  const standard = ruleBlocks(lightCss, /data-light=['"]standard['"]/).join('\n')
  assert.match(standard, /--shadow-pop:\s*inset 0 1px 0/, 'standard 档必须有 1px 顶内高光')

  const vivid = ruleBlocks(lightCss, /data-light=['"]vivid['"]/).join('\n')
  assert.match(vivid, /--lux-ambient/, 'vivid 档必须有背景光场')
  assert.match(lightCss, /18s/, 'vivid 光场漂移周期应为 18s')
  assert.match(
    lightCss,
    /data-light=['"]vivid['"][^{}]*\.?stream|\.stream[^{}]*lux-ambient\s*:\s*none/,
    'vivid 背景光场必须在对话流内显式禁用'
  )
})

test('F1: light.css 不使用裸 rgba 阴影以外的魔法值——光效走变量', () => {
  // 光效层允许 rgba（阴影天然需要），但不允许裸 px 字号
  assert.equal(/font-size:\s*\d+px/.test(lightCss), false, 'light.css 里还有裸 px 字号')
  assert.match(lightCss, /prefers-reduced-motion/, 'light.css 必须处理减少动效')
})

test('F1: main.tsx 引入顺序 fonts → tokens → light → app，并在首帧前投影外观', () => {
  const mainTs = readFileSync(new URL('../../main.tsx', import.meta.url), 'utf8')
  const fontsAt = mainTs.indexOf("styles/fonts.css")
  const tokensAt = mainTs.indexOf("styles/tokens.css")
  const lightAt = mainTs.indexOf("styles/light.css")
  const appAt = mainTs.indexOf("styles/app.css")
  assert.ok(fontsAt > 0, 'main.tsx 必须引入 fonts.css')
  assert.ok(tokensAt > fontsAt, 'tokens.css 必须在 fonts.css 之后')
  assert.ok(lightAt > tokensAt, 'light.css 必须在 tokens.css 之后（叠加层靠后才有优先级）')
  assert.ok(appAt > lightAt, 'app.css 必须在 light.css 之后')
  assert.match(mainTs, /applyAppearance/, '首帧渲染前必须调用 applyAppearance')
})

test('F1: 品牌图标资产已迁入 renderer/src/assets/brand/', () => {
  for (const name of ['brand-icon.svg', 'brand-icon-light.svg', 'brand-icon-24.svg']) {
    const path = fileURLToPath(new URL(`../../assets/brand/${name}`, import.meta.url))
    assert.ok(existsSync(path), `缺少品牌图标资产 ${name}`)
  }
})
