/**
 * New World — InboundReactionLedger(入站反应事件有界留痕台账, Telegram/Discord 共享)
 * ═══════════════════════════════════════════════════════════════
 * 【inc-308】从 TelegramChannel 提取(inc-307 首建), Discord 入站反应事件复用同一语义:
 *   · 订阅链 dispose 退订; 单订阅者抛错非致命(不阻断留痕与其他订阅者);
 *   · FIFO 有界台账(上限 INBOUND_REACTION_LEDGER_LIMIT, 逐出最旧);
 *   · 进程内存 —— 重启即失(如实声明, 持久化挂账 backlog)。
 */

import type { ChannelInboundReactionEvent } from '../contracts/types'
import type { Disposable } from '../contracts/types'

/** 留痕台账上限(FIFO 逐出最旧) */
export const INBOUND_REACTION_LEDGER_LIMIT = 200

export class InboundReactionLedger {
  private handlers: Array<(ev: ChannelInboundReactionEvent) => void> = []
  private entries: ChannelInboundReactionEvent[] = []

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

  /** 入站注入: 留痕(FIFO 有界) + 订阅链派发(单订阅者抛错非致命) */
  push(ev: ChannelInboundReactionEvent): void {
    this.entries.push(ev)
    if (this.entries.length > INBOUND_REACTION_LEDGER_LIMIT) {
      this.entries.splice(0, this.entries.length - INBOUND_REACTION_LEDGER_LIMIT)
    }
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
