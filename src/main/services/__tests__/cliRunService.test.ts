// services/cliRunService 的契约测试。
//
// 全用替身，不起真进程。重点验三条：同时只能跑一个、收尾幂等、hook 挂了不影响主流程。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CliRunService, type CliRunEvent } from '../cliRunService.ts'
import type { CliHandle } from '../../ai/cli/ptyHost.ts'
import type { HookServer } from '../../ai/cli/hookServer.ts'
import type { AgentLaunchConfig, CliExitInfo, CliHookEvent } from '../../ai/cli/types.ts'

const CONFIG: AgentLaunchConfig = {
  id: 'probe',
  detectCmd: 'probe',
  launchCmd: 'probe',
  promptInjectionMode: 'argv',
  expectedProcess: 'probe'
}

interface FakeHandle extends CliHandle {
  emitOutput: (data: string) => void
  emitExit: (info: CliExitInfo) => void
  written: string[]
  stopped: () => number
}

function fakeHandle(): FakeHandle {
  const outputListeners: Array<(data: string) => void> = []
  const exitWaiters: Array<(info: CliExitInfo) => void> = []
  const written: string[] = []
  let exitInfo: CliExitInfo | null = null
  let running = true
  let stopCount = 0

  return {
    pid: 999,
    written,
    stopped: () => stopCount,
    send(text) {
      if (!running) {
        return 'not-delivered'
      }
      written.push(text)
      return 'handed-to-terminal'
    },
    onOutput(listener) {
      outputListeners.push(listener)
      return () => {
        const index = outputListeners.indexOf(listener)
        if (index >= 0) {
          outputListeners.splice(index, 1)
        }
      }
    },
    waitExit() {
      if (exitInfo) {
        return Promise.resolve(exitInfo)
      }
      return new Promise((resolve) => exitWaiters.push(resolve))
    },
    stop() {
      stopCount += 1
      running = false
    },
    isRunning() {
      return running
    },
    emitOutput(data) {
      outputListeners.forEach((listener) => listener(data))
    },
    emitExit(info) {
      running = false
      exitInfo = info
      exitWaiters.splice(0).forEach((waiter) => waiter(info))
    }
  }
}

interface FakeHooks extends HookServer {
  emitHook: (event: CliHookEvent) => void
  closed: () => number
}

function fakeHooks(): FakeHooks {
  const listeners = new Set<(event: CliHookEvent) => void>()
  let closeCount = 0
  return {
    port: 1234,
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async close() {
      closeCount += 1
    },
    closed: () => closeCount,
    emitHook(event) {
      listeners.forEach((listener) => listener(event))
    }
  }
}

function makeService(over: Partial<{ handle: CliHandle; hooks: HookServer; installFails: boolean; hookStartFails: boolean }> = {}) {
  const handle = (over.handle ?? fakeHandle()) as FakeHandle
  const hooks = (over.hooks ?? fakeHooks()) as FakeHooks
  const service = new CliRunService({
    startCli: () => handle,
    startHookServer: async () => {
      if (over.hookStartFails) {
        throw new Error('端口被占')
      }
      return hooks
    },
    installHooks: async () => {
      if (over.installFails) {
        throw new Error('配置写不进去')
      }
    }
  })
  return { service, handle, hooks }
}

test('启动后能送文本，返回投递四态之一', async () => {
  const { service, handle } = makeService()
  const result = await service.start({ config: CONFIG, cwd: '/w' })
  assert.deepEqual(result.ok, true)
  assert.equal(service.send('hello'), 'handed-to-terminal')
  assert.deepEqual(handle.written, ['hello'])
})

test('没有运行在跑时送文本必须是 not-delivered', () => {
  const { service } = makeService()
  // 没调 start
  assert.equal(service.send('hello'), 'not-delivered')
})

test('同时只能有一个运行，第二个直接报错而不是覆盖', async () => {
  const { service } = makeService()
  await service.start({ config: CONFIG, cwd: '/w' })
  const second = await service.start({ config: CONFIG, cwd: '/w' })
  assert.deepEqual(second, { ok: false, error: 'E_CLI_ALREADY_RUNNING' })
})

test('输出与 hook 事件都转发给订阅者', async () => {
  const { service, handle, hooks } = makeService()
  const seen: CliRunEvent[] = []
  service.subscribe((event) => seen.push(event))

  await service.start({ config: CONFIG, cwd: '/w' })
  handle.emitOutput('hi')
  hooks.emitHook({ event: 'PreToolUse', toolName: 'shell_command' })

  assert.equal(seen.length, 2)
  assert.deepEqual(seen[0], { type: 'output', data: 'hi' })
  assert.deepEqual(seen[1], { type: 'hook', event: { event: 'PreToolUse', toolName: 'shell_command' } })
})

test('进程自己退出时广播 exited 并关掉 hook 服务', async () => {
  const { service, handle, hooks } = makeService()
  const seen: CliRunEvent[] = []
  service.subscribe((event) => seen.push(event))

  await service.start({ config: CONFIG, cwd: '/w' })
  handle.emitExit({ code: 0, reason: 'exited', verified: true })
  // 等微任务把 closeHooks 跑完
  await new Promise((resolve) => setImmediate(resolve))

  const exited = seen.find((event) => event.type === 'exited')
  assert.deepEqual(exited, { type: 'exited', info: { code: 0, reason: 'exited', verified: true } })
  assert.equal(hooks.closed(), 1)
})

test('重复 stop 是幂等的，不会重复关 hook 服务', async () => {
  const { service, handle, hooks } = makeService()
  await service.start({ config: CONFIG, cwd: '/w' })
  await service.stop()
  await service.stop()
  assert.equal(handle.stopped(), 1)
  // 第二次 stop 时 hooks 已是 null，不该再 close
  assert.equal(hooks.closed(), 1)
  assert.equal(service.status().running, false)
})

test('hook 服务起不来时仍然能跑 CLI，只是收不到事件', async () => {
  const { service, handle } = makeService({ hookStartFails: true })
  const result = await service.start({ config: CONFIG, cwd: '/w' })
  assert.deepEqual(result.ok, true)
  const status = service.status()
  assert.equal(status.hooksConnected, false)
  assert.equal(status.running, true)
  // 主流程不受影响
  assert.equal(service.send('still works'), 'handed-to-terminal')
  assert.deepEqual(handle.written, ['still works'])
})

test('hook 装上失败也只影响事件，不影响运行', async () => {
  const { service } = makeService({ installFails: true })
  const result = await service.start({ config: CONFIG, cwd: '/w' })
  assert.deepEqual(result.ok, true)
  assert.equal(service.status().hooksConnected, false)
})

test('订阅者抛错不影响其它订阅者', async () => {
  const { service, handle } = makeService()
  const seen: string[] = []
  service.subscribe(() => {
    throw new Error('坏订阅者')
  })
  service.subscribe((event) => seen.push(event.type))

  await service.start({ config: CONFIG, cwd: '/w' })
  handle.emitOutput('x')
  assert.deepEqual(seen, ['output'])
})

test('status 反映真实状态', async () => {
  const { service, handle } = makeService()
  assert.deepEqual(service.status(), { running: false, pid: null, hooksConnected: false })

  await service.start({ config: CONFIG, cwd: '/w' })
  assert.deepEqual(service.status(), { running: true, pid: 999, hooksConnected: true })

  handle.emitExit({ code: 1, reason: 'exited', verified: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(service.status().running, false)
})
