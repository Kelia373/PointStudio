// 工作台主壳接线红线。
//
// 这一层的失败模式都是「看起来在，其实没接上」：
// 1. 换了品牌图标却没跟着明暗切 → 浅色下是一块黑瓦片；
// 2. 明暗切换还在直接 setTheme → 设计稿里的圆形扩散永远不会出现；
// 3. 顶栏 CLI 入口删了、主壳却还挂着 CliRunStage → 一块永远不显示的舞台层，
//    同时 stageMode 状态没人再读，属于剥一半的残留；
// 4. 主副画布开关搬到画布顶部后，右栏折叠就再也找不回来。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')
const brand = readFileSync(new URL('../BrandLogo.tsx', import.meta.url), 'utf8')
const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')
const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')

test('品牌位使用新 P· 图标资产，并随明暗切换深浅两版', () => {
  // 资产选择收在 BrandLogo 里（同一处真相）；顶栏只负责把主题传下去。
  assert.ok(brand.includes('assets/brand/brand-icon'), '品牌位必须引用迁入的 P· 资产')
  assert.ok(
    /brand-icon-light/.test(brand) && /theme === 'light'/.test(brand),
    '浅色必须换用 brand-icon-light（否则浅底上一个黑瓦片）'
  )
  // 换壳后品牌位搬进 42px 顶栏：主语从 ChatPanel 变成 WorkbenchTopbar
  assert.match(topbar, /theme=\{appearance\.theme\}/, '顶栏必须把当前主题传给品牌位')
})

test('明暗切换走 toggleThemeWithReveal 并传点击坐标', () => {
  // 状态归主壳（ChatPanel 持有 appearance），顶栏只上报点击坐标
  assert.ok(chat.includes('toggleThemeWithReveal'), '切换必须走带扩散的封装')
  assert.ok(chat.includes('switchTheme'), '主壳必须把换肤收敛成一个入口')
  assert.match(topbar, /clientX/, '顶栏必须把点击 x 坐标交给主壳（扩散圆心）')
  assert.match(topbar, /clientY/, '顶栏必须把点击 y 坐标交给主壳（扩散圆心）')
  assert.equal(
    /onClick=\{\(\) => setTheme\(/.test(chat),
    false,
    '不再直接 setTheme：那样会跳过扩散动画与落盘'
  )
})

test('顶栏 CLI 入口与 stageMode 已整体剥离，主壳不再挂 CliRunStage', () => {
  // 顶栏没有引擎切换
  assert.equal(topbar.includes('stage-tabs'), false, '顶栏不再有「对话 / CLI」切换')
  assert.equal(topbar.includes('Command Code CLI'), false, '顶栏不再显示 CLI 名称')
  // 主壳也不再持有模式状态与 CLI 舞台
  for (const gone of ['stageMode', 'StageMode', 'onStageModeChange', '<CliRunStage']) {
    assert.equal(chat.includes(gone), false, `主壳不该再有「${gone}」：CLI 已从顶栏与主壳剥离`)
  }
  // 仓内文件与它的独立单测必须保留（后续终端集成要复用）
  assert.ok(
    readFileSync(new URL('../CliRunStage.tsx', import.meta.url), 'utf8').includes('cli.start'),
    'CliRunStage.tsx 本身必须留在仓内，不能随 UI 剥离一起删'
  )
})

test('主画布不再是「隐藏 / 显示双舞台」，直接渲染对话画布', () => {
  // 剥离后不该再靠 hidden 切换两层舞台
  assert.equal(
    /className="stage stage--cli"/.test(chat),
    false,
    'CLI 舞台层必须从主画布移除'
  )
  assert.equal(
    /stageMode !== 'chat'/.test(chat),
    false,
    '不再有按模式隐藏对话舞台的逻辑'
  )
  assert.match(chat, /className="stage stage--chat"/, '主画布直接渲染对话舞台')
})

test('主画布顶部有画布条：主副画布开关 + 标注 + 右栏重新展开', () => {
  assert.match(chat, /className="canvas-bar"/, '主画布必须有顶部轻量画布条')
  assert.match(chat, /data-annot-skip/, '标注开关在标注模式下必须能点到')
  assert.match(chat, /aria-pressed=\{split\.enabled\}/, '主副画布开关必须暴露按下态')
  assert.match(chat, /'开启副画布'|'关闭副画布'/, '开关的提示语必须是「开启/关闭副画布」')
  assert.match(chat, /inspCollapsed \?/, '右栏折叠时才显示重新展开按钮')
  assert.match(chat, /setInspCollapsed\(false\)/, '重新展开按钮必须真的把右栏放出来')
  // 两条画布工具条必须等高，否则两张画布的顶部不齐
  const canvasBar = /\.canvas-bar \{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.match(canvasBar, /height:\s*var\(--canvas-bar-h\)/, '画布条高度必须取 token')
  const secondaryBar = /\.secondary__bar \{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.match(secondaryBar, /height:\s*var\(--canvas-bar-h\)/, '副画布工具条必须共用同一 token')
  assert.match(tokens, /--canvas-bar-h:\s*34px/, 'token 里必须有 --canvas-bar-h')
})

test('外观状态在首帧之后仍与 DOM 同步（首帧由 main.tsx 投影）', () => {
  assert.ok(chat.includes('applyAppearance') || chat.includes('saveAppearance'), '外观变更必须落盘并重新投影')
})

test('BrandLogo 支持按明暗取资产（不把路径散在组件里）', () => {
  assert.ok(
    brand.includes('brand-icon-24.svg?raw') || brand.includes('assets/brand'),
    'BrandLogo 必须引用迁入的品牌资产'
  )
})
