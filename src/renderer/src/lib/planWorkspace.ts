// Phase 1.5：计划续跑时的「本轮用哪个工作区」解析。
//
// 为什么需要它：用户在「缺工作区」引导卡里选完工作区后，我们刚 `setWorkspace` 完就立刻续跑，
// 但 React 还没重渲染，闭包里的 conversation.workspaceId 仍是旧值（null）——
// 直接用闭包值会让主进程再次判「没有工作区」，用户陷入死循环。
// 所以续跑路径必须显式传入刚绑定的 id，这条规则抽成纯函数便于单测。
export function resolveRunWorkspaceId(
  override: string | null | undefined,
  conversationWorkspaceId: string | null | undefined
): string | null {
  if (override !== undefined) {
    return override !== null && override !== '' ? override : null
  }
  return typeof conversationWorkspaceId === 'string' && conversationWorkspaceId !== ''
    ? conversationWorkspaceId
    : null
}
