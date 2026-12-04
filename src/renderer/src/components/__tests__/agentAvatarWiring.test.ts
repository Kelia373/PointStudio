// 接线测试：AgentAvatar 必须真的用 boring-avatars 本地渲染，且旧静态图路径彻底消失。
//
// 这不是「能不能跑」的测试，而是三条红线的静态守卫：
// 1. 头像不得再走 <img>/静态资源，也不得把字符串当 HTML 注入；
// 2. 不得请求 source.boringavatars.com 之类的在线接口（纯客户端零外链）；
// 3. 调用方（Sidebar / MessageBubble / DispatchPill / AssistantPanel）不改 props 就能用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function source(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8')
}

/** 剥掉行注释与块注释：注释里提到禁词不算违规，代码里出现才算。 */
function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const avatar = source('../AgentAvatar.tsx')
const dialog = source('../AgentCreateDialog.tsx')
const panel = source('../AssistantPanel.tsx')
const css = source('../../styles/app.css')
const lib = source('../../lib/agentAvatar.ts')

test('AgentAvatar 走 boring-avatars 的默认导出组件', () => {
  assert.match(avatar, /import\s+Avatar\s+from\s+'boring-avatars'/, '必须引入 boring-avatars')
  assert.match(avatar, /<Avatar\b/, '必须渲染 Avatar 组件本体')
  // 解析结果要原样喂给组件：风格 / 种子 / 色盘一个都不能少
  assert.match(avatar, /name=\{spec\.seed\}/, 'name 必须是解析后的种子')
  assert.match(avatar, /variant=\{spec\.variant\}/, 'variant 必须来自解析结果')
  assert.match(avatar, /colors=\{\[\.\.\.spec\.colors\]\}/, 'colors 必须来自解析结果')
  assert.match(avatar, /size=\{size\}/, '尺寸必须透传给组件')
})

test('AgentAvatar 零静态图、零字符串注入、零外链', () => {
  const code = codeOnly(avatar)
  assert.equal(/<\/?img\b/.test(code), false, '不允许再渲染 <img>')
  assert.equal(code.includes('.webp'), false, '不允许再引用 .webp')
  assert.equal(code.includes('fluent-3d'), false, '不允许再引用 fluent-3d')
  assert.equal(
    /dangerouslySetInnerHTML\s*[={:]/.test(code),
    false,
    '不允许把字符串当 HTML 注入'
  )
  assert.equal(
    /https?:\/\/(?!www\.w3\.org)/.test(code),
    false,
    '组件里不得出现远程地址（boring-avatars 必须本地渲染）'
  )
  assert.equal(
    /source\.boringavatars\.com|boringavatars\.com\/api/.test(code + codeOnly(lib)),
    false,
    '不得调用 boringavatars 在线接口'
  )
})

test('AgentAvatar 的 props 契约保持兼容（调用方无需改动）', () => {
  for (const prop of ['agentId', 'name', 'avatar', 'size', 'className']) {
    assert.match(avatar, new RegExp(`\\b${prop}\\??:`), `缺少 prop ${prop}`)
  }
  assert.match(avatar, /avatar\s*=\s*null/, 'avatar 默认值必须是 null（走自动模式）')
  assert.match(avatar, /size\s*=\s*16/, 'size 默认值保持 16')
  assert.match(avatar, /className=\{`agent-avatar/, '容器类名必须保持 .agent-avatar')
})

test('既有调用方原样传参：Sidebar / MessageBubble / DispatchPill / AssistantPanel', () => {
  const callers = [
    '../Sidebar.tsx',
    '../MessageBubble.tsx',
    '../DispatchPill.tsx',
    '../AssistantPanel.tsx'
  ]
  for (const file of callers) {
    const text = source(file)
    assert.match(text, /<AgentAvatar\b/, `${file} 必须继续使用 AgentAvatar`)
    assert.equal(/fluent-3d|\.webp/.test(text), false, `${file} 不得再引用静态头像`)
  }
})

test('fluent-3d 静态资源目录与旧 key 名单已彻底移除', () => {
  const dir = fileURLToPath(new URL('../../assets/avatars/fluent-3d', import.meta.url))
  assert.equal(existsSync(dir), false, 'fluent-3d 目录必须删除')
  for (const file of ['../AgentCreateDialog.tsx', '../AssistantPanel.tsx', '../../lib/agentAvatar.ts']) {
    const code = codeOnly(source(file))
    assert.equal(code.includes('triangular-ruler'), false, `${file} 还残留旧 key`)
    assert.equal(code.includes('AVATAR_KEYS'), false, `${file} 还残留旧 key 名单`)
    assert.equal(code.includes('fluent-3d'), false, `${file} 还引用旧资源目录`)
  }
})

test('新建弹窗：48px 实时预览 + 自动/风格/换一个 + 预设网格', () => {
  assert.match(
    dialog,
    /<AgentAvatar\s+agentId=""\s+name=\{name \|\| 'Agent'\}\s+avatar=\{avatar\}\s+size=\{48\}/,
    '顶部头像必须实时联动名称预览'
  )
  assert.match(dialog, /自动匹配/, '必须有「自动匹配」（置 null）')
  assert.match(dialog, /BORING_AVATAR_VARIANTS\.map/, '必须遍历 6 种风格')
  assert.match(dialog, /createRandomAvatarSpec/, '必须有「换一个」随机入口')
  assert.match(dialog, /AVATAR_PRESETS\.map/, '必须渲染精选预设网格')
  assert.match(dialog, /size=\{28\}/, '预设必须用 28px 的真实头像渲染')
  assert.match(dialog, /is-on/, '选中项必须高亮')
  assert.match(dialog, /setAvatar\(preset\.value\)/, '点预设必须写回完整写法')
})

test('编辑面板：可视化头像块取代裸英文 key 的 <select>', () => {
  assert.equal(
    /<select[^>]*aria-label="头像"/.test(panel),
    false,
    '头像不再用裸 listbox 选英文 key'
  )
  assert.match(panel, /className="avatar-edit"/, '必须换成可视化编辑块')
  assert.match(panel, /<AgentAvatar[\s\S]{0,300}size=\{28\}/, '编辑块左侧要有实时预览')
  assert.match(panel, /AVATAR_PALETTE_IDS\.map/, '必须能换调色盘')
  assert.match(panel, /createRandomAvatarSpec/, '必须有「换一个」')
  assert.match(panel, /setAvatar\(''\)/, '「自动」必须把值置空')
  // 保存通道不动：空串仍然提交 null
  assert.match(panel, /avatar: avatar === '' \? null : avatar/, '保存通道必须沿用 null 约定')
})

test('app.css：头像容器圆形裁剪，内部 svg 铺满', () => {
  const avatarBlock = /\.agent-avatar \{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.notEqual(avatarBlock, '', '缺少 .agent-avatar 规则')
  assert.match(avatarBlock, /border-radius:\s*50%/, '头像必须裁成圆形')
  assert.match(avatarBlock, /overflow:\s*hidden/, '必须裁掉越界图形')
  assert.match(avatarBlock, /display:\s*inline-flex/, '容器用 inline-flex')
  assert.match(avatarBlock, /flex:\s*none/, '行内头像不被 flex 拉伸')

  const svgBlock = /\.agent-avatar svg \{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.notEqual(svgBlock, '', '缺少 .agent-avatar svg 规则')
  assert.match(svgBlock, /display:\s*block/, 'svg 必须是块级，避免基线留白')
  assert.match(svgBlock, /width:\s*100%/, 'svg 宽度铺满容器')
  assert.match(svgBlock, /height:\s*100%/, 'svg 高度铺满容器')

  // 选择器的样式只允许消费 token
  for (const block of css.match(/\.(?:avatar-picker|avatar-edit)[^{]*\{[^}]*\}/g) ?? []) {
    assert.equal(/font-size:\s*\d+px/.test(block), false, '选择器不得出现裸 px 字号')
    assert.equal(/border-radius:\s*\d+px/.test(block), false, '选择器不得出现裸圆角')
  }
})
