import { describe, it, expect } from 'vitest'
import { toEventHistoryViews, EVENT_HISTORY_PAYLOAD_MAX_CHARS } from '../../electron/runtime/bridge/EventBusHistory'
import type { BusEvent } from '../../electron/runtime/bridge/EventBus'

/** 【inc-338】EventBus 历史面 IPC 投影 —— 载荷超限诚实截断纪律单测(纯模块零 electron 依赖) */
const mkEvent = (over: Partial<BusEvent> = {}): BusEvent => ({
  id: 'e-1',
  topic: 'im:channel:attach:recorded',
  payload: { id: 'att-1' },
  timestamp: 1700000000000,
  ...over,
})

describe('inc-338: toEventHistoryViews 投影纪律', () => {
  it('常规载荷原样透传, source 保留, 无 truncated 键', () => {
    const [v] = toEventHistoryViews([mkEvent({ source: 'AttachDeliveryLedger' })])
    expect(v.payload).toEqual({ id: 'att-1' })
    expect(v.source).toBe('AttachDeliveryLedger')
    expect('truncated' in v).toBe(false)
  })

  it('载荷超限 → preview + truncatedChars 诚实截断(JSON 序列化口径)', () => {
    const big = { blob: 'x'.repeat(EVENT_HISTORY_PAYLOAD_MAX_CHARS + 500) }
    const [v] = toEventHistoryViews([mkEvent({ payload: big })])
    expect(v.truncated).toBe(true)
    const p = v.payload as { preview: string; truncatedChars: number }
    expect(p.preview).toHaveLength(EVENT_HISTORY_PAYLOAD_MAX_CHARS)
    expect(p.truncatedChars).toBe(JSON.stringify(big).length - EVENT_HISTORY_PAYLOAD_MAX_CHARS)
  })

  it('循环引用载荷 → unserializable 诚实标记, 不编造内容', () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular
    const [v] = toEventHistoryViews([mkEvent({ payload: circular })])
    expect(v.truncated).toBe(true)
    expect(v.payload).toEqual({ note: 'unserializable' })
  })

  it('payload 缺位(undefined)原样保留, 不假标截断', () => {
    const [v] = toEventHistoryViews([mkEvent({ payload: undefined })])
    expect(v.payload).toBeUndefined()
    expect('truncated' in v).toBe(false)
  })

  it('maxChars 注入生效(边界纪律可测)', () => {
    const [v] = toEventHistoryViews([mkEvent({ payload: { a: 1 } })], 5)
    expect(v.truncated).toBe(true)
  })

  it('source 缺位 → 投影不造键', () => {
    const [v] = toEventHistoryViews([mkEvent()])
    expect('source' in v).toBe(false)
  })
})
