// Agent 头像：用 boring-avatars 在本地渲染确定性内联 SVG。
//
// 纯函数层在 lib/agentAvatar：它把数据库里那一个字符串解析成
// { variant, paletteId, colors, seed }，本组件只负责画出来。
// 零 <img>、零 .webp、零网络请求、零 dangerouslySetInnerHTML。
import Avatar from 'boring-avatars'

import { resolveAgentAvatar } from '../lib/agentAvatar'

export default function AgentAvatar({
  agentId,
  name,
  avatar = null,
  size = 16,
  className = ''
}: {
  agentId: string
  name: string
  /** 持久化的头像写法（见 lib/agentAvatar）；null 走自动匹配。 */
  avatar?: string | null
  size?: number
  className?: string
}) {
  const spec = resolveAgentAvatar(agentId, name, avatar)

  return (
    <span
      className={`agent-avatar${className === '' ? '' : ` ${className}`}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Avatar
        size={size}
        name={spec.seed}
        variant={spec.variant}
        colors={[...spec.colors]}
      />
    </span>
  )
}
