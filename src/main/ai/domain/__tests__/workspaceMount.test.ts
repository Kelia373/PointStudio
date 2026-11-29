// 契约测试：本地目录挂载的路径规则与敏感路径黑名单（纯函数层）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_IGNORE_GLOBS,
  fileNameOf,
  isBlockedSensitivePath,
  normalizeMountPath,
  parentPathOf,
  validateWorkspaceName
} from '../workspaceMount.ts'

test('路径规范化：Windows 盘符 / POSIX / UNC 都接受', () => {
  assert.deepEqual(normalizeMountPath('D:\\Project\\PointStudio\\'), {
    ok: true,
    value: 'D:\\Project\\PointStudio'
  })
  assert.deepEqual(normalizeMountPath('/home/me/novel/'), { ok: true, value: '/home/me/novel' })
  assert.deepEqual(normalizeMountPath('\\\\nas\\share\\docs'), {
    ok: true,
    value: '\\\\nas\\share\\docs'
  })
})

test('路径规范化：根路径保留一个分隔符，盘符根补回反斜杠', () => {
  assert.deepEqual(normalizeMountPath('/'), { ok: true, value: '/' })
  assert.deepEqual(normalizeMountPath('D:\\'), { ok: true, value: 'D:\\' })
})

test('路径规范化：相对路径 / 空串 / NUL / .. 穿越一律拒', () => {
  for (const bad of ['', '  ', 'relative/path', '../etc', 'D:\\a\\..\\b', '\u0000abc']) {
    assert.deepEqual(normalizeMountPath(bad), { ok: false, code: 'E_BAD_PATH' }, bad)
  }
  assert.deepEqual(normalizeMountPath(42), { ok: false, code: 'E_BAD_PATH' })
})

test('目录名：折叠空白、非空、码点 ≤ 40', () => {
  assert.deepEqual(validateWorkspaceName('  我的   小说  '), { ok: true, value: '我的 小说' })
  assert.deepEqual(validateWorkspaceName('   '), { ok: false, code: 'E_NAME_REQUIRED' })
  assert.deepEqual(validateWorkspaceName(undefined), { ok: false, code: 'E_NAME_REQUIRED' })
  assert.equal(validateWorkspaceName('一'.repeat(40)).ok, true)
  assert.deepEqual(validateWorkspaceName('一'.repeat(41)), { ok: false, code: 'E_NAME_TOO_LONG' })
})

test('敏感路径：密钥目录与 .env 家族全部拦截（大小写不敏感）', () => {
  const blocked = [
    'C:\\Users\\me\\.ssh\\id_rsa',
    'C:\\Users\\me\\.SSH\\config',
    '/home/me/.aws/credentials',
    '/repo/.git/config',
    '/repo/.env',
    '/repo/.env.local',
    'C:\\app\\.ENV.Production',
    '/keys/id_rsa',
    '/keys/id_ed25519'
  ]
  for (const path of blocked) {
    assert.equal(isBlockedSensitivePath(path), true, path)
  }
})

test('敏感路径：模板文件与正常文件放行，不按子串误杀', () => {
  const allowed = [
    '/repo/.env.example',
    '/repo/.env.sample',
    '/repo/my-ssh-notes.md',
    '/repo/docs/credentials-guide.md',
    '/repo/src/main/index.ts'
  ]
  for (const path of allowed) {
    assert.equal(isBlockedSensitivePath(path), false, path)
  }
})

test('文件名 / 父目录：Windows 与 POSIX 都能取', () => {
  assert.equal(fileNameOf('D:\\Project\\PointStudio\\README.md'), 'README.md')
  assert.equal(fileNameOf('/home/me/novel/第一章.md'), '第一章.md')
  assert.equal(parentPathOf('D:\\Project\\PointStudio\\README.md'), 'D:\\Project\\PointStudio')
  assert.equal(parentPathOf('/home/me/novel/第一章.md'), '/home/me/novel')
  assert.equal(parentPathOf('/home/me'), '/home')
})

test('默认忽略项包含版本库、依赖与构建产物', () => {
  for (const item of ['.git', 'node_modules', 'dist', 'out']) {
    assert.ok((DEFAULT_IGNORE_GLOBS as readonly string[]).includes(item), item)
  }
})

test('路径规范化：Windows ADS 与设备命名空间直接拒', () => {
  for (const bad of ['C:\\ws\\.env::$DATA', 'D:\\a::$INDEX_ALLOCATION', '\\\\.\\PhysicalDrive0']) {
    assert.deepEqual(normalizeMountPath(bad), { ok: false, code: 'E_BAD_PATH' }, bad)
  }
})

test('敏感路径：ADS 后缀与尾点/尾空格绕不过黑名单', () => {
  for (const path of [
    'C:\\ws\\.env::$DATA',
    'C:\\ws\\.env.',
    'C:\\ws\\.env   ',
    'C:\\ws\\.ssh\\config',
    'C:\\ws\\docs\\.git.',
    'C:\\ws\\.docker\\config.json',
    '/home/me/.npmrc',
    '/home/me/.netrc',
    '/home/me/credentials.json',
    '/home/me/id_ed25519_sk',
    '/home/me/.ssh2/config'
  ]) {
    assert.equal(isBlockedSensitivePath(path), true, path)
  }
})

test('敏感路径：.env 所有变体默认拦，只放行模板；私钥与 .pem 也拦', () => {
  for (const path of [
    '/r/.env.prod',
    '/r/.env.dev',
    '/r/.env.secret',
    '/r/id_rsa.pub',
    '/r/id_ed25519.pub',
    '/r/cert.pem',
    '/r/key.PEM'
  ]) {
    assert.equal(isBlockedSensitivePath(path), true, path)
  }
  for (const path of ['/r/.env.example', '/r/.env.sample', '/r/.env.template']) {
    assert.equal(isBlockedSensitivePath(path), false, path)
  }
})

test('路径规范化：Windows 正斜杠统一成反斜杠，D:/foo 与 D:\\foo 等价', () => {
  assert.deepEqual(normalizeMountPath('D:/Project/PointStudio'), {
    ok: true,
    value: 'D:\\Project\\PointStudio'
  })
  assert.equal(
    normalizeMountPath('D:/Project/PointStudio').ok &&
      normalizeMountPath('D:\\Project\\PointStudio').ok,
    true
  )
})
