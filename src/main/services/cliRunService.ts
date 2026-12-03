// services/cliRunService —— 一次 CLI 运行的编排：起进程、接事件、收尾。
//
// 它只做编排，不自己做 IO：PTY 由 ai/cli/ptyHost 负责，hook 由 ai/cli/hookServer 负责。
// 这样上层（IPC）只面对「开始 / 发送 / 停止 / 订阅」四件事。
//
// 两条边界：
// 1. **同时只允许一次运行**：两个 CLI 抢同一个工作区会互相改文件。
// 2. **收尾必须幂等**：界面可能重复调 stop，也可能是进程自己先死。

import type { AgentLaunchConfig, CliExitInfo, CliHookEvent, PromptDisposal } from '../ai/cli/types.ts'
import type { CliHandle } from '../ai/cli/ptyHost.ts'
import type { HookServer } from '../ai/cli/hookServer.ts'

/** 运行态事件。全部是纯 JSON，可直接过 IPC。 */
export type CliRunEvent =
  | { type: 'output'; data: string }
  | { type: 'hook'; event: CliHookEvent }
  | { type: 'exited'; info: CliExitInfo }

export type CliRunListener = (event: CliRunEvent) => void

export interface CliRunDeps {
  startCli(config: AgentLaunchConfig, options: { cwd: string }): CliHandle
  startHookServer(): Promise<HookServer>
  /** 把 hook 装进 CLI 自己的配置。失败不应阻止运行——只是收不到反向事件。 */
  installHooks(): Promise<void>
}

export interface StartCliRunRequest {
  config: AgentLaunchConfig
  cwd: string
}

export interface CliRunStatus {
  running: boolean
  pid: number | null
  /** hook 是否接通。false 时仍然能看输出，但收不到工具事件。 */
  hooksConnected: boolean
}

export class CliRunService {
  private handle: CliHandle | null = null
  private hooks: HookServer | null = null
  private readonly listeners = new Set<CliRunListener>()
  private hooksConnected = false
  private readonly deps: CliRunDeps

  constructor(deps: CliRunDeps) {
    this.deps = deps
  }

  /** 订阅运行态事件。返回取消订阅函数。 */
  subscribe(listener: CliRunListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): CliRunStatus {
    return {
      running: this.handle?.isRunning() ?? false,
      pid: this.handle?.pid ?? null,
      hooksConnected: this.hooksConnected
    }
  }

  /** 起一次运行。已有运行在跑时返回错误，不静默覆盖。 */
  async start(request: StartCliRunRequest): Promise<{ ok: true; pid: number } | { ok: false; error: string }> {
    if (this.handle?.isRunning()) {
      return { ok: false, error: 'E_CLI_ALREADY_RUNNING' }
    }

    // hook 先起：CLI 启动时会读配置，晚一步就错过 SessionStart。
    // 失败不阻塞主流程——没有 hook 仍然能看输出、能打字。
    try {
      this.hooks = await this.deps.startHookServer()
      this.hooks.onEvent((event) => this.emit({ type: 'hook', event }))
      await this.deps.installHooks()
      this.hooksConnected = true
    } catch {
      this.hooks = null
      this.hooksConnected = false
    }

    const handle = this.deps.startCli(request.config, { cwd: request.cwd })
    this.handle = handle

    handle.onOutput((data) => this.emit({ type: 'output', data }))

    // 进程自己退出时也要广播，界面据此更新状态。
    void handle.waitExit().then((info) => {
      this.emit({ type: 'exited', info })
      // 退出后关掉 hook 服务，避免端口泄漏。
      void this.closeHooks()
    })

    return { ok: true, pid: handle.pid }
  }

  /** 送一段文本。返回四态，调用方需要自己判断这算不算送到了。 */
  send(text: string): PromptDisposal {
    if (!this.handle) {
      return 'not-delivered'
    }
    return this.handle.send(text)
  }

  /** 停止。幂等：重复调用安全，进程与 hook 服务各只收尾一次。 */
  async stop(): Promise<void> {
    const handle = this.handle
    // 先摘下引用：收尾是异步的，期间第二次调用不该再碰同一个进程。
    this.handle = null
    if (handle) {
      handle.stop()
    }
    await this.closeHooks()
  }

  private async closeHooks(): Promise<void> {
    const hooks = this.hooks
    if (!hooks) {
      return
    }
    // 先置空再关：关闭过程是异步的，期间可能有第二次调用进来，
    // 不先置空就会把它也送进 close()，变成关两次。
    this.hooks = null
    this.hooksConnected = false
    try {
      await hooks.close()
    } catch {
      // 端口已经关了或从没起来：忽略。
    }
  }

  private emit(event: CliRunEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // 订阅者自己的 bug 不该影响运行时。
      }
    }
  }
}
