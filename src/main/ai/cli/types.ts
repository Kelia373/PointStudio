// ai/cli/types —— CLI 引擎的类型契约。
//
// CLI 是「别人的程序」：随时改版、会崩、会不打印任何东西就退出。
// 这个文件只描述我们**能观察到**的东西，不描述我们希望的——观察不到的能力不写在这里。
// 本文件禁止 import electron / node-pty / react，也不做 IO。

/** 提示词怎么送进 CLI。档位越靠前越省事，选最靠前的可用档。 */
export type PromptInjectionMode =
  | 'argv'
  | 'flag-prompt'
  | 'flag-prompt-interactive'
  | 'flag-interactive'
  | 'stdin-after-start'
  | 'hermes-query'

export const PROMPT_INJECTION_MODES: readonly PromptInjectionMode[] = [
  'argv',
  'flag-prompt',
  'flag-prompt-interactive',
  'flag-interactive',
  'stdin-after-start',
  'hermes-query'
]

/**
 * 一次投递的结果。**不是布尔。**
 *
 * 原因（来自同类产品用血的教训总结）：往 PTY 里写字节，只证明「交出去了」，
 * 不证明「被吃进去了」。用 boolean 的话，调用方会把 true 当「已送达」，
 * 进而产生一批「说了但没生效」的幽灵状态——这是最难排查的失败模式。
 */
export type PromptDisposal =
  /** 我们自己的日志确认收到了（走结构化通道才有，PTY 拿不到）。 */
  | 'journaled'
  /** 写进 PTY 了，但无法确认 CLI 是否接收。 */
  | 'handed-to-terminal'
  /** 应该送出去了，但没有证据。崩溃恢复时按此存，避免重复投递。 */
  | 'unconfirmed'
  /** 明确没送：进程已退出、参数不合法、或者被取消。 */
  | 'not-delivered'

export const PROMPT_DISPOSALS: readonly PromptDisposal[] = [
  'journaled',
  'handed-to-terminal',
  'unconfirmed',
  'not-delivered'
]

/** 一个 CLI 的适配数据。每接一个 CLI，就是填一份这个结构。 */
export interface AgentLaunchConfig {
  /** 稳定标识，用于日志与配置键，不参与业务分支。 */
  readonly id: string
  /** 用来在 PATH 上探测它是否存在。 */
  readonly detectCmd: string
  /** 实际启动用的命令行。可以带固定参数（如 `--trust`）。 */
  readonly launchCmd: string
  /** 提示词怎么送进去。 */
  readonly promptInjectionMode: PromptInjectionMode
  /** 拿什么证据证明前台跑的是它（进程名会随包装器变化，故与 detectCmd 分开）。 */
  readonly expectedProcess: string
  /**
   * Windows 下是否必须解析到 `.cmd` / `.bat` 垫片。
   * 原生 Windows 上多数 npm 全局包只有 .cmd 没有 .exe，
   * 而 PTY 在 Windows 要求真正的可执行文件——不解析就会报「Cannot create process」。
   */
  readonly needsWinShim?: boolean
  /** 首次启动会弹「信任此目录」菜单时，用这个参数跳过它，否则它会把注入的文本吃掉。 */
  readonly trustFlag?: string
}

/** CLI 进程当前处在什么状态。用状态而非布尔，因为「正在启动」与「已退出」需要不同处理。 */
export type CliProcessState = 'starting' | 'running' | 'exiting' | 'exited'

/** 一次运行结束的原因。调用方据此决定是重试、上报还是静默收尾。 */
export type CliExitReason =
  /** CLI 自己正常结束。 */
  | 'exited'
  /** 我们主动停止的。 */
  | 'stopped'
  /** 启动阶段就失败了（找不到程序、无权限等）。 */
  | 'spawn-failed'

export interface CliExitInfo {
  /** 真实的退出码；启动失败时为 null。 */
  code: number | null
  reason: CliExitReason
  /**
   * 是否已确认进程真的死了。
   * false 意味着「它可能还活着但我们看不到」——调用方此时不应清理它的产物。
   */
  verified: boolean
}

/**
 * 从 CLI 侧收到的反向事件。
 *
 * 只有 hook 通道能提供这些；纯 PTY 拿不到语义，只能拿到字节流。
 * 字段尽量少：CLI 的 hook payload 会随版本变化，我们只取稳定且必需的部分。
 */
export interface CliHookEvent {
  /** 事件名，如 PreToolUse / PostToolUse / Stop / SessionStart。 */
  event: string
  /** 工具名（仅工具类事件有）。 */
  toolName?: string
  /** 工具参数（仅工具类事件有）。已裁剪，不保证完整。 */
  toolInput?: Record<string, unknown>
  /** 会话标识，用于把事件归到某次运行。 */
  sessionId?: string
  /** 工作目录，用于确认事件确实来自我们启动的那个。 */
  cwd?: string
}

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** 校验一份配置是否可用。配置是手写的，所以必须有机械校验，不能靠读代码。 */
export function validateAgentLaunchConfig(config: AgentLaunchConfig): Validation<AgentLaunchConfig> {
  const errors: string[] = []

  if (!config.id || !/^[a-z][a-z0-9-]*$/.test(config.id)) {
    errors.push('E_CLI_BAD_ID')
  }
  if (!config.detectCmd.trim()) {
    errors.push('E_CLI_BAD_DETECT_CMD')
  }
  if (!config.launchCmd.trim()) {
    errors.push('E_CLI_BAD_LAUNCH_CMD')
  }
  if (!PROMPT_INJECTION_MODES.includes(config.promptInjectionMode)) {
    errors.push('E_CLI_BAD_INJECTION_MODE')
  }
  if (!config.expectedProcess.trim()) {
    errors.push('E_CLI_BAD_EXPECTED_PROCESS')
  }

  return errors.length === 0 ? { ok: true, value: config } : { ok: false, errors }
}
