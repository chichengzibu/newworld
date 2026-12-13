/**
 * New World - electron/channel/BotThreadOwnership (inc-274)
 *
 * bot 线程所有权本地出站跟踪 —— openclaw resolveBotThreadMentionPolicy 所有权判定事实面
 * (活体实取 .tmp-build-logs/inc274-*):
 *  - src/channels/mention-gating.ts resolveBotThreadMentionPolicy: isBotOwnedThread +
 *    requireMentionInBotThreads 三态覆盖 —— true = requireMention 且隐式提及过滤为仅 native;
 *    false = 免提及; undefined = 不覆盖(跟随通道级)。
 *  - openclaw 所有权判定为平台读取面(extensions/feishu bot-thread-mentions.ts 取根消息验
 *    senderType=app 且发送者 = 本 bot; extensions/slack prepare-thread-mentions.ts 快路径
 *    parent_user_id = bot + 慢路径 thread starter 拉取) —— 本项目通道无消息读取 API,
 *    所有权事实面以本地出站跟踪等价: 本机在该线程发送过携带 threadId 的消息 → 记录所有权。
 *    偏离如实声明: 本地跟踪近似 openclaw 根作者判定(「bot 在该线程说过话」的参与近似),
 *    不含平台读取面校验; 持久化留 backlog(Slack 参与缓存 inc-260 → inc-262 同路径)。
 *
 * 【设计】Map 插入序即 LRU 序(delete + set 移尾), 超界淘汰最旧未触达条目
 * (SlackThreadParticipation inc-260 同纪律); 空参诚实忽略/false。
 */

/** 所有权记录上限(SlackThreadParticipation 同界; 单进程取 2000 防内存泄漏) */
export const BOT_THREAD_OWNERSHIP_MAX_ENTRIES = 2000

/** key(channelId|conversationId|threadId) → ownedAt(epoch ms); Map 插入序即 LRU 序 */
const ownership = new Map<string, number>()

function makeKey(channelId: string, conversationId: string, threadId: string): string {
  return channelId + '|' + conversationId + '|' + threadId
}

/** 记录本机发送过的线程消息所有权(openclaw 所有权事实面本地出站跟踪等价; 空参诚实忽略) */
export function recordBotThreadOwnership(channelId: string, conversationId: string, threadId: string): void {
  if (!channelId || !conversationId || !threadId) return
  const key = makeKey(channelId, conversationId, threadId)
  ownership.delete(key)
  ownership.set(key, Date.now())
  while (ownership.size > BOT_THREAD_OWNERSHIP_MAX_ENTRIES) {
    const oldest = ownership.keys().next().value
    if (oldest === undefined) break
    ownership.delete(oldest)
  }
}

/** 查询本机是否在该线程发送过消息(openclaw isBotOwnedThread 事实面本地等价; 空参诚实 false) */
export function isBotThreadOwned(channelId: string, conversationId: string, threadId: string): boolean {
  if (!channelId || !conversationId || !threadId) return false
  return ownership.has(makeKey(channelId, conversationId, threadId))
}

/** 清空所有权记录(测试隔离 + 诚实清除语义; openclaw clearForTest 同纪律) */
export function clearBotThreadOwnership(): void {
  ownership.clear()
}
