// 契约测试：设置页的反重力账号与登录段（结构守卫）。
//
// 这里不渲染组件（没有 DOM 环境），只锁住三类会直接让界面「假绿」的形状：
// 1. **零死按钮**：每个可见操作都必须真的接到 `window.pointstudio.antigravity.*`；
// 2. **状态不自己编**：7 态文案与徽章来自 DTO，不在前端拼一套；
// 3. **挂载点存在**：设置页真的渲染了这段，且「代理」页有跳过来的入口。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const section = readFileSync(new URL('../AntigravityAccountsSection.tsx', import.meta.url), 'utf8')
const hook = readFileSync(new URL('../../lib/useAntigravity.ts', import.meta.url), 'utf8')
const view = readFileSync(new URL('../../lib/antigravityView.ts', import.meta.url), 'utf8')
const agents = readFileSync(new URL('../AgentsSettings.tsx', import.meta.url), 'utf8')
const accounts = readFileSync(new URL('../ProviderAccountsSettings.tsx', import.meta.url), 'utf8')
const settingsPage = readFileSync(new URL('../SettingsPage.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')

test('零死按钮：每个操作都真的调用了对应桥方法', () => {
  // 动作集中在 useAntigravity，账号段只消费它们——所以两边一起查。
  const required = [
    'antigravity.status',
    'antigravity.installRuntime',
    'antigravity.setCustomRuntimePath',
    'antigravity.createProfile',
    'antigravity.switchProfile',
    'antigravity.removeProfile',
    'antigravity.saveAuthConfig',
    'antigravity.startAuth',
    'antigravity.submitCallbackUrl',
    'antigravity.reopenAuthUrl',
    'antigravity.cancelAuth',
    'antigravity.signOut',
    'antigravity.onEvent'
  ]
  for (const call of required) {
    assert.ok(hook.includes(call), `useAntigravity 没有接到 ${call}`)
  }
  // 账号段必须真的用这些动作，而不是自己再写一套状态。
  for (const use of [
    'switchProfile',
    'removeProfile',
    'signOut',
    'createProfile',
    'saveAuthConfig',
    'startAuth',
    'cancelAuth',
    'submitCallbackUrl',
    'reopenAuthUrl',
    'copyAuthUrl'
  ]) {
    assert.ok(section.includes(`antigravity.${use}`), `账号段没有用 ${use}`)
  }
})

test('「重新打开浏览器」必须真调主进程，不是只写剪贴板', () => {
  const at = hook.indexOf('const reopenAuthUrl = useCallback(')
  assert.ok(at > 0, '缺少 reopenAuthUrl')
  const body = hook.slice(at, hook.indexOf('\n  }, [run])', at))
  assert.match(body, /antigravity\.reopenAuthUrl\(\)/, '必须调用 reopenAuthUrl 通道')
  assert.doesNotMatch(body, /clipboard\.writeText/, '重开浏览器不该只复制剪贴板')
  // 复制是另一条独立动作，走主进程剪贴板通道。
  const copyAt = hook.indexOf('const copyAuthUrl = useCallback(')
  assert.ok(hook.slice(copyAt, copyAt + 600).includes('clipboard.writeText'))
})

test('留空重存不会误删已存 Key：只有非空才带 apiKey（P0）', () => {
  // 判断点从组件搬到了 hook：`apiKey !== ''` 才展开该字段。
  assert.match(
    hook,
    /typeof input\.apiKey === 'string' && input\.apiKey !== ''[\s\S]{0,80}\{ apiKey: input\.apiKey \}/,
    '必须判断草稿非空才传'
  )
  // 组件侧同样只传 trim 后的草稿；空草稿不该变成 apiKey: ''。
  const at = section.indexOf('function saveConfig(')
  assert.ok(at > 0)
  const body = section.slice(at, section.indexOf('\n  }', at))
  assert.match(body, /apiKey: apiKeyDraft\.trim\(\)/)
})

test('「清除」按钮显式传空串（唯一清空入口）', () => {
  const at = hook.indexOf('const clearApiKey = useCallback(')
  assert.ok(at > 0)
  const body = hook.slice(at, hook.indexOf('\n    [refresh, run]', at))
  assert.match(body, /apiKey: ''/, '清除必须显式传空串')
})

test('订阅必须可解绑（否则每次重渲多挂一个监听）', () => {
  const at = hook.indexOf('return window.pointstudio.antigravity.onEvent(')
  assert.ok(at > 0, 'effect 必须直接 return 解绑函数')
})

test('7 态都有文案，且不合并成布尔', () => {
  for (const phase of [
    'idle',
    'starting',
    'waiting',
    'verifying',
    'signedIn',
    'failed',
    'cancelled',
    'expired'
  ]) {
    assert.ok(section.includes(`${phase}:`), `缺少状态文案 ${phase}`)
  }
  // 三个「需要用户动手」的态必须各有分支。
  for (const phase of ['starting', 'waiting', 'verifying', 'expired']) {
    assert.ok(section.includes(`phase === '${phase}'`), `缺少 ${phase} 的渲染分支`)
  }
})

test('waiting 态必须给出三条出路：重开浏览器 / 复制链接 / 手动回调', () => {
  assert.ok(section.includes('重新打开浏览器'))
  assert.ok(section.includes('复制登录链接'))
  assert.ok(section.includes('手动完成验证'))
  // 复制走主进程剪贴板通道（渲染层 navigator.clipboard 在无用户手势时会挂）。
  assert.ok(hook.includes('clipboard.writeText'))
})

test('4 种认证方式都在，企业模式有 GCP 输入，Key 模式是密码框', () => {
  for (const method of ['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform']) {
    assert.ok(section.includes(method), `缺少认证方式 ${method}`)
  }
  assert.ok(section.includes('GCP 项目 ID'))
  assert.ok(section.includes('us-central1'))
  assert.ok(section.includes('type="password"'), 'API Key 必须用密码框，不能明文显示')
  assert.ok(section.includes('清除'), 'Key 模式要能清除已存 Key')
})

test('运行时区在「代理」页：安装按钮 + 进度条 + 折叠自定义路径', () => {
  assert.ok(agents.includes('一键下载安装') || agents.includes('重新下载安装'))
  assert.ok(agents.includes('install-progress') || agents.includes('agents-progress'))
  assert.ok(agents.includes('agents-progress__fill'), '进度条要有实际宽度绑定')
  assert.ok(agents.includes('自定义路径'))
  assert.ok(agents.includes('aria-expanded'))
})

test('「代理」页只列真实接通的代理，且不出现假 CLI / 聊天|CLI 开关', () => {
  // 当前只有反重力接通了主进程运行时，卡片就只该有它。
  assert.ok(agents.includes('Google Antigravity'))
  assert.ok(agents.includes('ACP'), 'ACP 标签要显式标出来')
  for (const fake of ['Claude Code', 'Codex CLI', 'Cursor', 'Paseo', 'launchMode']) {
    assert.equal(agents.includes(fake), false, `不该再出现假 CLI 项：${fake}`)
  }
  for (const dead of ['聊天', "'CLI'", 'expandedCliId']) {
    assert.equal(agents.includes(dead), false, `不该再出现假开关：${dead}`)
  }
})

test('「代理」页的账号入口真的切页并聚焦反重力', () => {
  assert.match(agents, /onManageAccounts/, '必须有一个跳到账号页的回调')
  assert.match(agents, /管理账号/)
  assert.match(settingsPage, /setSectionId\('provider-accounts'\)/, '跳转必须真的切到账户页')
  assert.match(settingsPage, /setFocusAntigravity\(true\)/, '跳转要带焦点，不然用户还得自己找')
})

test('账户页按 OAuth / API Key 两类分组，且不留原生协议的灰按钮', () => {
  assert.ok(accounts.includes('OAuth / 订阅账户'))
  assert.ok(accounts.includes('API Key 与本地模型账户'))
  for (const id of ['deepseek', 'opencode-go', 'ollama']) {
    assert.ok(accounts.includes(id), `缺少真实服务商 ${id}`)
  }
  // Anthropic / Gemini 原生还没接适配器：不该再占坑放灰按钮。
  assert.equal(accounts.includes("'anthropic'"), false, '不该再列 Anthropic 原生')
  assert.equal(accounts.includes("'gemini'"), false, '不该再列 Gemini 原生')
  assert.equal(accounts.includes('原生协议适配器排后续'), false, '不该再解释排期')
})

test('账户页四个真实动作都在（保存 / 拉模型 / 刷用量 / 清除）', () => {
  for (const call of [
    'providers.saveAccount',
    'providers.fetchModels',
    'providers.fetchUsage',
    'providers.clearAccount',
    'providers.listAccounts'
  ]) {
    assert.ok(accounts.includes(call), `账户页没有接到 ${call}`)
  }
})

test('运行时状态映射是纯函数，四态文案各自不同', () => {
  assert.ok(view.includes('export function describeRuntime'))
  assert.ok(view.includes('已就绪'))
  assert.ok(view.includes('未安装'))
  assert.ok(view.includes('异常'))
  assert.ok(view.includes('读取中'))
  // 版本号要拼进「已就绪」，否则用户看不出装的是哪一版。
  assert.match(view, /已就绪 v\$\{runtime\.version\}/)
})

test('SettingsPage 真的挂载了两个新视图，且凭据页有入口', () => {
  assert.ok(settingsPage.includes("import AgentsSettings from './AgentsSettings'"))
  assert.ok(settingsPage.includes("import ProviderAccountsSettings from './ProviderAccountsSettings'"))
  assert.ok(settingsPage.includes('<AgentsSettings'))
  assert.ok(settingsPage.includes('<ProviderAccountsSettings'))
  assert.ok(settingsPage.includes("case 'credentials'"), '凭据管理要有入口')
  // 三个旧页的渲染分支必须彻底消失（不是隐藏）。
  for (const dead of ["case 'default-models'", "case 'model-services'", "case 'local-models'"]) {
    assert.equal(settingsPage.includes(dead), false, `旧页分支还在：${dead}`)
  }
})

test('零安全启动参数：渲染层不传自定义超时 / 不改超时契约', () => {
  // 超时策略在主进程（AUTH_FLOW_TIMEOUT_MS），渲染层不该自己编一个数字。
  assert.doesNotMatch(section, /\btimeoutMs\b/, '渲染层不该传超时参数')
  assert.doesNotMatch(hook, /\btimeoutMs\b/, '渲染层不该传超时参数')
})

test('样式走语义 token：零裸色值、零裸毫秒', () => {
  const start = css.indexOf('.agents-list {')
  assert.ok(start > 0, 'app.css 缺少代理样式块')
  const block = css.slice(start)

  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '出现了裸色值')
  assert.doesNotMatch(block, /\brgba?\(/, '出现了裸 rgba')
  assert.doesNotMatch(block, /:\s*\d+ms\b/, '出现了裸毫秒')
  // 字号也必须是 token（--fs-*），不能写 px。
  assert.doesNotMatch(block, /font-size:\s*\d+px/, '出现了裸 px 字号')
})
