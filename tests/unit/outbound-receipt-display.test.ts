import { describe, it, expect } from 'vitest'
import { describeOutboundReceipt } from '../../src/utils/outboundReceiptDisplay'

/**
 * inc-290: 出站回执展示映射单元测试 —— 消息查看器出站回执展示(inc-288 MessageReceipt 记录面用户面闭合)。
 * 对标 openclaw MessageReceipt 归一 + 主 id 回落链纪律(upstream receipt.ts / channel-outbound.ts 取证)。
 */
describe('inc-290: describeOutboundReceipt 展示映射', () => {
  it('全集 + 主 id → primaryId = 主 id, chunkIds = 归一全集, multiPart true', () => {
    const r = describeOutboundReceipt({ providerMessageId: 'om_1', providerMessageIds: ['om_1', 'om_2'] })
    expect(r).toEqual({ primaryId: 'om_1', chunkIds: ['om_1', 'om_2'], chunkCount: 2, multiPart: true })
  })

  it('单 id(全集缺位仅主 id)→ chunkIds 退化 [primaryId], multiPart false', () => {
    const r = describeOutboundReceipt({ providerMessageId: 'ts_123' })
    expect(r).toEqual({ primaryId: 'ts_123', chunkIds: ['ts_123'], chunkCount: 1, multiPart: false })
  })

  it('主 id 缺位但全集有 → primaryId 回落全集首 id', () => {
    const r = describeOutboundReceipt({ providerMessageIds: ['a', 'b'] })
    expect(r?.primaryId).toBe('a')
    expect(r?.chunkIds).toEqual(['a', 'b'])
  })

  it('归一: trim + 空过滤 + 去重保序', () => {
    const r = describeOutboundReceipt({ providerMessageIds: [' om_1 ', '', 'om_1', 'om_2', null, 3] })
    expect(r?.chunkIds).toEqual(['om_1', 'om_2'])
  })

  it('多块去重: 全集含重复 → 去重保序, chunkCount 真实块数', () => {
    const r = describeOutboundReceipt({ providerMessageIds: ['x', 'y', 'x'] })
    expect(r?.chunkIds).toEqual(['x', 'y'])
    expect(r?.chunkCount).toBe(2)
    expect(r?.multiPart).toBe(true)
  })

  it('主 id trim 非空优先于全集(回落链 primary 首)', () => {
    const r = describeOutboundReceipt({ providerMessageId: ' primary ', providerMessageIds: ['a', 'b'] })
    expect(r?.primaryId).toBe('primary')
    expect(r?.chunkIds).toEqual(['a', 'b'])
  })

  it('无回执: 主 id / 全集皆缺位或空 → undefined(不渲染, 诚实)', () => {
    expect(describeOutboundReceipt({})).toBeUndefined()
    expect(describeOutboundReceipt({ providerMessageId: '', providerMessageIds: [] })).toBeUndefined()
    expect(describeOutboundReceipt({ providerMessageId: '   ', providerMessageIds: ['', '  '] })).toBeUndefined()
  })

  it('非法形态 → undefined(不编造)', () => {
    expect(describeOutboundReceipt(undefined)).toBeUndefined()
    expect(describeOutboundReceipt(null)).toBeUndefined()
    expect(describeOutboundReceipt('msg')).toBeUndefined()
    expect(describeOutboundReceipt(42)).toBeUndefined()
  })

  it('全集非数组 → 视为缺全集, 仅主 id 回落', () => {
    expect(describeOutboundReceipt({ providerMessageIds: 'not-array' })).toBeUndefined()
    const r = describeOutboundReceipt({ providerMessageId: 'x', providerMessageIds: 'not-array' })
    expect(r).toEqual({ primaryId: 'x', chunkIds: ['x'], chunkCount: 1, multiPart: false })
  })

  it('全集含非字符串垃圾 → 诚实过滤', () => {
    const r = describeOutboundReceipt({ providerMessageIds: ['ok', undefined, null, 42, {}, 'ok2'] })
    expect(r?.chunkIds).toEqual(['ok', 'ok2'])
    expect(r?.primaryId).toBe('ok')
  })
})
