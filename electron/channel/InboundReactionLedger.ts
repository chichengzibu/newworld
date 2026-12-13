/**
 * New World — InboundReactionLedger(入站反应事件有界留痕台账, Telegram/Discord 共享)
 * ═══════════════════════════════════════════════════════════════
 * 【inc-308】从 TelegramChannel 提取(inc-307 首建), Discord 入站反应事件复用同一语义:
 *   · 订阅链 dispose 退订; 单订阅者抛错非致命(不阻断留痕与其他订阅者);
 *   · FIFO 有界台账(上限 INBOUND_REACTION_LEDGER_LIMIT, 逐出最旧);
 *   · 【inc-311】可选持久化 store 注入(InboundReactionLedgerStore, persistedJson 原子快照) ——
 *     注入后每次 push 整表快照落盘, 重启恢复; 缺位 = 纯内存(测试注入路径)。
 */

import type { ChannelInboundReactionEvent } from '../contracts/types'
import type { Disposable } from '../contracts/types'

/** 留痕台账上限(FIFO 逐出最旧) */
export const INBOUND_REACTION_LEDGER_LIMIT = 200

/** 持久化 store 形状(与 InboundReactionLedgerStore 同构; 测试可注入桩) */
export interface InboundReactionLedgerStoreLike {
  load(): ChannelInboundReactionEvent[]
  save(events: readonly ChannelInboundReactionEvent[]): void
}

export interface InboundReactionLedgerOptions {
  /** 持久化 store(可选; 缺位 = 纯内存)。store 内部已收口读写失败(warn 非致命) */
  store?: InboundReactionLedgerStoreLike
}

export class InboundReactionLedger {
  private handlers: Array<(ev: ChannelInboundReactionEvent) => void> = []
  private entries: ChannelInboundReactionEvent[]
  private readonly store?: InboundReactionLedgerStoreLike

  constructor(opts: InboundReactionLedgerOptions = {}) {
    this.store = opts.store
    const loaded = opts.store ? opts.store.load() : []
    this.entries = loaded.length > INBOUND_REACTION_LEDGER_LIMIT
      ? loaded.slice(loaded.length - INBOUND_REACTION_LEDGER_LIMIT)
      : loaded
  }

  /** 订阅入站反应事件(返回 dispose 退订句柄) */
  subscribe(handler: (ev: ChannelInboundReactionEvent) => void): Disposable {
    this.handlers.push(handler)
    return {
      dispose: () => {
        const i = this.handlers.indexOf(handler)
        if (i >= 0) this.handlers.splice(i, 1)
      },
    }
  }

  /** 入站注入: 留痕(FIFO 有界) + 持久化快照(store 注入时) + 订阅链派发(单订阅者抛错非致命) */
  push(ev: ChannelInboundReactionEvent): void {
    this.entries.push(ev)
    if (this.entries.length > INBOUND_REACTION_LEDGER_LIMIT) {
      this.entries.splice(0, this.entries.length - INBOUND_REACTION_LEDGER_LIMIT)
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
  recent(limit?: number): readonly ChannelInboundReactionEvent[] {
    const n =
      typeof limit === 'number' && Number.isInteger(limit) && limit > 0
        ? Math.min(limit, this.entries.length)
        : this.entries.length
    return this.entries.slice(-n)
  }
}
