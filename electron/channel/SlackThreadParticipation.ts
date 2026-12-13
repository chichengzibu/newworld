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
 *  - openclaw 持久化 keyed store（重启保留参与记录）→ 本项目 v1 内存有界 Map（重启即清零；
 *    单进程 Electron，参与记录频率高（每次线程回复），快照写放大，持久化留 backlog）；
 *  - 无 account/teamId 作用域（单账号通道）→ key = channelId:threadTs；
 *  - 失败通知去重（failure-notice.ts）不移植 —— 本项目失败治理面独立（SendFailureLedger/冷却面板）。
 *
 * 【设计】Map 插入序即 LRU 序（delete + set 移尾），超界淘汰最旧未触达条目；空参诚实忽略/false。
 */
/** 参与记录上限（openclaw MAX_ENTRIES=5000 同口径有界；本项目单进程取 2000 防内存泄漏） */
export const SLACK_THREAD_PARTICIPATION_MAX_ENTRIES = 2000

/** key（channelId:threadTs）→ repliedAt（epoch ms）；Map 插入序即 LRU 序 */
const participation = new Map<string, number>()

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
}

/** 查询 bot 是否参与过该线程（openclaw hasSlackThreadParticipation 等价；空参诚实 false） */
export function hasSlackThreadParticipation(channelId: string, threadTs: string): boolean {
  if (!channelId || !threadTs) return false
  return participation.has(makeKey(channelId, threadTs))
}

/** 清空参与缓存（测试隔离用） */
export function clearSlackThreadParticipationCache(): void {
  participation.clear()
}

/** 当前参与记录数（测试断言用） */
export function slackThreadParticipationSize(): number {
  return participation.size
}
