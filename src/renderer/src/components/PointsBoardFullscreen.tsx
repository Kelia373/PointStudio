// 全屏 Points Board 架构树（Design §6「Fullscreen Points Board Mode」）。
//
// 覆盖中+右栏，把大纲摊成水平树：主干在左，支脉在右，中间是曲线连接。
// 覆盖层只读：本轮没有 points:* 持久化通道，节点全部来自 pointsBoardView
// 的本地派生。界面上必须显式标注这一点（board.notice），不能让人以为已落盘。
import { useEffect, useState } from 'react'

import type { FlatRow, PointTreeNodeDto, PointsBoardView } from '../lib/pointsBoardView'
import Icon from './Icon'

const STATUS_LABEL: Record<PointTreeNodeDto['status'], string> = {
  exploring: '活跃探索',
  crystallized: '已结晶',
  pending: '待拍板',
  archived: '已归档'
}

export interface PointsBoardFullscreenProps {
  board: PointsBoardView
  rows: FlatRow[]
  selectedId: string | null
  onSelect: (id: string) => void
  onClose: () => void
}

/** 缩放档位：0.7 – 1.4，步进 0.1。 */
const ZOOM_MIN = 0.7
const ZOOM_MAX = 1.4

export default function PointsBoardFullscreen({
  board,
  rows,
  selectedId,
  onSelect,
  onClose
}: PointsBoardFullscreenProps) {
  const [zoom, setZoom] = useState(1)
  const selected = rows.find((row) => row.node.id === selectedId)?.node ?? null

  // Esc 关闭：全屏覆盖层不给键盘出口是最常见的可用性事故
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // 只看主干与第一层支脉画两列；更深的层级在大纲里看
  const root = rows.find((row) => row.depth === 0)?.node ?? null
  const branches = rows.filter((row) => row.depth === 1).map((row) => row.node)

  return (
    <div className="fs-board" role="dialog" aria-modal="true" aria-label="Points Board 全屏架构树">
      <div className="fs-board-bar">
        <div className="fs-board-title">
          <span className="fs-board-kind">Points Board · 全屏架构树</span>
          <span className="ro-badge">{board.notice}</span>
        </div>
        <button className="tb-pill-btn" type="button" onClick={onClose}>
          <Icon name="maximize-2" size={12} />
          返回三栏工作台
        </button>
      </div>

      <div className="fs-canvas">
        {root === null ? (
          <p className="fs-empty">没有可展示的架构。先在对话里跑一次计划，主干会出现在这里。</p>
        ) : (
          <div className="fs-tree" style={{ ['--fs-zoom' as string]: String(zoom) }}>
            <div className="fs-col-root">
              <FsCard node={root} selectedId={selectedId} onSelect={onSelect} root />
            </div>

            {branches.length > 0 ? (
              <>
                {/* 曲线连接：主干 → 各支脉。纯装饰，读屏跳过 */}
                <svg
                  className="fs-connector"
                  viewBox={`0 0 88 ${Math.max(1, branches.length) * 96}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {branches.map((node, index) => {
                    const y = index * 96 + 48
                    return (
                      <path
                        key={node.id}
                        d={`M0 ${(branches.length * 96) / 2} C44 ${(branches.length * 96) / 2}, 44 ${y}, 88 ${y}`}
                        stroke={`var(--pb-${node.status})`}
                        strokeWidth="1.6"
                        fill="none"
                        strokeOpacity="0.8"
                      />
                    )
                  })}
                </svg>

                <div className="fs-col-children">
                  {branches.map((node) => (
                    <FsCard key={node.id} node={node} selectedId={selectedId} onSelect={onSelect} />
                  ))}
                </div>
              </>
            ) : null}
          </div>
        )}

        {selected !== null ? (
          <div className="fs-detail" role="status">
            <span className="pb-node-kind">{STATUS_LABEL[selected.status]}</span>
            <strong className="fs-detail-title">{selected.title}</strong>
            {selected.summary ? <span className="fs-detail-desc">{selected.summary}</span> : null}
          </div>
        ) : null}
      </div>

      <div className="fs-controls">
        <div className="fs-zoom-group">
          <button
            className="fs-ctrl-btn"
            type="button"
            title="缩小"
            aria-label="缩小"
            disabled={zoom <= ZOOM_MIN}
            onClick={() => setZoom((value) => Math.max(ZOOM_MIN, Number((value - 0.1).toFixed(1))))}
          >
            −
          </button>
          <span className="fs-zoom-val">{Math.round(zoom * 100)}%</span>
          <button
            className="fs-ctrl-btn"
            type="button"
            title="放大"
            aria-label="放大"
            disabled={zoom >= ZOOM_MAX}
            onClick={() => setZoom((value) => Math.min(ZOOM_MAX, Number((value + 0.1).toFixed(1))))}
          >
            +
          </button>
        </div>
        <button className="fs-ctrl-btn" type="button" onClick={() => setZoom(1)}>
          适应宽度
        </button>
        <span className="fs-count">
          主干 1 · 支脉 {branches.length} · 全部 {rows.length}
        </span>
      </div>
    </div>
  )
}

function FsCard({
  node,
  selectedId,
  onSelect,
  root = false
}: {
  node: PointTreeNodeDto
  selectedId: string | null
  onSelect: (id: string) => void
  root?: boolean
}) {
  return (
    <button
      className={`fs-node${root ? ' fs-node--root' : ''}${
        node.id === selectedId ? ' is-selected' : ''
      } pb-node--${node.status}`}
      type="button"
      onClick={() => onSelect(node.id)}
      aria-pressed={node.id === selectedId}
    >
      <span className="pb-node-top">
        <span className="pb-node-title">{node.title}</span>
        <span className={`pb-badge pb-badge--${node.status}`}>{STATUS_LABEL[node.status]}</span>
      </span>
      {node.summary ? <span className="pb-node-desc">{node.summary}</span> : null}
    </button>
  )
}
