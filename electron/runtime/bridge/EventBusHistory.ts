/**
 * New World - runtime / EventBusHistory (inc-338 EventBus 历史面 IPC 投影)
 * ═══════════════════════════════════════════════════════════════
 * EventBus 有界历史环(maxHistory 100, 既有事实) → IPC 投影纪律:
 *  - 载荷超限诚实截断: preview + truncatedChars 标记(JSON 序列化口径), 防大载荷跨边界拖垮渲染面;
 *  - 不可序列化载荷(循环引用等)诚实标记 unserializable, 不编造内容不静默吞;
 *  - payload 缺位(undefined)原样保留, 不假标截断;
 *  - 纯函数无副作用无 I/O, 截断纪律由单测直接覆盖。
 *
 * 【活体取证 2026-12-14】openclaw event-bus(src/agents/sessions/event-bus.ts)仍仅
 * emit/on/clear 无历史缓冲 —— historyOf 有界环 + 本投影面为超出 openclaw 的观测扩展面。
 */
import type { BusEvent } from './EventBus'

/** 【inc-338】单事件载荷上限(字符, JSON 序列化口径); 超限诚实截断 */
export const EVENT_HISTORY_PAYLOAD_MAX_CHARS = 2000

/** 【inc-338】channel:event-history 响应条目形状(registry schema 单一真源复用) */
export interface EventHistoryView {
  id: string
  topic: string
  timestamp: number
  source?: string
  payload: unknown
  /** 【inc-338】载荷超限/不可序列化诚实截断标记 */
  truncated?: boolean
}

/** 【inc-338】BusEvent → IPC 投影: 超限截断/不可序列化标记/缺位不造键 */
export function toEventHistoryViews(
  events: BusEvent[],
  maxChars: number = EVENT_HISTORY_PAYLOAD_MAX_CHARS,
): EventHistoryView[] {
  return events.map((e) => {
    let payload: unknown = e.payload
    let truncated = false
    let serialized: string | undefined
    let unserializable = false
    try {
      serialized = JSON.stringify(e.payload)
    } catch {
      unserializable = true // 循环引用等: 下方诚实标记, 不编造内容
    }
    if (unserializable) {
      payload = { note: 'unserializable' }
      truncated = true
    } else if (typeof serialized === 'string' && serialized.length > maxChars) {
      payload = { preview: serialized.slice(0, maxChars), truncatedChars: serialized.length - maxChars }
      truncated = true
    }
    return {
      id: e.id,
      topic: e.topic,
      timestamp: e.timestamp,
      ...(e.source !== undefined ? { source: e.source } : {}),
      payload,
      ...(truncated ? { truncated: true } : {}),
    }
  })
}
