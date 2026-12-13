/**
 * New World — InboundPinLedger(入站置顶事件有界留痕台账, Slack inc-316)
 * ═══════════════════════════════════════════════════════════════
 * 【inc-316】Slack 入站置顶事件面(pin_added/pin_removed, openclaw monitor/events.ts 订阅等价) ——
 * 与 InboundReactionLedger(inc-307 首建 / inc-311 持久化)同一语义模式:
 *   · 订阅链 dispose 退订; 单订阅者抛错非致命(不阻断留痕与其他订阅者);
 *   · FIFO 有界台账(上限 INBOUND_PIN_LEDGER_LIMIT, 逐出最旧);
 *   · 可选持久化 store 注入(InboundPinLedgerStore, persistedJson 原子快照) ——
 *     注入后每次 push 整表快照落盘, 重启恢复; 缺位 = 纯内存(测试注入路径)。
 * 【平台事实】pin 事件面当前仅 Slack 取证达成(pin_added/pin_removed 用户事件);
 * Discord/Telegram/飞书族无对应入站事件(置顶读取面 inc-306/315 已达成, 事件面诚实缺位)。
 */

import type { ChannelInboundPinEvent } from '../contracts/types'
import type { Disposable } from '../contracts/types'

/** 留痕台账上限(FIFO 逐出最旧) */
export const INBOUND_PIN_LEDGER_LIMIT = 200

/** 持久化 store 形状(与 InboundPinLedgerStore 同构; 测试可注入桩) */
export interface InboundPinLedgerStoreLike {
  load(): ChannelInboundPinEvent[]
  save(events: readonly ChannelInboundPinEvent[]): void
}

export interface InboundPinLedgerOptions {
  /** 持久化 store(可选; 缺位 = 纯内存)。store 内部已收口读写失败(warn 非致命) */
  store?: InboundPinLedgerStoreLike
}

export class InboundPinLedger {
  private handlers: Array<(ev: ChannelInboundPinEvent) => void> = []
  private entries: ChannelInboundPinEvent[]
  private readonly store?: InboundPinLedgerStoreLike

  constructor(opts: InboundPinLedgerOptions = {}) {
    this.store = opts.store
    const loaded = opts.store ? opts.store.load() : []
    this.entries = loaded.length > INBOUND_PIN_LEDGER_LIMIT
      ? loaded.slice(loaded.length - INBOUND_PIN_LEDGER_LIMIT)
      : loaded
  }

  /** 订阅入站置顶事件(返回 dispose 退订句柄) */
  subscribe(handler: (ev: ChannelInboundPinEvent) => void): Disposable {
    this.handlers.push(handler)
    return {
      dispose: () => {
        const i = this.handlers.indexOf(handler)
        if (i >= 0) this.handlers.splice(i, 1)
      },
    }
  }

  /** 入站注入: 留痕(FIFO 有界) + 持久化快照(store 注入时) + 订阅链派发(单订阅者抛错非致命) */
  push(ev: ChannelInboundPinEvent): void {
    this.entries.push(ev)
    if (this.entries.length > INBOUND_PIN_LEDGER_LIMIT) {
      this.entries.splice(0, this.entries.length - INBOUND_PIN_LEDGER_LIMIT)
    }
    this.store?.save(this.entries)
    for (const h of this.handlers) {
      try {
        h(ev)
      } catch {
        // 非致命: 单订阅者失败不影响留痕与其他订阅者
      }
    }
  }

  /** 近期留痕读取(limit 正整数取最近 N, 非法/缺省回落全量) */
  recent(limit?: number): readonly ChannelInboundPinEvent[] {
    const n =
      typeof limit === 'number' && Number.isInteger(limit) && limit > 0
        ? Math.min(limit, this.entries.length)
        : this.entries.length
    return this.entries.slice(-n)
  }
}
