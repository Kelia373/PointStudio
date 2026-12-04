// 三栏布局与顶栏的防回归断言。
//
// 这三个缺陷都是「同一概念被命名了两次」造成的，肉眼在代码里很难发现，
// 但用户一开窗口就看见：
// 1. 三栏容器叫 .workspace，与旧「工作区管理抽屉」的 .workspace 撞名。
//    抽屉那组规则（flex-direction: column）写在后文，直接把横向三栏压成竖排——
//    右栏掉到左栏下面、输入栏悬空在页面中间。
// 2. 「对话 / CLI」切换曾在顶栏与中栏各渲染一次，用户看到两组同样的按钮；
//    这次连同 stageMode 一起剥离，全仓不该再有渲染点。
// 3. Appbar 语义的插件插槽必须继续有归属（P1 复验时的教训）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CSS_PATH = fileURLToPath(new URL('../../styles/app.css', import.meta.url))
const css = readFileSync(CSS_PATH, 'utf8')
const COMPONENTS_DIR = fileURLToPath(new URL('../../components', import.meta.url))

/** 取所有匹配某选择器的规则块（同名选择器可能出现多次）。 */
function blocksOf(source: string, selector: string): string[] {
  // 先剥注释：注释里出现的 { } 会让朴素的配平解析错位
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: string[] = []
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectorList = match[1]!
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    if (selectorList.includes(selector)) {
      out.push(match[2]!)
    }
  }
  return out
}

test('三栏主容器不得被后续 flex-direction: column 规则覆盖', () => {
  // 三栏容器用的是专属类名，不与抽屉面板的 .workspace 共用
  const bodyBlocks = blocksOf(css, '.workbench-body')
  assert.ok(bodyBlocks.length > 0, '三栏主容器必须有专属类 .workbench-body（不能叫 .workspace）')

  for (const body of bodyBlocks) {
    assert.match(body, /flex-direction:\s*row/, '.workbench-body 必须是横向')
    assert.doesNotMatch(
      body,
      /flex-direction:\s*column/,
      '.workbench-body 不允许出现 flex-direction: column'
    )
  }

  // 更关键的一条：不能有任何选择器把三栏容器本身改成纵向。
  // 抽屉里那个 .workspace 是「工作区管理面板」，与三栏容器无关，
  // 只要三栏容器不再叫 .workspace，它的 column 规则就碰不到布局。
  const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const match of cleanCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!.split(',').map((item) => item.trim())
    const decls = match[2]!
    if (!/flex-direction:\s*column/.test(decls)) {
      continue
    }
    assert.equal(
      selectors.includes('.workbench-body'),
      false,
      `选择器「${match[1]!.trim()}」把三栏容器改成纵向；它会让右栏掉到左栏下方`
    )
  }

  // 反向守卫：抽屉的 .workspace 规则不许再出现在可能命中三栏容器的地方
  assert.doesNotMatch(
    css,
    /\.shell__body\s+\.workspace\s*\{/,
    '.shell__body 下不应再有 .workspace 选择器（三栏容器已改名）'
  )
})

test('stage-tabs（对话 / CLI 切换）全仓已无渲染点', () => {
  // 顶栏中段的引擎切换连同 stageMode / CliRunStage 一起剥离：
  // 中栏直接渲染对话画布，全仓不该再有第二处、也不该残留第一处。
  const files = readdirSync(COMPONENTS_DIR).filter((name) => name.endsWith('.tsx'))
  const hits: string[] = []
  for (const file of files) {
    const source = readFileSync(`${COMPONENTS_DIR}/${file}`, 'utf8')
    // 只数渲染点：className="stage-tabs" 作为元素类名出现
    const count = (source.match(/className="stage-tabs"/g) ?? []).length
    if (count > 0) {
      hits.push(`${file} ×${count}`)
    }
  }
  assert.deepEqual(hits, [], `stage-tabs 已整体剥离，不该再有渲染点（当前：${hits.join(', ')}）`)
})

test('顶栏中段改成会话页签，且不再有顶部重叠的引擎切换', () => {
  const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
  assert.match(topbar, /role="tablist"/, '中段必须是页签栏的 tablist')
  assert.match(topbar, /className="tb-tabs"/, '页签容器必须是 .tb-tabs')
  assert.equal(topbar.includes('stage-tabs'), false, '引擎切换必须已从顶栏移除')
})

test('抽屉面板仍是纵向布局（改名不能顺手破坏它）', () => {
  // .workspace 作为抽屉面板内容区，仍需要纵向排列
  const drawerBlocks = blocksOf(css, '.workspace')
  assert.ok(drawerBlocks.length > 0, '抽屉里的 .workspace 规则不能一并删掉')
  const merged = drawerBlocks.join('\n')
  assert.match(merged, /flex-direction:\s*column/, '抽屉内容区仍然是纵向堆叠')
})

test('appbar 语义插槽在顶栏仍有真实渲染点', () => {
  const topbar = readFileSync(new URL('../WorkbenchTopbar.tsx', import.meta.url), 'utf8')
  assert.match(topbar, /<Slot\s+name="appbar\.left"/, 'appbar.left 渲染点不能丢')
  assert.match(topbar, /<Slot\s+name="appbar.right"/, 'appbar.right 渲染点不能丢')
})
