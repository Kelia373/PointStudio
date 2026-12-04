// CLI 执行流面板：把一次 Command Code 运行摊开成「运行条 + 工具事件卡 + 终端」。
//
// 三条边界，每条都对着一个会咬人的点：
// 1. **输出高频**：PTY 一次可能吐几百字节，转成 setState 就是几十次重绘/秒。
//    走 rafBatcher 做帧级合并；收到 exited 时先 flushNow 再落退出状态，
//    否则进程崩溃前最后几百毫秒的输出会永远丢掉——那正是排错要看的那几行。
// 2. **订阅必须可撤销**：这个面板在「对话 / CLI」之间来回切，
//    忘了取消订阅就会同时挂两份监听，同一条输出追加两次。
// 3. **状态不说谎**：hooksConnected=false 就直说「仅终端输出」，
//    投递结果用四态文案，退出时 verified=false 明确提示进程可能还在跑。
//
// 组件只渲染 CliRunViewState，所有归约逻辑在 lib/cliRunState.ts 里（可单测）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { describeError } from '../../../shared/i18n/errors.ts'
import type { CliPromptDisposalDto, CliRunEventDto } from '../../../shared/types/ipc.ts'
import { createRafBatcher } from '../store/rafBatcher'
import {
  createInitialCliState,
  formatDisposalLabel,
  formatExitSummary,
  phaseLabel,
  reduceCliEvent,
  resolveDisplayedCwd,
  visibleOutputLines,
  type CliRunViewState
} from '../lib/cliRunState'
import Icon from './Icon'

const CLI_AGENT_ID = 'command-code'

export interface CliRunStageProps {
  /** 当前会话 Primary 工作区的绝对路径；null 表示没挂工作区。 */
  cwd: string | null
  /** 工作区名字，仅用于运行条显示。 */
  cwdLabel: string | null
  /** 复用既有的「挂载本地文件夹」动作。 */
  onMountWorkspace?: () => void
  /** 挂载后回来：面板不需要知道结果，父组件会重新传 cwd。 */
  workspaceMissingHint?: string
}

export default function CliRunStage({
  cwd,
  cwdLabel,
  onMountWorkspace,
  workspaceMissingHint
}: CliRunStageProps) {
  const [state, setState] = useState<CliRunViewState>(() => createInitialCliState(CLI_AGENT_ID))
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [outputOpen, setOutputOpen] = useState(true)
  /** 本地的状态补丁：started / stopping / error / disposed 不是主进程推的。 */
  const running = state.phase === 'running' || state.phase === 'starting'
  /**
   * 运行条显示的是**真实在跑的那个目录**，不是当前会话的目录。
   * 主进程只允许一个运行：用户在运行中切会话，进程仍在原来的目录里，
   * 这时把新会话的路径显示出来就是在说谎。
   *
   * 规则抽在 resolveDisplayedCwd（可单测）：运行中只信 state.cwd，
   * 为 null 就显示「目录未知」，绝不回退到会话目录。
   */
  const effectiveCwd = resolveDisplayedCwd(state.cwd, running, cwd)
  const canStart = cwd !== null && !running && !busy

  // 只有第一次挂载才同步主进程状态：来回切标签页时不该把本地输出清掉。
  const syncedRef = useRef(false)

  /** 统一入口：所有状态变化都过这里，保证 reducer 是唯一真相。 */
  const dispatch = useCallback((event: Parameters<typeof reduceCliEvent>[1]) => {
    // 用 setState 的函数式更新：同一帧内多个事件按到达顺序累加，
    // 不会因为闭包里的旧 state 互相覆盖。
    setState((current) => reduceCliEvent(current, event, Date.now()))
  }, [])

  /**
   * 输出批处理。id 恒为 'pty'：只有一个 PTY，不需要多路复用。
   * flush 时把一块文本当**一整块**送进 reducer——reducer 自己会处理发票与半行，
   * 这里不做拆行，避免两处都管换行。
   */
  const batcherRef = useRef<ReturnType<typeof createRafBatcher> | null>(null)
  if (batcherRef.current === null) {
    batcherRef.current = createRafBatcher({
      onFlush: (batched) => {
        const chunk = batched.get('pty')
        if (chunk === undefined || chunk === '') {
          return
        }
        dispatch({ type: 'output', data: chunk })
      }
    })
  }

  useEffect(() => {
    let alive = true

    const offEvent = window.pointstudio.cli.onEvent((event: CliRunEventDto) => {
      if (!alive) {
        return
      }
      if (event.type === 'output') {
        // 高频路径：只进缓冲区，等下一帧合并成一次 state 更新。
        batcherRef.current?.push('pty', event.data)
        return
      }
      if (event.type === 'exited') {
        // 尾帧必须先落地：崩溃前的最后几行就是最需要看的那几行。
        batcherRef.current?.flushNow()
        dispatch({ type: 'exited', code: event.code, reason: event.reason, verified: event.verified })
        return
      }
      dispatch({ type: 'hook', event: event.event })
    })

    // 挂载时先问一次主进程：可能是另一个页面启动的，也可能是上次没关掉。
    // 失败不致命（可能是 IPC 还没就绪），把错误码留在状态里供排错。
    if (!syncedRef.current) {
      syncedRef.current = true
      void (async () => {
        try {
          const status = await window.pointstudio.cli.status()
          if (!alive) {
            return
          }
          if (status.running && status.pid !== null) {
            dispatch({
              type: 'started',
              pid: status.pid,
              // 主进程的 status 不返回运行目录：如实传 null（渲染成「目录未知」），
              // 不要拿当前会话路径冒充，也不要传空串——空串会渲染成一条空路径。
              // 真实目录以首条 hook 事件的 cwd 为准。
              cwd: null,
              hooksConnected: status.hooksConnected
            })
          } else if (status.hooksConnected) {
            // 没在跑但有 hook 连接：如实标记，别让界面假装接通。
            setState((current) => ({ ...current, hooksConnected: status.hooksConnected }))
          }
        } catch {
          // 同步失败不影响订阅：真启动时会再拿到准确状态。
        }
      })()
    }

    return () => {
      alive = false
      // 切走时把缓冲冲掉：否则下次回来第一条输出会带着上一轮的半行。
      batcherRef.current?.flushNow()
      offEvent()
    }
    // 只在挂载时订阅一次：cwd 变化（切会话）不该重订阅，
    // 否则会打断正在跑的那一轮，也会把 batched 缓冲冲掉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch])

  const start = useCallback(async () => {
    if (cwd === null) {
      return
    }
    setBusy(true)
    try {
      const result = await window.pointstudio.cli.start({ agentId: CLI_AGENT_ID, cwd })
      if (!result.ok) {
        dispatch({ type: 'error', code: result.code })
        return
      }
      dispatch({
        type: 'started',
        pid: result.value.pid,
        cwd,
        hooksConnected: result.value.hooksConnected
      })
    } finally {
      setBusy(false)
    }
  }, [cwd, dispatch])

  const stop = useCallback(async () => {
    dispatch({ type: 'stopping' })
    try {
      const result = await window.pointstudio.cli.stop()
      if (!result.ok) {
        dispatch({ type: 'stop-failed', code: result.code })
      }
    } catch {
      // IPC 本身 reject（窗口正在关闭、通道未注册）：只记错误码不够，
      // phase 会永远停在 stopping，停止按钮消失、启动按钮又被挡住。
      // 走 stop-failed 退回 running，用户能再点一次，或看到「进程可能仍在运行」。
      dispatch({ type: 'stop-failed', code: 'E_CLI_STOP_FAILED' })
    }
  }, [dispatch])

  const send = useCallback(async () => {
    const text = draft.trim()
    if (text === '' || !running) {
      return
    }
    setDraft('')
    let disposal: CliPromptDisposalDto = 'not-delivered'
    try {
      const result = await window.pointstudio.cli.send(text)
      // 失败也要记一条：用户需要看到「这句话没送到」，而不是以为已发出。
      disposal = result.ok ? result.value : 'not-delivered'
      if (!result.ok) {
        dispatch({ type: 'error', code: result.code })
      }
    } finally {
      dispatch({ type: 'disposed', text, disposal })
    }
  }, [draft, running, dispatch])

  const clearOutput = useCallback(() => {
    // 只清终端区，不动工具事件：事件卡是结构化证据，清屏不该连带抹掉。
    setState((current) => ({ ...current, outputLines: [], outputTail: '' }))
  }, [])

  const lines = useMemo(() => visibleOutputLines(state), [state])
  const lastDisposal = state.disposals[state.disposals.length - 1] ?? null
  const shellState = state.phase === 'running' ? 'running' : state.phase === 'stopping' ? 'stopping' : 'idle'

  return (
    <section className="cli" aria-label="Command Code CLI 执行流">
      {/* ---- 运行条 ---- */}
      <header className="cli__bar">
        <span className="cli__id">command-code</span>

        <span className={`cli__phase cli__phase--${state.phase}`}>
          <i className={`cli__dot cli__dot--${state.phase}`} />
          {phaseLabel(state.phase)}
        </span>

        {state.pid !== null ? (
          <span className="cli__meta" title="进程 id">
            PID {state.pid}
          </span>
        ) : null}

        <span
          className={`cli__hook${state.hooksConnected ? ' cli__hook--on' : ''}`}
          title={
            state.hooksConnected
              ? 'Hook 已接通：工具调用会以结构化事件出现'
              : 'Hook 未接通：只有终端输出，看不到结构化的工具事件'
          }
        >
          {state.hooksConnected ? 'Hook 已接通' : '仅终端输出 · 未接通 Hook'}
        </span>

        <span className="cli__spacer" />

        {effectiveCwd !== null ? (
          <span className="cli__cwd" title={effectiveCwd}>
            {state.cwd !== null && cwdLabel !== null && state.cwd === cwd ? cwdLabel : effectiveCwd}
          </span>
        ) : running ? (
          /* 运行中但不知道目录（还没收到 hook 事件）：如实说不知道，
             别拿当前会话的路径冒充，也别显示成「没挂工作区」。 */
          <span className="cli__cwd cli__cwd--unknown" title="尚未收到 hook 事件，未知运行目录">
            目录未知
          </span>
        ) : null}

        {running ? (
          <button className="cli__btn cli__btn--stop" type="button" onClick={() => void stop()}>
            停止
          </button>
        ) : (
          <button
            className="cli__btn cli__btn--start"
            type="button"
            onClick={() => void start()}
            disabled={!canStart}
            title={cwd === null ? '需要先为当前会话挂一个工作区' : '启动 Command Code'}
          >
            启动
          </button>
        )}
      </header>

      {/* ---- 缺工作区引导：只在「真没挂工作区、且没在跑」时出现 ----
          cwd 为 null 有两种原因：确实没挂，或者运行中切到了未挂载的会话。
          后者进程还在跑，弹「需要先挂一个工作区」会让用户以为得重新挂载才能用。 */}
      {cwd === null && !running ? (
        <div className="cli__gate" role="note">
          <strong>需要先挂一个工作区</strong>
          <span>
            {workspaceMissingHint ??
              'Command Code 在真实目录里读写文件，请先为当前会话选择本地文件夹；挂载后这里会显示该路径。'}
          </span>
          {onMountWorkspace ? (
            <button className="cli__btn" type="button" onClick={onMountWorkspace}>
              <Icon name="folder" size={12} />
              选择本地文件夹
            </button>
          ) : null}
        </div>
      ) : null}

      {state.errorCode !== null ? (
        <div className="cli__error" role="alert">
          {describeError(state.errorCode)}
          <span className="cli__error-code">{state.errorCode}</span>
        </div>
      ) : null}

      {state.lastExit !== null ? (
        <div
          className={`cli__exit${state.lastExit.verified ? '' : ' cli__exit--warn'}`}
          role="status"
        >
          {formatExitSummary(state.lastExit)}
          {state.lastExit.verified ? null : (
            <span className="cli__exit-hint">
              进程可能仍在后台运行，重新启动前请确认没有残留的 command-code 进程。
            </span>
          )}
        </div>
      ) : null}

      <div className="cli__body">
        {/* ---- 主区一：Hook 工具事件卡流 ---- */}
        <div className="cli__events" aria-label="工具事件">
          {state.toolEvents.length === 0 ? (
            <p className="cli__events-empty">
              {state.hooksConnected
                ? '还没有工具事件。CLI 调用工具时会在这里逐条出现。'
                : '未接通 Hook，这里不会有结构化事件；下方终端仍会显示原始输出。'}
            </p>
          ) : (
            <ol className="cli__event-list">
              {state.toolEvents.map((card) => (
                <li key={card.id} className="cli__event">
                  <span className="cli__event-name">{card.toolName ?? card.event}</span>
                  <span className="cli__event-kind">{card.event}</span>
                  {card.cwd ? (
                    <span className="cli__event-cwd" title={card.cwd}>
                      {card.cwd}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* ---- 主区二：PTY 终端输出（可折叠 / 可清空） ---- */}
        <div className="cli__terminal">
          <div className="cli__terminal-head">
            <button
              className="cli__terminal-toggle"
              type="button"
              aria-expanded={outputOpen}
              onClick={() => setOutputOpen((value) => !value)}
            >
              <Icon name={outputOpen ? 'chevron-down' : 'chevron-right'} size={12} />
              终端输出
              <span className="cli__terminal-count">{lines.length}</span>
            </button>
            <span className="cli__spacer" />
            <button className="cli__link" type="button" onClick={clearOutput} disabled={lines.length === 0}>
              清空
            </button>
          </div>
          {outputOpen ? (
            <pre className="cli__output" aria-live="polite">
              {lines.length === 0 ? (
                <span className="cli__output-empty">启动后这里会显示 Command Code 的原始输出。</span>
              ) : (
                lines.join('\n')
              )}
            </pre>
          ) : null}
        </div>
      </div>

      {/* ---- 底部输入栏：运行态挂绕边流光 ---- */}
      <div
        className={`cli__composer lux-orbit lux-composer${running ? ' is-running' : ''}`}
        data-running={running ? 'true' : 'false'}
        data-state={shellState}
      >
        <textarea
          className="cli__input"
          value={draft}
          placeholder={running ? '输入要交给 Command Code 的内容，Enter 发送' : '先启动 CLI 才能发送'}
          disabled={!running}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <button
          className="cli__btn cli__btn--send"
          type="button"
          onClick={() => void send()}
          disabled={!running || draft.trim() === ''}
        >
          发送
        </button>
      </div>

      {/* ---- 投递四态反馈 + 历史 ---- */}
      {lastDisposal !== null ? (
        <div className={`cli__disposal cli__disposal--${lastDisposal.disposal}`} role="status">
          <span className="cli__disposal-label">{formatDisposalLabel(lastDisposal.disposal)}</span>
          <span className="cli__disposal-text" title={lastDisposal.text}>
            {lastDisposal.text}
          </span>
        </div>
      ) : null}

      {state.disposals.length > 1 ? (
        <details className="cli__history">
          <summary>投递历史（{state.disposals.length}）</summary>
          <ol className="cli__history-list">
            {state.disposals.map((record) => (
              <li key={record.id} className={`cli__history-row cli__disposal--${record.disposal}`}>
                <span className="cli__disposal-label">{formatDisposalLabel(record.disposal)}</span>
                <span className="cli__disposal-text" title={record.text}>
                  {record.text}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  )
}
