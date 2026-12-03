// CLI 执行流面板的结构红线。
//
// 这个组件的失败模式都不是「长得丑」，而是「状态说谎」或「资源泄漏」：
// 1. 高频 output 不批处理 → 一秒几十次 setState，界面卡成幻灯片；
// 2. exited 前不 flush 尾帧 → 进程崩溃前最后几百毫秒的输出永远看不到，
//    而那正是排错最需要的那几行；
// 3. 卸载不取消订阅 → 切回对话后仍在校验旧 PTY 的字节，内存与重复渲染一起涨；
// 4. 未挂工作区还允许启动 → 主进程会拒绝，但错误码只会显示一句「参数不对」，
//    用户不知道该怎么办；
// 5. 没接通 hook 却显示绿色 → 用户以为有工具事件，其实只有裸终端。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const stage = readFileSync(new URL('../CliRunStage.tsx', import.meta.url), 'utf8')

test('输出走 rafBatcher 帧级批处理，exited 时强制 flush 尾帧', () => {
  assert.ok(stage.includes('createRafBatcher'), '必须用 rafBatcher 合并高频输出')
  const exitedAt = stage.indexOf("event.type === 'exited'")
  assert.ok(exitedAt > 0, '必须有 exited 分支')
  const exitedBody = stage.slice(exitedAt, exitedAt + 400)
  assert.ok(exitedBody.includes('flushNow'), 'exited 分支里就要 flush，不能等卸载')
  // flush 必须在落 exited 状态之前：顺序反了尾帧会盖在「已退出」之后
  const flushAt = exitedBody.indexOf('flushNow')
  const dispatchAt = exitedBody.indexOf("type: 'exited'")
  assert.ok(flushAt < dispatchAt, 'flushNow 必须排在 dispatch exited 之前')
})

test('挂载时先同步 status 再订阅事件；卸载必须取消订阅', () => {
  assert.ok(stage.includes('cli.status()'), '挂载时必须先同步主进程状态')
  assert.ok(stage.includes('cli.onEvent('), '必须订阅主进程事件')
  assert.ok(
    /return \(\) => \{[\s\S]{0,200}offEvent/.test(stage),
    'effect 清理函数必须调用取消订阅（否则切回对话后仍在收事件）'
  )
})

test('订阅只在挂载时建立一次：切会话（cwd 变化）不得重订阅打断运行', () => {
  // onEvent 订阅块（从 cli.onEvent 到它的清理函数）不能把 cwd 放进依赖数组：
  // 切会话就会拆掉重挂，正在跑的进程会丢订阅、缓冲被 flush，输出从此对不上。
  const subscribeAt = stage.indexOf('cli.onEvent(')
  assert.ok(subscribeAt > 0, '必须订阅主进程事件')
  const subscribeBlock = stage.slice(subscribeAt, subscribeAt + 2000)
  const deps = /\}, \[([^\]]*)\]\)/.exec(subscribeBlock)
  assert.ok(deps, '订阅 effect 必须有依赖数组')
  assert.equal(
    deps![1]!.includes('cwd'),
    false,
    `订阅 effect 的依赖不能含 cwd（实际 ${deps![1]!.trim()}）`
  )
  assert.equal(
    deps![1]!.trim(),
    'dispatch',
    '订阅只该依赖稳定的 dispatch：依赖越多，重订阅的机会越多'
  )
  // effect 里也不该读 cwd：既然不依赖它，读到的就是陈旧闭包值，比不读更危险。
  // 目录同步改由 hook 事件的 cwd 负责，effect 内不需要 cwd。
  assert.equal(
    /cwdRef/.test(subscribeBlock),
    false,
    '订阅 effect 不应读 cwd 闭包（陈旧值；目录以 hook cwd 为准）'
  )
})

test('挂载同步 status 时传 null 而不是空串（空串会渲染成一条空路径）', () => {
  const subscribeAt = stage.indexOf('cli.onEvent(')
  const subscribeBlock = stage.slice(subscribeAt, subscribeAt + 2000)
  assert.equal(
    /cwd: cwdRef\.current \?\? ''/.test(subscribeBlock),
    false,
    '不能用空串冒充目录：null 才是「不知道」，空串会让运行条变成空白'
  )
  assert.match(subscribeBlock, /cwd: null/, '同步来的 started 应如实传 null')
})

test('运行条必须走 resolveDisplayedCwd，不能自己写 state.cwd ?? cwd', () => {
  // 原先这条只 assert stage.includes('effectiveCwd')——变量名换个写法就假绿，
  // 而真正的缺陷（运行态回退会话目录）恰恰能通过它。改为锚定调用契约。
  assert.match(
    stage,
    /resolveDisplayedCwd\(state\.cwd,\s*running,\s*cwd\)/,
    '运行条必须调用 resolveDisplayedCwd(state.cwd, running, cwd)'
  )
  assert.equal(
    /effectiveCwd\s*=\s*state\.cwd\s*\?\?\s*cwd/.test(stage),
    false,
    '不得再自己写 state.cwd ?? cwd：运行态回退会话目录就是在说谎'
  )
})

test('未挂工作区时禁止启动，并给出可点的挂载入口', () => {
  assert.ok(stage.includes('disabled={!canStart}'), '没有 cwd 必须禁用启动按钮')
  assert.ok(stage.includes('onMountWorkspace'), '必须复用既有挂载工作区动作')
  assert.ok(stage.includes('需要先挂一个工作区') || stage.includes('先挂工作区'), '缺工作区要有引导文案')
})

test('运行中目录未知时不误弹「缺工作区」引导，改显示未知文案', () => {
  // cwd 为 null 有好几种原因：真的没挂工作区，或者运行中切到了未挂载的会话。
  // 后者进程还在跑，弹「需要先挂一个工作区」会让用户以为要重新挂载才能用。
  assert.match(
    stage,
    /cwd === null && !running/,
    '引导卡必须在「无 cwd 且没在运行」时才渲染'
  )
  // 运行中 + 目录未知：明确告诉用户「不知道在哪」，而不是假装知道或假装没挂
  assert.ok(
    stage.includes('cli__cwd--unknown') || stage.includes('目录未知'),
    '运行中目录未知要有明确文案'
  )
})

test('停止动作遇到 IPC reject 不得让 phase 卡在 stopping', () => {
  const stopAt = stage.indexOf('const stop = useCallback')
  assert.ok(stopAt > 0, '必须有停止动作')
  const stopBlock = stage.slice(stopAt, stopAt + 900)
  assert.match(stopBlock, /try\s*\{/, 'stop 必须包 try：IPC reject 时会卡在「正在停止」')
  assert.match(stopBlock, /catch\s*\{/, 'stop 必须有 catch 兜底')
  assert.match(
    stopBlock,
    /E_CLI_STOP_FAILED|type: 'stop-failed'/,
    'catch 里要把失败落到状态，不能静默吞掉'
  )
  // 只记错误码不够：phase 停在 stopping 时停止按钮消失（running=false），
  // 启动按钮又被 canStart 挡住——两头都不通。必须退回 running。
  assert.ok(
    stopBlock.includes("type: 'stop-failed'"),
    '停止失败必须走 stop-failed 事件（要退回 running，不能停在 stopping）'
  )
})

test('hooksConnected 为 false 时明确说明只有终端输出', () => {
  assert.ok(stage.includes('hooksConnected'), '运行条必须反映 hook 接通状态')
  assert.ok(
    stage.includes('未接通 Hook') || stage.includes('仅终端输出'),
    '未接通必须直说，不能只显示一个灰点'
  )
})

test('单实例约束：运行中禁用重复启动', () => {
  const startBtn = stage.indexOf('cli.start(')
  assert.ok(startBtn > 0, '必须有启动动作')
  assert.ok(
    /disabled=\{[^}]*running/.test(stage),
    '启动按钮必须在运行中禁用（两个 CLI 抢同一工作区会互相改文件）'
  )
})

test('投递结果用四态文案，而不是「成功 / 失败」二元', () => {
  assert.ok(stage.includes('formatDisposalLabel'), '必须走四态文案映射')
  assert.equal(stage.includes("'已执行'"), false, '不得把 handed-to-terminal 说成已执行')
})

test('运行态输入栏挂 .lux-orbit，且状态走 data-* 交给 CSS', () => {
  assert.ok(stage.includes('lux-orbit'), '运行中必须挂绕边流光')
  assert.ok(stage.includes('data-state='), '审批 / 运行态必须靠 data-state 交给 CSS 判断')
})

test('零 dangerouslySetInnerHTML：PTY 字节流永远当纯文本渲染', () => {
  assert.equal(/dangerouslySetInnerHTML\s*[={:]/.test(stage), false, '终端输出不允许注入 HTML')
})

test('终端输出可折叠、可清空；清空不影响已收到的工具事件', () => {
  assert.ok(stage.includes('onClearOutput') || stage.includes('清空'), '必须能清空终端区')
  assert.ok(stage.includes('visibleOutputLines'), '渲染必须走 visibleOutputLines（含未换行的尾巴）')
})
