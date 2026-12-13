/**
 * New World - electron/channel/BotThreadOwnershipStore (inc-277)
 *
 * bot 线程所有权记录的持久化层 —— openclaw 三平台线程参与持久状态
 * (slack sent-thread-cache / mattermost thread-participation / msteams sent-message-cache) 等价,
 * 以仓库既有 persistedJson 版本化原子快照实现(SlackThreadParticipationStore inc-262 同一存储引擎偏离, 如实声明)。
 *
 * 【问题(inc-274 挂账)】BotThreadOwnership v1 为内存有界 Map —— 重启即清零, 所有权记录丢失后
 * bot 线程提及策略退化为通道级门控; openclaw 以平台读取面重取根消息判定所有权(无需持久化),
 * 本项目通道无消息读取 API, 本地出站跟踪是所有权事实面的唯一来源 —— 持久化是等价耐久性的必由路径。
 * openclaw 三平台线程参与状态均为持久 keyed store(重启保留):
 * slack ttlMs=0 / mattermost TTL 7 天 + readTimestamp=repliedAt / msteams TTL 24h + readTimestamp=sentAt,
 * 持久上限统一 1000 条; 本项目取 slack ttlMs=0 纪律(有效至有界最旧条目淘汰, 无保留龄)。
 *
 * 【对标取证(openclaw main, 活体实取, 存档 .tmp-build-logs/inc277-*)】
 *  - extensions/slack/src/sent-thread-cache.ts(5196B, 与 inc260 归档字节一致 —— 契约稳定):
 *    createPersistentDedupeCache, MAX_ENTRIES=5000 / PERSISTENT_MAX_ENTRIES=1000 / ttlMs=0,
 *    openStore → openKeyedStoreV2; register 值形状 {agentId?, repliedAt};
 *  - extensions/mattermost/src/mattermost/thread-participation.ts(2505B): TTL_MS=7 天,
 *    readTimestamp: repliedAt 原值 —— 恢复参与不得延长原提及豁免窗;
 *  - extensions/msteams/src/sent-message-cache.ts(3522B): TTL 24h, MAX_ENTRIES=20000,
 *    PERSISTENT_MAX_ENTRIES=1000(三平台同上限), readTimestamp 原发送时刻再素 —— 恢复条目保持 TTL 窗;
 *    每账户命名空间隔离(本项目单账号无对应物);
 *  - 代码搜索 openKeyedStoreV2 命中 213 文件 —— 持久状态为平台级基座而非通道内实现。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - openclaw 原生状态库 keyed store(SQLite 族) → 本项目 persistedJson 版本化原子快照
 *    (inc-262 / SendFailureLedger inc-239 同一引擎偏离: 单进程 Electron 无多写者, 不引入原生依赖重编译风险);
 *  - openclaw 按 key 持久化 → 本项目每次 record 整表快照落盘(快照有界 1000 条,
 *    写频率 = 线程回复频率, 与 inc-262 同量级, 写放大可控);
 *  - openclaw 三平台内存上限 5000/5000/20000 → 本项目内存 2000(BotThreadOwnership v1 原界)/ 持久 1000;
 *  - 无 account 作用域(单账号通道) → key = channelId|conversationId|threadId;
 *  - 键解析约束: channelId 与 conversationId 不含竖线字符(通道实例 ID 与平台会话 ID 无该字符);
 *    threadId 为第二个竖线后余部, 可含竖线字符(如实声明)。
 *
 * 【设计】
 *  - 纯快照存储: BotThreadOwnership 持有内存真源, 每次 record 整表快照落盘(有界 1000 条);
 *  - 载入与落盘前裁剪上限; 无保留龄裁剪(openclaw slack ttlMs=0 —— 计数有界, 如实声明);
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(三维必备非空、ownedAt 有限), 非法条目丢弃;
 *  - ownedAt 恢复不刷时刻(readTimestamp 纪律: 水合按 ownedAt 升序插入, 原时刻保留);
 *  - 存储失败非致命: 读写异常只 warn 不抛 —— 存储故障不得拖垮回复路径。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'

/** 所有权记录文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const BOT_THREAD_OWNERSHIP_SCHEMA_VERSION = 1

/** 持久快照上限 —— openclaw 三平台 PERSISTENT_MAX_ENTRIES = 1000 同口径(内存上限另为 BOT_THREAD_OWNERSHIP_MAX_ENTRIES = 2000) */
export const BOT_THREAD_OWNERSHIP_PERSIST_MAX_ENTRIES = 1000

/** 所有权记录条目(通道 + 会话 + 线程三维键; 无 account 作用域 —— 单账号通道) */
export interface BotThreadOwnershipEntry {
  channelId: string
  conversationId: string
  threadId: string
  ownedAt: number
}

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(磁盘数据是不可信输入) */
function coerceOwnershipEntry(raw: unknown): BotThreadOwnershipEntry | undefined {
  if (!isPlainRecord(raw)) return undefined
  const channelId = typeof raw.channelId === 'string' && raw.channelId ? raw.channelId : undefined
  const conversationId = typeof raw.conversationId === 'string' && raw.conversationId ? raw.conversationId : undefined
  const threadId = typeof raw.threadId === 'string' && raw.threadId ? raw.threadId : undefined
  const ownedAt = typeof raw.ownedAt === 'number' && Number.isFinite(raw.ownedAt) ? raw.ownedAt : undefined
  if (!channelId || !conversationId || !threadId || ownedAt === undefined) return undefined
  return { channelId, conversationId, threadId, ownedAt }
}

/** 裁剪纯函数: 至多 maxEntries 条(取最近); ownedAt 非有限数的条目视为非法剔除。
 *  无保留龄裁剪 —— openclaw slack ttlMs=0(有效至有界最旧条目淘汰), 仅计数有界。 */
export function boundOwnershipEntries(
  entries: readonly BotThreadOwnershipEntry[],
  maxEntries = BOT_THREAD_OWNERSHIP_PERSIST_MAX_ENTRIES,
): BotThreadOwnershipEntry[] {
  const kept = entries.filter((e) => Number.isFinite(e.ownedAt))
  return kept.length > maxEntries ? kept.slice(kept.length - maxEntries) : kept
}

/**
 * BotThreadOwnershipStore: 线程所有权快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/bot-thread-ownership.json; 测试可注入任意路径。
 */
export class BotThreadOwnershipStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/bot-thread-ownership.json) */
  static defaultPath(): string {
    return path.join(getHost().getPath('userData'), 'bot-thread-ownership.json')
  }

  /** 载入并排序 + 有界(ownedAt 升序, 上限 1000); 文件缺失 → []; 损坏/未来 schema → 空表(持久层自恢复, 非致命) */
  load(): BotThreadOwnershipEntry[] {
    let result
    try {
      result = readVersionedJson(this.filePath, BOT_THREAD_OWNERSHIP_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[BotThreadOwnership] 读取失败(非致命, 以空所有权表继续)', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn(`[BotThreadOwnership] 所有权记录文件 ${result.kind}(非致命, 以空所有权表继续)`, result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.entries
    if (!Array.isArray(raw)) return []
    const entries: BotThreadOwnershipEntry[] = []
    for (const item of raw) {
      const rec = coerceOwnershipEntry(item)
      if (rec) entries.push(rec)
    }
    entries.sort((a, b) => a.ownedAt - b.ownedAt)
    return boundOwnershipEntries(entries)
  }

  /** 整表快照落盘(原子写 + 有界裁剪); 失败只 warn 不抛 —— 存储故障不得拖垮回复路径 */
  save(entries: readonly BotThreadOwnershipEntry[]): void {
    try {
      writeVersionedJson(this.filePath, BOT_THREAD_OWNERSHIP_SCHEMA_VERSION, {
        entries: boundOwnershipEntries(entries).map((e) => ({
          channelId: e.channelId,
          conversationId: e.conversationId,
          threadId: e.threadId,
          ownedAt: e.ownedAt,
        })),
      })
    } catch (e) {
      this.log.warn('[BotThreadOwnership] 落盘失败(非致命, 内存所有权表继续)', e)
    }
  }
}
