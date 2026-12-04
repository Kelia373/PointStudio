// 插件插槽与用户可见信息的真渲染断言。
//
// 为什么单独一个文件：换壳时最容易发生的是「Slot 还在 JSX 里，但被塞进了另一个
// 组件的 props 里」——字符串匹配 `includes("<Slot name=\"appbar.left\"")` 依然为真，
// 而实际上它渲染在主壳里一个永远不显示的角落。测试Bot 打回的正是这一类。
//
// 因此本文件的断言一律要求：
// 1. 渲染点必须在**有明确职责的组件文件**里（WorkbenchTopbar / Sidebar）；
// 2. 传参必须与 docs/references/plugin-development.md 声明的契约一致；
// 3. 用户可见信息（会话数）必须有真实调用点，不是死导出。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
const sidebar = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8')
const statusbar = readFileSync(new URL('../GlobalStatusBar.tsx', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../ChatPanel.tsx', import.meta.url), 'utf8')

test('appbar.left 插槽在顶栏有真实渲染点，且按契约传 { mode, busy }', () => {
  // 必须是一个自闭合的 <Slot> JSX 元素，名字精确匹配
  assert.match(
    topbar,
    /<Slot\s+name="appbar\.left"\s+props=\{\{\s*mode[^}]*busy[^}]*\}\}\s*\/>/,
    '顶栏必须真实渲染 <Slot name="appbar.left" props={{ mode, busy }} />'
  )
  // 主壳必须把值喂进来，否则插槽拿到 undefined
  assert.match(chat, /<WorkbenchTopbar[\s\S]*?pluginSlotLeft=/, '主壳必须把 appbar.left 槽传入顶栏')
})

test('appbar.right 插槽在顶栏有真实渲染点，且按契约传 {}', () => {
  assert.match(
    topbar,
    /<Slot\s+name="appbar\.right"\s+props=\{\{\}\}\s*\/>/,
    '顶栏必须真实渲染 <Slot name="appbar.right" props={{}} />'
  )
  // 契约就是 {}：不需要主壳注入，但绝不能因此在主壳里再渲染一遍
  assert.equal(
    (chat.match(/name="appbar\.right"/g) ?? []).length,
    0,
    '主壳不得重复渲染 appbar.right：同一 SlotName 两处渲染会让插件内容出现两遍'
  )
})

test('两个公开插槽不得被塞进私有组合里（那样渲染点就不在文档声明的层级）', () => {
  // 顶栏里不允许出现 `centerExtras={<><Slot name="appbar.…` 这类包法
  assert.equal(
    /centerExtras=\{[\s\S]{0,200}?name="appbar\./.test(chat),
    false,
    'appbar.* 是公开插槽，不能寄居在 centerExtras 私有组合里'
  )
})

test('appbarRight 有真实调用并渲染（不是死导出）', () => {
  // 契约变更（底栏回归）：会话数与版本从「左栏底部」迁到「全局 32px 底栏右侧」。
  // 左栏折叠时那条信息不该跟着消失，所以它必须挂在三栏之外的 GlobalStatusBar 上。
  assert.match(
    statusbar,
    /appbarRight\(\{[\s\S]{0,80}?sessionCount/,
    '全局底栏必须调用 appbarRight({ sessionCount })'
  )
  assert.match(statusbar, /\{appbarRight\(/, 'appbarRight 的返回值必须出现在 JSX 表达式里')
  // 并且主壳要把真实会话数传给底栏
  assert.match(chat, /<GlobalStatusBar[\s\S]*?sessionCount=/, '主壳必须把真实会话数传给底栏')
  // 左栏不该再保留第二处渲染点：同一信息出现两遍比放错位置更难发现
  assert.equal(
    /appbarRight/.test(sidebar),
    false,
    '左栏底部已整体迁出，不该再调用 appbarRight'
  )
})

test('会话数是用户可见的：全局底栏右侧有对应文本节点', () => {
  assert.match(
    statusbar,
    /className="statusbar-meta"[^>]*>\s*\{appbarRight\(|className="statusbar-meta"[^>]*>\s*\{[\s\S]{0,120}?appbarRight\(/,
    '会话数必须落在全局底栏的可见文本节点上'
  )
})

test('顶栏不再有导出按钮：导出已按契约迁进右栏「设置」', () => {
  // 契约变更（顶栏极简化）：导出从顶栏搬进 RightContextPanel 的「设置」分段。
  // 原断言要求顶栏里存在 onClick={onExportConversation}，那条断言随契约失效——
  // 现在要求导出在右栏有真实调用点，且主壳仍把同一个动作传下去。
  const rightPanel = readFileSync(new URL('../RightContextPanel.tsx', import.meta.url), 'utf8')
  assert.equal(
    /onClick=\{onExportConversation\}/.test(topbar),
    false,
    '顶栏右段肉眼只保留换肤按钮，不该再有导出入口'
  )
  assert.match(
    rightPanel,
    /onClick=\{onExportConversation\}/,
    '右栏「设置」必须直接绑定 onClick={onExportConversation}'
  )
  assert.match(
    chat,
    /onExportConversation:\s*\(\)\s*=>\s*void exportConversation\(\)/,
    '主壳必须把导出动作传给右栏（Overridable props 形式）'
  )
})

test('顶栏中段是页签栏，公开插槽不与页签挤在同一个容器里', () => {
  const centerBlock = /<div className="tb-center">[\s\S]*?<div className="tb-right">/.exec(topbar)?.[0] ?? ''
  assert.ok(centerBlock.includes('className="tb-tabs"'), '中段必须是会话页签栏')
  assert.equal(
    /<Slot\s+name="appbar\./.test(centerBlock),
    false,
    '公开插槽不能塞进页签容器：页签会横向滚动，插槽会被一起卷走'
  )
})

test('centerExtras（topbar.right）真实渲染在顶栏 DOM 里，且默认零占位', () => {
  assert.match(topbar, /\{centerExtras\}/, 'centerExtras 必须作为 JSX 表达式渲染')
  // 顶栏极简化不等于砍扩展点：它仍要有真实渲染位，只是没有默认内容
  assert.match(chat, /name="topbar\.right"/, '主壳必须仍然渲染 topbar.right 插槽')
})

test('AppearanceSettings 的 density 选项真实触发 onChange（不是只画了按钮）', () => {
  const src = readFileSync(new URL('../AppearanceSettings.tsx', import.meta.url), 'utf8')
  // 必须真的把 density 合进新状态并上报，而不是只 setState 一个本地值
  assert.match(
    src,
    /commit\(\{\s*density:\s*option\.value\s*\}\)/,
    'density 选项必须调用 commit({ density: option.value })'
  )
  // commit 必须把 patch 合进 current 再上报 onChange
  assert.match(
    src,
    /const next: AppearanceState = \{ \.\.\.current, \.\.\.patch \}/,
    'commit 必须基于 current 合并 patch'
  )
  assert.match(src, /onChange\?\.\(resolved\)/, 'commit 必须真的调用 onChange')
})

test('PointsBoardFullscreen 渲染 board.notice 而非硬编码持久化文案', () => {
  const src = readFileSync(new URL('../PointsBoardFullscreen.tsx', import.meta.url), 'utf8')
  assert.match(src, /\{board\.notice\}/, '必须渲染 board.notice 的真实值')
  // 只查 JSX 文本节点/属性字面量：注释里解释「未落盘」是允许且应当的
  const jsxOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.equal(
    /(已持久化|已落盘|已保存到)/.test(jsxOnly),
    false,
    '不得在渲染文本里写死持久化文案：这份数据并未落盘，说已保存就是说谎'
  )
})
