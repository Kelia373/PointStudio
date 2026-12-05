// 契约测试：登录垫片（browser-shim）。
//
// 这里守的是「反重力登录卡在正在启动运行时」的三个真因，每一个都对应一次真机取证：
// 1. 垫片必须是 CommonJS —— `.mjs` 会被按 ESM 解析，`require` 直接 ReferenceError；
// 2. Windows 的 `BROWSER` 必须能把含 `&` 的 OAuth URL **完整**送进垫片 ——
//    走 `cmd.exe` 时 `&` 会被当成命令分隔符，URL 只剩 `?response_type=code`；
// 3. 回环 HTTP 失败时垫片落盘的事件文件必须真的被读走，stderr 里的授权链接必须能抠出来。
//
// 这些用例刻意跑真实进程 / 真实 HTTP，不用 mock：mock 只能证明「我以为的调用方式」，
// 而这条链路出问题的地方恰恰是「shell 怎么切参数」这种 mock 掉就看不见的细节。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  LEGACY_SHIM_SCRIPT_NAME,
  SHIM_SCRIPT_NAME,
  BrowserUrlReceiver,
  buildBrowserCommand,
  buildShimScriptSource,
  buildUnixWrapper,
  buildWindowsWrapper,
  drainBrowserInbox,
  ensureBrowserShim,
  extractAuthUrlFromStderr,
  extractAuthUrlsFromText,
  isAllowedAuthUrl
} from '../browserShim.ts'

/** 一份形态与真实 Google OAuth 一致的 URL：多个 `&`、多个参数。 */
const OAUTH_URL =
  'https://accounts.google.com/o/oauth2/v2/auth?response_type=code' +
  '&client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com' +
  '&redirect_uri=http%3A%2F%2F127.0.0.1%3A4809%2F' +
  '&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email' +
  '&state=HAP3xnAa1zHJ8MACSf8Bujav3CWrIg' +
  '&code_challenge=bDcr0Dhtk6cURLdDC-nVoj3AHDMr3nHWcICH72kdshM' +
  '&code_challenge_method=S256&access_type=offline&prompt=consent'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pointstudio-shim-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * 按 Python `webbrowser` 的口径切分 BROWSER 值。
 *
 * `webbrowser.get()` 对含 `%s` 的值做 `shlex.split` 后 `Popen(list)`，
 * 所以「BROWSER 值能不能保住 URL」等价于「这段字符串切出来是不是干净的 argv」。
 * 这里实现 POSIX shlex 的一个子集（引号成组、反斜杠在引号内保留），
 * 足以判定我们生成的形态。
 */
function splitLikePythonShlex(value: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else if (char === '\\' && quote === '"' && index + 1 < value.length) {
        // shlex 在双引号里只对 \ " $ ` 转义，其余反斜杠原样保留（Windows 路径靠这条）。
        const next = value[index + 1]!
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next
          index += 1
        } else {
          current += char
        }
      } else {
        current += char
      }
      started = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (char === ' ' || char === '\t') {
      if (started) {
        out.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (started) {
    out.push(current)
  }
  return out
}

// ---------------------------------------------------------------- 真因 1：CommonJS

test('垫片必须是 CommonJS：脚本用 require，且文件名是 .cjs 不是 .mjs', async () => {
  const source = buildShimScriptSource()
  assert.match(source, /require\('node:http'\)/, '垫片要用 CommonJS 的 require')
  assert.doesNotMatch(source, /^\s*import\s/m, '不能混入 ESM import（.cjs 里会语法错）')
  assert.equal(SHIM_SCRIPT_NAME, 'browser-shim.cjs')
  assert.equal(LEGACY_SHIM_SCRIPT_NAME, 'browser-shim.mjs')

  await withTempDir(async (dir) => {
    const paths = await ensureBrowserShim(dir, { platform: 'win32', execPath: 'C:\\App\\electron.exe' })
    assert.ok(paths.script.endsWith('.cjs'), `垫片路径必须是 .cjs：${paths.script}`)
    // 旧版 ESM 垫片必须被清掉：留着只会让下一次排查看错文件。
    const legacyPath = join(paths.dir, LEGACY_SHIM_SCRIPT_NAME)
    await assert.rejects(readFile(legacyPath, 'utf8'), '旧版 .mjs 垫片必须被删除')
  })
})

test('真跑一次垫片：URL 原样写进事件文件（含全部 & 参数）', async () => {
  await withTempDir(async (dir) => {
    const paths = await ensureBrowserShim(dir, { platform: 'win32', execPath: process.execPath })

    // 用与 BROWSER 相同的脚本、真实的 argv 直传（不经 shell）跑一遍。
    await runProcess(process.execPath, [paths.script, OAUTH_URL], {
      POINTSTUDIO_BROWSER_SHIM_INBOX: paths.inboxDir,
      POINTSTUDIO_BROWSER_SHIM_ENDPOINT: ''
    })

    const received = await drainBrowserInbox(paths.inboxDir)
    assert.deepEqual(received, [OAUTH_URL], '垫片必须把完整 URL 落盘')
    // 按 `&` 段数比对：只看前缀相等会漏掉「后面全被截断」这种最常见的坏法。
    assert.equal(received[0]?.split('&').length, OAUTH_URL.split('&').length)
  })
})

// ---------------------------------------------------------------- 真因 2：BROWSER 形态

test('Windows 的 BROWSER 是「exe + 脚本 + %s」：按 Python 口径切出来是干净 argv', () => {
  const command = buildBrowserCommand('win32', 'C:\\Program Files\\PointStudio\\PointStudio.exe', 'C:\\data\\browser-shim.cjs')
  // 必须是带 %s 的命令行，不能只是一个 .cmd 路径——
  // 指向 .cmd 时 Python 会走 cmd.exe /c，URL 里的 & 被当命令分隔符切开。
  assert.equal(command, '"C:\\Program Files\\PointStudio\\PointStudio.exe" "C:\\data\\browser-shim.cjs" %s')
  assert.doesNotMatch(command, /\.cmd/, 'BROWSER 不能指向 .cmd')

  // Python 的口径：切三段，%s 独立成段，再由它替换成 URL。
  const parts = splitLikePythonShlex(command)
  assert.equal(parts.length, 3, `切出来必须是 3 段，实际 ${JSON.stringify(parts)}`)
  assert.equal(parts[0], 'C:\\Program Files\\PointStudio\\PointStudio.exe')
  assert.equal(parts[1], 'C:\\data\\browser-shim.cjs')
  assert.equal(parts[2], '%s')

  // 真的按 Python 的方式拼 argv 再起进程：URL 必须一个字符都不少。
  const argv = parts.map((part) => part.replace('%s', OAUTH_URL))
  assert.deepEqual(argv.slice(2), [OAUTH_URL])
})

test('非 Windows 的 BROWSER 指向 .sh 脚本（靠 shebang + "$@" 保参数）', () => {
  const command = buildBrowserCommand('darwin', '/Applications/PointStudio.app/Contents/MacOS/PointStudio', '/data/browser-shim.cjs')
  assert.equal(command, '/data/browser-shim.cjs')
  assert.doesNotMatch(command, /%s/, '非 Windows 不需要 %s：脚本自己收参数')
})

test('真跑一次 BROWSER 形态：多个 & 的 URL 一字不差送到 BrowserUrlReceiver', async () => {
  await withTempDir(async (dir) => {
    const paths = await ensureBrowserShim(dir, { platform: 'win32', execPath: process.execPath })
    const received: string[] = []
    const receiver = new BrowserUrlReceiver({ onUrl: (url) => received.push(url) })
    const endpoint = await receiver.start()

    try {
      // 完全按 Python 的做法：切 BROWSER → 把 %s 换成 URL → argv 直传（不经 shell）。
      const parts = splitLikePythonShlex(
        buildBrowserCommand('win32', process.execPath, paths.script)
      )
      const argv = parts.map((part) => part.replace('%s', OAUTH_URL))

      await runProcess(argv[0]!, argv.slice(1), {
        POINTSTUDIO_BROWSER_SHIM_ENDPOINT: endpoint,
        POINTSTUDIO_BROWSER_SHIM_INBOX: paths.inboxDir
      })

      assert.equal(received.length, 1, '回环端点必须收到一次回调')
      assert.equal(received[0], OAUTH_URL, 'URL 必须完整，不能被 & 截断')
      // 关键断言：参数个数与内容都要对上，而不只是「前缀相同」。
      assert.equal(received[0]!.includes('&prompt=consent'), true, '尾部参数丢了就是被截断')
    } finally {
      await receiver.stop()
    }
  })
})

test('Windows 包装器用 "%~1"：会自己加引号的调用方也能保住 &', () => {
  const wrapper = buildWindowsWrapper('C:\\App\\PointStudio.exe', 'C:\\data\\browser-shim.cjs')
  assert.match(wrapper, /ELECTRON_RUN_AS_NODE=1/)
  assert.match(wrapper, /"%~1"/, '.cmd 必须用 "%~1"，不能是裸 %*')
  assert.doesNotMatch(wrapper, /%\*/, '裸 %* 会把 & 交回 cmd 解析')

  const unix = buildUnixWrapper('/opt/PointStudio', '/data/browser-shim.cjs')
  assert.match(unix, /^#!\/bin\/sh/)
  assert.match(unix, /ELECTRON_RUN_AS_NODE=1/)
  assert.match(unix, /"\$@"/)
})

// ---------------------------------------------------------------- 真因 3：inbox 与 stderr 兜底

test('inbox 兜底：读出所有 URL 并清空，坏文件与半截文件安全丢弃', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'browser-1-a.json'), JSON.stringify({ url: OAUTH_URL }), 'utf8')
    await writeFile(join(dir, 'browser-2-b.json'), JSON.stringify({ url: 'https://x.test/second' }), 'utf8')
    await writeFile(join(dir, 'broken.json'), '{"url": "https://x.te', 'utf8')
    await writeFile(join(dir, 'not-json.txt'), 'ignore me', 'utf8')

    const urls = await drainBrowserInbox(dir)
    assert.equal(urls.length, 2, '只收合法 JSON 里的 url')
    assert.ok(urls.includes(OAUTH_URL))

    // 清空过：第二拍不该重复打开同一个链接。
    assert.deepEqual(await drainBrowserInbox(dir), [])
  })
})

test('inbox 兜底：目录不存在时返回空数组，不抛', async () => {
  assert.deepEqual(await drainBrowserInbox(join(tmpdir(), 'pointstudio-no-such-inbox-xyz')), [])
})

test('stderr 提取：运行时那句「Open the following link」里的 URL 能完整取出', () => {
  const line = `Open the following link to authenticate the ACP server: ${OAUTH_URL}`
  assert.equal(extractAuthUrlFromStderr(line), OAUTH_URL)
  // 末尾带标点也要剥掉（日志行常以句号/右括号收尾）。
  assert.equal(extractAuthUrlFromStderr(`${OAUTH_URL}.`), OAUTH_URL)
  assert.equal(extractAuthUrlFromStderr(`(${OAUTH_URL})`), OAUTH_URL)
})

test('stderr 提取：白名单外的一律不返回，不把任意链接交给系统浏览器', () => {
  // file: / javascript: / 任意 http 主机都不行。
  assert.equal(extractAuthUrlFromStderr('see file:///C:/secret.txt'), null)
  assert.equal(extractAuthUrlFromStderr('open http://192.168.1.10/admin'), null)
  assert.equal(extractAuthUrlFromStderr('javascript:alert(1)'), null)
  assert.equal(extractAuthUrlFromStderr(''), null)
  assert.equal(extractAuthUrlFromStderr('no url here'), null)
  // 本机回环的 http 回调是合法的。
  assert.equal(extractAuthUrlFromStderr('cb http://127.0.0.1:4809/'), 'http://127.0.0.1:4809/')
})

test('stderr 提取：一块日志里有多条时全给出去（调用方去重）', () => {
  const text = `I1204 log line\nOpen the following link: ${OAUTH_URL}\nother https://example.com/x\n`
  const urls = extractAuthUrlsFromText(text)
  assert.equal(urls.length, 2)
  assert.equal(urls[0], OAUTH_URL)
  assert.equal(urls[1], 'https://example.com/x')
  // 同一个 URL 出现两次只算一个。
  assert.equal(extractAuthUrlsFromText(`${OAUTH_URL} ${OAUTH_URL}`).length, 1)
})

test('白名单本身：https 任意主机、http 只认本机回环', () => {
  assert.equal(isAllowedAuthUrl('https://accounts.google.com/o/oauth2'), true)
  assert.equal(isAllowedAuthUrl('http://127.0.0.1:4809/'), true)
  assert.equal(isAllowedAuthUrl('http://localhost:4809/'), true)
  assert.equal(isAllowedAuthUrl('http://evil.test/cb'), false)
  assert.equal(isAllowedAuthUrl('file:///C:/x'), false)
  assert.equal(isAllowedAuthUrl('not a url'), false)
})

// ---------------------------------------------------------------- 辅助

/** 起一个短命子进程并等它结束；超时强杀，避免测试挂死。 */
function runProcess(
  command: string,
  args: readonly string[],
  env: Record<string, string>
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: { ...process.env, ...env },
      windowsHide: true,
      // 默认继承的环境里可能有 ELECTRON_RUN_AS_NODE：这里用的就是 node 本体，
      // 不需要它；带着反而会让某些 Electron 二进制行为不一致。
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stderr = ''
    child.stderr?.setEncoding?.('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`子进程超时：${command} ${args.join(' ')}`))
    }, 20_000)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`子进程退出码 ${code}：${stderr.slice(0, 400)}`))
    })
  })
}
