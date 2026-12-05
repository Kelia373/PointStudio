// ai/acp/authFlow —— 7 态登录状态机的纯函数部分。
//
// 单独拆出来的理由：状态机最容易写成「到处 if (phase === ...)」，
// 一旦散落到服务里就没法穷举。这里每个转移都是显式函数，输入旧态 + 事件，
// 输出新态；服务只负责把真实事件喂进来、把副作用做出去。
import type { AntigravityAuthFlowDto, AntigravityAuthPhase } from '../../../shared/types/ipc.ts'

/** 一个流程从发起到过期允许多久。官方授权页一般 3~5 分钟。 */
export const AUTH_FLOW_TIMEOUT_MS = 300_000

export type AuthFlowEvent =
  /** 用户点了「关联账号」，子进程起来了。 */
  | { type: 'started'; profileId: string }
  /** 垫片交回授权 URL。 */
  | { type: 'auth-url'; url: string }
  /** 收到回调 / ACP 推进到鉴权完成。 */
  | { type: 'verifying' }
  /** 成功；带上运行时自报的账号信息。 */
  | { type: 'signed-in'; email: string | null; planLabel: string | null }
  /** 失败；必须有给人看的原因。 */
  | { type: 'failed'; message: string }
  /** 用户点了取消。 */
  | { type: 'cancelled' }
  /** 超时。 */
  | { type: 'expired' }

export function createIdleFlow(): AntigravityAuthFlowDto {
  return {
    profileId: null,
    phase: 'idle',
    authUrl: null,
    message: null,
    startedAt: null
  }
}

/** 终态：这些状态下不该再有子进程，界面也要改显示「重试」。 */
export function isTerminalPhase(phase: AntigravityAuthPhase): boolean {
  return phase === 'idle' || phase === 'signedIn' || phase === 'failed' || phase === 'cancelled' || phase === 'expired'
}

export function isAuthFlowActive(flow: AntigravityAuthFlowDto): boolean {
  return flow.phase === 'starting' || flow.phase === 'waiting' || flow.phase === 'verifying'
}

/**
 * 状态转移。非法转移不抛，而是**保持原状**：
 * 子进程会在任意时刻推事件进来，迟到的事件不能把已经 signedIn 的状态打回 waiting。
 */
export function transitionAuthFlow(
  current: AntigravityAuthFlowDto,
  event: AuthFlowEvent,
  now: string
): AntigravityAuthFlowDto {
  switch (event.type) {
    case 'started': {
      // 已经有流程在跑时，重复点「登录」不该重启它。
      if (isAuthFlowActive(current)) {
        return current
      }
      return {
        profileId: event.profileId,
        phase: 'starting',
        authUrl: null,
        message: '正在启动反重力 ACP 运行时…',
        startedAt: now
      }
    }

    case 'auth-url': {
      if (current.phase !== 'starting' && current.phase !== 'waiting') {
        return current
      }
      return {
        ...current,
        phase: 'waiting',
        authUrl: event.url,
        message: '请在浏览器中完成 Google 登录，完成后回到这里'
      }
    }

    case 'verifying': {
      if (current.phase !== 'waiting' && current.phase !== 'starting') {
        return current
      }
      return { ...current, phase: 'verifying', message: '正在验证账号…' }
    }

    case 'signed-in': {
      if (!isAuthFlowActive(current)) {
        return current
      }
      return {
        ...current,
        phase: 'signedIn',
        authUrl: null,
        message: event.email ? `已登录 ${event.email}` : '已登录'
      }
    }

    case 'failed': {
      if (isTerminalPhase(current.phase) && current.phase !== 'idle') {
        return current
      }
      return { ...current, phase: 'failed', authUrl: null, message: event.message }
    }

    case 'cancelled': {
      if (!isAuthFlowActive(current)) {
        return current
      }
      return { ...current, phase: 'cancelled', authUrl: null, message: '已取消登录' }
    }

    case 'expired': {
      if (!isAuthFlowActive(current)) {
        return current
      }
      return {
        ...current,
        phase: 'expired',
        authUrl: null,
        message: '登录等待超时，请重试'
      }
    }
  }
}

/** flow 已经跑了多久；`startedAt` 缺失或格式不对返回 null（不猜）。 */
export function authFlowElapsedMs(flow: AntigravityAuthFlowDto, now: number): number | null {
  if (!flow.startedAt) {
    return null
  }
  const started = Date.parse(flow.startedAt)
  if (Number.isNaN(started)) {
    return null
  }
  return Math.max(0, now - started)
}

/** 是否已经该判超时。 */
export function isAuthFlowExpired(
  flow: AntigravityAuthFlowDto,
  now: number,
  timeoutMs: number = AUTH_FLOW_TIMEOUT_MS
): boolean {
  if (!isAuthFlowActive(flow)) {
    return false
  }
  const elapsed = authFlowElapsedMs(flow, now)
  return elapsed !== null && elapsed >= timeoutMs
}

/**
 * 把运行时 stderr / 错误信息翻译成「用户能照做」的中文。
 *
 * 这里不是猜测业务：只覆盖我们能确定的几类失败——没订阅、企业策略禁止、
 * 网络不通、协议不兼容。其余原样透出（带上下文），不要伪造原因。
 */
export function explainAuthFailure(raw: string): string {
  const text = raw.toLowerCase()
  if (text.includes('no subscription') || text.includes('subscription required') || text.includes('not entitled')) {
    return '当前 Google 账号没有可用的反重力订阅，请换一个账号或确认订阅状态'
  }
  if (text.includes('not available in your country') || text.includes('region')) {
    return '该账号所在区域不提供此服务，或企业策略禁止了登录'
  }
  if (text.includes('admin') || text.includes('policy') || text.includes('disabled by your organization')) {
    return '企业管理员已禁用此登录方式，请改用 Gemini API Key 或联系管理员'
  }
  if (text.includes('enotfound') || text.includes('etimedout') || text.includes('econnrefused') || text.includes('network')) {
    return '无法连接 Google 登录服务，请检查网络或代理后重试'
  }
  if (text.includes('protocolversion') || text.includes('unsupported protocol')) {
    return '运行时与当前 ACP 协议版本不兼容，请重新安装最新版本'
  }
  if (text.includes('api key') && (text.includes('invalid') || text.includes('expired'))) {
    return 'Gemini API Key 无效或已过期，请重新填写'
  }
  return raw.trim() === '' ? '登录失败，未收到运行时的原因' : raw.trim()
}
