// 工作台主壳接线红线（F1）。
//
// 这一层的失败模式都是「看起来在，其实没接上」：
// 1. 换了品牌图标却没跟着明暗切 → 浅色下是一块黑瓦片；
// 2. 明暗切换还在直接 setTheme → 设计稿里的圆形扩散永远不会出现；
// 3. DEV 快切泄漏到正式构建 → 用户顶栏多出一排调试按钮；
// 4. 「对话 / CLI」切换把两边的状态一起重建 → 切回来聊天记录被清掉、
//    CLI 输出没了（CLI 进程还在跑，界面却像刚打开）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')
const brand = readFileSync(new URL('../BrandLogo.tsx', import.meta.url), 'utf8')
const stage = readFileSync(new URL('../CliRunStage.tsx', import.meta.url), 'utf8')
const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')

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

test('色盘 / 光效快切只在 DEV 可见，正式构建不渲染', () => {
  // 快切随顶栏搬走；守卫必须在同一组件内
  assert.ok(topbar.includes('import.meta.env.DEV'), '调试快切必须守在 import.meta.env.DEV 后面')
  const devAt = topbar.indexOf('import.meta.env.DEV')
  const switcherAt = topbar.indexOf('appearance-debug')
  assert.ok(switcherAt > devAt, '快切节点的位置必须在 DEV 判断之内')
})

test('42px 顶栏中段提供「对话 / Command Code CLI」并列模式切换', () => {
  // 引擎切换上移到顶栏中段（Design §6 top chrome），沿用 stage-tabs 语义
  assert.ok(topbar.includes('stage-tabs'), '必须有并列模式切换')
  assert.ok(topbar.includes('Command Code CLI'), '标签文案要写明是哪条引擎')
  assert.ok(topbar.includes("'cli'") && topbar.includes("'chat'"), '模式是两个互斥值')
  assert.ok(chat.includes('stageMode'), '模式状态归主壳持有，顶栏只上报')
})

test('模式切换不重建两边状态：CLI 面板与聊天流同时保留在树上', () => {
  // 用 display 隐藏而不是条件卸载：卸载会清掉本地状态与订阅
  assert.ok(
    /hidden=\{|data-mode=|aria-hidden=/.test(chat),
    '切换必须靠隐藏而不是卸载（卸载会丢 CLI 输出与工具事件）'
  )
  assert.ok(chat.includes('CliRunStage'), '主壳必须挂载 CLI 面板')
})

test('CLI 面板拿到当前会话 Primary 工作区的绝对路径作为 cwd', () => {
  assert.ok(chat.includes('rootPath'), 'cwd 必须取工作区挂载的绝对路径')
  assert.ok(
    /cwd=\{[^}]*rootPath/.test(chat) || chat.includes('cwd={cliCwd}'),
    'cwd 必须由 Primary 工作区解析而来'
  )
})

test('切换模式时保留 CLI 组件的挂载（不能被 key 或条件重建）', () => {
  assert.equal(
    /<CliRunStage[^>]*key=\{/.test(chat),
    false,
    'CliRunStage 不能带 key：模式切换会重建组件、丢掉运行态'
  )
})

test('CLI 面板复用了既有挂载工作区动作', () => {
  assert.ok(stage.includes('onMountWorkspace'), '缺工作区引导需要回调')
  assert.ok(
    /onMountWorkspace=\{/.test(chat),
    '主壳必须把挂载动作传进去（复用既有实现，不新写一套）'
  )
})

test('外观状态在首帧之后仍与 DOM 同步（首帧由 main.tsx 投影）', () => {
  assert.ok(chat.includes('applyAppearance') || chat.includes('saveAppearance'), '外观变更必须落盘并重新投影')
})

test('引擎切换有可读的 aria 状态（键盘与读屏都靠它）', () => {
  assert.ok(/role="tablist"/.test(topbar), '引擎切换必须暴露 tablist 语义（顶栏中段）')
  assert.ok(/aria-selected=/.test(topbar), 'tab 必须暴露选中态')
})

test('BrandLogo 支持按明暗取资产（不把路径散在组件里）', () => {
  assert.ok(
    brand.includes('brand-icon-24.svg?raw') || brand.includes('assets/brand'),
    'BrandLogo 必须引用迁入的品牌资产'
  )
})
