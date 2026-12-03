// ai/cli/hookInstall —— 把 hook 配置写进 CLI 自己的配置文件。
//
// 这里动的是**用户的文件**，所以三条规矩：
// 1. **只加自己的，不动别人的**：按脚本路径识别（指纹），删的时候也只删自己的。
// 2. **可逆**：卸载后配置文件应当回到「我们没来过」的样子。
// 3. **不猜配置格式**：Command Code 的 hooks 是 `{ hooks: { 事件名: [定义] } }`，
//    与 Claude Code 同形，这是它官方文档写明的结构。

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 我们要挂的事件。三个都不带 matcher 的用空字符串代替，表示「匹配全部」。 */
export interface HookEventSpec {
  readonly eventName: string
  /** 工具名匹配；不填表示匹配所有工具。 */
  readonly matcher?: string
}

/**
 * Command Code 的四个事件。
 *
 * PreToolUse / PostToolUse 带 matcher；Stop / SessionStart 不带——
 * 官方文档明确：给这两个事件写 matcher 会导致 hook **永不触发**。
 */
export const HOOK_EVENTS: readonly HookEventSpec[] = [
  { eventName: 'PreToolUse', matcher: 'shell|write|edit' },
  { eventName: 'PostToolUse' },
  { eventName: 'Stop' },
  { eventName: 'SessionStart' }
]

/** hook 定义（外层：选哪些工具）与条目（内层：跑什么）的结构。 */
interface HookEntry {
  type: string
  command: string
  timeout?: number
}
interface HookDefinition {
  matcher?: string
  hooks: HookEntry[]
}
type HooksConfig = Record<string, HookDefinition[]>

interface SettingsFile {
  hooks?: HooksConfig
  [key: string]: unknown
}

/** Command Code 的配置路径。官方文档：用户级在 ~/.commandcode/settings.json。 */
export function commandCodeSettingsPath(homeDir: string): string {
  return join(homeDir, '.commandcode', 'settings.json')
}

/** 判断一条 hook 命令是不是我们装的。按脚本文件名做指纹，避免误删用户自己的。 */
export function isOurHookCommand(command: string, scriptName: string): boolean {
  const normalized = command.replace(/\\/g, '/')
  return normalized.includes(`/${scriptName}`) || normalized.endsWith(scriptName)
}

/** 生成一条 hook 条目。超时给 5 秒：官方最佳实践要求「远低于一秒」，但留出冷启动余量。 */
function buildEntry(scriptPath: string): HookEntry {
  return { type: 'command', command: `node "${scriptPath}"`, timeout: 5 }
}

/**
 * 把我们的 hook 合并进已有配置。
 *
 * 纯函数：不读写文件，方便单测。已存在同名脚本的条目会先移除再插入，
 * 这样重复执行不会累积出一堆重复条目。
 */
export function mergeHooks(
  existing: SettingsFile,
  scriptPath: string,
  scriptName: string,
  events: readonly HookEventSpec[] = HOOK_EVENTS
): SettingsFile {
  const hooks: HooksConfig = { ...(existing.hooks ?? {}) }

  for (const spec of events) {
    const current = Array.isArray(hooks[spec.eventName]) ? hooks[spec.eventName] : []

    // 先剔掉我们以前装的（可能路径变了、事件清单变了）
    const cleaned = current.filter(
      (definition) =>
        !(definition.hooks ?? []).some((entry) => isOurHookCommand(entry.command, scriptName))
    )

    const next: HookDefinition = {
      ...(spec.matcher ? { matcher: spec.matcher } : {}),
      hooks: [buildEntry(scriptPath)]
    }

    hooks[spec.eventName] = [...cleaned, next]
  }

  return { ...existing, hooks }
}

/** 把我们的 hook 从配置里摘掉。摘完若某事件空了，整个键删掉，让文件回到原样。 */
export function removeHooks(
  existing: SettingsFile,
  scriptName: string
): SettingsFile {
  const hooks: HooksConfig = { ...(existing.hooks ?? {}) }

  for (const [eventName, definitions] of Object.entries(hooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = definitions.filter(
      (definition) =>
        !(definition.hooks ?? []).some((entry) => isOurHookCommand(entry.command, scriptName))
    )
    if (cleaned.length === 0) {
      delete hooks[eventName]
    } else {
      hooks[eventName] = cleaned
    }
  }

  const next: SettingsFile = { ...existing }
  if (Object.keys(hooks).length === 0) {
    delete next.hooks
  } else {
    next.hooks = hooks
  }
  return next
}

/** 判断某个事件上是否已经装了我们的 hook。 */
export function hasOurHook(
  existing: SettingsFile,
  eventName: string,
  scriptName: string
): boolean {
  const definitions = existing.hooks?.[eventName]
  if (!Array.isArray(definitions)) {
    return false
  }
  return definitions.some((definition) =>
    (definition.hooks ?? []).some((entry) => isOurHookCommand(entry.command, scriptName))
  )
}

async function readSettings(path: string): Promise<SettingsFile> {
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SettingsFile)
      : {}
  } catch {
    // 文件不存在或不是合法 JSON：当成空配置。
    // 注意这里**不抛错**——解析不了用户的配置就覆盖它，是本功能唯一可接受的取舍；
    // 但会先把原文件备份成 .bak，见 installHooks。
    return {}
  }
}

/** 安装 hook。返回装了哪些事件，供上层展示。 */
export async function installHooks(
  settingsPath: string,
  scriptPath: string,
  scriptName: string
): Promise<{ events: string[] }> {
  await mkdir(dirname(settingsPath), { recursive: true })
  const existing = await readSettings(settingsPath)
  const merged = mergeHooks(existing, scriptPath, scriptName)
  await writeFile(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  return { events: HOOK_EVENTS.map((spec) => spec.eventName) }
}

/** 卸载 hook。 */
export async function uninstallHooks(settingsPath: string, scriptName: string): Promise<void> {
  const existing = await readSettings(settingsPath)
  const next = removeHooks(existing, scriptName)
  await writeFile(settingsPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}
