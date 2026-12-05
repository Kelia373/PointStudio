// 硬红线静态断言：只锁安全与结构，不锁排版（避免调样式就误伤）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function source(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8')
}

const COMPONENTS = ['../ChatImages.tsx', '../MessageBubble.tsx', '../Composer.tsx', '../MarkdownBody.tsx']

test('渲染层零 dangerouslySetInnerHTML（模型输出永远走 React 节点）', () => {
  for (const file of COMPONENTS) {
    // 只查真实用法（`={...}` / `:`），注释里提到这个词不算
    assert.equal(
      /dangerouslySetInnerHTML\s*[={:]/.test(source(file)),
      false,
      `${file} 出现了危险注入`
    )
  }
})

test('用户提问分支不渲染头像', () => {
  const bubble = source('../MessageBubble.tsx')
  assert.equal(bubble.includes('msg__user-avatar'), false, '用户气泡不应有专属头像节点')
  const avatarUses = bubble.split('<AgentAvatar').length - 1
  assert.ok(avatarUses <= 1, 'AgentAvatar 只应出现一次（助手身份栏）')
})

test('灯箱必须有 Esc 与左右方向键，且点击遮罩可关闭', () => {
  const lightbox = source('../ChatImages.tsx')
  assert.ok(lightbox.includes("'Escape'"), '缺少 Escape 关闭')
  assert.ok(lightbox.includes("'ArrowLeft'"), '缺少左方向键')
  assert.ok(lightbox.includes("'ArrowRight'"), '缺少右方向键')
  assert.ok(lightbox.includes('lightbox__mask'), '缺少遮罩点击关闭')
})

test('三线序列化不得把无图消息改成数组（wireMessages 保形）', () => {
  const wire = source('../../../../main/ai/providers/wireMessages.ts')
  assert.ok(wire.includes('if (!hasImages(message))'), '必须有「无图原样返回」分支')
  assert.ok(wire.includes('role: message.role, content: message.content'), '无图分支要保形')
})

test('粘贴只吃纯文本：先 preventDefault、走净化函数，绝不用 insertHTML', () => {
  const composer = source('../Composer.tsx')
  assert.equal(composer.includes('insertHTML'), false, '不允许把外部 HTML 插进编辑区')
  assert.ok(composer.includes('sanitizePastedText'), '粘贴必须经过净化函数')
  assert.ok(composer.includes('getData(\'text/plain\')'), '只读 text/plain')
  const pasteAt = composer.indexOf('function handlePaste')
  const pasteBody = composer.slice(pasteAt, pasteAt + 900)
  assert.ok(pasteBody.includes('preventDefault'), '粘贴必须拦掉浏览器默认行为')
})

test('中文输入法合成期间不重建 DOM、不删胶囊', () => {
  const composer = source('../Composer.tsx')
  assert.ok(
    composer.includes('event.nativeEvent.isComposing || isComposingRef.current'),
    'keydown 必须先挡合成期'
  )
  assert.ok(
    composer.includes('if (el === null || isComposingRef.current)'),
    '投影同步必须在合成期直接返回'
  )
  assert.ok(composer.includes('replace(/\\u00a0/g'), '入库前必须归一不换行空格')
  assert.ok(composer.includes('caretAfterRenumber'), '删图后必须按文字锚重定位光标')
})

test('输入框不再出现 emoji 占位与独立胶囊行（行内胶囊用矢量图标）', () => {
  const composer = source('../Composer.tsx')
  assert.equal(composer.includes('\u{1F5BC}'), false, '不再用 emoji 当图片占位')
  assert.equal(composer.includes('composer__chips'), false, '中间那行独立胶囊应删除')
  assert.ok(composer.includes('composer__inline-chip'), '行内胶囊必须在')
  assert.ok(composer.includes('contentEditable'), '编辑区是 contentEditable')
  assert.ok(composer.includes('isComposingRef'), '必须保护中文输入法合成期')

  const imageIcon = readFileSync(
    new URL('../../assets/icons/image.svg', import.meta.url),
    'utf8'
  )
  assert.ok(imageIcon.includes('<rect'), 'image.svg 必须是相框矢量图标')
})

test('Phase 1.5 侧栏结构性红线（这几条都曾被走查打回过）', () => {
  const sidebar = source('../Sidebar.tsx')
  // P0：专题不能因为 groupId 非空而消失。
  // 扁平化后「专题」不再是行下方的折叠层（那正是本次要删的三层结构），
  // 因此断言从「按 topics 渲染列表」改为「不再用 groupId 卡住、且仍能进到专题」：
  // 专题会话通过行右键菜单 / Agent 首页进入，Sidebar 仍要从 buckets 取它们。
  assert.equal(
    /groupI?d\s*===\s*null\s*&&\s*topics\.length/.test(sidebar),
    false,
    '不能再用 groupId === null 卡住组内 Agent 的专题列表'
  )
  assert.ok(
    sidebar.includes('agentTopicsById'),
    '专题会话仍要从 buckets.agentTopicsById 取（不是被删掉）'
  )
  // P1：Project 区块必须在 Agent Bench 之后
  const benchAt = sidebar.indexOf('side__head-title">Agent Bench<')
  const projectAt = sidebar.indexOf('side__head-title">Project<')
  assert.ok(benchAt > 0 && projectAt > benchAt, 'Project 区块必须在 Agent Bench 下方')
  // P1：平铺模式不再重复「全部智能体」二级标题（筛选菜单里的「平铺全部智能体」不算）
  assert.equal(sidebar.includes('roster-head">\n                  <span>全部智能体'), false)
  // P1：新建会话默认 Agent 跟随当前会话
  assert.ok(sidebar.includes('const defaultAgentId'), '必须有 defaultAgentId')
  // 契约已变为「内置助手不存在」：默认值只能是当前会话的 Agent，缺失就留空由选框要求必选，
  // 不允许再回退到 DEFAULT_ASSISTANT_ID（那会把会话挂到一个不存在的 Agent 上）。
  assert.equal(
    /defaultAgentId[\s\S]{0,160}DEFAULT_ASSISTANT_ID/.test(sidebar),
    false,
    'defaultAgentId 不得回退到内置助手 id'
  )
})

test('缺工作区续跑必须显式传 workspaceId（防闭包陈旧死循环）', () => {
  const chat = source('../ChatPanel.tsx')
  assert.ok(chat.includes('workspaceIdOverride'), 'runPlan 必须支持 override')
  assert.ok(chat.includes('resolveRunWorkspaceId'), '解析规则必须走纯函数')
  const resumeAt = chat.indexOf('async function resumeWithWorkspace')
  assert.ok(resumeAt > 0)
  const resumeBody = chat.slice(resumeAt, resumeAt + 1400)
  assert.ok(
    /runPlan\(goal, \[\], workspaceId\)/.test(resumeBody),
    '续跑必须把刚绑定的 workspaceId 显式传进去'
  )
})

test('Phase 2.5：渲染层不再合成内置助手（空态引导由界面负责）', () => {
  const chat = source('../ChatPanel.tsx')
  assert.equal(chat.includes('withBuiltinAssistant'), false, '不再在渲染层合成通用助手')
  assert.equal(
    /conversations\.create\(\{\s*assistantId: DEFAULT_ASSISTANT_ID,\s*isHome: true/.test(chat),
    false,
    '冷启动不再自动创建内置助手主聊天'
  )

  // 扁平化后不再有「全部 | Agent | 小组」三段快筛，也不再有展平/分组两种渲染分支：
  // 所有 Agent 与小组都在同一个单层列表里（由 lib/benchRows 装配）。
  const sidebar = source('../Sidebar.tsx')
  assert.equal(sidebar.includes('side__seg'), false, '三段快筛胶囊已删除')
  assert.equal(sidebar.includes('benchFilter'), false, '筛选状态已删除')
  assert.ok(sidebar.includes('benchRows.map'), 'Agent Bench 必须渲染单层扁平行')
  assert.ok(sidebar.includes('buildBenchRows'), '扁平行由纯函数装配')
  assert.ok(sidebar.includes('role="separator"'), 'Agent Bench 与 Project 之间必须有分隔条')
  assert.ok(sidebar.includes('clampSidebarRatio'), '分隔条高度必须夹在安全区间')
  assert.ok(sidebar.includes('onDoubleClick'), '分隔条必须支持双击复位')
})

test('Phase 2.5：三枚标准 Lucide 图标已注册', () => {
  const icon = source('../Icon.tsx')
  for (const name of ['panel-left', 'chevron-down', 'chart-no-axes-gantt']) {
    assert.ok(icon.includes(name), `Icon 必须注册 ${name}`)
  }
})

test('P0 红线：删 Agent 路径不得再收编到内置助手；孤儿分区必须有渲染点', () => {
  // 1. 删除路径不得把会话 adopt 到已不再创建的内置 id（本轮 P0 的原样回归）。
  const ipc = source('../../../../main/ipc/assistant.ts')
  assert.equal(ipc.includes('adoptTo'), false, '删 Agent 不得再传 adoptTo')
  assert.equal(
    ipc.includes('DEFAULT_ASSISTANT_ID'),
    false,
    '删 Agent 路径不应再引用内置助手 id'
  )

  // 2. 孤儿会话必须真的被渲染，否则等于静默丢弃。
  const sidebar = source('../Sidebar.tsx')
  assert.ok(
    /buckets\.orphanConversations\.length > 0/.test(sidebar),
    '侧栏必须以「orphanConversations 非空」为渲染条件（不是被写死的 false）'
  )
  assert.ok(
    sidebar.includes('orphanConversations.map'),
    '未归属会话必须逐条渲染（SessionItem）'
  )
  assert.ok(
    sidebar.includes('未归属会话'),
    '未归属会话分区必须有标题，用户才知道这些会话为什么在这里'
  )
})
