// ThinkingBlock —— 推理模型的思考过程折叠块（对齐设计稿）。
//
// 无外框：只有一行折叠头 + 可选展开区，展开区左侧一条 2px 导引竖线。
// 折叠头：`⌄ 已思考 4.2s · <首行摘要>`；流式思考阶段显示「思考中…」并默认展开。
//
// 三条交互规则（都有单测盯着，别凭感觉改）：
// 1. 不流式时默认收起——用户关心的是答案，思考是过程；
// 2. 正文到达（streamingReasoning 由 true 变 false）自动收起；
// 3. 用户手动点过之后，本次流式期间不再被自动状态覆盖（manual 一旦置位就不再回落），
//    否则「我刚点开看，它自己又收起来了」。
import { Fragment, useEffect, useRef, useState } from 'react'

import Icon from './Icon'
import { parseThinkingMarkdown, type ThinkingInline } from '../lib/thinkingMarkdown'
import { thinkingHeadline } from '../lib/thinkingSummary'

export default function ThinkingBlock({
  reasoning,
  streamingReasoning = false,
  durationMs
}: {
  reasoning: string
  streamingReasoning?: boolean
  durationMs?: number
}) {
  const [open, setOpen] = useState(streamingReasoning)
  const manual = useRef(false)

  useEffect(() => {
    if (manual.current) {
      return
    }
    setOpen(streamingReasoning)
  }, [streamingReasoning])

  if (reasoning.trim() === '') {
    return null
  }

  const headline = thinkingHeadline({
    reasoning,
    streaming: streamingReasoning,
    ...(durationMs === undefined ? {} : { durationMs })
  })

  return (
    <div className={`thinking${open ? ' is-open' : ''}${streamingReasoning ? ' is-live' : ''}`}>
      <button
        className="thinking__head"
        type="button"
        aria-expanded={open}
        onClick={() => {
          manual.current = true
          setOpen((value) => !value)
        }}
      >
        <Icon
          name="arrow-down"
          className={`thinking__caret${open ? ' is-open' : ''}`}
          size={12}
        />
        {/* 流式中才有的脉冲点：说明「还在生成」，结束后这个点没有意义。 */}
        {streamingReasoning ? <span className="thinking__dot is-live" /> : null}
        <span className="thinking__title">{headline}</span>
      </button>
      {open ? (
        <div className="thinking__body">
          <div className="thinking__guide">
            <ThinkingMarkdown source={reasoning} />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * 轻量 Markdown 渲染：把 token 直接映射成 React 元素。
 *
 * 刻意不拼 HTML 字符串（`dangerouslySetInnerHTML`）——思考内容来自模型，
 * 是外部输入；用元素渲染就不存在注入面，也不必维护一套转义规则。
 */
function ThinkingMarkdown({ source }: { source: string }) {
  const lines = parseThinkingMarkdown(source)
  return (
    <>
      {lines.map((line, index) => {
        if (line.kind === 'list') {
          const Tag = line.ordered ? 'ol' : 'ul'
          return (
            <Tag
              key={index}
              className="thinking__list"
              {...(line.ordered && line.start !== 1 ? { start: line.start } : {})}
            >
              {line.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <Inline tokens={item} />
                </li>
              ))}
            </Tag>
          )
        }
        return (
          <p key={index} className="thinking__p">
            <Inline tokens={line.inlines} />
          </p>
        )
      })}
    </>
  )
}

function Inline({ tokens }: { tokens: ThinkingInline[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === 'code') {
          return (
            <code key={index} className="thinking__code">
              {token.text}
            </code>
          )
        }
        if (token.kind === 'strong') {
          return (
            <strong key={index} className="thinking__strong">
              {token.text}
            </strong>
          )
        }
        return <Fragment key={index}>{token.text}</Fragment>
      })}
    </>
  )
}
