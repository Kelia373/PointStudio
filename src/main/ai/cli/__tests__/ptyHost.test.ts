// ai/cli/ptyHost 的契约测试。
//
// 用一个假的 PTY 替身，所以这组测试不依赖本机装没装 CLI、也不依赖平台。
// 断言的是**边界行为**：投递四态、退出判定、停止的幂等性——
// 这些一旦错了，上层会拿错误信息当真相。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMMAND_CODE } from '../catalog.ts'
import {
  resolveSpawnCommand,
  splitLaunchCommand,
  startCli,
  type PtyLike,
  type PtySpawner
} from '../ptyHost.ts'
import type { AgentLaunchConfig } from '../types.ts'

/** 一个可完全操控的假 PTY，用来复现「CLI 已退出」「写失败」等边界。 */
interface FakePty {
  pty: PtyLike
  emitData: (data: string) => void
  emitExit: (code: number) => void
  written: string[]
  killCount: () => number
}

function fakePty(): FakePty {
  const dataListeners: Array<(data: string) => void> = []
  const exitListeners: Array<(event: { exitCode: number }) => void> = []
  const written: string[] = []
  let killed = 0

  const pty: PtyLike = {
    pid: 4321,
    onData(listener) {
      dataListeners.push(listener)
    },
    onExit(listener) {
      exitListeners.push(listener)
    },
    write(data) {
      written.push(data)
    },
    kill() {
      killed += 1
    }
  }

  return {
    pty,
    emitData: (data) => dataListeners.forEach((listener) => listener(data)),
    emitExit: (code) => exitListeners.forEach((listener) => listener({ exitCode: code })),
    written,
    killCount: () => killed
  }
}

function spawnerOf(fake: { pty: PtyLike }): PtySpawner {
  return () => fake.pty
}

function plainConfig(over: Partial<AgentLaunchConfig> = {}): AgentLaunchConfig {
  return {
    id: 'probe',
    detectCmd: 'probe',
    launchCmd: 'probe --flag value',
    promptInjectionMode: 'argv',
    expectedProcess: 'probe',
    ...over
  }
}

test('启动命令按空白拆成程序与参数', () => {
  assert.deepEqual(splitLaunchCommand('command-code --trust'), {
    program: 'command-code',
    args: ['--trust']
  })
  assert.deepEqual(splitLaunchCommand('probe'), { program: 'probe', args: [] })
  // 多余空白不该产生空参数
  assert.deepEqual(splitLaunchCommand('  probe   --a  '), { program: 'probe', args: ['--a'] })
})

test('非 Windows 平台不做垫片解析，原样启动', () => {
  const split = splitLaunchCommand('command-code --trust')
  assert.deepEqual(resolveSpawnCommand(COMMAND_CODE, split, 'linux'), split)
  assert.deepEqual(resolveSpawnCommand(COMMAND_CODE, split, 'darwin'), split)
})

test('Windows 上需要垫片的 CLI 走 cmd.exe /c', () => {
  // 这是本机实测踩到的坑：直接给 command-code 会报 Cannot create process
  const split = splitLaunchCommand('command-code --trust')
  assert.deepEqual(resolveSpawnCommand(COMMAND_CODE, split, 'win32'), {
    program: 'cmd.exe',
    args: ['/c', 'command-code', '--trust']
  })
})

test('Windows 上不需要垫片的 CLI 保持原样', () => {
  const config = plainConfig({ needsWinShim: false })
  const split = splitLaunchCommand('probe --a')
  assert.deepEqual(resolveSpawnCommand(config, split, 'win32'), split)
})

test('送一段文本返回 handed-to-terminal，并真的写了文本与回车', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  assert.equal(handle.send('列出文件'), 'handed-to-terminal')
  assert.deepEqual(fake.written, ['列出文件', '\r'])
})

test('进程已退出后送文本必须是 not-delivered，不能假装送出', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  fake.emitExit(0)
  assert.equal(handle.send('还被送进去了吗'), 'not-delivered')
  // 关键：不该再往已退出的 PTY 里写
  assert.deepEqual(fake.written, [])
})

test('空文本不投递，避免发一个空回车把 CLI 搞乱', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  assert.equal(handle.send('   '), 'not-delivered')
  assert.deepEqual(fake.written, [])
})

test('退出信息来自真实退出事件，verified 为 true', async () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  assert.equal(handle.isRunning(), true)
  fake.emitExit(7)
  const info = await handle.waitExit()
  assert.deepEqual(info, { code: 7, reason: 'exited', verified: true })
  assert.equal(handle.isRunning(), false)
})

test('先退出再等退出也能拿到结果，不会挂住', async () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  fake.emitExit(0)
  // 先等一次，拿到缓存结果；再等一次，仍应立刻返回
  assert.equal((await handle.waitExit()).code, 0)
  assert.equal((await handle.waitExit()).code, 0)
})

test('输出事件能订阅也能取消订阅', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  const seen: string[] = []
  const off = handle.onOutput((data) => seen.push(data))

  fake.emitData('hello')
  off()
  fake.emitData('after-off')

  assert.deepEqual(seen, ['hello'])
})

test('重复 stop 不会重复杀进程，也不抛错', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  handle.stop()
  handle.stop()
  assert.equal(fake.killCount(), 1)
})

test('已经退出的进程再 stop 不动作', () => {
  const fake = fakePty()
  const handle = startCli(plainConfig(), { cwd: '/w' }, spawnerOf(fake), 'linux')
  fake.emitExit(0)
  handle.stop()
  assert.equal(fake.killCount(), 0)
})
