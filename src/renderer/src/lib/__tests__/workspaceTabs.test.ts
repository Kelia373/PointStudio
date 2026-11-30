// 契约测试：多 Tab 状态（开关、相邻切换、剔除已删会话、持久化容错）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  closeTab,
  loadTabsState,
  openTab,
  reconcileTabs,
  saveTabsState,
  type WorkspaceTabsState
} from '../workspaceTabs.ts'

const empty: WorkspaceTabsState = { openIds: [], activeId: null }

test('openTab：追加并激活；重复打开只切换激活', () => {
  const one = openTab(empty, 'c1')
  assert.deepEqual(one, { openIds: ['c1'], activeId: 'c1' })

  const two = openTab(one, 'c2')
  assert.deepEqual(two, { openIds: ['c1', 'c2'], activeId: 'c2' })

  const again = openTab(two, 'c1')
  assert.deepEqual(again, { openIds: ['c1', 'c2'], activeId: 'c1' })
})

test('closeTab：关非激活标签不动激活项', () => {
  const state: WorkspaceTabsState = { openIds: ['c1', 'c2', 'c3'], activeId: 'c3' }
  assert.deepEqual(closeTab(state, 'c1'), { openIds: ['c2', 'c3'], activeId: 'c3' })
})

test('closeTab：关激活标签时切到右邻，没有右邻切左邻，全关则为 null', () => {
  const mid: WorkspaceTabsState = { openIds: ['c1', 'c2', 'c3'], activeId: 'c2' }
  assert.deepEqual(closeTab(mid, 'c2'), { openIds: ['c1', 'c3'], activeId: 'c3' })

  const last: WorkspaceTabsState = { openIds: ['c1', 'c2'], activeId: 'c2' }
  assert.deepEqual(closeTab(last, 'c2'), { openIds: ['c1'], activeId: 'c1' })

  const only: WorkspaceTabsState = { openIds: ['c1'], activeId: 'c1' }
  assert.deepEqual(closeTab(only, 'c1'), { openIds: [], activeId: null })
})

test('reconcileTabs：剔除已删除的会话，激活项失效时回落到最后一个', () => {
  const state: WorkspaceTabsState = { openIds: ['c1', 'c2', 'c3'], activeId: 'c2' }
  assert.deepEqual(reconcileTabs(state, ['c1', 'c3']), {
    openIds: ['c1', 'c3'],
    activeId: 'c3'
  })
  // 全部失效
  assert.deepEqual(reconcileTabs(state, []), { openIds: [], activeId: null })
  // 无需变化时返回同一引用（避免无谓重渲染）
  assert.equal(reconcileTabs(state, ['c1', 'c2', 'c3']), state)
})

test('loadTabsState：坏数据与存储异常都退回空状态', () => {
  assert.deepEqual(loadTabsState(), empty)
  const broken = { getItem: () => '{not json' }
  assert.deepEqual(loadTabsState(broken), empty)
  const shaped = { getItem: () => JSON.stringify({ openIds: ['c1', 42, ''], activeId: 'c9' }) }
  assert.deepEqual(loadTabsState(shaped), { openIds: ['c1'], activeId: 'c1' })
  const throws = {
    getItem: () => {
      throw new Error('denied')
    }
  }
  assert.deepEqual(loadTabsState(throws), empty)
})

test('saveTabsState：正常写入；存储抛错时静默', () => {
  let written = ''
  saveTabsState({ openIds: ['c1'], activeId: 'c1' }, { setItem: (_k, v) => (written = v) })
  assert.deepEqual(JSON.parse(written), { openIds: ['c1'], activeId: 'c1' })

  const throws = {
    setItem: () => {
      throw new Error('quota')
    }
  }
  assert.doesNotThrow(() => saveTabsState({ openIds: [], activeId: null }, throws))
})
