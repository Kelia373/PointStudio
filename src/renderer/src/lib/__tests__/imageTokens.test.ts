// 契约测试：输入框缩略图与行内 [Image #N] 胶囊的双向联动。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  deleteTokenAtCaret,
  insertImageTokenAtCaret,
  mergeDraftWithSnapshot,
  parseTextWithImageTokens,
  pendingImagesFromDtos,
  removeImageSlot,
  renumber,
  shouldShowMessageText,
  slotsInText,
  stripImageTokens,
  syncImagesWithText,
  type PendingImage
} from '../imageTokens.ts'

function image(index: number): PendingImage {
  return {
    index,
    dto: {
      id: `00000000-0000-4000-8000-00000000000${index}`,
      mimeType: 'image/png',
      name: `img${index}.png`,
      sizeBytes: 10
    },
    previewUrl: `data:image/png;base64,AA${index}`
  }
}

function images(count: number): PendingImage[] {
  return Array.from({ length: count }, (_item, index) => image(index + 1))
}

test('光标处插入占位符：自动补空格，光标落在标记之后', () => {
  const first = insertImageTokenAtCaret('帮我看下', 4, 1)
  assert.equal(first.nextText, '帮我看下 [Image #1] ')
  assert.equal(first.nextCaret, first.nextText.length)

  const middle = insertImageTokenAtCaret('ab', 1, 2)
  assert.equal(middle.nextText, 'a [Image #2] b')
})

test('解析：文本与图片引用交替出现，顺序不乱', () => {
  const parts = parseTextWithImageTokens('看 [Image #1] 和 [Image #2] 的区别')
  assert.deepEqual(parts, [
    { type: 'text', value: '看 ' },
    { type: 'image-ref', slot: 1 },
    { type: 'text', value: ' 和 ' },
    { type: 'image-ref', slot: 2 },
    { type: 'text', value: ' 的区别' }
  ])
})

test('纯图判定：剥掉占位符后没有文字就是纯图', () => {
  assert.equal(stripImageTokens('[Image #1] [Image #2]'), '')
  assert.equal(shouldShowMessageText('[Image #1]', 1), false)
  assert.equal(shouldShowMessageText('看这张 [Image #1]', 1), true)
  assert.equal(shouldShowMessageText('', 1), false)
  assert.equal(shouldShowMessageText('', 0), false)
})

test('删中间一张：文本标记与图片一起移除，并把后面的编号压紧', () => {
  const state = { text: 'a [Image #1] b [Image #2] c [Image #3]', images: images(3) }
  const next = removeImageSlot(state.text, state.images, 2)

  assert.equal(next.text, 'a [Image #1] b c [Image #2]')
  assert.deepEqual(
    next.images.map((item) => item.index),
    [1, 2]
  )
  // 原来第 3 张顶上来接替 #2
  assert.equal(next.images[1].dto.id, image(3).dto.id)
})

test('删第一张：剩下的从 1 开始重新编号', () => {
  const state = { text: '[Image #1] [Image #2]', images: images(2) }
  const next = removeImageSlot(state.text, state.images, 1)
  assert.equal(next.text, ' [Image #1]')
  assert.deepEqual(next.images.map((item) => item.index), [1])
  assert.equal(next.images[0].dto.id, image(2).dto.id)
})

test('退格删掉文本标签：图片跟着消失，不留幽灵附图', () => {
  const state = { text: '[Image #1] [Image #3]', images: images(3) }
  // 用户把 #2 的标签退格删了
  const next = syncImagesWithText(state.text, state.images)
  assert.deepEqual(
    next.images.map((item) => item.index),
    [1, 2]
  )
  assert.equal(next.images[1].dto.id, image(3).dto.id, '#3 顶上 #2')
  assert.equal(slotsInText(next.text).length, 2)
})

test('renumber：文本与图片都按出现顺序压成 1..k', () => {
  const next = renumber('[Image #2] 中间 [Image #5]', [image(2), image(5)])
  assert.equal(next.text, '[Image #1] 中间 [Image #2]')
  assert.deepEqual(next.images.map((item) => item.index), [1, 2])
})

test('没有标签的图片不会被丢掉（补在末尾，保持可见）', () => {
  const next = renumber('只有文字', images(2))
  assert.deepEqual(next.images.map((item) => item.index), [1, 2])
  assert.equal(next.text, '只有文字')
})

test('原子退格：光标紧贴标记右侧时整颗删掉，返回槽位号', () => {
  const text = '看 [Image #1] 这张'
  const caret = text.indexOf('[Image #1]') + '[Image #1]'.length
  const result = deleteTokenAtCaret(text, caret, 'backspace')
  assert.equal(result.text, '看  这张')
  assert.equal(result.caret, 2)
  assert.equal(result.removedSlot, 1)
})

test('原子删除：光标紧贴标记左侧时删掉它', () => {
  const text = 'a[Image #2]b'
  const result = deleteTokenAtCaret(text, 1, 'delete')
  assert.equal(result.text, 'ab')
  assert.equal(result.removedSlot, 2)
})

test('光标不贴着标记时不动（正常退格交给浏览器）', () => {
  const text = 'abc [Image #1]'
  const result = deleteTokenAtCaret(text, 2, 'backspace')
  assert.equal(result.text, text)
  assert.equal(result.removedSlot, null)
})

test('renumber 不再压掉用户正文里的连续空格', () => {
  const next = renumber('hello  world [Image #1]', images(1))
  assert.equal(next.text, 'hello  world [Image #1]')
})

// —— 失败回填合并：快照旧图与流式期间新贴的图各自从 1 编号，撞号不能吞图 ——

const OLD_1 = '11111111-1111-4111-8111-111111111111'
const OLD_2 = '22222222-2222-4222-8222-222222222222'
const NEW_1 = '99999999-9999-4999-8999-999999999999'
const NEW_2 = '88888888-8888-4888-8888-888888888888'

function imageWith(id: string, index: number): PendingImage {
  return {
    index,
    dto: { id, mimeType: 'image/png', name: `${id}.png`, sizeBytes: 10 },
    previewUrl: ''
  }
}

test('回填合并：新图与快照图撞号时，新图必须保留且编号唯一', () => {
  const merged = mergeDraftWithSnapshot(
    '[Image #1] old [Image #2]',
    [imageWith(OLD_1, 1), imageWith(OLD_2, 2)],
    '[Image #1] new',
    [imageWith(NEW_1, 1)]
  )

  assert.deepEqual(
    merged.images.map((image) => image.dto.id),
    [OLD_1, OLD_2, NEW_1]
  )
  const slots = slotsInText(merged.text)
  assert.equal(new Set(slots).size, slots.length, '正文里不允许出现重复槽位号')
  assert.match(merged.text, /\[Image #3\] new/)
})

test('回填合并：两批各 2 张且编号完全重叠 → 4 张、编号 1..4', () => {
  const merged = mergeDraftWithSnapshot(
    '[Image #1] a [Image #2] b',
    [imageWith(OLD_1, 1), imageWith(OLD_2, 2)],
    '[Image #1] c [Image #2] d',
    [imageWith(NEW_1, 1), imageWith(NEW_2, 2)]
  )

  assert.equal(merged.images.length, 4)
  assert.deepEqual(
    merged.images.map((image) => image.index),
    [1, 2, 3, 4]
  )
  assert.deepEqual(
    merged.images.map((image) => image.dto.id),
    [OLD_1, OLD_2, NEW_1, NEW_2]
  )
})

test('回填合并：快照没有内容时，新贴的图原样保留', () => {
  const merged = mergeDraftWithSnapshot('', [], '[Image #1] only-new', [imageWith(NEW_1, 1)])

  assert.equal(merged.images.length, 1)
  assert.equal(merged.images[0]?.dto.id, NEW_1)
  assert.equal(merged.text, '[Image #1] only-new')
})

test('回填合并：用户没有新输入时，快照原样放回', () => {
  const merged = mergeDraftWithSnapshot('[Image #1] only-old', [imageWith(OLD_1, 1)], '', [])

  assert.equal(merged.images.length, 1)
  assert.equal(merged.images[0]?.dto.id, OLD_1)
  assert.equal(merged.text, '[Image #1] only-old')
})

test('历史重发：DTO 列表按顺序编号成 1..n，不依赖原消息的槽位号', () => {
  const pending = pendingImagesFromDtos([
    { id: OLD_1, mimeType: 'image/png', name: 'a.png', sizeBytes: 1 },
    { id: NEW_1, mimeType: 'image/png', name: 'b.png', sizeBytes: 2 }
  ])

  assert.deepEqual(
    pending.map((image) => image.index),
    [1, 2]
  )
  assert.deepEqual(
    pending.map((image) => image.dto.id),
    [OLD_1, NEW_1]
  )
  assert.deepEqual(
    pending.map((image) => image.previewUrl),
    ['', '']
  )
})

test('纯图快照回填：先补齐占位符，用户随后打字也不会丢图', () => {
  // 只发图不打字 → 失败 → 回填时正文是空的，图片只在托盘里
  const merged = mergeDraftWithSnapshot('', [imageWith(OLD_1, 1)], 'typing...', [])

  assert.equal(merged.images.length, 1)
  assert.equal(merged.images[0]?.dto.id, OLD_1)
  assert.equal(slotsInText(merged.text).length, 1, '回填后的正文必须带上占位符')

  // Composer 每次输入都会跑 syncImagesWithText：正文没有对应槽位就会被当成「删了标签」清掉
  const synced = syncImagesWithText(`${merged.text}!`, merged.images)
  assert.equal(synced.images.length, 1, '继续输入不能把图清掉')
  assert.equal(synced.images[0]?.dto.id, OLD_1)
})

test('纯图快照 + 带图新草稿：两批都补占位符，编号不撞', () => {
  const merged = mergeDraftWithSnapshot('', [imageWith(OLD_1, 1)], 'hello', [imageWith(NEW_1, 1)])

  assert.deepEqual(
    merged.images.map((image) => image.dto.id),
    [OLD_1, NEW_1]
  )
  assert.equal(new Set(slotsInText(merged.text)).size, 2)
  const synced = syncImagesWithText(`${merged.text}!`, merged.images)
  assert.equal(synced.images.length, 2)
})
