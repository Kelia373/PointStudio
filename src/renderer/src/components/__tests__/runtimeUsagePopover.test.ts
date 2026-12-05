// 底栏与用量浮层的**接线**守卫（源码级，不跑 DOM）。
//
// 这一单最容易出的错不是「样式不好看」，而是「东西在，但没接上」：
// 1. GlobalStatusBar 写好了，主壳却没挂 —— 窗口里根本没有底栏；
// 2. 浮层写好了，SettingsPage 却没接 initialSection —— 点「使用详情与历史」
//    落地在模型服务页，用户得自己找；
// 3. 界面上写着「3/4 已连」，代码里却是字面量 —— 这就是假数据；
// 4. 样式里出现裸 #hex / rgba / 裸毫秒 —— 光效四档与换肤会当场失效。
//
// 所以本文件按「真实调用点 + 零假数据 + 零魔法值」三条线断言。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')
const statusbar = readFileSync(new URL('../GlobalStatusBar.tsx', import.meta.url), 'utf8')
const popover = readFileSync(new URL('../RuntimeUsagePopover.tsx', import.meta.url), 'utf8')
const settings = readFileSync(new URL('../SettingsPage.tsx', import.meta.url), 'utf8')
const sidebar = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8')
const appCss = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')
const tokensCss = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')
const lightCss = readFileSync(new URL('../../styles/light.css', import.meta.url), 'utf8')

/** 剥掉注释：注释里出现 rgba(/#hex 是在解释「为什么不用裸色值」，不该算违规。 */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 取某条选择器的声明块（本仓库 CSS 是平的）。 */
function block(source: string, selector: string): string {
  const clean = withoutComments(source)
  const start = clean.indexOf(`${selector} {`)
  assert.notEqual(start, -1, `找不到选择器 ${selector}`)
  const open = clean.indexOf('{', start)
  const close = clean.indexOf('}', open)
  return clean.slice(open + 1, close)
}

/** 底栏 + 用量浮层这一段（从 .statusbar 到 .main）的规则块，供样式红线断言。 */
function statusBarSection(): string {
  const clean = withoutComments(appCss)
  const start = clean.indexOf('.statusbar {')
  assert.notEqual(start, -1, 'app.css 必须有 .statusbar 规则')
  // 用下一段的第一个选择器收尾：注释已经被剥掉，不能拿注释当边界。
  const end = clean.indexOf('.main {', start)
  assert.notEqual(end, -1, 'app.css 里 .statusbar 之后必须有 .main')
  return clean.slice(start, end)
}

// ---------------------------------------------------------------- 挂载点

test('GlobalStatusBar 真实挂载在 ChatPanel 的 .app 里，且位于三栏之后', () => {
  assert.match(chat, /import GlobalStatusBar from '\.\/GlobalStatusBar'/, '主壳必须引入底栏')
  assert.match(chat, /<GlobalStatusBar\b/, '主壳必须真实渲染 <GlobalStatusBar />')

  // 必须在 .workbench-body 闭合之后：挂进三栏里就会跟着左栏折叠一起消失
  const bodyClose = chat.lastIndexOf('{/* ---- 三栏结束')
  const statusbarAt = chat.indexOf('<GlobalStatusBar')
  assert.ok(bodyClose !== -1 && statusbarAt > bodyClose, '底栏必须在三栏主体闭合之后渲染')
  // 也必须早于设置页覆盖层：覆盖层是全屏的，渲染顺序影响不到它，但要能读得懂
  assert.ok(statusbarAt < chat.indexOf('<SettingsPage'), '底栏必须早于设置页覆盖层')
})

test('底栏把真实会话数与版本传下去，不写死', () => {
  assert.match(statusbar, /sessionCount=\{conversations\.length\}|sessionCount,\s*\n?\s*appVersion/, '底栏必须接收真实会话数')
  assert.match(chat, /sessionCount=\{conversations\.length\}/, '主壳必须传真实会话数')
  assert.match(chat, /appVersion=\{`Electron \$\{window\.pointstudio\.electronVersion\}`\}/, '版本必须取真实 electronVersion')
})

test('SettingsPage 接收 initialSection，并把它投影成 sectionId', () => {
  assert.match(settings, /initialSection\?:\s*SettingsSectionId/, 'SettingsPage 必须有 initialSection prop')
  assert.match(settings, /findSettingsSection\(initialSection\)/, 'initialSection 必须过 findSettingsSection 校验')
  // 传进来的值真的能改到当前页，而不是只在 useState 初始值里用一次
  assert.match(
    settings,
    /setSectionId\(findSettingsSection\(initialSection\)\.id\)/,
    'initialSection 变化时必须同步 sectionId（设置页不重新挂载时也要能换页）'
  )
  assert.match(chat, /initialSection=\{settingsSection\}/, '主壳必须把目标二级页传给设置页')
})

test('主壳用 settingsSection 而不是布尔，两个入口各带明确目标', () => {
  assert.equal(/settingsOpen/.test(chat), false, 'settingsOpen 布尔已升级成 SectionId | null，不该残留')
  assert.match(chat, /const \[settingsSection, setSettingsSection\] = useState<SettingsSectionId \| null>/, '主壳必须存目标二级页')
})

test('左栏底部已整体迁出：.side__foot 与死 props 全清', () => {
  assert.equal(/side__foot/.test(sidebar), false, '左栏不该再有 .side__foot')
  assert.equal(/cliRuntimeLabel/.test(sidebar), false, 'cliRuntimeLabel 是死 prop，必须删干净')
  assert.equal(/cliRuntimeOnline/.test(sidebar), false, 'cliRuntimeOnline 是死 prop，必须删干净')
  assert.equal(/onOpenSettings/.test(sidebar), false, 'onOpenSettings 已迁到顶栏，左栏不该再收')
  // 只查规则（剥注释）：注释里解释「这里原来是 .side__foot」不算残留
  assert.equal(
    /side__foot|side__runtime/.test(withoutComments(appCss)),
    false,
    'app.css 里的废弃样式必须删掉'
  )
  // 插槽必须保留：插件仍要能往左栏底部塞东西
  assert.match(sidebar, /<Slot name="sidebar\.bottom" props=\{\{\}\} \/>/, 'sidebar.bottom 插槽不能跟着一起删')
})

// ---------------------------------------------------------------- 真实 IPC

test('底栏真实调用三路轻量状态，并订阅两条事件流', () => {
  for (const call of [
    'window.pointstudio.antigravity.status()',
    'window.pointstudio.providers.listAccounts()',
    'window.pointstudio.cli.status()'
  ]) {
    assert.ok(statusbar.includes(call), `底栏必须真实调用 ${call}`)
  }
  assert.match(statusbar, /window\.pointstudio\.antigravity\.onEvent\(/, '必须订阅 antigravity.onEvent')
  assert.match(statusbar, /window\.pointstudio\.cli\.onEvent\(/, '必须订阅 cli.onEvent')
  // 订阅必须返回清理函数并在卸载时调用，否则热更新会叠加监听器
  assert.match(statusbar, /return \(\) => \{\s*offAntigravity\(\)\s*offCli\(\)\s*\}/, '卸载必须注销两个事件订阅')
})

test('浮层打开时才拉官方用量与账本，且单路失败不拖垮其它路', () => {
  assert.match(statusbar, /providers\.fetchUsage\(account\.providerId\)/, '必须对每个已配置账号真实拉取用量')
  assert.match(statusbar, /Promise\.allSettled/, '多路拉取必须用 allSettled：一家挂了别家还要出数据')
  assert.match(statusbar, /providers\.readLedger\('today'\)/, '必须读今日账本')
  assert.match(statusbar, /providers\.readLedger\('7d'\)/, '必须读 7 日账本')
  // 只对 hasKey 的账号发请求：没配 Key 的请求上游只会 401
  assert.match(statusbar, /filter\(\(account\) => account\.hasKey\)/, '只对已配置 Key 的账号拉取用量')
})

test('P1-2 刷新是完整链路：先重拉快照，再按新账户列表拉用量', () => {
  // 只刷用量的话，用户在设置页新增 / 删除 Key 后点刷新不会有任何变化。
  assert.match(
    statusbar,
    /const refreshAll = useCallback\(async \(\): Promise<void> => \{[\s\S]*?await loadSnapshot\(\)/,
    'refreshAll 必须先在锁内重拉三路快照'
  )

  const body = /const refreshAll = useCallback\(\s*async \(\): Promise<void> => \{([\s\S]*?)\n  \}, \[loadSnapshot\]\)/.exec(
    statusbar
  )?.[1]
  assert.ok(body !== undefined, '必须能定位 refreshAll 的实现')

  // 顺序：快照 → 用量 → 账本。反了就是拿旧列表去拉新数据。
  const snapshotAt = body.indexOf('await loadSnapshot()')
  const usageAt = body.indexOf('providers.fetchUsage(')
  const ledgerAt = body.indexOf("readLedger('today')")
  assert.ok(snapshotAt !== -1 && usageAt !== -1 && ledgerAt !== -1, '三路都必须出现在 refreshAll 内')
  assert.ok(snapshotAt < usageAt, '快照必须在拉用量之前')
  assert.ok(usageAt < ledgerAt, '用量在账本之前（保持既有顺序，便于阅读日志）')

  // 拉用量必须用快照返回值，而不是闭包里的旧 accounts
  assert.match(body, /const list = await loadSnapshot\(\)/, '必须接住快照返回的账户列表')
  assert.match(body, /list\.filter\(\(account\) => account\.hasKey\)/, '必须按快照返回的新列表筛 Key')

  // 两个入口共用同一条链路：打开浮层与点刷新
  assert.match(statusbar, /onRefresh=\{\(\) => void refreshAll\(\)\}/, '刷新按钮必须走 refreshAll')
  assert.match(statusbar, /await refreshAll\(\)/, '打开浮层也必须走同一条 refreshAll')
  // 半程入口不许再暴露出去
  assert.equal(
    /refreshUsage/.test(statusbar),
    false,
    '不该再有只拉用量的半程入口：它正是这个缺陷的来源'
  )
})

test('多账号切换真实调用 antigravity.switchProfile，并带防连点态', () => {
  assert.match(
    popover,
    /window\.pointstudio\.antigravity\.switchProfile\(profileId\)/,
    '必须真实调用 switchProfile'
  )
  assert.match(popover, /switchingId/, '必须有切换中的状态，防止连点')
  assert.match(popover, /disabled=\{!account\.canSwitch \|\| switchingId !== null\}/, '切换中或不可切换的账号必须禁用')
  // 失败要能把原因说出来，不能静默
  assert.match(popover, /setSwitchError\(describeError\(result\.code\)\)/, '切换失败必须展示真实错误码文案')
  // 切换只认 profile id，不许拿展示名拼请求
  assert.match(popover, /void switchAntigravityProfile\(account\.id\)/, '点击备选账号必须传 profile id')
})

test('详情浮层的关闭是 220ms 延迟，移入副浮层立刻取消', () => {
  assert.match(popover, /const FLYOUT_CLOSE_DELAY = 220/, '延迟关闭必须是 220ms')
  assert.match(popover, /onMouseLeave=\{scheduleFlyoutClose\}/, '移出卡片必须走延迟关闭')
  assert.match(popover, /onMouseEnter=\{clearCloseTimer\}/, '移入副浮层必须立刻取消关闭')
  // 定时器要在卸载时清掉：否则组件走了还会 setState
  assert.match(popover, /useEffect\(\(\) => clearCloseTimer, \[clearCloseTimer\]\)/, '卸载必须清理关闭定时器')
})

test('P1-1 跨卡片悬停不会让副浮层凭空消失：measureFlyout 必须先取消待关闭定时器', () => {
  // 卡片 A 的 onMouseLeave 排了 220ms 关闭任务；鼠标移到卡片 B 时
  // B 的 onMouseEnter 会调 measureFlyout。这里漏清定时器，
  // 220ms 后 A 留下的任务就会把正在悬停的副浮层关掉。
  const body = /const measureFlyout = useCallback\(\s*\([\s\S]*?\n  \)/.exec(popover)?.[0] ?? ''
  assert.notEqual(body, '', '必须能定位 measureFlyout 的实现')
  assert.match(body, /clearCloseTimer\(\)/, 'measureFlyout 必须先调用 clearCloseTimer()')
  // 清定时器要在设置新卡片之前：顺序反了就白清
  assert.ok(
    body.indexOf('clearCloseTimer()') < body.indexOf('setOpenCardId('),
    'clearCloseTimer() 必须排在 setOpenCardId 之前'
  )
  // useCallback 的依赖表里必须有 clearCloseTimer，否则闭包会拿到旧引用。
  // 注意：measureFlyout 体内有注释含 `}`，所以不能靠截取函数体来判断依赖行，
  // 直接对整份源码断言这条依赖声明。
  assert.match(
    popover,
    /\n    \[clearCloseTimer\]\n  \)/,
    'measureFlyout 的依赖必须包含 clearCloseTimer'
  )
})

test('副浮层 left 做视口夹取，窄屏不会跑到屏幕外', () => {
  assert.match(popover, /window\.innerWidth - FLYOUT_W/, '副浮层必须按视口宽度夹取 left')
  assert.match(popover, /Math\.min\(wanted, maxLeft\)/, '必须夹到视口内而不是直接加 8px')
  assert.match(popover, /window\.innerWidth - POPOVER_W/, '主浮层同样要按视口夹取')
})

test('点击外部与 Escape 同时关闭浮层，且监听器会被注销', () => {
  assert.match(statusbar, /window\.addEventListener\('mousedown', onPointerDown\)/, '必须监听外部点击')
  assert.match(statusbar, /event\.key === 'Escape'/, '必须支持 Escape 关闭')
  assert.match(statusbar, /window\.removeEventListener\('mousedown', onPointerDown\)/, '必须注销外部点击监听')
  assert.match(statusbar, /window\.removeEventListener\('keydown', onKeyDown\)/, '必须注销 keydown 监听')
})

test('两个底部入口分别跳 usage 与 provider-accounts', () => {
  assert.match(popover, /onOpenSettings\('usage'\)/, '「使用详情与历史」必须跳到 usage')
  assert.match(
    popover,
    /onOpenSettings\('provider-accounts'\)/,
    '「管理账户与 API Key...」必须跳到 provider-accounts'
  )
  // 设置按钮同样有明确目标，不是无参调用
  assert.match(
    statusbar,
    /onOpenSettings\('provider-accounts'\)/,
    '底栏「设置」必须落到 AI 提供商账户页'
  )
})

// ---------------------------------------------------------------- 零假数据

test('渲染层零原型 mock 文本：不写死邮箱 / 金额 / 百分比', () => {
  const renderSources = withoutComments(
    [statusbar, popover].join('\n')
  )
  for (const fake of [
    'alex@studio.dev',
    '78%',
    '84%',
    '$2.84',
    '$18.40',
    '412.6k tokens',
    'sk-ant-api03',
    '3/4 已连'
  ]) {
    assert.equal(
      renderSources.includes(fake),
      false,
      `渲染层出现了原型假数据「${fake}」——底栏必须只显示真实 IPC 数据`
    )
  }
})

test('底栏的「N/M 已连」来自视图模型计数，不是字面量', () => {
  assert.match(popover, /\{summary\.connectedCount\}\/\{summary\.totalCount\} 已连/, '已连数必须来自 summary')
  assert.match(popover, /\{summary\.todayTokensText\}/, '今日 token 必须来自 summary')
  assert.match(popover, /\{summary\.todayCallsText\}/, '今日调用数必须来自 summary')
  assert.match(popover, /\{summary\.sevenDayHint\}/, '7 日提示必须来自 summary')
  assert.match(statusbar, /\{summary\.triggerLabel\}/, '触发按钮文案必须来自 summary')
})

test('没有真实配额时渲染说明文字而不是进度条', () => {
  // barPercent === null 的分支必须是 rt-honest，不能是 0% 宽的条
  assert.match(popover, /card\.barPercent === null \? \(/, '必须对 barPercent 为 null 单独分支')
  assert.match(popover, /className="rt-honest"/, '空配额分支必须渲染说明文字')
  assert.match(popover, /绝不画进度条|只给一行说明|没有真实配额/, '源码里必须写清这条纪律（防止后来者顺手补一条）')
})

test('P1-3 无配额但有子指标时，主浮层仍要渲染 subChips（不能只留一句脚注）', () => {
  const body = /<div className="rt-detail-body">([\s\S]*?)\n              <\/div>/.exec(popover)?.[1]
  assert.ok(body !== undefined, '必须能定位 rt-detail-body')

  // 「有条」和「没条」两条分支都要有 subChips：余额型正是没条但子指标最多的那种
  const chipBlocks = body.match(/className="rt-sub-chips"/g) ?? []
  assert.ok(
    chipBlocks.length >= 2,
    `没有配额条时也要渲染子指标胶囊（当前只有 ${chipBlocks.length} 处 rt-sub-chips）`
  )
  // 条件是「subChips 非空」，而不是无脑渲染空容器
  assert.match(body, /card\.subChips\.length > 0 \? \(/, '无条分支必须先判 subChips 是否为空')
  assert.match(body, /card\.subChips\.length > 0 \? \([\s\S]*?rt-detail-foot/, '有子指标时渲染 rt-detail-foot')
  // 兜底仍然是那一行说明，不能两条都没有
  assert.match(body, /: \(\s*<div className="rt-honest">/, '无子指标时才退回 rt-honest 说明')
})

test('P1-3 副浮层的活跃账号卡不能是空壳：无配额条时渲染余额摘要', () => {
  const card = /<div className="rf-active-card elevated-card">([\s\S]*?)\n              <\/div>/.exec(
    popover
  )?.[1]
  assert.ok(card !== undefined, '必须能定位 rf-active-card')

  // 余额型通道 quotas 为空、honestNotice 也是 null，
  // 若只渲染账号标识，这张卡就是空壳：余额主值 / 脚注 / 赠金充值全丢。
  assert.match(card, /className="rf-summary"/, '无配额条时必须渲染 rf-summary 摘要块')
  assert.match(card, /\{card\.heroText\}/, '摘要块必须展示真实主值（余额总额）')
  assert.match(card, /\{card\.footLeft\}/, '摘要块必须展示脚注（今日消耗等）')
  assert.match(card, /rf-summary-chips[\s\S]*?rt-sub-chip/, '摘要块必须渲染 subChips 明细')
  // 摘要块与进度条是互斥的：有条时不该再叠一层摘要
  assert.match(card, /card\.quotas\.length > 0 \? \(/, '必须先判 quotas 是否为空')
})

test('rf-summary 样式存在且零裸色值（主浮层与副浮层共用语义 token）', () => {
  for (const selector of ['.rf-summary', '.rf-summary-head', '.rf-summary-value', '.rf-summary-chips']) {
    const decl = block(appCss, selector)
    assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/.test(decl), false, `${selector} 出现了裸色值`)
    assert.equal(/\b\d+ms\b/.test(decl), false, `${selector} 出现了裸毫秒`)
  }
})

test('浮层组件不 import 任何 Orca 路径', () => {
  for (const source of [statusbar, popover]) {
    assert.equal(/orca/i.test(withoutComments(source)), false, '零 Orca 依赖：不许出现 orca 路径或进程名')
  }
})

// ---------------------------------------------------------------- 样式红线

test('新增底栏 / 浮层样式零裸色值（无 #hex、无 rgb/rgba）', () => {
  const section = statusBarSection()
  assert.ok(section.length > 1000, '底栏与浮层样式段应包含完整规则')
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false, '底栏/浮层样式里出现了裸 hex 色值')
  assert.equal(/\brgba?\(/.test(section), false, '底栏/浮层样式里出现了裸 rgb()/rgba()')
})

test('新增样式零裸毫秒：动画与过渡全走 --dur-*', () => {
  const clean = withoutComments(appCss)
  assert.equal(/\b\d+ms\b/.test(clean), false, 'app.css 里出现了裸毫秒（必须走 --dur-* token）')
  // 刷新图标转一圈必须用 --dur-spin
  assert.match(block(appCss, '.rt-refresh-btn.spinning svg'), /animation:\s*rt-spin var\(--dur-spin\)/)
})

test('tokens.css 补齐布局 / 圆角 / 动效与语义柔底 token', () => {
  for (const name of [
    '--statusbar-h',
    '--rad-float',
    '--dur-spin',
    '--green-soft',
    '--green-border',
    '--amber-soft',
    '--amber-border',
    '--red-soft',
    '--red-border',
    '--accent-soft-2',
    '--accent-border'
  ]) {
    assert.ok(tokensCss.includes(`${name}:`), `tokens.css 缺 ${name}`)
  }
  assert.match(tokensCss, /--statusbar-h:\s*32px/, '底栏高度必须是 32px')
  assert.match(tokensCss, /--rad-float:\s*14px/, '浮层圆角必须是 14px')
  // 语义柔底必须由语义色混出来，不许另抄一份色值（单一真相源）
  assert.match(tokensCss, /--green-soft:\s*color-mix\(in srgb, var\(--green\)/, 'green-soft 必须由 --green 混出来')
  assert.match(tokensCss, /--accent-border:\s*var\(--accent-line\)/, 'accent-border 必须映射到 --accent-line')
  // 减少动效时 --dur-spin 必须归零
  const reduced = tokensCss.slice(tokensCss.indexOf('prefers-reduced-motion'))
  assert.match(reduced, /--dur-spin:\s*0ms/, 'prefers-reduced-motion 下 --dur-spin 必须归零')
})

test('light.css：浮层用 elevated 类，四档光效与 off 档归零都成立', () => {
  assert.match(lightCss, /\.elevated-float\s*\{\s*box-shadow:\s*var\(--shadow-pop\)/, '.elevated-float 必须走 --shadow-pop')
  assert.match(lightCss, /\.elevated-card\s*\{\s*box-shadow:\s*var\(--shadow-card\)/, '.elevated-card 必须走 --shadow-card')

  // 状态点颜色来自语义通道
  assert.match(lightCss, /\.status-dot\.green\s*\{\s*color:\s*var\(--green\)/, 'status-dot.green 必须取 --green')
  assert.match(lightCss, /\.status-dot\.amber\s*\{\s*color:\s*var\(--amber\)/, 'status-dot.amber 必须取 --amber')
  assert.match(lightCss, /\.status-dot\.accent\s*\{\s*color:\s*var\(--accent\)/, 'status-dot.accent 必须取 --accent')
  // soft 档起呼吸点带微光
  assert.match(lightCss, /\.status-dot\.green\.pulse,\s*\n?\.status-dot\.amber\.pulse\s*\{\s*box-shadow:\s*var\(--lux-dot-glow\)/)

  // off 档：零动画零阴影零位移
  const off = withoutComments(lightCss)
  assert.match(
    off,
    /html\[data-light='off'\] \.status-dot\.pulse\s*\{[^}]*animation:\s*none[^}]*box-shadow:\s*none/,
    'off 档必须关掉状态点动画与阴影'
  )
  assert.match(
    off,
    /html\[data-light='off'\] \.runtime-popover,\s*\n?html\[data-light='off'\] \.runtime-flyout\s*\{\s*transform:\s*none/,
    'off 档必须把浮层位移清零'
  )

  // 浮层组件必须真的挂上 elevated 类，否则上面的规则是死代码
  assert.match(popover, /className="runtime-popover elevated-float open"/, '主浮层必须挂 elevated-float')
  assert.match(popover, /className="runtime-flyout elevated-float open"/, '副浮层必须挂 elevated-float')
  assert.match(popover, /className="rf-active-card elevated-card"/, '活跃账号卡必须挂 elevated-card')
})

test('四档光效与三色盘不靠组件判断：底栏样式里没有 data-theme / data-palette 分支', () => {
  const section = statusBarSection()
  assert.equal(
    /data-theme|data-palette|data-light/.test(section),
    false,
    '底栏样式必须只看 token，不自己判档位（否则四档 × 三色盘要写 12 套）'
  )
})

test('底栏高度只取 token，且与顶栏一起把 .app 撑满', () => {
  assert.match(block(appCss, '.statusbar'), /height:\s*var\(--statusbar-h\)/, '.statusbar 高度必须取 token')
  assert.match(block(appCss, '.statusbar'), /flex:\s*none/, '底栏不许参与纵向分配（否则会被三栏挤扁）')
  const app = block(appCss, '.app')
  assert.match(app, /flex-direction:\s*column/, '.app 必须是纵向：顶栏 + 三栏 + 底栏')
  assert.match(app, /overflow:\s*hidden/, '.app 必须裁掉溢出，避免出现第二条滚动条')
})
