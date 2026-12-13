/**
 * New World - electron/channel/SlackThreadParticipation（inc-260）
 *
 * Slack 线程参与缓存 —— bot 参与过的线程记录（openclaw sent-thread-cache.ts 等价，内存有界 v1）。
 *
 * 【问题（SlackSocketReceiver inc-247 挂账）】requireMention 门控开启后，bot 在线程中首次回复后，
 * 同线程后续消息仍需 @提及才响应 —— bot 无法 stay engaged 在自己参与的线程里。
 * openclaw 用线程参与缓存解决：bot 回复过某线程 → 记录参与 → 同线程后续消息免 @提及自动响应。
 *
 * 【对标取证（openclaw main, 活体实取 .tmp-build-logs/inc260-*）】
 *  - extensions/slack/src/sent-thread-cache.ts（5196B）：recordSlackThreadParticipation /
 *    hasSlackThreadParticipation / hasSlackThreadParticipationWithPersistence ——
 *    「Cache of Slack threads the bot has participated in. Used to auto-respond in threads
 *    without requiring @mention after the first reply.」MAX_ENTRIES=5000、PERSISTENT_MAX_ENTRIES=1000、
 *    ttlMs=0（有效至有界最旧条目淘汰）、persistent keyed store（openKeyedStoreV2，重启保留）。
 *  - extensions/slack/src/monitor/message-handler/prepare-thread-mentions.ts（3499B）：
 *    bot_thread_participant 隐式提及证据收集 —— 非 DM + 有 thread_ts + 未显式提及 +
 *    implicitMentions.threadParticipation 启用 + hasSlackThreadParticipationWithPersistence(channel, thread_ts)
 *    → push 'bot_thread_participant'。
 *
 * 【与 openclaw 的偏离（如实声明）】
 *  - openclaw 原生状态库 keyed store（openKeyedStoreV2 → openclaw-state-db, SQLite 族; plugin-state-store.ts
 *    活体实取存档 inc262-*）→ 本项目以仓库 persistedJson 版本化原子快照实现（SendFailureLedger inc-239
 *    同一存储引擎偏离: 单进程 Electron 无多写者, 不引入原生依赖的重编译风险, 单进程下无实质收益）;
 *    openclaw 按 key 持久化 → 本项目每次 record 整表快照落盘（快照有界 1000 条, 写频率 = 线程回复频率,
 *    与失败台账持久化路径同量级, 写放大可控, 如实声明）;
 *  - openclaw MAX_ENTRIES=5000 内存 / PERSISTENT_MAX_ENTRIES=1000 持久 → 本项目内存 2000 / 持久快照 1000
 *    （SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES, openclaw 持久上限同口径）;
 *  - 无 account/teamId 作用域（单账号通道）→ key = channelId:threadTs;
 *  - 失败通知去重（failure-notice.ts）不移植 —— 本项目失败治理面独立（SendFailureLedger/冷却面板）。
 *
 * 【设计】Map 插入序即 LRU 序（delete + set 移尾），超界淘汰最旧未触达条目；空参诚实忽略/false。
 * 【inc-262 持久化】attachSlackThreadParticipationStore 挂接持久层: attach 时自快照水合（repliedAt 升序插入 LRU）;
 * record 整表快照落盘; clear 清内存与持久双清（测试隔离 + 诚实清除语义）; 存储失败非致命（只 warn）。
 */
import type { SlackThreadParticipationEntry, SlackThreadParticipationStore } from './SlackThreadParticipationStore'

/** 参与记录上限（openclaw MAX_ENTRIES=5000 同口径有界；本项目单进程取 2000 防内存泄漏） */
export const SLACK_THREAD_PARTICIPATION_MAX_ENTRIES = 2000

/** key（channelId:threadTs）→ repliedAt（epoch ms）；Map 插入序即 LRU 序 */
const participation = new Map<string, number>()

/** inc-262: 持久层挂接点（缺位 = 纯内存 v1 行为不变；bootstrap 启动挂接, 存储失败非致命） */
let participationStore: SlackThreadParticipationStore | undefined

function makeKey(channelId: string, threadTs: string): string {
  return channelId + ':' + threadTs
}

/** 记录 bot 在线程中的参与（openclaw recordSlackThreadParticipation 等价；空参诚实忽略） */
export function recordSlackThreadParticipation(channelId: string, threadTs: string): void {
  if (!channelId || !threadTs) return
  const key = makeKey(channelId, threadTs)
  participation.delete(key)
  participation.set(key, Date.now())
  while (participation.size > SLACK_THREAD_PARTICIPATION_MAX_ENTRIES) {
    const oldest = participation.keys().next().value
    if (oldest === undefined) break
    participation.delete(oldest)
  }
  // inc-262: 挂接持久层时整表快照落盘（openclaw register 持久语义等价; 存储失败非致命由 store 侧收口）
  persistSnapshot()
}

/** 查询 bot 是否参与过该线程（openclaw hasSlackThreadParticipation 等价；空参诚实 false） */
export function hasSlackThreadParticipation(channelId: string, threadTs: string): boolean {
  if (!channelId || !threadTs) return false
  return participation.has(makeKey(channelId, threadTs))
}

/** 清空参与缓存（测试隔离用）—— inc-262: 内存与持久双清（挂接持久层时同步清空快照; openclaw clearForTest 同精神） */
export function clearSlackThreadParticipationCache(): void {
  participation.clear()
  if (participationStore) participationStore.save([])
}

/** 当前参与记录数（测试断言用） */
export function slackThreadParticipationSize(): number {
  return participation.size
}

/** inc-262: 挂接持久层并水合 —— 载入快照入内存 LRU（repliedAt 升序插入, 最旧在前; 内存有界纪律不变）;
 * 重复挂接覆盖旧挂接点（幂等）。载入失败非致命（store 侧已降级空表）。 */
export function attachSlackThreadParticipationStore(store: SlackThreadParticipationStore): void {
  participationStore = store
  participation.clear()
  for (const entry of store.load()) {
    participation.set(makeKey(entry.channelId, entry.threadTs), entry.repliedAt)
  }
  while (participation.size > SLACK_THREAD_PARTICIPATION_MAX_ENTRIES) {
    const oldest = participation.keys().next().value
    if (oldest === undefined) break
    participation.delete(oldest)
  }
}

/** inc-262: 解除持久层挂接（测试隔离; 内存状态保留, 重新 attach 重新水合） */
export function detachSlackThreadParticipationStore(): void {
  participationStore = undefined
}

/** inc-262: 整表快照落盘（挂接持久层时; key 按首个冒号解析回 channelId/threadTs —— threadTs 与 channelId
 *  均不含冒号, openclaw register 值形状 {channelId, threadTs, repliedAt} 等价） */
function persistSnapshot(): void {
  if (!participationStore) return
  const entries: SlackThreadParticipationEntry[] = []
  for (const [key, repliedAt] of participation) {
    const sep = key.indexOf(':')
    if (sep <= 0) continue
    entries.push({ channelId: key.slice(0, sep), threadTs: key.slice(sep + 1), repliedAt })
  }
  participationStore.save(entries)
}
