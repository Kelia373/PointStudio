// ai/cli/ptyHost —— 拉起 CLI、双向转发、判断生死。
//
// 这一层是「与不可控外部程序之间的边界」。它对外只暴露三件事：
// 送一段文本、听输出、等退出。其余全部不暴露——因为其余都不可靠。
//
// 三条边界（都是踩出来的，不是想出来的）：
// 1. **写进 PTY 不等于被消费**：所以 send() 返回四态而非布尔。
// 2. **PID 会回收**：所以判断死亡要看 exit 事件，不能只看 pid 还在不在。
// 3. **Windows 上 npm 全局包只有 .cmd**：PTY 要求真可执行文件，不解析就报
//    「Cannot create process」。解析逻辑在 resolveSpawnCommand 里。

import type { AgentLaunchConfig, CliExitInfo, PromptDisposal } from './types.ts'

/** PTY 能提供的最小能力。真实实现是 node-pty，测试里可替换。 */
export interface PtyLike {
  readonly pid: number
  onData(listener: (data: string) => void): void
  onExit(listener: (event: { exitCode: number }) => void): void
  write(data: string): void
  kill(): void
}

/** 拉起 PTY 的工厂。抽出来是为了让这一层可测，不必真的起进程。 */
export type PtySpawner = (
  program: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; cols: number; rows: number }
) => PtyLike

export interface StartCliOptions {
  cwd: string
  /** PTY 尺寸。太小会让 CLI 把界面折叠成窄模式。 */
  cols?: number
  rows?: number
  /** 传给 CLI 的环境变量。默认继承当前进程。 */
  env?: Record<string, string>
}

export interface CliHandle {
  readonly pid: number
  /** 送一段文本并回车。返回四态，调用方必须自己判断「这算不算送到了」。 */
  send(text: string): PromptDisposal
  /** 订阅输出。返回取消订阅函数。 */
  onOutput(listener: (data: string) => void): () => void
  /** 等进程结束。 */
  waitExit(): Promise<CliExitInfo>
  /** 主动停止。 */
  stop(): void
  /** 当前是否还在跑。 */
  isRunning(): boolean
}

/**
 * 把 `command-code --trust` 拆成程序和参数。
 *
 * 只在空白处切分，不支持引号/转义——配置是我们自己写的，
 * 需要引号的场景应当改成 `launchCmd` 拆不出来的形式（例如单独加 argv 字段），
 * 而不是让这个函数变得更复杂。
 */
export function splitLaunchCommand(launchCmd: string): { program: string; args: string[] } {
  const tokens = launchCmd.trim().split(/\s+/).filter((token) => token.length > 0)
  const [program = '', ...args] = tokens
  return { program, args }
}

/**
 * 在 Windows 上把命令解析成真正的可执行文件。
 *
 * npm 全局装的 CLI 通常只有 `<name>.cmd` 和 `<name>.ps1`，没有 `.exe`。
 * PTY 在 Windows 走 ConPTY，要求一个真可执行文件，直接给 `command-code`
 * 会报 `Cannot create process, error code: 2`。
 *
 * 做法：交给 `cmd.exe /c` 执行——这是最稳的等价物，不需要自己去 PATH 里找 .cmd。
 * 注意这不是「猜路径」：`/c` 由系统自己解析，和用户在终端里敲一样。
 */
export function resolveSpawnCommand(
  config: AgentLaunchConfig,
  split: { program: string; args: string[] },
  platform: NodeJS.Platform
): { program: string; args: string[] } {
  if (platform !== 'win32' || !config.needsWinShim) {
    return split
  }
  return {
    program: 'cmd.exe',
    args: ['/c', split.program, ...split.args]
  }
}

/**
 * 拉起一个 CLI。
 *
 * 注意 splitLaunchCommand 与 resolveSpawnCommand 是纯函数、单独导出，
 * 因为它们是这一层唯一能被确定性测试覆盖的部分——真正 spawn 的行为依赖外部程序。
 */
export function startCli(
  config: AgentLaunchConfig,
  options: StartCliOptions,
  spawnPty: PtySpawner,
  platform: NodeJS.Platform = process.platform
): CliHandle {
  const split = splitLaunchCommand(config.launchCmd)
  const command = resolveSpawnCommand(config, split, platform)

  const pty = spawnPty(command.program, command.args, {
    cwd: options.cwd,
    env: { ...process.env, TERM: 'xterm-256color', ...options.env } as Record<string, string>,
    cols: options.cols ?? 120,
    rows: options.rows ?? 30
  })

  const outputListeners = new Set<(data: string) => void>()
  let exited = false
  let exitInfo: CliExitInfo | null = null
  let stopRequested = false
  const exitWaiters: Array<(info: CliExitInfo) => void> = []

  pty.onData((data) => {
    for (const listener of outputListeners) {
      listener(data)
    }
  })

  pty.onExit(({ exitCode }) => {
    exited = true
    // verified=true 的含义：这次退出是 PTY 报告的**真实退出事件**，
    // 不是我们推测出来的。PID 回收不会产生这个事件，所以不会误判。
    exitInfo = { code: exitCode, reason: 'exited', verified: true }
    for (const waiter of exitWaiters.splice(0)) {
      waiter(exitInfo)
    }
  })

  return {
    pid: pty.pid,

    send(text: string): PromptDisposal {
      // 已经退出就明确说没送，不要假装送出。
      if (exited) {
        return 'not-delivered'
      }
      if (!text.trim()) {
        return 'not-delivered'
      }
      try {
        pty.write(text)
        pty.write('\r')
        // 只能证明「写进去了」。CLI 有没有收到、会不会提交，这一层看不见。
        return 'handed-to-terminal'
      } catch {
        return 'not-delivered'
      }
    },

    onOutput(listener: (data: string) => void): () => void {
      outputListeners.add(listener)
      return () => outputListeners.delete(listener)
    },

    waitExit(): Promise<CliExitInfo> {
      if (exitInfo) {
        return Promise.resolve(exitInfo)
      }
      return new Promise((resolve) => exitWaiters.push(resolve))
    },

    stop(): void {
      // 停止是幂等的：重复调用只杀一次。
      // 否则上层「用户点了停止」+「退出时兜底清理」两次调用就会杀两次，
      // 第二次杀到的可能是被复用的 PID。
      if (exited || stopRequested) {
        return
      }
      stopRequested = true
      try {
        pty.kill()
      } catch {
        // 已经死了就忽略：停止是「尽力而为」，不该因为对方先死而抛错。
      }
    },

    isRunning(): boolean {
      return !exited
    }
  }
}
