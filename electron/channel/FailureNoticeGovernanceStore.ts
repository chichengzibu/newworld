/**
 * New World - electron/channel/FailureNoticeGovernanceStore (inc-264)
 *
 * 失败通知治理状态的持久化层 —— openclaw cron job state 持久化冷却等价(重启不刷屏),
 * 以仓库既有 persistedJson 版本化原子快照实现(SlackThreadParticipationStore inc-262 /
 * SendFailureLedger inc-239 同一存储引擎偏离, 如实声明: 单进程 Electron 无多写者,
 * 不引入 openclaw 原生状态库的重编译风险)。
 *
 * 【问题(inc-263 挂账)】FailureNoticeGuard 为纯内存态 —— 重启即清零, 冷却窗与连续失败计数丢失,
 * 故障持续期重启应用会再次刷屏同类失败回执。openclaw 用持久化解决(cron cooldown 存 job state,
 * dedupe-runtime 双层缓存: 内存 + best-effort 持久)。
 *
 * 【对标取证(openclaw main, 活体实取, 存档 .tmp-build-logs/inc264-*)】
 *  - src/plugin-sdk/dedupe-runtime.ts(5034B): createPersistentDedupeCache —— 双层存在缓存
 *    (进程内存 dedupe + best-effort 持久层); 持久层首次 open/read/write 失败即禁用本进程持久层
 *    (disablePersistentStore) —— 状态错误永不拖垮消息处理(shipped channel-cache 契约);
 *    持久命中 re-prime 内存; clearForTest 清双层。
 *  - inc260 sent-thread-cache.ts: persistent.maxEntries=1000 持久上限口径;
 *    ttlMs=0 无保留龄仅计数有界。
 *  - inc262 plugin-state-store.ts(26855B): openKeyedStoreV2 → openclaw-state-db(SQLite 族) ——
 *    openclaw 持久化引擎为原生状态库; 本项目用 persistedJson 版本化原子写(同族偏离)。
 *
 * 【设计】
 *  - 纯快照存储: FailureNoticeGuard 持有内存真源, 状态变更(noteFailure/record/reset 实际生效时)
 *    整表快照落盘(有界 1000 scope, 与 guard 运行时上限同口径);
 *  - 失败禁用纪律(openclaw disablePersistentStore 等价): 读/写首次异常即禁用本进程持久层并 warn 一次,
 *    后续 load → [] / save → no-op —— 存储故障不得拖垮回复路径, 也不反复敲坏盘;
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(scopeKey 非空、指纹非空、expiresAt 有限、计数非负整数),
 *    非法条目丢弃; 载入时剪除已过期指纹(重启后过期冷却窗自然失效);
 *  - 有界裁剪为防御性(快照恒 ≤ 运行时上限, 篡改文件取前 1000 与插入序口径一致)。
 *  - inc-267: 条目可选 receiptTrace(回执未送达追踪 {atMs, error}) —— openclaw lastFailureNotificationDelivery*
 *    追踪等价; 可选字段兼容扩展不升 schema 版本(旧版降级读取优雅丢弃该字段, 无迁移损失)。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'

/** 治理状态文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION = 1

/** inc-267: 追踪错误文本上限(下层定义避免与 guard 循环依赖; guard 侧同口径引用) */
export const FAILURE_RECEIPT_TRACE_ERROR_MAX = 500

/** 持久快照上限 —— 与 FailureNoticeGuard 运行时 scope 上限同口径(openclaw persistent.maxEntries=1000 同族) */
export const FAILURE_NOTICE_GOVERNANCE_PERSIST_MAX_SCOPES = 1000

/** 单 scope 快照条目(openclaw PersistentDedupeEntryMetadata {key, expiresAt} 族 + 计数扩展) */
export interface FailureNoticeGovernanceEntry {
  scopeKey: string
  fingerprints: Array<{ fingerprint: string; expiresAt: number }>
  consecutiveFailures: number
  /** inc-267: 回执未送达追踪(openclaw lastFailureNotificationDelivery* 等价); 缺位 = 无未送达回执 */
  receiptTrace?: { atMs: number; error: string }
}

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(磁盘数据是不可信输入);
 *  条目内非法指纹丢弃但 scope 保留(部分损坏不整条牺牲)。 */
function coerceGovernanceEntry(raw: unknown): FailureNoticeGovernanceEntry | undefined {
  if (!isPlainRecord(raw)) return undefined
  const scopeKey = typeof raw.scopeKey === 'string' && raw.scopeKey ? raw.scopeKey : undefined
  if (!scopeKey) return undefined
  const count = raw.consecutiveFailures
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return undefined
  const fingerprints: Array<{ fingerprint: string; expiresAt: number }> = []
  if (Array.isArray(raw.fingerprints)) {
    for (const item of raw.fingerprints) {
      if (!isPlainRecord(item)) continue
      const fp = typeof item.fingerprint === 'string' && item.fingerprint ? item.fingerprint : undefined
      const exp = item.expiresAt
      if (fp && typeof exp === 'number' && Number.isFinite(exp)) {
        fingerprints.push({ fingerprint: fp, expiresAt: exp })
      }
    }
  }
  let receiptTrace: { atMs: number; error: string } | undefined
  const rt = raw.receiptTrace
  if (isPlainRecord(rt)) {
    const atMs = rt.atMs
    const err = rt.error
    if (
      typeof atMs === 'number' && Number.isFinite(atMs) && atMs >= 0 &&
      typeof err === 'string' && err.trim()
    ) {
      receiptTrace = { atMs, error: err.slice(0, FAILURE_RECEIPT_TRACE_ERROR_MAX) }
    }
  }
  return receiptTrace
    ? { scopeKey, fingerprints, consecutiveFailures: count, receiptTrace }
    : { scopeKey, fingerprints, consecutiveFailures: count }
}

/** 有界裁剪纯函数: 至多 maxScopes 条(防御性 —— 快照恒 ≤ 运行时上限; 篡改文件取前 maxScopes,
 *  与 guard 插入序逐出口径一致); 载入侧另按 now 剪除过期指纹。 */
export function boundGovernanceEntries(
  entries: readonly FailureNoticeGovernanceEntry[],
  maxScopes = FAILURE_NOTICE_GOVERNANCE_PERSIST_MAX_SCOPES,
): FailureNoticeGovernanceEntry[] {
  return entries.length > maxScopes ? entries.slice(0, maxScopes) : [...entries]
}

/** 载入侧过期指纹剪除纯函数(expiresAt <= now 剔除; 重启后过期冷却窗自然失效)。 */
export function pruneExpiredFingerprints(
  entries: readonly FailureNoticeGovernanceEntry[],
  now: number,
): FailureNoticeGovernanceEntry[] {
  return entries.map((e) => ({
    scopeKey: e.scopeKey,
    fingerprints: e.fingerprints.filter((f) => f.expiresAt > now),
    consecutiveFailures: e.consecutiveFailures,
    ...(e.receiptTrace ? { receiptTrace: { ...e.receiptTrace } } : {}),
  }))
}

/**
 * FailureNoticeGovernanceStore: 治理状态快照存储(版本化 JSON, 原子写, 失败禁用纪律)。
 * 路径默认 userData/failure-notice-governance.json; 测试可注入任意路径。
 */
export class FailureNoticeGovernanceStore {
  private readonly log = LogManager.getInstance()
  /** openclaw disablePersistentStore 等价: 首次读/写失败禁用本进程持久层(warn 一次, 不反复敲坏盘) */
  private disabled = false

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/failure-notice-governance.json) */
  static defaultPath(): string {
    return path.join(getHost().getPath('userData'), 'failure-notice-governance.json')
  }

  /** 持久层是否已被失败禁用(可观测面; openclaw persistentStoreDisabled 等价) */
  isDisabled(): boolean {
    return this.disabled
  }

  /** 载入 + 逐条校验 + 过期剪除 + 有界; 文件缺失 → []; 损坏/未来 schema → 空表(自恢复, 非致命);
   *  读失败 → 禁用持久层并返回 [](不拖垮回复路径)。 */
  load(now?: number): FailureNoticeGovernanceEntry[] {
    if (this.disabled) return []
    let result
    try {
      result = readVersionedJson(this.filePath, FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION)
    } catch (e) {
      this.disable('读取', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn(`[FailureNoticeGovernance] 治理状态文件 ${result.kind}(非致命, 以空治理状态继续)`, result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.entries
    if (!Array.isArray(raw)) return []
    const entries: FailureNoticeGovernanceEntry[] = []
    for (const item of raw) {
      const rec = coerceGovernanceEntry(item)
      if (rec) entries.push(rec)
    }
    return boundGovernanceEntries(pruneExpiredFingerprints(entries, now ?? Date.now()))
  }

  /** 整表快照落盘(原子写 + 有界裁剪); 写失败 → 禁用持久层并 warn 一次 —— 存储故障不得拖垮回复路径 */
  save(entries: readonly FailureNoticeGovernanceEntry[]): void {
    if (this.disabled) return
    try {
      writeVersionedJson(this.filePath, FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION, {
        entries: boundGovernanceEntries(entries).map((e) => ({
          scopeKey: e.scopeKey,
          fingerprints: e.fingerprints.map((f) => ({ fingerprint: f.fingerprint, expiresAt: f.expiresAt })),
          consecutiveFailures: e.consecutiveFailures,
          ...(e.receiptTrace ? { receiptTrace: { ...e.receiptTrace } } : {}),
        })),
      })
    } catch (e) {
      this.disable('落盘', e)
    }
  }

  private disable(stage: string, error: unknown): void {
    if (this.disabled) return
    this.disabled = true
    this.log.warn(`[FailureNoticeGovernance] ${stage}失败(非致命, 持久层已禁用, 内存治理状态继续)`, error)
  }
}
