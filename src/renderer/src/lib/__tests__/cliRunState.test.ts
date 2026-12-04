// CLI 运行态归约器的契约测试。
//
// 这一层是「界面看到的 CLI 状态」的唯一来源，所以每条断言都对着一个**用户会误解**的点：
// 1. 输出是高频字节流：不剥 ANSI 会满屏乱码，不裁剪上限会跑一夜后把内存吃穿；
// 2. hook 事件是结构化语义，丢了它用户就只剩算命式读屏；
// 3. 退出时 verified:false 表示「它可能还活着但我们看不到」，不能当成正常退出；
// 4. 投递四态必须能区分「写了」和「吃进去了」——把 handed-to-terminal 写成「已执行」
//    就是在制造用户无法察觉的幽灵状态。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  appendCliOutputChunk,
  CLI_OUTPUT_MAX_LINES,
  CLI_TOOL_EVENT_MAX,
  createInitialCliState,
  formatDisposalLabel,
  formatExitSummary,
  reduceCliEvent,
  resolveDisplayedCwd,
  phaseLabel,
  visibleOutputLines
} from '../cliRunState.ts'

const NOW = 1_700_000_000_000

test('初始状态：idle、无 pid、无输出、无事件', () => {
  const state = createInitialCliState('command-code')
  assert.equal(state.phase, 'idle')
  assert.equal(state.agentId, 'command-code')
  assert.equal(state.cwd, null)
  assert.equal(state.pid, null)
  assert.equal(state.hooksConnected, false)
  assert.deepEqual(state.outputLines, [])
  assert.deepEqual(state.toolEvents, [])
  assert.deepEqual(state.disposals, [])
  assert.equal(state.lastExit, null)
  assert.equal(state.errorCode, null)
})

test('output 事件按行归并：一次推多行要拆开，半行留进 tail 等下一条', () => {
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(state, { type: 'output', data: 'a\nb\nc' }, NOW)
  assert.deepEqual(state.outputLines, ['a', 'b'])
  assert.equal(state.outputTail, 'c')

  // 下一块接着 c 的尾巴：必须并进同一行，而不是另起一行
  state = reduceCliEvent(state, { type: 'output', data: 'd\ne\n' }, NOW)
  assert.deepEqual(state.outputLines, ['a', 'b', 'cd', 'e'])
  assert.equal(state.outputTail, '')
})

test('output 剥离 ANSI 控制序列与 \\r 覆盖写（否则终端区满屏乱码）', () => {
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(
    state,
    { type: 'output', data: '\u001b[32m✓\u001b[0m 构建完成\n\u001b[2K\u001b[1G进度 50%\r进度 100%\n' },
    NOW
  )
  assert.deepEqual(state.outputLines, ['✓ 构建完成', '进度 100%'])
})

test('appendCliOutputChunk 只吐完整行，半行留在 tail 里等下一块', () => {
  const first = appendCliOutputChunk('', 'hel')
  assert.deepEqual(first.lines, [])
  assert.equal(first.tail, 'hel')

  const second = appendCliOutputChunk(first.tail, 'lo\nworld\nwor')
  assert.deepEqual(second.lines, ['hello', 'world'])
  assert.equal(second.tail, 'wor')

  // 拼起来就是原始文本，一个字都不丢
  assert.equal([...second.lines, second.tail].join('\n'), 'hello\nworld\nwor')
})

test('visibleOutputLines 把未完成的半行也吐出来（否则进度条永远停在上一行）', () => {
  const state = reduceCliEvent(createInitialCliState('command-code'), { type: 'output', data: '构建中 5' }, NOW)
  assert.deepEqual(state.outputLines, [])
  assert.deepEqual(visibleOutputLines(state), ['构建中 5'])
})

test('输出行数有上限：长跑只留尾部，超出的从头部丢弃', () => {
  // 末尾补一个换行：不留尾巴，纯粹验证行数上限
  const chunk = `${Array.from({ length: CLI_OUTPUT_MAX_LINES + 50 }, (_, i) => `line ${i}`).join('\n')}\n`
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(state, { type: 'output', data: chunk }, NOW)
  assert.equal(state.outputLines.length, CLI_OUTPUT_MAX_LINES)
  assert.equal(state.outputLines[state.outputLines.length - 1], `line ${CLI_OUTPUT_MAX_LINES + 49}`)
  // 头部被裁掉：最新的行一定在
  assert.equal(state.outputLines.includes('line 0'), false)
})

test('hook 事件入列成卡片，带 id / 时间戳 / 工具名；条数有上限', () => {
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(
    state,
    { type: 'hook', event: { event: 'PreToolUse', toolName: 'Bash', sessionId: 's1', cwd: 'D:/p' } },
    NOW
  )
  assert.equal(state.toolEvents.length, 1)
  const card = state.toolEvents[0]!
  assert.equal(card.event, 'PreToolUse')
  assert.equal(card.toolName, 'Bash')
  assert.equal(card.sessionId, 's1')
  assert.equal(card.cwd, 'D:/p')
  assert.equal(card.timestamp, NOW)
  assert.equal(typeof card.id, 'string')
  assert.ok(card.id.length > 0)

  // 连续推很多条：只留最近 CLI_TOOL_EVENT_MAX 张卡，且不乱序
  for (let i = 0; i < CLI_TOOL_EVENT_MAX + 10; i += 1) {
    state = reduceCliEvent(state, { type: 'hook', event: { event: `E${i}` } }, NOW + i)
  }
  assert.equal(state.toolEvents.length, CLI_TOOL_EVENT_MAX)
  assert.equal(state.toolEvents[state.toolEvents.length - 1]!.event, `E${CLI_TOOL_EVENT_MAX + 9}`)
})

test('hook 事件打开 running 态的 hooksConnected 标记（只有真收到事件才算接通）', () => {
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(state, { type: 'hook', event: { event: 'SessionStart' } }, NOW)
  assert.equal(state.hooksConnected, true)
})

test('hook 带 cwd 时覆盖占位的 cwd（首条事件兑现真实目录）', () => {
  // 主进程 status 不返回运行目录，挂载时同步来的 started 只能用当前会话路径占位。
  // 首条 hook 事件的 cwd 是唯一可信来源：不覆盖它，运行条会一直显示假目录。
  let state = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'started', pid: 42, cwd: 'D:/wrong-placeholder', hooksConnected: false },
    NOW
  )
  assert.equal(state.cwd, 'D:/wrong-placeholder', '前置：占位目录已写入')

  state = reduceCliEvent(
    state,
    { type: 'hook', event: { event: 'SessionStart', cwd: 'D:/project/real' } },
    NOW
  )
  assert.equal(state.cwd, 'D:/project/real', 'hook 的真实 cwd 必须覆盖占位')
})

test('hook 的 cwd 为空串或缺失时不得覆盖已有目录（否则运行条会变成空白）', () => {
  let state = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'started', pid: 42, cwd: 'D:/project/real', hooksConnected: false },
    NOW
  )
  for (const value of ['', '   ', undefined]) {
    state = reduceCliEvent(
      state,
      { type: 'hook', event: { event: 'PreToolUse', ...(value === undefined ? {} : { cwd: value }) } },
      NOW
    )
    assert.equal(state.cwd, 'D:/project/real', `cwd=${JSON.stringify(value)} 不应覆盖`)
  }
})

test('started 的 cwd 为 null / 空串 / 纯空白时都按「不知道」处理', () => {
  // 空串不是目录：它会让 effectiveCwd 变成 '' 而非 null，
  // 运行条就会渲染成一片空白，而不是明确说「目录未知」。
  for (const value of [null, '', '   ']) {
    const state = reduceCliEvent(
      createInitialCliState('command-code'),
      { type: 'started', pid: 1, cwd: value as never, hooksConnected: false },
      NOW
    )
    assert.equal(state.cwd, null, `cwd=${JSON.stringify(value)} 应归一成 null`)
  }
})

test('resolveDisplayedCwd：运行中只信真实运行目录，绝不拿会话目录冒充', () => {
  // 这是「状态说谎」最隐蔽的一种：进程跑在 A 目录，用户切到挂了 B 目录的会话，
  // 运行条显示 B——用户会以为 Agent 正在改 B 的文件。
  assert.equal(resolveDisplayedCwd('D:/real', true, 'D:/session'), 'D:/real')
  assert.equal(
    resolveDisplayedCwd(null, true, 'D:/session'),
    null,
    '运行中且运行目录未知时必须返回 null（显示「目录未知」），不能回退到会话目录'
  )
  assert.equal(resolveDisplayedCwd(null, true, null), null)
})

test('resolveDisplayedCwd：非运行态才回退会话目录（未启动时要知道该在哪跑）', () => {
  assert.equal(resolveDisplayedCwd(null, false, 'D:/session'), 'D:/session')
  // 上一轮跑过的目录要留着：用户需要知道上次在哪
  assert.equal(resolveDisplayedCwd('D:/last', false, 'D:/session'), 'D:/last')
  assert.equal(resolveDisplayedCwd(null, false, null), null)
})

test('resolveDisplayedCwd：运行中切会话不得让返回值跟着漂', () => {
  // 主进程只允许一个运行：切会话只改变 sessionCwd，运行目录不变。
  const before = resolveDisplayedCwd('D:/real', true, 'D:/session-a')
  const after = resolveDisplayedCwd('D:/real', true, 'D:/session-b')
  assert.equal(before, after, '运行中切会话，运行条不得跟着变')

  // 目录未知时同理：切会话也不能让它「突然知道了」
  const unknownA = resolveDisplayedCwd(null, true, 'D:/session-a')
  const unknownB = resolveDisplayedCwd(null, true, 'D:/session-b')
  assert.equal(unknownA, unknownB, '目录未知不因切会话而改变')
  assert.equal(unknownA, null)
})

test('stop-failed 退回 running，不停在 stopping（否则两个按钮都不通）', () => {
  let state = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'started', pid: 7, cwd: 'D:/p', hooksConnected: true },
    NOW
  )
  state = reduceCliEvent(state, { type: 'stopping' }, NOW)
  assert.equal(state.phase, 'stopping', '前置：已进入停止中')

  state = reduceCliEvent(state, { type: 'stop-failed', code: 'E_CLI_STOP_FAILED' }, NOW)
  assert.equal(state.phase, 'running', '停止失败必须退回 running，用户能再点一次')
  assert.equal(state.pid, 7, 'pid 要留着：进程可能还在跑')
  assert.equal(state.errorCode, 'E_CLI_STOP_FAILED', '失败原因要落进状态供界面显示')
})

test('stop-failed 时若 pid 已没了，落成 exited 而不是假装 running', () => {
  const state = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'stop-failed', code: 'E_CLI_STOP_FAILED' },
    NOW
  )
  assert.equal(state.phase, 'exited', '没有 pid 就没有可退回的运行态')
})

test('exited 复位 hooksConnected（进程没了就不该再声称 Hook 接通）', () => {
  let state = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'hook', event: { event: 'SessionStart', cwd: 'D:/p' } },
    NOW
  )
  assert.equal(state.hooksConnected, true, '前置：hook 已接通')

  state = reduceCliEvent(state, { type: 'exited', code: 0, reason: 'exited', verified: true }, NOW)
  assert.equal(state.hooksConnected, false, '退出后必须复位，否则下次启动前一直显示「Hook 已接通」')
})

test('exited 落退出码与原因；verified:false 必须留痕给界面警告', () => {
  let state = createInitialCliState('command-code')
  state = reduceCliEvent(state, { type: 'exited', code: 0, reason: 'exited', verified: true }, NOW)
  assert.equal(state.phase, 'exited')
  assert.deepEqual(state.lastExit, { code: 0, reason: 'exited', verified: true })
  assert.equal(state.pid, null, '退出后 pid 必须清掉，否则运行条会一直显示「在跑」')

  const unverified = reduceCliEvent(
    createInitialCliState('command-code'),
    { type: 'exited', code: null, reason: 'spawn-failed', verified: false },
    NOW
  )
  assert.deepEqual(unverified.lastExit, { code: null, reason: 'spawn-failed', verified: false })
  assert.match(formatExitSummary(unverified.lastExit!), /未确认|可能仍在运行/)
})

test('四态文案必须区分「写了」与「吃进去了」：handed-to-terminal 不得写成已执行', () => {
  const labels = {
    journaled: formatDisposalLabel('journaled'),
    'handed-to-terminal': formatDisposalLabel('handed-to-terminal'),
    unconfirmed: formatDisposalLabel('unconfirmed'),
    'not-delivered': formatDisposalLabel('not-delivered')
  }
  // 四态互不相同
  assert.equal(new Set(Object.values(labels)).size, 4, '四态文案不能重复')
  assert.match(labels['handed-to-terminal'], /终端|送达/)
  assert.equal(labels['handed-to-terminal'].includes('已执行'), false, '不得把交给终端说成已执行')
  assert.match(labels['not-delivered'], /未送达|没有送出/)
  // journaled 才算「已收到」
  assert.match(labels['journaled'], /已记录|已收到|已确认/)
  assert.doesNotMatch(labels['unconfirmed'], /已执行|成功/)
})

test('phaseLabel 覆盖五态，且 running / stopping 能区分', () => {
  const labels = ['idle', 'starting', 'running', 'stopping', 'exited'] as const
  const texts = labels.map((phase) => phaseLabel(phase))
  assert.equal(new Set(texts).size, 5)
  assert.notEqual(texts[2], texts[3])
})

test('reducer 不修改入参（纯函数）', () => {
  const state = createInitialCliState('command-code')
  const snapshot = JSON.stringify(state)
  reduceCliEvent(state, { type: 'output', data: 'x\n' }, NOW)
  assert.equal(JSON.stringify(state), snapshot)
})

test('错误码进 state 但不清空已有输出（排错时最需要看的正是失败前的输出）', () => {
  let state = reduceCliEvent(createInitialCliState('command-code'), { type: 'output', data: 'boom\n' }, NOW)
  state = reduceCliEvent(state, { type: 'error', code: 'E_CLI_ALREADY_RUNNING' }, NOW)
  assert.equal(state.errorCode, 'E_CLI_ALREADY_RUNNING')
  assert.deepEqual(state.outputLines, ['boom'])
})
