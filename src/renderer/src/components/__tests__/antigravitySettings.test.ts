// 契约测试：设置页的反重力卡片（结构守卫）。
//
// 这里不渲染组件（没有 DOM 环境），只锁住三类会直接让界面「假绿」的形状：
// 1. **零死按钮**：每个可见操作都必须真的接到 `window.pointstudio.antigravity.*`；
// 2. **状态不自己编**：7 态文案与徽章来自 DTO，不在前端拼一套；
// 3. **挂载点存在**：SettingsPage 真的渲染了这张卡，且提供了凭据页入口。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../AntigravitySettingsCard.tsx', import.meta.url), 'utf8')
const settingsPage = readFileSync(new URL('../SettingsPage.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8')

test('零死按钮：每个操作都真的调用了对应桥方法', () => {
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
    assert.ok(src.includes(call), `卡片没有接到 ${call}`)
  }
})

test('「重新打开浏览器」必须真调主进程，不是只写剪贴板（P1-2）', () => {
  const at = src.indexOf('function reopenBrowser(')
  assert.ok(at > 0, '缺少 reopenBrowser')
  const body = src.slice(at, src.indexOf('\n  }', at))
  assert.match(body, /antigravity\.reopenAuthUrl\(\)/, '必须调用 reopenAuthUrl 通道')
  assert.doesNotMatch(body, /clipboard\.writeText/, '重开浏览器不该只复制剪贴板')
})

test('留空重存不会误删已存 Key：只有非空才传 apiKey（P0）', () => {
  const at = src.indexOf('function saveConfig(')
  assert.ok(at > 0)
  const body = src.slice(at, src.indexOf('\n  }', at))
  // 必须按「非空才带 apiKey」的条件展开，而不是无条件传 apiKeyDraft。
  assert.match(body, /keyDraft !== ''/, '必须判断草稿非空才传')
  assert.match(body, /\.\.\.\(authMethod === 'gemini-api-key' && keyDraft !== '' \? \{ apiKey: keyDraft \} : \{\}\)/)
  assert.doesNotMatch(body, /apiKey: authMethod === 'gemini-api-key' \? apiKeyDraft/, '无条件传会把空串当成清除')
})

test('「清除」按钮显式传空串（唯一清空入口）', () => {
  const at = src.indexOf('function clearApiKey(')
  assert.ok(at > 0)
  const body = src.slice(at, src.indexOf('\n  }', at))
  assert.match(body, /apiKey: ''/, '清除必须显式传空串')
})

test('订阅必须可解绑（否则每次重渲多挂一个监听）', () => {
  const at = src.indexOf('return window.pointstudio.antigravity.onEvent(')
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
    assert.ok(src.includes(`${phase}:`), `缺少状态文案 ${phase}`)
  }
  // 三个「需要用户动手」的态必须各有分支。
  for (const phase of ['waiting', 'verifying', 'expired']) {
    assert.ok(src.includes(`phase === '${phase}'`), `缺少 ${phase} 的渲染分支`)
  }
})

test('waiting 态必须给出三条出路：重开浏览器 / 复制链接 / 手动回调', () => {
  assert.ok(src.includes('重新打开浏览器'))
  assert.ok(src.includes('复制登录链接'))
  assert.ok(src.includes('手动完成验证'))
  // 复制必须走主进程剪贴板通道（渲染层 navigator.clipboard 在无用户手势时会挂）。
  assert.ok(src.includes('clipboard.writeText'))
})

test('ipcCoverage：新增通道必须在 main 与 preload 成对出现', () => {
  const shared = readFileSync(new URL('../../../../shared/types/ipc.ts', import.meta.url), 'utf8')
  const preload = readFileSync(new URL('../../../../preload/index.ts', import.meta.url), 'utf8')
  const at = shared.indexOf('export const ANTIGRAVITY_CHANNELS')
  assert.ok(at > 0)
  const block = shared.slice(at, shared.indexOf('} as const', at))
  const keys = [...block.matchAll(/^\s+([a-zA-Z]+):\s*'[^']+'/gm)].map((match) => match[1]!)
  assert.ok(keys.length >= 13, `通道数量不对：${keys.length}`)
  for (const key of keys) {
    assert.ok(
      preload.includes(`ANTIGRAVITY_CHANNELS.${key}`),
      `preload 没暴露 ANTIGRAVITY_CHANNELS.${key}`
    )
  }
  // reopenAuthUrl 必须在这个集合里（P1-2 的修复不能悄悄丢）。
  assert.ok(keys.includes('reopenAuthUrl'), '缺 reopenAuthUrl 通道')
})

test('4 种认证方式都在，企业模式有 GCP 输入，Key 模式是密码框', () => {
  for (const method of ['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform']) {
    assert.ok(src.includes(method), `缺少认证方式 ${method}`)
  }
  assert.ok(src.includes('GCP 项目 ID'))
  assert.ok(src.includes('us-central1'))
  assert.ok(src.includes('type="password"'), 'API Key 必须用密码框，不能明文显示')
  assert.ok(src.includes('清除'), 'Key 模式要能清除已存 Key')
})

test('运行时区：安装按钮 + 进度条 + 折叠自定义路径', () => {
  assert.ok(src.includes('一键下载安装') || src.includes('重新下载安装'))
  assert.ok(src.includes('install-progress'))
  assert.ok(src.includes('agy-progress__fill'), '进度条要有实际宽度绑定')
  assert.ok(src.includes('自定义路径'))
  assert.ok(src.includes('aria-expanded'))
})

test('诚实说明条必须存在（不吹配额）', () => {
  assert.ok(src.includes('独立托管官方 ACP 运行时'))
  assert.ok(src.includes('暂未开放配额查询'))
})

test('状态来自 DTO：空态与失败态都有可读提示，不用 undefined 渲染', () => {
  assert.ok(src.includes('还没有账号'))
  assert.ok(src.includes('运行时还没就绪'))
  assert.ok(src.includes('describeError'), '错误码必须翻成人话')
})

test('SettingsPage 真的挂载了卡片，且凭据页有入口', () => {
  assert.ok(settingsPage.includes("import AntigravitySettingsCard from './AntigravitySettingsCard'"))
  assert.ok(settingsPage.includes('<AntigravitySettingsCard />'))
  assert.ok(settingsPage.includes("case 'credentials'"), '凭据管理要有入口，不能只存在于模型服务页')
})

test('零安全启动参数：卡片不传自定义超时 / 不改超时契约', () => {
  // 超时策略在主进程（AUTH_FLOW_TIMEOUT_MS），渲染层不该自己编一个数字。
  assert.doesNotMatch(src, /\btimeoutMs\b/, '渲染层不该传超时参数')
})

test('样式走语义 token：零裸色值、零裸毫秒', () => {
  const start = css.indexOf('.agy-card {')
  assert.ok(start > 0, 'app.css 缺少反重力样式块')
  const block = css.slice(start)

  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '出现了裸色值')
  assert.doesNotMatch(block, /\brgba?\(/, '出现了裸 rgba')
  assert.doesNotMatch(block, /:\s*\d+ms\b/, '出现了裸毫秒')
  // 字号也必须是 token（--fs-*），不能写 px。
  assert.doesNotMatch(block, /font-size:\s*\d+px/, '出现了裸 px 字号')
})

