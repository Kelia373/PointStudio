// ai/cli/hookInstall 的契约测试。
//
// 这个模块动的是**用户的配置文件**，所以断言的重点是「只碰自己的」：
// 装的时候不破坏用户已有配置，卸的时候能回到原样。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  HOOK_EVENTS,
  commandCodeSettingsPath,
  hasOurHook,
  isOurHookCommand,
  mergeHooks,
  removeHooks
} from '../hookInstall.ts'

const SCRIPT = '/home/u/.pointstudio/cli-hook.mjs'
const SCRIPT_NAME = 'cli-hook.mjs'

/** 用户自己写的 hook，用来验证我们不动它。 */
function userSettings(): Record<string, unknown> {
  return {
    theme: 'dark',
    hooks: {
      PreToolUse: [
        {
          matcher: 'shell',
          hooks: [{ type: 'command', command: '/home/u/my-guard.sh' }]
        }
      ]
    }
  }
}

test('配置路径落在 ~/.commandcode/settings.json', () => {
  const path = commandCodeSettingsPath('/home/u')
  // 归一化分隔符再判；Windows 上 join 出来是反斜杠，这不算错
  assert.ok(
    path.replace(/\\/g, '/').endsWith('/.commandcode/settings.json'),
    `实际得到 ${path}`
  )
})

test('按脚本名识别自己的 hook，路径风格不同也能认出', () => {
  assert.equal(isOurHookCommand(`node "${SCRIPT}"`, SCRIPT_NAME), true)
  assert.equal(isOurHookCommand('node "C:\\u\\cli-hook.mjs"', SCRIPT_NAME), true)
  assert.equal(isOurHookCommand('node "/x/other.mjs"', SCRIPT_NAME), false)
})

test('安装后每个事件都有我们的 hook', () => {
  const merged = mergeHooks({}, SCRIPT, SCRIPT_NAME)
  for (const spec of HOOK_EVENTS) {
    assert.equal(hasOurHook(merged, spec.eventName, SCRIPT_NAME), true, spec.eventName)
  }
})

test('只带 matcher 的事件才写 matcher', () => {
  const merged = mergeHooks({}, SCRIPT, SCRIPT_NAME)
  const hooks = merged.hooks as Record<string, Array<{ matcher?: string }>>
  // PreToolUse 有 matcher
  assert.equal(hooks.PreToolUse?.[0]?.matcher, 'shell|write|edit')
  // Stop / SessionStart 不能有 matcher——官方文档：写了会导致 hook 永不触发
  assert.equal(hooks.Stop?.[0]?.matcher, undefined)
  assert.equal(hooks.SessionStart?.[0]?.matcher, undefined)
  assert.equal(hooks.PostToolUse?.[0]?.matcher, undefined)
})

test('安装不破坏用户已有配置', () => {
  const merged = mergeHooks(userSettings(), SCRIPT, SCRIPT_NAME)
  // 顶层键保留
  assert.equal(merged.theme, 'dark')
  // 用户自己的 hook 仍在
  const pre = (merged.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>)
    .PreToolUse
  const commands = pre.flatMap((definition) => definition.hooks.map((entry) => entry.command))
  assert.ok(commands.includes('/home/u/my-guard.sh'), '用户自己的 hook 被弄丢了')
  assert.ok(commands.some((command) => command.includes(SCRIPT_NAME)))
})

test('重复安装不会累积重复条目', () => {
  const once = mergeHooks({}, SCRIPT, SCRIPT_NAME)
  const twice = mergeHooks(once, SCRIPT, SCRIPT_NAME)
  const hooks = twice.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>
  for (const spec of HOOK_EVENTS) {
    const ours = (hooks[spec.eventName] ?? []).flatMap((definition) =>
      definition.hooks.filter((entry) => entry.command.includes(SCRIPT_NAME))
    )
    assert.equal(ours.length, 1, `${spec.eventName} 出现了 ${ours.length} 次`)
  }
})

test('卸载能把配置还原成「我们没来过」', () => {
  const merged = mergeHooks(userSettings(), SCRIPT, SCRIPT_NAME)
  const cleaned = removeHooks(merged, SCRIPT_NAME)
  const hooks = cleaned.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>

  // 用户自己的 hook 回到了原样
  const commands = (hooks.PreToolUse ?? []).flatMap((definition) =>
    definition.hooks.map((entry) => entry.command)
  )
  assert.deepEqual(commands, ['/home/u/my-guard.sh'])
  // 我们加的其它三个事件应当整个消失，而不是留空数组
  assert.equal(hooks.PostToolUse, undefined)
  assert.equal(hooks.Stop, undefined)
  assert.equal(hooks.SessionStart, undefined)
  assert.equal(cleaned.theme, 'dark')
})

test('卸载：如果 hooks 里只剩我们的，整个 hooks 键应当消失', () => {
  const merged = mergeHooks({}, SCRIPT, SCRIPT_NAME)
  const cleaned = removeHooks(merged, SCRIPT_NAME)
  assert.equal('hooks' in cleaned, false, '空 hooks 键应当被删掉')
})

test('对没有 hooks 的配置，卸载是安全的空操作', () => {
  const cleaned = removeHooks({ theme: 'dark' }, SCRIPT_NAME)
  assert.deepEqual(cleaned, { theme: 'dark' })
})
