// lib/stepRail —— 浮动 Step Rail 的纯视图模型。
//
// 这条胶囊回答一个问题：「现在到底在干嘛」。它坐在输入栏正上方，
// 是用户扫一眼就能读到进度的唯一位置（Design §6）。
//
// 三条规则，每条都为了避免一种「界面在骗人」：
// 1. **没有活跃任务就返回 null**。常驻一条灰条会让用户学会无视它，
//    真有进度时也不看了。
// 2. **终态不驱动**。completed 之后再挂着「第 7/7 步」等于说「还在跑」。
// 3. **计划优先于 CLI**。两者同时在跑时，计划的「第 N/M 步」比「CLI 运行中」
//    信息量更高——但它必须来自真实 planRun，不能是装饰性假数据。
//
// 纯函数：不碰 DOM、不读全局。组件只负责渲染返回值。

export type StepRailTone = 'green' | 'amber'

export interface PlanRailInput {
  status: 'idle' | 'running' | 'completed' | 'failed' | 'stopped'
  /** 计划总步数。 */
  total: number
  /** 已完成步数。 */
  completed: number
  /** 正在执行的步数（0 或 1，用数量而非布尔，方便将来并行）。 */
  running: number
  /** 当前动作 / 状态的短描述。 */
  currentLabel: string
}

export interface CliRailInput {
  phase: 'idle' | 'starting' | 'running' | 'stopping' | 'exited'
  /** 已收到的工具事件条数。 */
  toolCount: number
  /** 最近一次工具名；null 表示还没有事件。 */
  currentTool: string | null
}

export interface StepRailInput {
  plan: PlanRailInput | null
  cli: CliRailInput | null
  /** 本轮改动统计：0 表示没有变更，整段隐藏。 */
  changedFiles: number
  addedLines: number
  removedLines: number
}

export interface StepRailView {
  /** 左侧主标识，如「第 4/7 步」或「CLI 运行中」。 */
  index: string
  /** 中间的过程描述。 */
  text: string
  tone: StepRailTone
  /** 改动统计；null 表示没有变更。 */
  diff: { files: string; added: string; removed: string } | null
}

/** 计划是否仍在推进：只有 running / stopped（等待确认）值得显示。 */
function planIsActive(plan: PlanRailInput | null): plan is PlanRailInput {
  return plan !== null && (plan.status === 'running' || plan.status === 'stopped')
}

/** CLI 是否仍在推进：starting / running / stopping 都算。 */
function cliIsActive(cli: CliRailInput | null): cli is CliRailInput {
  if (cli === null) {
    return false
  }
  return cli.phase === 'starting' || cli.phase === 'running' || cli.phase === 'stopping'
}

function diffOf(input: StepRailInput): StepRailView['diff'] {
  if (input.changedFiles <= 0) {
    return null
  }
  return {
    files: `${input.changedFiles} 个文件已更改`,
    // 正负号是这一段的意义：没有符号的数字要读者自己猜方向
    added: `+${Math.max(0, input.addedLines)}`,
    removed: `-${Math.max(0, input.removedLines)}`
  }
}

export function buildStepRail(input: StepRailInput): StepRailView | null {
  const diff = diffOf(input)

  // 计划优先：第 N/M 步比「CLI 运行中」更具体。
  if (planIsActive(input.plan)) {
    const plan = input.plan
    // 当前步 = 已完成 + 1，但不超过总步数（stopped 时可能停在最后一步）
    const current = Math.min(plan.total, plan.completed + Math.max(1, plan.running))
    return {
      index: plan.total > 0 ? `第 ${current}/${plan.total} 步` : '计划执行中',
      text: plan.currentLabel,
      // 等待确认是 amber：那不是「在跑」，而是「卡住等用户」
      tone: plan.status === 'stopped' ? 'amber' : 'green',
      diff
    }
  }

  if (cliIsActive(input.cli)) {
    const cli = input.cli
    return {
      index:
        cli.phase === 'running'
          ? 'CLI 运行中'
          : cli.phase === 'stopping'
            ? 'CLI 正在停止'
            : 'CLI 正在启动',
      // 没有工具事件时如实说「等待」，不要留空让人以为是渲染坏了
      text: cli.currentTool ?? '等待工具事件',
      tone: 'green',
      diff
    }
  }

  return null
}
