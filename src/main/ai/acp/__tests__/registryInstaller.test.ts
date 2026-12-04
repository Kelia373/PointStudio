// 契约测试：官方 ACP Registry → 自托管安装。
//
// 重点是**拦得住**和**不越界**，而不是「跑通一次下载」：
// 1. 平台映射：官方键是 `windows-x86_64` / `darwin-aarch64` 这种写法，映射错了就装不上；
// 2. SHA-256 不匹配必须在落盘前拦下；
// 3. 坏包（HTML 错误页 / 空文件 / 类型不符）必须拦下；
// 4. 原子落盘：正式目录里只有完整内容，且有 `.install-complete.json`；
// 5. **零第三方客户端路径**：源码里不许出现任何 .orca / antigravity-chat 之类的回退。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import {
  ANTIGRAVITY_REGISTRY_ID,
  INSTALL_MARKER,
  antigravityInstallRoot,
  antigravityVersionDir,
  archiveKindFromUrl,
  compareVersions,
  installAntigravityRuntime,
  listInstalledVersions,
  normalizeBinaryRelPath,
  parseRegistry,
  platformKeyFor,
  readInstallMarker,
  resolvePathRuntime,
  sha256Hex,
  sniffArchiveMagic,
  verifyArchive
} from '../registryInstaller.ts'

/** 一段合法的最小 ZIP 头（解压由 fake extract 负责，不真解）。 */
const FAKE_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('payload-bytes')])
const FAKE_GZIP = Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from('payload-bytes')])

function registryFixture(overrides: { archive?: string; sha256?: string | null; version?: string } = {}) {
  const archive = overrides.archive ?? 'https://dl.google.com/agy/agy-acp-server-1.5.2-windows-x86_64.zip'
  const sha256 = overrides.sha256 === undefined ? sha256Hex(FAKE_ZIP) : overrides.sha256
  return {
    version: '1.0.0',
    agents: [
      { id: 'some-other-agent', name: 'Other', version: '9.9.9', distribution: { npx: {} } },
      {
        id: ANTIGRAVITY_REGISTRY_ID,
        name: 'Google Antigravity',
        version: overrides.version ?? '1.5.2',
        distribution: {
          binary: {
            'windows-x86_64': {
              archive,
              cmd: './agy_acp_server.exe',
              ...(sha256 === null ? {} : { sha256 })
            }
          }
        }
      }
    ]
  }
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-agy-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

function bytesResponse(bytes: Uint8Array): Response {
  // 归一成 ArrayBuffer：TS 7 的 BodyInit 只接受确定缓冲类型。
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Response(buffer, {
    status: 200,
    headers: { 'content-length': String(bytes.byteLength) }
  })
}

test('平台映射：官方用的是 x86_64 / aarch64 写法（不是 x64 / arm64）', () => {
  assert.equal(platformKeyFor('win32', 'x64'), 'windows-x86_64')
  assert.equal(platformKeyFor('win32', 'arm64'), 'windows-aarch64')
  assert.equal(platformKeyFor('darwin', 'arm64'), 'darwin-aarch64')
  assert.equal(platformKeyFor('darwin', 'x64'), 'darwin-x86_64')
  assert.equal(platformKeyFor('linux', 'x64'), 'linux-x86_64')
  assert.equal(platformKeyFor('linux', 'arm64'), 'linux-aarch64')
  // 不支持的组合必须明确返回 null，不能猜一个。
  assert.equal(platformKeyFor('freebsd', 'x64'), null)
  assert.equal(platformKeyFor('win32', 'ia32'), null)
})

test('registry 解析：取 antigravity-acp 且只取当前平台条目', () => {
  const parsed = parseRegistry(registryFixture(), 'windows-x86_64')
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.value.version, '1.5.2')
    assert.equal(parsed.value.entry.binary.cmd, './agy_acp_server.exe')
  }

  const unsupported = parseRegistry(registryFixture(), 'linux-aarch64')
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) {
    assert.equal(unsupported.code, 'E_AGY_PLATFORM_UNSUPPORTED')
  }
})

test('registry 解析：结构异常 / 缺条目 / 版本号不能当目录名 都要拒', () => {
  assert.equal(parseRegistry(null, 'windows-x86_64').ok, false)
  assert.equal(parseRegistry({ agents: 'nope' }, 'windows-x86_64').ok, false)

  const missing = parseRegistry({ agents: [] }, 'windows-x86_64')
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.code, 'E_AGY_NOT_IN_REGISTRY')
  }

  // 版本号会拼进安装目录：`../x` 这种必须在此处就拦下。
  const evil = parseRegistry(registryFixture({ version: '../evil' }), 'windows-x86_64')
  assert.equal(evil.ok, false)
  if (!evil.ok) {
    assert.equal(evil.code, 'E_AGY_REGISTRY_SHAPE')
  }

  // 非 https 的 archive 不许下载。
  const insecure = parseRegistry(
    registryFixture({ archive: 'http://evil.example/x.zip' }),
    'windows-x86_64'
  )
  assert.equal(insecure.ok, false)
})

test('cmd → 相对路径：挡掉绝对路径与目录穿越', () => {
  assert.equal(normalizeBinaryRelPath('./agy_acp_server.exe'), 'agy_acp_server.exe')
  assert.equal(normalizeBinaryRelPath('./bin\\devin.exe'), 'bin/devin.exe')
  assert.equal(normalizeBinaryRelPath('agy'), 'agy')
  assert.equal(normalizeBinaryRelPath('/usr/bin/agy'), null)
  assert.equal(normalizeBinaryRelPath('C:\\Tools\\agy.exe'), null)
  assert.equal(normalizeBinaryRelPath('../agy'), null)
  assert.equal(normalizeBinaryRelPath('./'), null)
})

test('魔数嗅探：ZIP / GZIP / 其它', () => {
  assert.equal(sniffArchiveMagic(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), 'zip')
  assert.equal(sniffArchiveMagic(Buffer.from([0x1f, 0x8b, 0x08, 0x00])), 'gzip')
  assert.equal(sniffArchiveMagic(Buffer.from('<html>')), 'unknown')
  assert.equal(sniffArchiveMagic(Buffer.from([])), 'unknown')
})

test('扩展名 → 期望容器类型', () => {
  assert.equal(archiveKindFromUrl('https://x/a.zip'), 'zip')
  assert.equal(archiveKindFromUrl('https://x/a.tar.gz'), 'gzip')
  assert.equal(archiveKindFromUrl('https://x/a.tgz'), 'gzip')
  assert.equal(archiveKindFromUrl('https://x/a.bin'), 'unknown')
})

test('SHA-256 不匹配：在落盘前拦下，且不留下安装目录', async () => {
  await withDir(async (dir) => {
    const result = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) => {
          const url = String(input)
          return url.includes('registry.json')
            ? jsonResponse(registryFixture({ sha256: 'f'.repeat(64) }))
            : bytesResponse(FAKE_ZIP)
        }) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async () => undefined,
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })

    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_CHECKSUM_MISMATCH')
    }
    assert.equal(existsSync(antigravityVersionDir(dir, '1.5.2')), false, '校验失败不该留下安装目录')
    const rootEntries = await readdir(antigravityInstallRoot(dir)).catch(() => [])
    assert.deepEqual(rootEntries, [], '临时目录也要清干净')
  })
})

test('坏包拦截：HTML 错误页与空文件都装不进去', async () => {
  await withDir(async (dir) => {
    const html = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) =>
          String(input).includes('registry.json')
            ? jsonResponse(registryFixture({ sha256: null }))
            : new Response('<html>blocked by proxy</html>', { status: 200 })) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async () => undefined,
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })
    assert.equal(html.ok, false)
    if (!html.ok) {
      assert.equal(html.code, 'E_AGY_BAD_ARCHIVE')
    }

    const empty = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) =>
          String(input).includes('registry.json')
            ? jsonResponse(registryFixture({ sha256: null }))
            : bytesResponse(new Uint8Array(0))) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async () => undefined,
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })
    assert.equal(empty.ok, false)
    if (!empty.ok) {
      assert.equal(empty.code, 'E_AGY_EMPTY_ARCHIVE')
    }
  })
})

test('verifyArchive：类型不符要拒（扩展名说是 zip，实际是 gzip）', () => {
  const mismatched = verifyArchive({
    bytes: FAKE_GZIP,
    expectedSha256: null,
    expectedKind: 'zip'
  })
  assert.equal(mismatched.ok, false)
  if (!mismatched.ok) {
    assert.equal(mismatched.code, 'E_AGY_BAD_ARCHIVE')
  }

  const ok = verifyArchive({ bytes: FAKE_ZIP, expectedSha256: sha256Hex(FAKE_ZIP), expectedKind: 'zip' })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.sha256, createHash('sha256').update(FAKE_ZIP).digest('hex'))
  }
})

test('原子落盘：解压到临时目录、rename 成正式目录、写入安装标记', async () => {
  await withDir(async (dir) => {
    const extractCalls: string[] = []
    const result = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) =>
          String(input).includes('registry.json')
            ? jsonResponse(registryFixture())
            : bytesResponse(FAKE_ZIP)) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T01:02:03.000Z',
        extract: async (_archivePath, destDir) => {
          extractCalls.push(destDir)
          // 模拟解压出可执行文件。
          await mkdir(join(destDir), { recursive: true })
          await writeFile(join(destDir, 'agy_acp_server.exe'), 'MZ fake binary', { mode: 0o755 })
        },
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })

    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.version, '1.5.2')
      assert.equal(result.verified, true)
      assert.equal(result.sha256, sha256Hex(FAKE_ZIP))
    }

    // 解压发生在临时目录，不是正式目录。
    assert.equal(extractCalls.length, 1)
    assert.match(extractCalls[0]!, /\.staging-/)

    const versionDir = antigravityVersionDir(dir, '1.5.2')
    assert.equal(existsSync(join(versionDir, 'agy_acp_server.exe')), true)

    const markerRaw = JSON.parse(await readFile(join(versionDir, INSTALL_MARKER), 'utf8')) as {
      version: string
      sha256: string
      binaryRelPath: string
      args: string[]
      installedAt: string
    }
    assert.equal(markerRaw.version, '1.5.2')
    assert.equal(markerRaw.sha256, sha256Hex(FAKE_ZIP))
    assert.equal(markerRaw.binaryRelPath, 'agy_acp_server.exe')
    assert.deepEqual(markerRaw.args, [])
    assert.equal(markerRaw.installedAt, '2026-12-04T01:02:03.000Z')

    // 临时目录不留残留。
    const rootEntries = await readdir(antigravityInstallRoot(dir))
    assert.deepEqual(rootEntries, ['1.5.2'])

    // 重新读回标记（readInstallMarker 与写入必须对称）。
    const marker = await readInstallMarker(versionDir)
    assert.equal(marker?.version, '1.5.2')
    assert.equal(marker?.binaryRelPath, 'agy_acp_server.exe')
  })
})

test('验活失败仍算安装成功，但 verified=false 且带回原因', async () => {
  await withDir(async (dir) => {
    const result = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) =>
          String(input).includes('registry.json')
            ? jsonResponse(registryFixture())
            : bytesResponse(FAKE_ZIP)) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async (_archivePath, destDir) => {
          await writeFile(join(destDir, 'agy_acp_server.exe'), 'MZ', { mode: 0o755 })
        },
        probe: async () => ({ ok: false, message: '缺少运行库' }),
        execPath: 'node'
      }
    })
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.verified, false)
      assert.equal(result.probeMessage, '缺少运行库')
    }
  })
})

test('解压后找不到可执行文件：报 E_AGY_BINARY_MISSING 且清掉临时目录', async () => {
  await withDir(async (dir) => {
    const result = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async (input: string | URL | Request) =>
          String(input).includes('registry.json')
            ? jsonResponse(registryFixture())
            : bytesResponse(FAKE_ZIP)) as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async () => undefined,
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_BINARY_MISSING')
    }
    const rootEntries = await readdir(antigravityInstallRoot(dir)).catch(() => [])
    assert.deepEqual(rootEntries, [])
  })
})

test('registry 拉取失败：报 E_AGY_REGISTRY_FETCH，不抛', async () => {
  await withDir(async (dir) => {
    const result = await installAntigravityRuntime({
      userDataDir: dir,
      deps: {
        fetchImpl: (async () =>
          new Response('nope', { status: 503 })) as unknown as typeof fetch,
        platformKey: 'windows-x86_64',
        now: () => '2026-12-04T00:00:00.000Z',
        extract: async () => undefined,
        probe: async () => ({ ok: true }),
        execPath: 'node'
      }
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'E_AGY_REGISTRY_FETCH')
      assert.match(result.message, /503/)
    }
  })
})

test('版本排序：按数字段比较，1.10.0 排在 1.9.0 之后', () => {
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0)
  assert.ok(compareVersions('1.5.2', '1.5.10') < 0)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.deepEqual(['1.9.0', '1.10.0', '1.5.2'].sort(compareVersions), ['1.5.2', '1.9.0', '1.10.0'])
})

test('已安装版本列表：忽略隐藏目录（.staging-*）', async () => {
  await withDir(async (dir) => {
    const root = antigravityInstallRoot(dir)
    await mkdir(join(root, '1.5.2'), { recursive: true })
    await mkdir(join(root, '.staging-1.5.2-1'), { recursive: true })
    await mkdir(join(root, '1.9.0'), { recursive: true })

    assert.deepEqual(await listInstalledVersions(dir), ['1.5.2', '1.9.0'])
  })
})

test('PATH 探测：只在给定 PATH 里找，不碰任何第三方客户端目录', () => {
  const env = { PATH: join('C:', 'fake-bin') + ';' + join('C:', 'other'), PATHEXT: '.EXE;.CMD' }
  // 不存在的目录 → null；这条用例同时证明它没有回退到写死的路径。
  assert.equal(resolvePathRuntime('agy-that-does-not-exist', 'win32', env), null)
  assert.equal(resolvePathRuntime('agy', 'win32', { PATH: '' }), null)
})

test('零第三方客户端路径守卫：源码里不许出现 orca / antigravity-chat 之类的回退', async () => {
  const sources = [
    '../jsonRpcClient.ts',
    '../registryInstaller.ts',
    '../browserShim.ts',
    '../antigravityEnv.ts',
    '../authFlow.ts',
    '../../../services/antigravityService.ts',
    '../../../services/antigravitySecrets.ts',
    '../../../ipc/antigravity.ts'
  ]
  const forbidden = [/\.orca\b/i, /APPDATA[^'"]*orca/i, /antigravity-chat/i, /orca-chat/i, /%APPDATA%/i]
  for (const relative of sources) {
    const text = await readFile(new URL(relative, import.meta.url), 'utf8')
    for (const pattern of forbidden) {
      assert.doesNotMatch(text, pattern, `${relative} 出现了第三方客户端路径痕迹：${pattern}`)
    }
  }
})

test('零第三方客户端路径守卫：安装目录只落在 userData 下', async () => {
  await withDir(async (dir) => {
    const root = antigravityInstallRoot(dir)
    assert.ok(root.startsWith(dir), '安装根目录必须位于 userData 内')
    assert.ok(root.includes(join('agent-runtimes', 'antigravity')))
  })
})
