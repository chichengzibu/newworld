/**
 * New World - tests/unit/message-receipt.test.ts (inc-288)
 *
 * MessageReceipt 聚合模块测试(openclaw src/channels/message/receipt.ts 纪律等价):
 * 归一去重 / 主 id 回落链 / 线程 id 歧义纪律 / 聚合构造(无身份不回执)。
 */
import { describe, it, expect } from 'vitest'
import {
  normalizeUniqueTrimmedStrings,
  listReceiptPlatformIds,
  resolveReceiptPrimaryId,
  resolveReceiptThreadId,
  buildMessageReceipt,
  type MessageReceipt,
  type MessageReceiptPart,
} from '../../electron/channel/MessageReceipt'

function receiptOf(over: Partial<MessageReceipt>): MessageReceipt {
  return { platformMessageIds: [], parts: [], sentAt: 1, sourceResults: [], ...over }
}

describe('MR-1: normalizeUniqueTrimmedStrings(openclaw normalizeUniqueTrimmedStringList 等价)', () => {
  it('trim 保序保留非空值', () => {
    expect(normalizeUniqueTrimmedStrings([' a ', 'b\t'])).toEqual(['a', 'b'])
  })
  it('空串/空白/undefined/null 诚实过滤', () => {
    expect(normalizeUniqueTrimmedStrings(['', '   ', undefined, null, 'x'])).toEqual(['x'])
  })
  it('去重保持首现序', () => {
    expect(normalizeUniqueTrimmedStrings(['b', 'a', 'b', 'a', 'c'])).toEqual(['b', 'a', 'c'])
  })
  it('全空 → 空数组', () => {
    expect(normalizeUniqueTrimmedStrings([undefined, '', '  '])).toEqual([])
  })
})

describe('MR-2: resolveReceiptPrimaryId(openclaw resolveMessageReceiptPrimaryId 回落链等价)', () => {
  it('primary 存在 → 返回 primary', () => {
    expect(resolveReceiptPrimaryId(receiptOf({ primaryPlatformMessageId: 'p1', platformMessageIds: ['p1', 'p2'] }))).toBe('p1')
  })
  it('primary 缺位 → 回落首个归一 id', () => {
    expect(resolveReceiptPrimaryId(receiptOf({ platformMessageIds: [' a ', 'b'] }))).toBe('a')
  })
  it('primary 与 id 均缺位 → 回落首个 part id', () => {
    const part: MessageReceiptPart = { platformMessageId: ' x ', kind: 'text', index: 0 }
    expect(resolveReceiptPrimaryId(receiptOf({ parts: [part] }))).toBe('x')
  })
  it('全缺位 → 诚实 undefined(不编造)', () => {
    expect(resolveReceiptPrimaryId(receiptOf({}))).toBeUndefined()
  })
})

describe('MR-3: resolveReceiptThreadId(openclaw resolveReceiptThreadId 等价)', () => {
  it('单一 part threadId → 返回之', () => {
    const part: MessageReceiptPart = { platformMessageId: 'a', kind: 'text', index: 0, threadId: ' t1 ' }
    expect(resolveReceiptThreadId(receiptOf({ parts: [part] }))).toBe('t1')
  })
  it('多个 part threadId → undefined(诚实歧义, 不聚合猜测)', () => {
    const p1: MessageReceiptPart = { platformMessageId: 'a', kind: 'text', index: 0, threadId: 't1' }
    const p2: MessageReceiptPart = { platformMessageId: 'b', kind: 'text', index: 1, threadId: 't2' }
    expect(resolveReceiptThreadId(receiptOf({ parts: [p1, p2] }))).toBeUndefined()
  })
  it('part 无线程 → receipt.threadId', () => {
    expect(resolveReceiptThreadId(receiptOf({ threadId: ' r1 ', platformMessageIds: ['a'] }))).toBe('r1')
  })
  it('part 与 receipt 均无线程 → requestedThreadId', () => {
    expect(resolveReceiptThreadId(receiptOf({ platformMessageIds: ['a'] }), ' req1 ')).toBe('req1')
  })
  it('全缺位 → undefined', () => {
    expect(resolveReceiptThreadId(receiptOf({}))).toBeUndefined()
  })
})

describe('MR-4: buildMessageReceipt(inc-288 聚合构造, openclaw createMessageReceiptFromOutboundResults 单发送投影等价)', () => {
  it('单块 → 单 id 回执(primary + parts + sourceResults 形状完整)', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-tg', chunkIds: ['4242'] })
    expect(receipt).toBeDefined()
    expect(receipt!.primaryPlatformMessageId).toBe('4242')
    expect(receipt!.platformMessageIds).toEqual(['4242'])
    expect(receipt!.parts).toEqual([{ platformMessageId: '4242', kind: 'text', index: 0 }])
    expect(receipt!.sourceResults).toEqual([{ channel: 'im-tg', messageId: '4242' }])
    expect(receipt!.sentAt).toBeGreaterThan(0)
  })
  it('多块 → parts 按序且 index 为序内序数位置', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-slack', chunkIds: ['1.1', '1.2', '1.3'] })
    expect(receipt!.platformMessageIds).toEqual(['1.1', '1.2', '1.3'])
    expect(receipt!.parts.map((p) => p.index)).toEqual([0, 1, 2])
    expect(receipt!.primaryPlatformMessageId).toBe('1.1')
  })
  it('缺位/空白 id 诚实过滤(无身份不编造)', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-x', chunkIds: ['a', '', undefined, '  ', 'b'] })
    expect(receipt!.platformMessageIds).toEqual(['a', 'b'])
    expect(receipt!.parts).toHaveLength(2)
  })
  it('全部缺位 → undefined(无身份不回执, hasProviderIdentity 纪律)', () => {
    expect(buildMessageReceipt({ channelId: 'im-x', chunkIds: [undefined, '', '  '] })).toBeUndefined()
    expect(buildMessageReceipt({ channelId: 'im-x', chunkIds: [] })).toBeUndefined()
  })
  it('重复 id → platformMessageIds 去重, parts 一一对应保留', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-x', chunkIds: ['a', 'a'] })
    expect(receipt!.platformMessageIds).toEqual(['a'])
    expect(receipt!.parts).toHaveLength(2)
  })
  it('kind 显式 → parts kind 跟随(全集预留面)', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-x', chunkIds: ['m1'], kind: 'media' })
    expect(receipt!.parts[0].kind).toBe('media')
  })
  it('sentAt 显式 → 不被 Date.now() 覆盖; listReceiptPlatformIds 幂等', () => {
    const receipt = buildMessageReceipt({ channelId: 'im-x', chunkIds: ['a', ' a '], sentAt: 12345 })
    expect(receipt!.sentAt).toBe(12345)
    expect(listReceiptPlatformIds(receipt!)).toEqual(['a'])
    expect(listReceiptPlatformIds(receipt!)).toEqual(['a'])
  })
})
