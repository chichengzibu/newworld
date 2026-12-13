/**
 * New World - electron/channel/SendFailureLedger (inc-239)
 *
 * 出站发送失败台账的持久化存储(dead letter 可见性纪律的持久层)。
 *
 * 【问题(inc-236 残余)】ChannelSendGuard 的失败台账是内存 FIFO —— 进程重启即清零,
 * 用户无法检视「上次失败是什么、投递到第几块、冷却了没有」, 更无法对死信重投。
 *
 * 【对标来源(openclaw 活体实取, 存档 .tmp-build-logs/inc239-research-raw1.json +
 * inc236-research-raw5.json)】
 *  - src/commands/channels/dead-letters.ts(3712B): 死信条目 id/reason/attempts/failedAt,
 *    可 list(按 channel/account 作用域, limit 默认 100)可 resubmit; resubmit 返回
 *    kind: resubmitted / completed / active / unrecoverable(无保留载荷不可重投) / not-found,
 *    「原子地把一条保留的失败归还队列」。
 *  - src/channels/message/ingress-retry-policy.ts(7227B): DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS
 *    = 24h —— 死信保留龄有界。
 *  - src/infra/delivery-queue-sqlite.ts(5679B): 条目状态机(pending/failed 终端/tombstone)、
 *    年龄界 tombstone 定期物理清除、terminalize-while-unchanged 乐观并发、
 *    「存储读失败不得拖垮健康端点」(health-delivery-queue.ts 纪律)。
 *  - src/gateway/health/delivery-queue.ts(2943B): 失败条目计数进健康摘要, 读失败降级不致命。
 *
 * 【与 openclaw 的偏离(如实声明)】openclaw 用 SQLite 持久化投递队列(多进程 worker + 乐观并发);
 * 本项目是单进程 Electron, 无多写者 —— 用仓库既有 persistedJson 版本化原子写做快照持久化,
 * 保留龄/上限/可见性/resubmit 状态机纪律等价, 存储引擎偏离如实记录(不引入原生 SQLite 依赖的
 * 重编译风险, 单进程下无实质收益)。
 *
 * 【设计】
 *  - 纯快照存储: ChannelSendGuard 持有内存真源, 每次台账变更(入记/移除/重投计数)后整表快照落盘;
 *  - 保留龄 24h(openclaw 死信保留口径等价)+ 上限 200 条(FIFO, 与 guard 口径一致), 载入与落盘前裁剪;
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(id/channelId/ts/error 必备且类型正确), 非法条目丢弃;
 *  - 存储失败非致命: 读写异常只 warn 不抛 —— 「存储失败不得拖垮发送路径」(openclaw 健康纪律等价)。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'
import type { SendFailureRecord } from './ChannelSendGuard'
import { isDeliveryCertainty } from './DeliveryCertainty'
import { isDispatchTerminal } from './DispatchAccounting'

/** 台账文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const SEND_FAILURE_LEDGER_SCHEMA_VERSION = 1

/** 死信保留龄(毫秒) —— openclaw DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24h 等价 */
export const SEND_FAILURE_LEDGER_RETENTION_MS = 24 * 60 * 60 * 1000

/** 台账上限(与 ChannelSendGuard 内存 FIFO 口径一致) */
export const SEND_FAILURE_LEDGER_MAX_ENTRIES = 200

/**
 * 裁剪纯函数: 保留龄内(> 24h 剔除)且至多 maxEntries 条(取最近)。
 * ts 非有限数的条目视为非法剔除(磁盘数据不可信)。
 */
export function pruneSendFailureLedger(
  records: readonly SendFailureRecord[],
  now: number,
  maxEntries = SEND_FAILURE_LEDGER_MAX_ENTRIES,
): SendFailureRecord[] {
  const cutoff = now - SEND_FAILURE_LEDGER_RETENTION_MS
  const kept = records.filter((r) => Number.isFinite(r.ts) && r.ts >= cutoff)
  return kept.length > maxEntries ? kept.slice(kept.length - maxEntries) : kept
}

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(不带多余字段) */
function coerceLedgerRecord(raw: unknown): SendFailureRecord | undefined {
  if (!isPlainRecord(raw)) return undefined
  const id = typeof raw.id === 'string' && raw.id ? raw.id : undefined
  const channelId = typeof raw.channelId === 'string' && raw.channelId ? raw.channelId : undefined
  const ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : undefined
  const error = typeof raw.error === 'string' ? raw.error : undefined
  if (!id || !channelId || ts === undefined || error === undefined) return undefined
  const attempts = typeof raw.attempts === 'number' && Number.isFinite(raw.attempts) && raw.attempts >= 1
    ? Math.floor(raw.attempts)
    : 1
  const payload = isPlainRecord(raw.payload)
    && typeof raw.payload.to === 'string'
    && typeof raw.payload.text === 'string'
    ? {
        to: raw.payload.to,
        ...(typeof raw.payload.from === 'string' ? { from: raw.payload.from } : {}),
        text: raw.payload.text,
        ...(typeof raw.payload.threadId === 'string' ? { threadId: raw.payload.threadId } : {}),
      }
    : undefined
  // 【inc-291】sentChunkIds 逐条校验(磁盘是不可信输入, 与 deliveryIdentity 同纪律:
  // 非数组 → 缺位; 非空字符串逐项过滤; 全滤空 → 缺位 = 旧记录无证据语义)
  const sentChunkIds = Array.isArray(raw.sentChunkIds)
    ? raw.sentChunkIds.filter((x: unknown): x is string => typeof x === 'string' && x.trim() !== '')
    : []
  return {
    id,
    channelId,
    ts,
    error,
    partial: raw.partial === true,
    ...(typeof raw.sentChunks === 'number' ? { sentChunks: raw.sentChunks } : {}),
    ...(typeof raw.totalChunks === 'number' ? { totalChunks: raw.totalChunks } : {}),
    ...(sentChunkIds.length ? { sentChunkIds } : {}),
    cooldownArmed: raw.cooldownArmed === true,
    rejectedByCooldown: raw.rejectedByCooldown === true,
    cooldownRemainingMs: typeof raw.cooldownRemainingMs === 'number' && Number.isFinite(raw.cooldownRemainingMs)
      ? raw.cooldownRemainingMs
      : 0,
    attempts,
    ...(isDeliveryCertainty(raw.certainty) ? { certainty: raw.certainty } : {}),
    // inc-282: 投递身份逐条校验(磁盘是不可信输入同纪律; 非法 → 缺位 = 旧记录无身份语义)
    ...(typeof raw.deliveryIdentity === 'string' && raw.deliveryIdentity ? { deliveryIdentity: raw.deliveryIdentity } : {}),
    // inc-270: 调度终端核算逐条校验(磁盘数据不可信同纪律; 非法终端丢弃 = 旧记录无核算语义)
    ...(isDispatchTerminal(raw.dispatch) ? { dispatch: raw.dispatch } : {}),
    // 【inc-293】永久错误标记逐条校验(磁盘是不可信输入同纪律: 非 true 一律缺位 = 旧记录无判定语义)
    ...(raw.permanentError === true ? { permanentError: true } : {}),
    ...(payload ? { payload } : {}),
  }
}

/**
 * SendFailureLedgerStore: 失败台账快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/send-failure-ledger.json; 测试可注入任意路径。
 */
export class SendFailureLedgerStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/send-failure-ledger.json) */
  static defaultPath(): string {
    return path.join(getHost().getPath('userData'), 'send-failure-ledger.json')
  }

  /** 载入并裁剪(保留龄 + 上限); 文件缺失 → []; 损坏/未来 schema → 空表(持久层自恢复, 非致命) */
  load(now = Date.now()): SendFailureRecord[] {
    let result
    try {
      result = readVersionedJson(this.filePath, SEND_FAILURE_LEDGER_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[SendFailureLedger] 读取失败(非致命, 以空台账继续)', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn(`[SendFailureLedger] 台账文件 ${result.kind}(非致命, 以空台账继续)`, result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.entries
    if (!Array.isArray(raw)) return []
    const records: SendFailureRecord[] = []
    for (const item of raw) {
      const rec = coerceLedgerRecord(item)
      if (rec) records.push(rec)
    }
    return pruneSendFailureLedger(records, now)
  }

  /** 整表快照落盘(原子写); 失败只 warn 不抛 —— 存储故障不得拖垮发送路径 */
  save(records: readonly SendFailureRecord[]): void {
    try {
      writeVersionedJson(this.filePath, SEND_FAILURE_LEDGER_SCHEMA_VERSION, {
        entries: records.map((r) => ({
          id: r.id,
          channelId: r.channelId,
          ts: r.ts,
          error: r.error,
          partial: r.partial,
          ...(r.sentChunks !== undefined ? { sentChunks: r.sentChunks } : {}),
          ...(r.totalChunks !== undefined ? { totalChunks: r.totalChunks } : {}),
          ...(r.sentChunkIds && r.sentChunkIds.length ? { sentChunkIds: r.sentChunkIds } : {}),
          cooldownArmed: r.cooldownArmed,
          rejectedByCooldown: r.rejectedByCooldown,
          cooldownRemainingMs: r.cooldownRemainingMs,
          attempts: r.attempts,
          ...(r.certainty ? { certainty: r.certainty } : {}),
          ...(r.deliveryIdentity ? { deliveryIdentity: r.deliveryIdentity } : {}),
          ...(r.dispatch ? { dispatch: r.dispatch } : {}),
          ...(r.permanentError ? { permanentError: true } : {}),
          ...(r.payload
            ? { payload: { to: r.payload.to, ...(r.payload.from !== undefined ? { from: r.payload.from } : {}), text: r.payload.text, ...(r.payload.threadId !== undefined ? { threadId: r.payload.threadId } : {}) } }
            : {}),
        })),
      })
    } catch (e) {
      this.log.warn('[SendFailureLedger] 落盘失败(非致命, 内存台账继续)', e)
    }
  }
}
