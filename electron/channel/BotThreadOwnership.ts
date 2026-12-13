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
 *    不含平台读取面校验; 【inc-277】持久化已闭合(BotThreadOwnershipStore persistedJson 快照, openclaw 三平台线程参与持久状态等价, .tmp-build-logs/inc277-* 活体取证)。
 *
 * 【设计】Map 插入序即 LRU 序(delete + set 移尾), 超界淘汰最旧未触达条目
 * (SlackThreadParticipation inc-260 同纪律); 空参诚实忽略/false。
 * 【inc-277 持久化】attachBotThreadOwnershipStore 挂接: attach 时自快照水合(ownedAt 升序插入 LRU, ownedAt 恢复不刷时刻 —— openclaw readTimestamp 纪律);
 * record 整表快照落盘; clear 内存与持久双清; 挂接点缺位 = 纯内存 v1 行为不变; 存储失败非致命(store 侧收口)。
 */

import type { BotThreadOwnershipEntry, BotThreadOwnershipStore } from './BotThreadOwnershipStore'

/** 所有权记录上限(SlackThreadParticipation 同界; 单进程取 2000 防内存泄漏) */
export const BOT_THREAD_OWNERSHIP_MAX_ENTRIES = 2000

/** 【inc-287】IPC 展示面条目上限(展示面有界; total 仍回报全量) */
export const BOT_THREAD_OWNERSHIP_LIST_LIMIT = 200

/** key(channelId|conversationId|threadId) → ownedAt(epoch ms); Map 插入序即 LRU 序 */
const ownership = new Map<string, number>()

/** inc-277: 持久层挂接点(缺位 = 纯内存 v1 行为不变; bootstrap 启动挂接, 存储失败非致命) */
let ownershipStore: BotThreadOwnershipStore | undefined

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
  // 【inc-277】挂接持久层时整表快照落盘(openclaw register 持久语义等价; 存储失败非致命由 store 侧收口)
  persistSnapshot()
}

/** 查询本机是否在该线程发送过消息(openclaw isBotOwnedThread 事实面本地等价; 空参诚实 false) */
export function isBotThreadOwned(channelId: string, conversationId: string, threadId: string): boolean {
  if (!channelId || !conversationId || !threadId) return false
  return ownership.has(makeKey(channelId, conversationId, threadId))
}

/** 清空所有权记录(测试隔离 + 诚实清除语义; openclaw clearForTest 同纪律) */
export function clearBotThreadOwnership(): void {
  ownership.clear()
  // 【inc-277】挂接持久层时同步清空快照(测试隔离 + 诚实清除语义)
  if (ownershipStore) ownershipStore.save([])
}

/** 当前所有权记录数(测试断言用) */
export function botThreadOwnershipSize(): number {
  return ownership.size
}

/** 【inc-277】挂接持久层并水合 —— 载入快照入内存 LRU(ownedAt 升序插入, 最旧在前; 内存有界纪律不变);
 * ownedAt 恢复不刷时刻(openclaw mattermost/msteams readTimestamp 纪律: 恢复条目保持原时刻, 不延长豁免窗)。重复挂接覆盖旧挂接点(幂等)。载入失败非致命(store 侧已降级空表)。 */
export function attachBotThreadOwnershipStore(store: BotThreadOwnershipStore): void {
  ownershipStore = store
  ownership.clear()
  for (const entry of store.load()) {
    ownership.set(makeKey(entry.channelId, entry.conversationId, entry.threadId), entry.ownedAt)
  }
  while (ownership.size > BOT_THREAD_OWNERSHIP_MAX_ENTRIES) {
    const oldest = ownership.keys().next().value
    if (oldest === undefined) break
    ownership.delete(oldest)
  }
}

/** 【inc-277】解除持久层挂接(测试隔离; 内存状态保留, 重新 attach 重新水合) */
export function detachBotThreadOwnershipStore(): void {
  ownershipStore = undefined
}

/** 【inc-287】key 解析(persistSnapshot 与 listBotThreadOwnership 共用): channelId 与 conversationId 不含竖线,
 * threadId 为第二个竖线后余部可含竖线(openclaw register 值形状等价); 非法 key 返回 undefined */
function parseOwnershipKey(key: string): { channelId: string; conversationId: string; threadId: string } | undefined {
  const first = key.indexOf('|')
  const rest = first < 0 ? '' : key.slice(first + 1)
  const second = rest.indexOf('|')
  if (first < 0 || second < 0) return undefined
  return { channelId: key.slice(0, first), conversationId: rest.slice(0, second), threadId: rest.slice(second + 1) }
}

/** 【inc-287】所有权记录读面(openclaw thread participation 可见性纪律等价): 返回 ownedAt 降序条目;
 * limit 封顶条数(缺省全量 —— 内存已由 LRU 上界约束); 稳定排序, 同时刻条目保持插入序 */
export function listBotThreadOwnership(limit?: number): Array<BotThreadOwnershipEntry> {
  const entries: BotThreadOwnershipEntry[] = []
  for (const [key, ownedAt] of ownership) {
    const parsed = parseOwnershipKey(key)
    if (!parsed) continue
    entries.push({ ...parsed, ownedAt })
  }
  entries.sort((a, b) => b.ownedAt - a.ownedAt)
  return typeof limit === 'number' && limit >= 0 ? entries.slice(0, limit) : entries
}

/** 【inc-277】整表快照落盘(挂接持久层时; key 经 parseOwnershipKey 解析回三维, openclaw register 值形状等价) */
function persistSnapshot(): void {
  if (!ownershipStore) return
  const entries: BotThreadOwnershipEntry[] = []
  for (const [key, ownedAt] of ownership) {
    const parsed = parseOwnershipKey(key)
    if (!parsed) continue
    entries.push({ ...parsed, ownedAt })
  }
  ownershipStore.save(entries)
}
