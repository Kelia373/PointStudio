// 契约测试：目录树浏览与受控文本直读（内存 fs，不碰真实磁盘）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LocalFileReadService, type LocalFs } from '../localFileReadService.ts'

interface Entry {
  kind: 'file' | 'dir'
  content?: string
  children?: Array<{ name: string; kind: 'file' | 'dir'; sizeBytes?: number }>
  /** realpath 覆盖（模拟软链逃逸） */
  real?: string
}

function memoryFs(entries: Record<string, Entry>): LocalFs {
  const find = (path: string): Entry | undefined => entries[path]
  return {
    stat: async (path) => {
      const entry = find(path)
      if (entry === undefined) {
        return { kind: 'missing', sizeBytes: 0 }
      }
      return {
        kind: entry.kind,
        sizeBytes: entry.content === undefined ? 0 : Buffer.byteLength(entry.content)
      }
    },
    readFile: async (path) => {
      const entry = find(path)
      if (entry?.content === undefined) {
        throw new Error('E_FILE_UNREADABLE')
      }
      return Buffer.from(entry.content, 'utf8')
    },
    readHead: async (path, limitBytes) => {
      const entry = find(path)
      if (entry?.content === undefined) {
        throw new Error('E_FILE_UNREADABLE')
      }
      return Buffer.from(entry.content, 'utf8').subarray(0, limitBytes)
    },
    readdir: async (path) => {
      const entry = find(path)
      if (entry?.children === undefined) {
        throw new Error('E_NOT_A_DIRECTORY')
      }
      return entry.children
    },
    realpath: async (path) => find(path)?.real ?? path
  }
}

test('目录树：目录在前、按名称排序、过滤 ignore 项', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      '/w': {
        kind: 'dir',
        children: [
          { name: 'b.md', kind: 'file', sizeBytes: 3 },
          { name: 'node_modules', kind: 'dir' },
          { name: 'a', kind: 'dir' }
        ]
      }
    })
  )
  const result = await service.listTree('/w')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(
    result.value.map((entry) => `${entry.kind}:${entry.name}`),
    ['dir:a', 'file:b.md']
  )
  assert.equal(result.value[1].relativePath, 'b.md')
})

test('目录树：.. 穿越与非目录路径都被拒', async () => {
  const service = new LocalFileReadService(memoryFs({ '/w': { kind: 'dir', children: [] } }))
  const escaped = await service.listTree('/w', '../../etc')
  assert.equal(escaped.ok, false)
  if (!escaped.ok) {
    assert.deepEqual(escaped.errors, ['E_BAD_PATH'])
  }

  const notDir = await service.listTree('/w', 'file.md')
  assert.equal(notDir.ok, false)
})

test('目录树：软链逃逸出根目录时拒绝', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      '/w': { kind: 'dir', children: [{ name: 'link', kind: 'dir' }], real: '/w' },
      '/w/link': { kind: 'dir', children: [], real: '/etc' }
    })
  )
  const result = await service.listTree('/w', 'link')
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.deepEqual(result.errors, ['E_PATH_BLOCKED'])
  }
})

test('文本直读：正常文件返回内容与行数', async () => {
  const service = new LocalFileReadService(
    memoryFs({ '/w/readme.md': { kind: 'file', content: '第一行\n第二行' } })
  )
  const result = await service.readTextFile('/w/readme.md')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.name, 'readme.md')
  assert.equal(result.value.lineCount, 2)
  assert.equal(result.value.truncated, false)
  assert.equal(result.value.content, '第一行\n第二行')
})

test('文本直读：敏感路径拒绝（.env / .ssh / .git）', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      '/w/.env': { kind: 'file', content: 'SECRET=1' },
      '/w/.ssh/id_rsa': { kind: 'file', content: 'key' },
      '/w/.git/config': { kind: 'file', content: '[core]' }
    })
  )
  for (const path of ['/w/.env', '/w/.ssh/id_rsa', '/w/.git/config']) {
    const result = await service.readTextFile(path)
    assert.equal(result.ok, false, path)
    if (!result.ok) {
      assert.deepEqual(result.errors, ['E_PATH_BLOCKED'], path)
    }
  }
})

test('文本直读：二进制文件（含 NUL）拒绝', async () => {
  const service = new LocalFileReadService(
    memoryFs({ '/w/logo.png': { kind: 'file', content: 'PNG\u0000\u0001' } })
  )
  const result = await service.readTextFile('/w/logo.png')
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.deepEqual(result.errors, ['E_BINARY_FILE'])
  }
})

test('文本直读：超过上限截断并标记 truncated', async () => {
  const service = new LocalFileReadService(
    memoryFs({ '/w/long.md': { kind: 'file', content: 'a'.repeat(50) } })
  )
  const result = await service.readTextFile('/w/long.md', { maxBytes: 10 })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.truncated, true)
  assert.equal(result.value.sizeBytes, 50)
  assert.equal(result.value.content.length, 10)
})

test('文本直读：路径不存在 / 目录 / 相对路径分别报错', async () => {
  const service = new LocalFileReadService(
    memoryFs({ '/w': { kind: 'dir', children: [] } })
  )

  const missing = await service.readTextFile('/w/none.md')
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.deepEqual(missing.errors, ['E_PATH_NOT_FOUND'])
  }

  const dir = await service.readTextFile('/w')
  assert.equal(dir.ok, false)
  if (!dir.ok) {
    assert.deepEqual(dir.errors, ['E_NOT_A_FILE'])
  }

  const relative = await service.readTextFile('relative.md')
  assert.equal(relative.ok, false)
  if (!relative.ok) {
    assert.deepEqual(relative.errors, ['E_BAD_PATH'])
  }
})

test('目录树：盘符根挂载也能正常展开（C:\\ 与 C:\\ + Users）', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      'C:\\': {
        kind: 'dir',
        children: [{ name: 'Users', kind: 'dir' }]
      },
      'C:\\Users': {
        kind: 'dir',
        children: [{ name: 'me', kind: 'dir' }]
      }
    })
  )
  const root = await service.listTree('C:\\')
  assert.equal(root.ok, true)
  if (root.ok) {
    assert.deepEqual(root.value.map((entry) => entry.name), ['Users'])
  }

  const sub = await service.listTree('C:\\', 'Users')
  assert.equal(sub.ok, true)
  if (sub.ok) {
    assert.deepEqual(sub.value.map((entry) => entry.name), ['me'])
  }
})

test('文本直读：软链真身落在敏感目录时拒绝（junction 绕过）', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      '/ws/docs/config': { kind: 'file', content: 'registry=...', real: '/ws/.ssh/config' }
    })
  )
  const result = await service.readTextFile('/ws/docs/config')
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.deepEqual(result.errors, ['E_PATH_BLOCKED'])
  }
})

test('文本直读：大文件只读前 maxBytes+1 字节，不整文件进内存', async () => {
  const heads: number[] = []
  let fullRead = false
  const service = new LocalFileReadService({
    stat: async () => ({ kind: 'file' as const, sizeBytes: 900 * 1024 * 1024 }),
    readFile: async () => {
      fullRead = true
      return Buffer.from('x')
    },
    readHead: async (_path, limitBytes) => {
      heads.push(limitBytes)
      return Buffer.from('a'.repeat(limitBytes))
    },
    readdir: async () => [],
    realpath: async (path) => path
  })

  const result = await service.readTextFile('/w/huge.txt')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.truncated, true)
  assert.equal(result.value.sizeBytes, 900 * 1024 * 1024)
  assert.deepEqual(heads, [100_001])
  assert.equal(fullRead, false, '不应该整文件读入')
  assert.equal(result.value.content.length, 100_000)
})

test('root 内读法：工作区内的软链指向目录外普通文件时拒绝', async () => {
  const service = new LocalFileReadService(
    memoryFs({
      '/ws': { kind: 'dir', children: [], real: '/ws' },
      '/ws/shortcut.md': { kind: 'file', content: 'outside', real: '/outside/secret.txt' },
      '/ws/notes.md': { kind: 'file', content: 'inside', real: '/ws/notes.md' }
    })
  )

  const escaped = await service.readTextFileInRoot('/ws', 'shortcut.md')
  assert.equal(escaped.ok, false)
  if (!escaped.ok) {
    assert.deepEqual(escaped.errors, ['E_PATH_BLOCKED'])
  }

  const inside = await service.readTextFileInRoot('/ws', 'notes.md')
  assert.equal(inside.ok, true)
  if (inside.ok) {
    assert.equal(inside.value.content, 'inside')
  }

  const traversal = await service.readTextFileInRoot('/ws', '../outside/secret.txt')
  assert.equal(traversal.ok, false)
  if (!traversal.ok) {
    assert.deepEqual(traversal.errors, ['E_BAD_PATH'])
  }
})
