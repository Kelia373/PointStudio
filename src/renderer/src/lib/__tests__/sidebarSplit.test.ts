// 契约测试：侧栏上下分隔条的比例夹取与持久化。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SIDEBAR_RATIO,
  MIN_SIDEBAR_RATIO,
  clampSidebarRatio,
  loadSidebarRatio,
  saveSidebarRatio
} from '../sidebarSplit.ts'

test('clampSidebarRatio：夹在安全区间内，非法值回到默认', () => {
  assert.equal(clampSidebarRatio(0.5), 0.5)
  assert.equal(clampSidebarRatio(0), MIN_SIDEBAR_RATIO)
  assert.equal(clampSidebarRatio(1), 0.8)
  assert.equal(clampSidebarRatio(Number.NaN), DEFAULT_SIDEBAR_RATIO)
  assert.equal(clampSidebarRatio(Number.POSITIVE_INFINITY), DEFAULT_SIDEBAR_RATIO)
})

test('loadSidebarRatio：未存过就用默认，坏值也回默认', () => {
  assert.equal(loadSidebarRatio(), DEFAULT_SIDEBAR_RATIO)
  assert.equal(loadSidebarRatio({ getItem: () => 'abc' }), DEFAULT_SIDEBAR_RATIO)
  assert.equal(loadSidebarRatio({ getItem: () => '0.4' }), 0.4)
  assert.equal(
    loadSidebarRatio({
      getItem: () => {
        throw new Error('denied')
      }
    }),
    DEFAULT_SIDEBAR_RATIO
  )
})

test('saveSidebarRatio：写入的是夹取后的值，存储异常静默', () => {
  let written = ''
  saveSidebarRatio(0.01, { setItem: (_k, v) => (written = v) })
  assert.equal(Number(written), MIN_SIDEBAR_RATIO)

  assert.doesNotThrow(() =>
    saveSidebarRatio(0.5, {
      setItem: () => {
        throw new Error('quota')
      }
    })
  )
})
