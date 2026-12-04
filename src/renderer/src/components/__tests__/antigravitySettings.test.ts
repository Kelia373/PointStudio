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
    'antigravity.cancelAuth',
    'antigravity.signOut',
    'antigravity.onEvent'
  ]
  for (const call of required) {
    assert.ok(src.includes(call), `卡片没有接到 ${call}`)
  }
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
