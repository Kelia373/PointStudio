// services/attachmentRetention —— 附图孤儿回收的判定口径。
//
// 单独成模块的原因：回收发生在「删消息之后、重发之前」这个窗口期，
// 本轮马上要重发的图在那个时刻已经没有任何消息引用它了。
// 口径只写一份，主进程与契约测试共用，避免两边各写一套而慢慢分叉。
import type { ConversationService } from './conversationService.ts'

/**
 * 全库剩余的图片引用集。
 *
 * @param conversations 会话服务（只用到 list / listMessages）
 * @param keepImageIds 本轮要重发、尚未写回消息的图片 id；这些必须一起算作「仍在用」
 */
export async function collectReferencedImageIds(
  conversations: Pick<ConversationService, 'list' | 'listMessages'>,
  keepImageIds: Iterable<string> = []
): Promise<Set<string>> {
  const ids = new Set<string>(keepImageIds)
  for (const conversation of await conversations.list()) {
    for (const message of await conversations.listMessages(conversation.id)) {
      for (const image of message.images ?? []) {
        ids.add(image.id)
      }
    }
  }
  return ids
}
