// 契约测试：目录挂载的登记、去重、卸载解绑（不碰真实磁盘）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { JsonFileStore } from '../../data/fileStore.ts'
import type { WorkspaceMount } from '../../ai/domain/workspaceMount.ts'
import { WorkspaceMountService } from '../workspaceMountService.ts'

function memoryStore(seed: WorkspaceMount[] = []): JsonFileStore<WorkspaceMount> {
  let items = [...seed]
  return {
    readAll: async () => [...items],
    writeAll: async (next: WorkspaceMount[]) => {
      items = [...next]
    }
  } as unknown as JsonFileStore<WorkspaceMount>
}

function service(options: {
  seed?: WorkspaceMount[]
  kinds?: Record<string, 'dir' | 'file' | 'missing'>
  cleared?: string[]
} = {}): { mount: WorkspaceMountService; cleared: string[] } {
  const cleared = options.cleared ?? []
  let seq = 0
  const mount = new WorkspaceMountService(memoryStore(options.seed), {
    newId: () => `w-${++seq}`,
    now: () => '2026-01-01T00:00:00.000Z',
    statKind: async (path) => options.kinds?.[path] ?? 'dir',
    clearConversations: async (id) => {
      cleared.push(id)
    }
  })
  return { mount, cleared }
}

test('挂载：默认名字取目录名，记录 ignoreGlobs', async () => {
  const { mount } = service()
  const result = await mount.mount({ rootPath: 'D:\\Project\\PointStudio\\' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.name, 'PointStudio')
  assert.equal(result.value.rootPath, 'D:\\Project\\PointStudio')
  assert.ok(result.value.ignoreGlobs.includes('node_modules'))
  assert.equal((await mount.list()).length, 1)
})

test('挂载：同一目录（大小写不同）重复挂载被拒', async () => {
  const { mount } = service({
    seed: [
      {
        id: 'w-existing',
        name: '已有',
        rootPath: 'D:\\Project\\PointStudio',
        ignoreGlobs: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]
  })
  const result = await mount.mount({ rootPath: 'd:\\project\\pointstudio' })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.deepEqual(result.errors, ['E_WORKSPACE_EXISTS'])
  }
})

test('挂载：目录不存在 / 不是目录 / 相对路径都拒', async () => {
  const { mount } = service({
    kinds: {
      'D:\\missing': 'missing',
      'D:\\file.txt': 'file'
    }
  })
  const missing = await mount.mount({ rootPath: 'D:\\missing' })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.deepEqual(missing.errors, ['E_PATH_NOT_FOUND'])
  }

  const notDir = await mount.mount({ rootPath: 'D:\\file.txt' })
  assert.equal(notDir.ok, false)
  if (!notDir.ok) {
    assert.deepEqual(notDir.errors, ['E_NOT_A_DIRECTORY'])
  }

  const relative = await mount.mount({ rootPath: 'relative/dir' })
  assert.equal(relative.ok, false)
  if (!relative.ok) {
    assert.deepEqual(relative.errors, ['E_BAD_PATH'])
  }
})

test('改名：空名与超长名都拒，正常名折叠空白', async () => {
  const { mount } = service()
  const created = await mount.mount({ rootPath: '/home/me/novel' })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const blank = await mount.rename(created.value.id, '   ')
  assert.equal(blank.ok, false)

  const long = await mount.rename(created.value.id, '一'.repeat(41))
  assert.equal(long.ok, false)

  const renamed = await mount.rename(created.value.id, '  我的   小说  ')
  assert.equal(renamed.ok, true)
  if (renamed.ok) {
    assert.equal(renamed.value.name, '我的 小说')
  }
})

test('卸载：先解绑关联会话再删记录，磁盘文件一律不碰', async () => {
  const { mount, cleared } = service()
  const created = await mount.mount({ rootPath: '/home/me/novel' })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const removed = await mount.unmount(created.value.id)
  assert.equal(removed.ok, true)
  assert.deepEqual(cleared, [created.value.id])
  assert.equal((await mount.list()).length, 0)
})

test('卸载：不存在的 id 返回 E_NOT_FOUND 且不解绑任何会话', async () => {
  const { mount, cleared } = service()
  const result = await mount.unmount('missing')
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.deepEqual(result.errors, ['E_NOT_FOUND'])
  }
  assert.deepEqual(cleared, [])
})

test('列表按挂载时间排序', async () => {
  const { mount } = service({
    seed: [
      {
        id: 'w-2',
        name: '后',
        rootPath: '/b',
        ignoreGlobs: [],
        createdAt: '2026-01-02T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      },
      {
        id: 'w-1',
        name: '先',
        rootPath: '/a',
        ignoreGlobs: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]
  })
  const list = await mount.list()
  assert.deepEqual(
    list.map((item) => item.id),
    ['w-1', 'w-2']
  )
})
