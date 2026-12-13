/**
 * New World - electron/channel/SlackThreadParticipationStore（inc-262）
 *
 * Slack 线程参与记录的持久化层 —— openclaw sent-thread-cache persistent keyed store 等价,
 * 以仓库既有 persistedJson 版本化原子快照实现(与 SendFailureLedger inc-239 同一存储引擎偏离, 如实声明)。
 *
 * 【问题(inc-260 挂账)】SlackThreadParticipation v1 为内存有界 Map —— 重启即清零,
 * bot 线程参与记录丢失后同线程后续消息仍需 @提及(bot 无法 stay engaged)。
 * openclaw 用持久化 keyed store 解决(重启保留)。
 *
 * 【对标取证(openclaw main, 活体实取, 存档 .tmp-build-logs/inc260-* 与 inc262-*)】
 *  - extensions/slack/src/sent-thread-cache.ts(5196B): createPersistentDedupeCache ——
 *    namespace slack.thread-participation、maxSize=5000(内存)、persistent.maxEntries=1000(持久上限)、
 *    ttlMs=0(有效至有界最旧条目淘汰 —— 无保留龄, 仅计数有界)、openStore → openKeyedStoreV2;
 *    record → register(key, {agentId?, repliedAt}); 读 → peek(内存)/lookup(含持久);
 *    clearForTest 清内存与持久。
 *  - src/plugin-state-store.ts(26855B, inc262 实取): openKeyedStoreV2 → createPluginStateKeyedStoreV2,
 *    底层 openclaw-state-db(SQLite 族) —— openclaw 持久化引擎为原生状态库; 本项目单进程 Electron
 *    无多写者, 用 persistedJson 版本化原子写(SendFailureLedger 同偏离: 不引入原生依赖的重编译风险,
 *    单进程下无实质收益)。
 *
 * 【设计】
 *  - 纯快照存储: SlackThreadParticipation 持有内存真源, 每次 record 整表快照落盘(有界 1000 条);
 *  - 载入与落盘前裁剪上限; 无保留龄(openclaw ttlMs=0 —— 计数有界, 如实声明);
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(channelId/threadTs 必备非空、repliedAt 有限), 非法条目丢弃;
 *  - 存储失败非致命: 读写异常只 warn 不抛 —— 「存储失败不得拖垮发送路径」(openclaw 健康纪律等价)。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'

/** 参与记录文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION = 1

/** 持久快照上限 —— openclaw PERSISTENT_MAX_ENTRIES = 1000 同口径(内存上限另为 SLACK_THREAD_PARTICIPATION_MAX_ENTRIES = 2000) */
export const SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES = 1000

/** 参与记录条目(openclaw register 值形状 {channelId, threadTs, repliedAt} 等价; 无 account/teamId 作用域 —— 单账号通道) */
export interface SlackThreadParticipationEntry {
  channelId: string
  threadTs: string
  repliedAt: number
}

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(磁盘数据是不可信输入) */
function coerceParticipationEntry(raw: unknown): SlackThreadParticipationEntry | undefined {
  if (!isPlainRecord(raw)) return undefined
  const channelId = typeof raw.channelId === 'string' && raw.channelId ? raw.channelId : undefined
  const threadTs = typeof raw.threadTs === 'string' && raw.threadTs ? raw.threadTs : undefined
  const repliedAt = typeof raw.repliedAt === 'number' && Number.isFinite(raw.repliedAt) ? raw.repliedAt : undefined
  if (!channelId || !threadTs || repliedAt === undefined) return undefined
  return { channelId, threadTs, repliedAt }
}

/** 裁剪纯函数: 至多 maxEntries 条(取最近); repliedAt 非有限数的条目视为非法剔除。
 *  无保留龄裁剪 —— openclaw ttlMs=0(有效至有界最旧条目淘汰), 仅计数有界。 */
export function boundParticipationEntries(
  entries: readonly SlackThreadParticipationEntry[],
  maxEntries = SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES,
): SlackThreadParticipationEntry[] {
  const kept = entries.filter((e) => Number.isFinite(e.repliedAt))
  return kept.length > maxEntries ? kept.slice(kept.length - maxEntries) : kept
}

/**
 * SlackThreadParticipationStore: 线程参与快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/slack-thread-participation.json; 测试可注入任意路径。
 */
export class SlackThreadParticipationStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/slack-thread-participation.json) */
  static defaultPath(): string {
    return path.join(getHost().getPath('userData'), 'slack-thread-participation.json')
  }

  /** 载入并排序 + 有界(repliedAt 升序, 上限 1000); 文件缺失 → []; 损坏/未来 schema → 空表(持久层自恢复, 非致命) */
  load(): SlackThreadParticipationEntry[] {
    let result
    try {
      result = readVersionedJson(this.filePath, SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[SlackThreadParticipation] 读取失败(非致命, 以空参与表继续)', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn(`[SlackThreadParticipation] 参与记录文件 ${result.kind}(非致命, 以空参与表继续)`, result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.entries
    if (!Array.isArray(raw)) return []
    const entries: SlackThreadParticipationEntry[] = []
    for (const item of raw) {
      const rec = coerceParticipationEntry(item)
      if (rec) entries.push(rec)
    }
    entries.sort((a, b) => a.repliedAt - b.repliedAt)
    return boundParticipationEntries(entries)
  }

  /** 整表快照落盘(原子写 + 有界裁剪); 失败只 warn 不抛 —— 存储故障不得拖垮发送路径 */
  save(entries: readonly SlackThreadParticipationEntry[]): void {
    try {
      writeVersionedJson(this.filePath, SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION, {
        entries: boundParticipationEntries(entries).map((e) => ({
          channelId: e.channelId,
          threadTs: e.threadTs,
          repliedAt: e.repliedAt,
        })),
      })
    } catch (e) {
      this.log.warn('[SlackThreadParticipation] 落盘失败(非致命, 内存参与表继续)', e)
    }
  }
}
