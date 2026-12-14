/**
 * New World - channel / AttachDeliveryLedger (inc-327 附件投递结果可见面)
 * ═══════════════════════════════════════════════════════════════
 * 附件投递([[attach:<path>]] 指令 → 根守卫 → 平台映射上传)结果台账:
 * 每次投递逐条记录(时间/通道/目标/逐路径结果), 供 IPC 查询面与 IM 管理页面板消费。
 *
 * 【纪律(openclaw dead-letter 可见性纪律等价)】
 *  - 有界环: 至多 ATTACH_LEDGER_MAX_ENTRIES 条, 超限逐出最旧(openclaw 列表默认 limit 100);
 *  - 诚实入账: 根守卫丢弃 / 无上传面 / 上传失败均如实记录(ok:false + error),
 *    失败可见可解释, 不静默吞;
 *  - requestedCount = 回复携带附件指令数 —— 超出单消息封顶的路径未尝试投递, 如实可见;
 *  - 内存面: 不跨重启持久化(附件为本地文件引用, 重投需文件仍存在 —— 重投面挂账, 如实声明)。
 */

import type { AttachDeliveryOutcome } from './AttachDelivery'
import type { ChannelKind } from './ChannelTypes'
import { EventBus } from '../runtime/bridge/EventBus'

/** 附件投递台账条目 */
export interface AttachDeliveryLedgerEntry {
  id: string
  atMs: number
  channelKind: ChannelKind
  channelId: string
  targetUserId: string
  /** 回复携带的附件指令数(超封顶部分未尝试投递, 诚实可见) */
  requestedCount: number
  outcomes: AttachDeliveryOutcome[]
  /** 【inc-328】重投血缘: 本次尝试指向的原始台账条目 id(缺位 = 原始投递非重投) */
  sourceId?: string
}

/** 台账上限(有界环; openclaw dead-letter 默认 limit 100 纪律等价) */
export const ATTACH_LEDGER_MAX_ENTRIES = 100

/** 台账录入入参(id/atMs 由 record 生成) */
export type AttachDeliveryLedgerInput = Omit<AttachDeliveryLedgerEntry, 'id' | 'atMs'>

class AttachDeliveryLedgerStore {
  private entries: AttachDeliveryLedgerEntry[] = []
  private seq = 0

  /** 记录一次投递(新条目在前; 超上限逐出最旧) */
  record(input: AttachDeliveryLedgerInput): AttachDeliveryLedgerEntry {
    this.seq += 1
    const entry: AttachDeliveryLedgerEntry = {
      id: 'att-' + Date.now() + '-' + this.seq,
      atMs: Date.now(),
      ...input,
    }
    this.entries.unshift(entry)
    if (this.entries.length > ATTACH_LEDGER_MAX_ENTRIES) {
      this.entries.length = ATTACH_LEDGER_MAX_ENTRIES
    }
    // 【inc-329】台账入账事件面 —— 投递/重投同源(轻量 payload: 渲染端收后节流整表刷新,
    // outcomes 不随事件重复携带防载荷膨胀; openclaw event-bus emit/subscribe 纪律等价)
    void EventBus.getInstance().publish(
      'im:channel:attach:recorded',
      {
        id: entry.id,
        atMs: entry.atMs,
        channelKind: entry.channelKind,
        channelId: entry.channelId,
        ...(entry.sourceId ? { sourceId: entry.sourceId } : {}),
      },
      'AttachDeliveryLedger',
    )
    return entry
  }

  /** 【inc-328】按 id 查找(重投面消费; 缺位/已被有界环逐出 → undefined 诚实) */
  get(id: string): AttachDeliveryLedgerEntry | undefined {
    return this.entries.find((e) => e.id === id)
  }

  /** 查询(新在前; limit 缺省 = 全量有界集) */
  list(limit?: number): AttachDeliveryLedgerEntry[] {
    if (typeof limit === 'number' && limit > 0) return this.entries.slice(0, limit)
    return [...this.entries]
  }

  /** 清空(测试隔离 / 人工复位) */
  clear(): void {
    this.entries = []
  }
}

export class AttachDeliveryLedger {
  private static instance: AttachDeliveryLedgerStore
  private constructor() {}
  public static getInstance(): AttachDeliveryLedgerStore {
    if (!AttachDeliveryLedger.instance) AttachDeliveryLedger.instance = new AttachDeliveryLedgerStore()
    return AttachDeliveryLedger.instance
  }
}
