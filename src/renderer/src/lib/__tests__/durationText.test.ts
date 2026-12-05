// 契约测试：耗时与相对时间的展示格式。
//
// 重点是进位边界（P2-2）：旧实现先取分钟再对余数四舍五入，
// 119_500ms 会显示成 `1m60s`。这类错误只在极窄的区间里出现，
// 不做穷举就永远发现不了。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatRelativeAge, formatToolDuration } from '../durationText.ts'

test('耗时：亚秒保留一位小数', () => {
  assert.equal(formatToolDuration(0), '0.0s')
  assert.equal(formatToolDuration(400), '0.4s')
  assert.equal(formatToolDuration(999), '1.0s')
})

test('耗时：1 秒到 1 分钟按整秒', () => {
  assert.equal(formatToolDuration(1_000), '1s')
  assert.equal(formatToolDuration(12_400), '12s')
  assert.equal(formatToolDuration(59_000), '59s')
})

test('耗时：分钟档补零，秒数永远落在 0..59', () => {
  assert.equal(formatToolDuration(60_000), '1m00s')
  assert.equal(formatToolDuration(65_000), '1m05s')
  assert.equal(formatToolDuration(600_000), '10m00s')
})

test('P2-2：余数四舍五入到 60 时必须进位成整分钟，不能出现 m60s', () => {
  // 这正是旧实现的坏法：floor 分钟 + round 余数秒。
  for (const ms of [119_500, 119_900, 179_500, 239_500]) {
    const text = formatToolDuration(ms)
    assert.doesNotMatch(text, /m60s$/, `${ms}ms 显示成了 ${text}`)
  }
  assert.equal(formatToolDuration(119_500), '2m00s')
  assert.equal(formatToolDuration(179_500), '3m00s')
})

test('耗时：60 秒整刚好进到分钟档，不出现 60s', () => {
  assert.equal(formatToolDuration(59_600), '1m00s', '59.6 秒应进位成 1 分钟')
  assert.doesNotMatch(formatToolDuration(59_600), /^60s$/)
})

test('相对时间：now / 分钟 / 小时 / 天', () => {
  const now = Date.parse('2026-12-04T12:00:00.000Z')
  assert.equal(formatRelativeAge('2026-12-04T11:59:40.000Z', now), 'now')
  assert.equal(formatRelativeAge('2026-12-04T11:58:00.000Z', now), '2m')
  assert.equal(formatRelativeAge('2026-12-04T09:00:00.000Z', now), '3h')
  assert.equal(formatRelativeAge('2026-12-01T12:00:00.000Z', now), '3d')
})

test('相对时间：坏值 / 空值 / 未来时间一律 null，不编数字', () => {
  const now = Date.parse('2026-12-04T12:00:00.000Z')
  assert.equal(formatRelativeAge('not-a-date', now), null)
  assert.equal(formatRelativeAge(null, now), null)
  assert.equal(formatRelativeAge('', now), null)
  assert.equal(formatRelativeAge('2026-12-05T12:00:00.000Z', now), null)
})
