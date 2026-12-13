/**
 * inc-280: Slack 未知发送对账单元测试 —— SlackDeliveryReconcile 纯函数 + 可注入 lookup。
 *
 * 验证(openclaw extensions/slack/src/send.ts 对账融合等价):
 *  - SR-1 投递身份: sha256(identity).base64url 确定性 / 空 -> undefined(公开标记与秘密键分离);
 *  - SR-2 签名: HMAC-SHA256(key=identity, [event, channelId, threadTs, partIndex, partCount])
 *    确定性 + 绑定通道/线程/分块坐标/身份;
 *  - SR-3 元数据挂载: 创建标记 / 合入既有 event_payload / 无身份 -> 原样(诚实无标记);
 *  - SR-4 ts 格式化: 毫秒 -> 秒 6 位小数 / 负值归零;
 *  - SR-5 常量时字符串比较: 等长 timingSafeEqual / 长度异 false / 非字符串 false;
 *  - SR-6 会话历史扫描: complete -> sent / partial/none -> unresolved retryable /
 *    同身份重复 -> 容忍合并 sent + duplicated(inc-283) / 分页 cursor / has_more 无 cursor / 页预算尽 / 非法标记跳过;
 *  - SR-7 对账入口: 扫描窗(sentAt - lookback - skew .. + skew) / 身份缺位 /
 *    异常 -> 可重试 retryCount < 3 / threadTs -> conversations.replies 作用域 / 证据序单调。
 */
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'

import {
  SLACK_DELIVERY_METADATA_EVENT,
  SLACK_DELIVERY_METADATA_KEY,
  SLACK_DELIVERY_METADATA_PART_INDEX_KEY,
  SLACK_DELIVERY_METADATA_PART_COUNT_KEY,
  SLACK_DELIVERY_METADATA_SIGNATURE_KEY,
  SLACK_RECONCILE_LOOKBACK_MS,
  SLACK_RECONCILE_CLOCK_SKEW_MS,
  SLACK_RECONCILE_MAX_PAGES,
  SLACK_RECONCILIATION_EVIDENCE_RANK,
  createSlackDeliveryIdentity,
  createSlackDeliverySignature,
  withSlackDeliveryMetadata,
  formatSlackTimestampFromMs,
  safeEqualStrings,
  scanSlackConversationForDelivery,
  reconcileUnknownSlackSend,
  type SlackConversationLookupQuery,
  type SlackConversationLookupResponse,
} from '../../electron/channel/SlackDeliveryReconcile'

const IDENTITY = 'inc280-sr-identity'

/** 构造合法投递标记(与发送端挂载同构: id = sha256(identity), 签名绑定通道/线程/分块坐标) */
function makeMarker(channelId: string, threadTs: string | undefined, partIndex: number, partCount: number, identity = IDENTITY): Record<string, unknown> {
  return {
    [SLACK_DELIVERY_METADATA_KEY]: createSlackDeliveryIdentity(identity),
    [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: partIndex,
    [SLACK_DELIVERY_METADATA_PART_COUNT_KEY]: partCount,
    [SLACK_DELIVERY_METADATA_SIGNATURE_KEY]: createSlackDeliverySignature({ identity, channelId, ...(threadTs ? { threadTs } : {}), partIndex, partCount }),
  }
}

function markerMessage(ts: string | undefined, marker: Record<string, unknown>, threadTs?: string): Record<string, unknown> {
  return {
    ...(ts !== undefined ? { ts } : {}),
    ...(threadTs !== undefined ? { thread_ts: threadTs } : {}),
    metadata: { event_payload: marker },
  }
}

function okResponse(messages: unknown[], extra: Partial<SlackConversationLookupResponse> = {}): SlackConversationLookupResponse {
  return { ok: true, messages, has_more: false, ...extra }
}

function deliveryIdOf(identity: string): string {
  const id = createSlackDeliveryIdentity(identity)
  if (!id) throw new Error('identity must derive')
  return id
}

describe('SR-1: createSlackDeliveryIdentity 投递身份派生', () => {
  it('sha256(identity).base64url 确定性且稳定', () => {
    const expected = createHash('sha256').update(IDENTITY).digest('base64url')
    expect(createSlackDeliveryIdentity(IDENTITY)).toBe(expected)
    expect(createSlackDeliveryIdentity(IDENTITY)).toBe(expected)
  })

  it('空串 / 纯空白 -> undefined(身份缺位不产生标记)', () => {
    expect(createSlackDeliveryIdentity('')).toBeUndefined()
    expect(createSlackDeliveryIdentity('   ')).toBeUndefined()
  })

  it('不同身份 -> 不同公开标记', () => {
    expect(createSlackDeliveryIdentity('a')).not.toBe(createSlackDeliveryIdentity('b'))
  })
})

describe('SR-2: createSlackDeliverySignature 坐标绑定', () => {
  it('确定性(同输入同签名)', () => {
    const a = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })
    const b = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })
    expect(a).toBe(b)
  })

  it('绑定 channelId', () => {
    const a = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })
    const b = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C2', partIndex: 0, partCount: 1 })
    expect(a).not.toBe(b)
  })

  it('绑定 threadTs(缺位 = 空串位)', () => {
    const a = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })
    const b = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', threadTs: '111.222', partIndex: 0, partCount: 1 })
    expect(a).not.toBe(b)
  })

  it('绑定分块坐标(partIndex / partCount)', () => {
    const base = createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 2 })
    expect(createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 1, partCount: 2 })).not.toBe(base)
    expect(createSlackDeliverySignature({ identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })).not.toBe(base)
  })

  it('不同身份 -> 不同签名(key = 原始身份秘密)', () => {
    const a = createSlackDeliverySignature({ identity: 'k1', channelId: 'C1', partIndex: 0, partCount: 1 })
    const b = createSlackDeliverySignature({ identity: 'k2', channelId: 'C1', partIndex: 0, partCount: 1 })
    expect(a).not.toBe(b)
  })
})

describe('SR-3: withSlackDeliveryMetadata 标记挂载', () => {
  it('无既有元数据 -> 创建标记(事件名 + 四键)', () => {
    const meta = withSlackDeliveryMetadata(undefined, { identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 })
    expect(meta?.event_type).toBe(SLACK_DELIVERY_METADATA_EVENT)
    const payload = meta?.event_payload
    expect(payload?.[SLACK_DELIVERY_METADATA_KEY]).toBe(deliveryIdOf(IDENTITY))
    expect(payload?.[SLACK_DELIVERY_METADATA_PART_INDEX_KEY]).toBe(0)
    expect(payload?.[SLACK_DELIVERY_METADATA_PART_COUNT_KEY]).toBe(1)
    expect(typeof payload?.[SLACK_DELIVERY_METADATA_SIGNATURE_KEY]).toBe('string')
  })

  it('既有元数据 -> marker 合入 event_payload(原键保留)', () => {
    const meta = withSlackDeliveryMetadata(
      { event_type: 'other_event', event_payload: { a: 1 } },
      { identity: IDENTITY, channelId: 'C1', partIndex: 0, partCount: 1 },
    )
    expect(meta?.event_type).toBe('other_event')
    expect(meta?.event_payload?.a).toBe(1)
    expect(meta?.event_payload?.[SLACK_DELIVERY_METADATA_KEY]).toBeDefined()
  })

  it('身份缺位 / 纯空白 -> 元数据原样(诚实无标记)', () => {
    const existing = { event_type: 'other_event', event_payload: { a: 1 } }
    expect(withSlackDeliveryMetadata(existing, { channelId: 'C1', partIndex: 0, partCount: 1 })).toBe(existing)
    expect(withSlackDeliveryMetadata(undefined, { identity: '  ', channelId: 'C1', partIndex: 0, partCount: 1 })).toBeUndefined()
  })
})

describe('SR-4: formatSlackTimestampFromMs', () => {
  it('毫秒 -> 秒字符串 6 位小数', () => {
    expect(formatSlackTimestampFromMs(1_700_000_000_123)).toBe('1700000000.123000')
  })

  it('负值 -> 归零', () => {
    expect(formatSlackTimestampFromMs(-5000)).toBe('0.000000')
  })
})

describe('SR-5: safeEqualStrings 常量时比较', () => {
  it('相等字符串 -> true', () => {
    expect(safeEqualStrings('abc123', 'abc123')).toBe(true)
  })

  it('不同字符串 -> false', () => {
    expect(safeEqualStrings('abc123', 'abc124')).toBe(false)
  })

  it('长度不同 -> false', () => {
    expect(safeEqualStrings('abc', 'abcd')).toBe(false)
  })

  it('非字符串输入 -> false(防御)', () => {
    expect(safeEqualStrings('abc' as never, undefined as never)).toBe(false)
    expect(safeEqualStrings(undefined as never, 'abc' as never)).toBe(false)
  })
})

describe('SR-6: scanSlackConversationForDelivery 会话历史扫描', () => {
  it('单 part 完整 -> sent(首 part messageId)', async () => {
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup = vi.fn().mockResolvedValue(okResponse([markerMessage('111.222', marker)]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('complete')
    expect(scan.reconciliation).toMatchObject({ status: 'sent', messageId: '111.222' })
    expect(lookup).toHaveBeenCalledTimes(1)
    const query = lookup.mock.calls[0][0] as SlackConversationLookupQuery
    expect(query.channel).toBe('C1')
    expect(query.include_all_metadata).toBe(true)
    expect(query.ts).toBeUndefined()
  })

  it('多 part 完整 -> sent(messageId 取最小 partIndex, threadTs 取消息 thread_ts)', async () => {
    const m0 = makeMarker('C1', '100.1', 0, 2)
    const m1 = makeMarker('C1', '100.1', 1, 2)
    const lookup = vi.fn().mockResolvedValue(okResponse([
      markerMessage('222.333', m1, '100.1'),
      markerMessage('111.222', m0, '100.1'),
    ]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', threadTs: '100.1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('complete')
    expect(scan.reconciliation).toMatchObject({ status: 'sent', messageId: '111.222', threadTs: '100.1' })
    expect((lookup.mock.calls[0][0] as SlackConversationLookupQuery).ts).toBe('100.1')
  })

  it('部分命中(2 part 中 1) -> unresolved 可重试(evidence partial)', async () => {
    const m0 = makeMarker('C1', undefined, 0, 2)
    const lookup = vi.fn().mockResolvedValue(okResponse([markerMessage('111.222', m0)]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('partial')
    expect(scan.reconciliation).toMatchObject({ status: 'unresolved', retryable: true })
  })

  it('耗尽无命中: retryCount < 2 可重试, retryCount >= 2 不可重试(evidence none)', async () => {
    const lookup = vi.fn().mockResolvedValue(okResponse([]))
    const base = {
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY),
    }
    const s0 = await scanSlackConversationForDelivery({ ...base, retryCount: 0 })
    expect(s0.evidence).toBe('none')
    expect(s0.reconciliation).toMatchObject({ status: 'unresolved', retryable: true })
    const s2 = await scanSlackConversationForDelivery({ ...base, retryCount: 2 })
    expect(s2.reconciliation).toMatchObject({ status: 'unresolved', retryable: false })
  })

  it('同 partIndex 异 messageId(跨尝试重复投递) -> 容忍合并 sent + duplicated(首见 messageId, inc-283)', async () => {
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup = vi.fn().mockResolvedValue(okResponse([
      markerMessage('111.222', marker),
      markerMessage('999.888', marker),
    ]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('complete')
    expect(scan.reconciliation).toMatchObject({ status: 'sent', messageId: '111.222', duplicated: true })
  })

  it('多 part 其一重复 -> 覆盖完整仍 sent + duplicated(inc-283)', async () => {
    const m0 = makeMarker('C1', undefined, 0, 2)
    const m1 = makeMarker('C1', undefined, 1, 2)
    const lookup = vi.fn().mockResolvedValue(okResponse([
      markerMessage('222.333', m1),
      markerMessage('111.222', m0),
      markerMessage('999.888', m0),
    ]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('complete')
    expect(scan.reconciliation).toMatchObject({ status: 'sent', messageId: '111.222', duplicated: true })
  })

  it('分页 cursor -> 第二页命中', async () => {
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup = vi.fn()
      .mockResolvedValueOnce(okResponse([], { has_more: true, response_metadata: { next_cursor: 'p2' } }))
      .mockResolvedValueOnce(okResponse([markerMessage('111.222', marker)]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.reconciliation).toMatchObject({ status: 'sent', messageId: '111.222' })
    expect(lookup).toHaveBeenCalledTimes(2)
    expect((lookup.mock.calls[0][0] as SlackConversationLookupQuery).cursor).toBeUndefined()
    expect((lookup.mock.calls[1][0] as SlackConversationLookupQuery).cursor).toBe('p2')
  })

  it('has_more 但无 cursor -> 预算纪律 unresolved', async () => {
    const lookup = vi.fn().mockResolvedValue(okResponse([], { has_more: true }))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.reconciliation).toMatchObject({ status: 'unresolved', retryable: true })
    expect((scan.reconciliation as { error: string }).error).toMatch(/page budget/)
  })

  it('页预算尽(恒 has_more + cursor) -> unresolved 可重试, 恰 MAX_PAGES 次查询', async () => {
    const lookup = vi.fn().mockResolvedValue(okResponse([], { has_more: true, response_metadata: { next_cursor: 'x' } }))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(lookup).toHaveBeenCalledTimes(SLACK_RECONCILE_MAX_PAGES)
    expect((scan.reconciliation as { error: string }).error).toMatch(/page budget/)
    expect(scan.reconciliation).toMatchObject({ status: 'unresolved', retryable: true })
  })

  it('非法 part 坐标(负索引 / 索引 >= 总数 / 零总数 / 非整数 / 非数值) -> 全部跳过 -> none', async () => {
    const invalids: Record<string, unknown>[] = [
      { ...makeMarker('C1', undefined, -1, 1), [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: -1 },
      { ...makeMarker('C1', undefined, 1, 1), [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: 1 },
      { ...makeMarker('C1', undefined, 0, 1), [SLACK_DELIVERY_METADATA_PART_COUNT_KEY]: 0 },
      { ...makeMarker('C1', undefined, 0, 1), [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: 0.5 },
      { ...makeMarker('C1', undefined, 0, 1), [SLACK_DELIVERY_METADATA_PART_INDEX_KEY]: '0' },
    ]
    const lookup = vi.fn().mockResolvedValue(okResponse(invalids.map((m) => markerMessage('111.222', m))))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('none')
    expect(scan.reconciliation).toMatchObject({ status: 'unresolved', retryable: true })
  })

  it('签名不匹配(异身份签名) -> 跳过 -> none', async () => {
    const forged = {
      ...makeMarker('C1', undefined, 0, 1),
      [SLACK_DELIVERY_METADATA_SIGNATURE_KEY]: createSlackDeliverySignature({ identity: 'attacker', channelId: 'C1', partIndex: 0, partCount: 1 }),
    }
    const lookup = vi.fn().mockResolvedValue(okResponse([markerMessage('111.222', forged)]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('none')
  })

  it('错误 delivery_id -> 跳过 -> none', async () => {
    const marker = makeMarker('C1', undefined, 0, 1, 'other-identity')
    const lookup = vi.fn().mockResolvedValue(okResponse([markerMessage('111.222', marker)]))
    const scan = await scanSlackConversationForDelivery({
      lookup, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(scan.evidence).toBe('none')
  })

  it('messages 非数组 / 缺 ts -> 容忍并跳过 -> none', async () => {
    const lookup1 = vi.fn().mockResolvedValue({ ok: true })
    const s1 = await scanSlackConversationForDelivery({
      lookup: lookup1, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(s1.evidence).toBe('none')
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup2 = vi.fn().mockResolvedValue(okResponse([null, 'str', 42, markerMessage(undefined, marker)]))
    const s2 = await scanSlackConversationForDelivery({
      lookup: lookup2, channelId: 'C1', oldest: '1.000000', latest: '99999.000000',
      identity: IDENTITY, deliveryId: deliveryIdOf(IDENTITY), retryCount: 0,
    })
    expect(s2.evidence).toBe('none')
  })
})

describe('SR-7: reconcileUnknownSlackSend 对账入口', () => {
  const SENT_AT = 1_700_000_000_000

  it('扫描窗 = sentAt - lookback - skew .. sentAt + skew', async () => {
    const lookup = vi.fn().mockResolvedValue(okResponse([]))
    await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', sentAt: SENT_AT })
    const query = lookup.mock.calls[0][0] as SlackConversationLookupQuery
    expect(query.oldest).toBe(formatSlackTimestampFromMs(SENT_AT - SLACK_RECONCILE_LOOKBACK_MS - SLACK_RECONCILE_CLOCK_SKEW_MS))
    expect(query.latest).toBe(formatSlackTimestampFromMs(SENT_AT + SLACK_RECONCILE_CLOCK_SKEW_MS))
  })

  it('身份缺位 -> unresolved 不可重试, 不发扫描', async () => {
    const lookup = vi.fn()
    const r = await reconcileUnknownSlackSend({ lookup, identity: '  ', channelId: 'C1', sentAt: SENT_AT })
    expect(r).toMatchObject({ status: 'unresolved', retryable: false })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('threadTs 存在 -> conversations.replies 作用域(query.ts 携带线程锚点)', async () => {
    const lookup = vi.fn().mockResolvedValue(okResponse([]))
    await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', threadTs: '100.1', sentAt: SENT_AT })
    expect((lookup.mock.calls[0][0] as SlackConversationLookupQuery).ts).toBe('100.1')
  })

  it('扫描异常 -> unresolved 可重试(retryCount < 3); retryCount >= 3 -> 不可重试', async () => {
    const lookup = vi.fn().mockRejectedValue(new Error('boom'))
    const r0 = await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', sentAt: SENT_AT })
    expect(r0).toMatchObject({ status: 'unresolved', retryable: true })
    const r3 = await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', sentAt: SENT_AT, retryCount: 3 })
    expect(r3).toMatchObject({ status: 'unresolved', retryable: false })
  })

  it('证明已发 -> sent 传递(messageId = 首 part)', async () => {
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup = vi.fn().mockResolvedValue(okResponse([markerMessage('111.222', marker)]))
    const r = await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', sentAt: SENT_AT })
    expect(r).toMatchObject({ status: 'sent', messageId: '111.222' })
  })

  it('重复投递标记 -> reconcileUnknownSlackSend 传递 duplicated(inc-283)', async () => {
    const marker = makeMarker('C1', undefined, 0, 1)
    const lookup = vi.fn().mockResolvedValue(okResponse([
      markerMessage('111.222', marker),
      markerMessage('999.888', marker),
    ]))
    const r = await reconcileUnknownSlackSend({ lookup, identity: IDENTITY, channelId: 'C1', sentAt: SENT_AT })
    expect(r).toMatchObject({ status: 'sent', messageId: '111.222', duplicated: true })
  })

  it('证据序单调(none < partial < conflict < complete)', () => {
    expect(SLACK_RECONCILIATION_EVIDENCE_RANK.none).toBeLessThan(SLACK_RECONCILIATION_EVIDENCE_RANK.partial)
    expect(SLACK_RECONCILIATION_EVIDENCE_RANK.partial).toBeLessThan(SLACK_RECONCILIATION_EVIDENCE_RANK.conflict)
    expect(SLACK_RECONCILIATION_EVIDENCE_RANK.conflict).toBeLessThan(SLACK_RECONCILIATION_EVIDENCE_RANK.complete)
  })
})
