/**
 * ConversationSearch — 会话全文检索（纯函数，无模块态）
 *
 * 真源 = ChatConfig.conversations（main 侧内存 Map，落盘 JSON）。渲染层
 * 镜像只用于即时回显；排序、摘要与限量统一收敛在这里，IPC 与任何直接
 * 调用方得到同一结果，避免两套搜索口径。
 *
 * 匹配规则：
 * - 大小写不敏感（CJK 不受大小写影响，天然子串命中）；
 * - 标题命中权重高于正文命中；同分按命中消息时间新近度排序；
 * - 每个会话只返回一条最佳命中（标题 + 首条命中消息摘要 + 命中计数），
 *   侧栏单击即跳转，不做消息级展开；
 * - 空查询直接返回空数组，不扫描。
 */
import type { Conversation } from './ChatTypes'

export interface ConversationSearchHit {
  conversationId: string
  title: string
  /** 首条命中消息的摘要（围绕关键词取窗）；仅标题命中时为空串 */
  snippet: string
  /** 命中消息时间戳；仅标题命中时为会话 updatedAt */
  timestamp: number
  /** 标题命中记 1，加正文命中消息条数 */
  matchCount: number
  score: number
}

export interface ConversationSearchOptions {
  /** 最多返回的会话数，默认 50 */
  limit?: number
  /** 摘要窗口字符数（关键词前后各约一半），默认 60 */
  snippetChars?: number
}

const DEFAULT_LIMIT = 50
const DEFAULT_SNIPPET_CHARS = 60
const TITLE_SCORE = 100
const MESSAGE_SCORE = 10

export function searchConversations(
  conversations: Conversation[],
  query: string,
  options: ConversationSearchOptions = {},
): ConversationSearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT)
  const snippetChars = Math.max(8, options.snippetChars ?? DEFAULT_SNIPPET_CHARS)

  const hits: ConversationSearchHit[] = []
  for (const conversation of conversations) {
    const titleHit = conversation.title.toLowerCase().includes(needle)
    let messageHits = 0
    let snippet = ''
    let snippetTimestamp = conversation.updatedAt
    for (const message of conversation.messages) {
      if (!message.content) continue
      const index = message.content.toLowerCase().indexOf(needle)
      if (index < 0) continue
      messageHits += 1
      if (!snippet) {
        snippet = buildSnippet(message.content, index, needle.length, snippetChars)
        snippetTimestamp = message.timestamp
      }
    }
    if (!titleHit && messageHits === 0) continue
    hits.push({
      conversationId: conversation.id,
      title: conversation.title,
      snippet,
      timestamp: snippetTimestamp,
      matchCount: (titleHit ? 1 : 0) + messageHits,
      score: (titleHit ? TITLE_SCORE : 0) + messageHits * MESSAGE_SCORE,
    })
  }

  hits.sort((a, b) => b.score - a.score || b.timestamp - a.timestamp)
  return hits.slice(0, limit)
}

function buildSnippet(
  content: string,
  matchIndex: number,
  needleLength: number,
  chars: number,
): string {
  const radius = Math.floor(chars / 2)
  const start = Math.max(0, matchIndex - radius)
  const end = Math.min(content.length, matchIndex + needleLength + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < content.length ? '…' : ''
  return prefix + content.slice(start, end) + suffix
}