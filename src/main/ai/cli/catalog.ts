// ai/cli/catalog —— 已适配的 CLI 清单。
//
// 每接一个 CLI 就是在这里加一条记录。**这是唯一该改的地方**：
// 启动方式、注入方式、平台差异全部数据化，代码里不出现 `if (agent === 'xxx')`。
//
// 现有适配的取舍：只接 Command Code，因为它是 argv 注入（成本最低的一档），
// 用 6 行配置就能跑通，适合先证明骨架。其他 CLI 按同一张表逐条补。
import type { AgentLaunchConfig } from './types.ts'

/**
 * Command Code。
 *
 * 三个必须写死的细节（都来自实测或官方文档，不是猜的）：
 * 1. 必须带 `--trust`——首启会弹「是否信任此目录」，不关掉它会把注入的文本吃掉。
 * 2. Windows 上只有 .cmd/.ps1 没有 .exe，PTY 要求真正的可执行文件，故 needsWinShim。
 * 3. 原生 Windows 的短别名是 cmdc（cmd 被系统命令壳占用），所以一律用完整名。
 */
export const COMMAND_CODE: AgentLaunchConfig = {
  id: 'command-code',
  detectCmd: 'command-code',
  launchCmd: 'command-code --trust',
  promptInjectionMode: 'argv',
  expectedProcess: 'command-code',
  needsWinShim: true,
  trustFlag: '--trust'
}

/**
 * 反重力（Google Antigravity）。
 *
 * 走 ACP 而不是 PTY：它对外就是标准 stdio JSON-RPC 2.0 服务，
 * 登录、会话、通知都有结构化消息，用 PTY 只能拿到字节流。
 * `detectCmd` 只用于 PATH 探测（`agy`），真正启动要带 `acp` 子命令，
 * 所以两者必须分开写——这是本目录的既有约定。
 */
export const ANTIGRAVITY: AgentLaunchConfig = {
  id: 'antigravity',
  detectCmd: 'agy',
  launchCmd: 'agy acp',
  promptInjectionMode: 'stdin-after-start',
  expectedProcess: 'agy'
}

/** 内置清单。按 id 索引，顺序不重要。 */
export const AGENT_CATALOG: readonly AgentLaunchConfig[] = [COMMAND_CODE, ANTIGRAVITY]

/** 按 id 找一份配置。找不到返回 undefined——调用方必须处理「未适配」这一情况。 */
export function findAgentConfig(id: string): AgentLaunchConfig | undefined {
  return AGENT_CATALOG.find((config) => config.id === id)
}

/** 首期默认使用的 CLI。改成别的只需改这一行。 */
export const DEFAULT_AGENT_ID = COMMAND_CODE.id
