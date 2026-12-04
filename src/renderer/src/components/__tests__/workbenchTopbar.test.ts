// 42px 统一顶栏的契约测试。
//
// 顶栏是「三栏工作台的窗口边框」，它的失败模式都是「信息缺位」或「状态说谎」：
// 1. 42px 单行是设计封板值——旧壳是 52px 品牌条 + 28px 底栏两行，
//    底部 appbar 被删掉后，模式/状态信息必须搬到这里，不然就丢了；
// 2. 多工作区 Pill 必须反映真实挂载（Primary 名 + +N RO），
//    不能写死一个名字——用户看到的应该是自己挂的目录；
// 3. 换肤必须带点击坐标（扩散圆心），否则退回窗口中心的默认行为；
// 4. DEV 快切绝不能进正式构建。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')
const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')

/** 取某条选择器的声明块（本仓库 CSS 是平的）。 */
function block(source: string, selector: string): string {
  const start = source.indexOf(selector)
  assert.notEqual(start, -1, `找不到选择器 ${selector}`)
  const open = source.indexOf('{', start)
  const close = source.indexOf('}', open)
  return source.slice(open + 1, close)
}

test('顶栏是 42px 单行：token 定义与栏高一致', () => {
  assert.match(tokens, /--titlebar-h:\s*42px/, '必须有 --titlebar-h: 42px')
  const bar = block(css, '.titlebar')
  assert.match(bar, /height:\s*var\(--titlebar-h\)/, '顶栏高度必须取 token，不写裸值')
  assert.match(bar, /grid-template-columns/, '顶栏是左/中/右三段网格')
  assert.match(bar, /white-space:\s*nowrap/, '封板要求严格不换行')
})

test('左段：品牌图标 + 折叠开关 + 多工作区 Pill（Primary 名与 +N RO）', () => {
  assert.ok(topbar.includes('BrandLogo'), '左段必须用品牌图标')
  assert.match(topbar, /theme=\{appearance\.theme\}/, '品牌图标必须随明暗切换')
  assert.ok(topbar.includes('onToggleSidebar'), '必须有左栏折叠开关')
  // Pill 显示真实数据，不是写死的字
  assert.ok(topbar.includes('primaryWorkspaceName'), 'Pill 必须显示 Primary 主仓名')
  assert.ok(topbar.includes('readOnlyCount'), 'Pill 必须显示只读附挂数量')
  assert.match(topbar, /\+\{readOnlyCount\} RO/, '只读徽标形如 +N RO')
})

test('中段：会话标题 + 锁定模型徽标 + 引擎切换（保留 tablist 语义）', () => {
  assert.ok(topbar.includes('sessionTitle'), '中段必须显示会话标题')
  assert.ok(topbar.includes('modelLabel'), '中段必须有锁定模型徽标')
  assert.match(topbar, /role="tablist"/, '引擎切换必须是 tablist 语义')
  assert.match(topbar, /aria-selected=/, 'tab 必须暴露选中态')
  assert.ok(topbar.includes('stage-tabs'), '沿用 stage-tabs 类名（旧红线依赖它）')
  assert.ok(topbar.includes('Command Code CLI'), '引擎切换必须写明 CLI 名称')
})

test('右段：模式徽标承接被删的底部 appbar 信息', () => {
  // 旧 appbar 显示「真模型 / 本地假流式 / 生成中」，底栏删除后不能丢
  assert.ok(topbar.includes('statusLabel'), '右段必须有模式/状态徽标')
  assert.ok(topbar.includes('lastRunMs') || topbar.includes('耗时'), '生成耗时信息必须保留')
})

test('换肤传点击坐标，走 toggleThemeWithReveal', () => {
  assert.ok(topbar.includes('onToggleTheme'), '换肤由主壳注入（状态归主壳所有）')
  assert.match(topbar, /clientX/, '必须取点击 x 坐标做扩散圆心')
  assert.match(topbar, /clientY/, '必须取点击 y 坐标做扩散圆心')
})

test('全屏 Points Board 展开按钮存在，且受控于主壳', () => {
  assert.ok(topbar.includes('onOpenFullscreenBoard'), '顶栏必须有全屏展开入口')
  assert.ok(topbar.includes('aria-label') || topbar.includes('title='), '展开按钮必须可读')
})

test('DEV 外观快切守在 import.meta.env.DEV 内', () => {
  assert.ok(topbar.includes('import.meta.env.DEV'), '调试快切必须守 DEV')
  const devAt = topbar.indexOf('import.meta.env.DEV')
  const swAt = topbar.indexOf('appearance-debug')
  assert.ok(swAt > devAt, '快切节点必须在 DEV 判断之内')
})

test('顶栏零 dangerouslySetInnerHTML', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(topbar), false, '顶栏不允许注入 HTML')
})
