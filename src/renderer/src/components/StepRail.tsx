// 浮动 Step Rail（Design §6「Floating Step Rail」）。
//
// 一条贴在输入栏上方的紧凑胶囊：状态点 + 第 N/M 步 + 正在做什么 + 改动统计。
// 所有判断都在 lib/stepRail.ts（可单测），这里只渲染。
// 没有活跃任务时 buildStepRail 返回 null，组件整体不渲染——常驻灰条会让
// 用户学会无视它，真有进度时也不看。
import type { StepRailView } from '../lib/stepRail'

export interface StepRailProps {
  view: StepRailView | null
}

export default function StepRail({ view }: StepRailProps) {
  if (view === null) {
    return null
  }

  return (
    <div className="step-rail" role="status" aria-live="polite">
      <i className={`status-dot ${view.tone} pulse`} aria-hidden="true" />
      <span className="step-rail__index">{view.index}</span>
      <span className="step-rail__sep" aria-hidden="true">
        ·
      </span>
      <span className="step-rail__text">{view.text}</span>
      {view.diff !== null ? (
        <>
          <span className="step-rail__sep" aria-hidden="true">
            ·
          </span>
          <span className="step-rail__diff">
            <span>{view.diff.files}</span>
            <span className="step-rail__add">{view.diff.added}</span>
            <span className="step-rail__del">{view.diff.removed}</span>
          </span>
        </>
      ) : null}
    </div>
  )
}
