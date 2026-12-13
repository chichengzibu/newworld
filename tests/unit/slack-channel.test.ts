/**
 * inc-255: SlackChannel 出站测试 —— 基本往返 + chat.postMessage thread_ts 引用回复接线。
 *
 * 验证(openclaw thread-ts.ts 等价):
 *  - 基本发送 body = {channel, text} + Bearer 鉴权;
 *  - envelope ok:false → 如实抛错(Slack 错误形态回归);
 *  - replyToMessageId 合法 ts → thread_ts 携带(trim + /^\d+\.\d+$/ 归一);
 *  - 非法 ts → 诚实丢弃(不带 thread_ts);
 *  - 多块文本 → 仅首块携带 thread_ts(first-chunk-only 纪律)。
 *  - [inc-280] 未知发送对账: 投递元数据标记挂载 + 歧义失败历史对账 + 证明已发视为成功(SI 族)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

// [inc-280] 投递身份钉住: 仅 stub randomUUID(openclaw queueId 等价), 真实 crypto 原语保留
vi.mock('node:crypto', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:crypto')>()
  return { ...orig, randomUUID: () => 'inc280-test-identity' }
})

import { SlackChannel } from '../../electron/channel/SlackChannel'
import { mapSlackReactionEvent, mapSlackPinEvent } from '../../electron/channel/SlackSocketReceiver'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { SLACK_TEXT_CHUNK_LIMIT, isChunkSendError } from '../../electron/channel/MessageChunker'
import { hasSlackThreadParticipation, clearSlackThreadParticipationCache, slackThreadParticipationSize } from '../../electron/channel/SlackThreadParticipation'
import { createHash } from 'node:crypto'
import { createSlackDeliveryIdentity, createSlackDeliverySignature } from '../../electron/channel/SlackDeliveryReconcile'

let mockFetch: any

function resetSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
}

beforeEach(() => {
  resetSingletons()
  clearSlackThreadParticipationCache()
  mockFetch = vi.fn()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response
}

function configSlack(): void {
  IMConfigStore.getInstance().set('im-slack' as never, { enabled: true, botToken: 'xoxb-test' } as never)
}

describe('SL-1: SlackChannel.send 基本往返', () => {
  it('POST chat.postMessage + Bearer + body {channel, text}', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.1' }))
    await channel.send({ id: 'm', text: 'hello', channel: 'im-slack', from: 'nw', to: 'C123', ts: 0 } as any)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('https://slack.com/api/chat.postMessage')
    expect(init.headers.Authorization).toBe('Bearer xoxb-test')
    expect(JSON.parse(init.body)).toMatchObject({ channel: 'C123', text: 'hello' })
  })

  it('envelope ok:false → 如实抛错', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: false, error: 'channel_not_found' }))
    await expect(
      channel.send({ id: 'm', text: 'x', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any),
    ).rejects.toThrow(/channel_not_found/)
  })
})

describe('SL-2: inc-255 引用回复 thread_ts', () => {
  it('replyToMessageId 合法 ts → thread_ts 携带', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, replyToMessageId: '1234567890.1' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toMatchObject({ channel: 'C1', text: 'hi', thread_ts: '1234567890.1' })
  })

  it('replyToMessageId 非法(无点分) → 诚实丢弃(不带 thread_ts)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, replyToMessageId: '1234567890' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toMatchObject({ channel: 'C1', text: 'hi' })
  })

  it('多块文本 → 仅首块携带 thread_ts(first-chunk-only)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.3' }))
    await channel.send({ id: 'm', text: 'x'.repeat(SLACK_TEXT_CHUNK_LIMIT + 1), channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, replyToMessageId: '1234567890.1' } as any)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const first = JSON.parse(mockFetch.mock.calls[0][1].body)
    const second = JSON.parse(mockFetch.mock.calls[1][1].body)
    expect(first.thread_ts).toBe('1234567890.1')
    expect(second.thread_ts).toBeUndefined()
  })
})
describe('SL-3: inc-260 线程锚点优先 + 线程参与记录', () => {
  it('threadId 存在 → thread_ts = threadId(线程根优先于父消息 ts)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, threadId: '100.1', replyToMessageId: '200.1' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toMatchObject({ channel: 'C1', text: 'hi', thread_ts: '100.1' })
  })

  it('threadId 非法 + replyToMessageId 合法 → thread_ts = replyToMessageId(回落)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, threadId: 'bad', replyToMessageId: '200.1' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toMatchObject({ channel: 'C1', text: 'hi', thread_ts: '200.1' })
  })

  it('成功投递且线程内 → 记录线程参与', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C9', ts: 0, threadId: '100.1' } as any)
    expect(hasSlackThreadParticipation('C9', '100.1')).toBe(true)
  })

  it('投递失败 → 不记录线程参与', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: false, error: 'channel_not_found' }))
    await expect(
      channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C9', ts: 0, threadId: '100.1' } as any),
    ).rejects.toThrow(/channel_not_found/)
    expect(hasSlackThreadParticipation('C9', '100.1')).toBe(false)
  })

  it('顶层发送(无 thread_ts)→ 不记录线程参与', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C9', ts: 0 } as any)
    expect(slackThreadParticipationSize()).toBe(0)
  })
})
const SI_IDENTITY = 'inc280-test-identity'

/** 构造合法投递标记(与发送端挂载同构; identity 由文件级 vi.mock 钉住) */
function siMarker(channelId: string, threadTs: string | undefined, partIndex: number, partCount: number): Record<string, unknown> {
  return {
    newworld_delivery_id: createSlackDeliveryIdentity(SI_IDENTITY),
    newworld_delivery_part_index: partIndex,
    newworld_delivery_part_count: partCount,
    newworld_delivery_signature: createSlackDeliverySignature({ identity: SI_IDENTITY, channelId, ...(threadTs ? { threadTs } : {}), partIndex, partCount }),
  }
}

describe('SI: inc-280 未知发送对账(投递元数据标记 + 历史扫描 + 证明已发视为成功)', () => {
  it('SI-1 正常发送 -> body 携带投递元数据标记(事件名 + 四键)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.1' }))
    await channel.send({ id: 'm', text: 'hello', channel: 'im-slack', from: 'nw', to: 'C123', ts: 0 } as any)
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.metadata.event_type).toBe('newworld_delivery')
    expect(body.metadata.event_payload.newworld_delivery_id).toBe(
      createHash('sha256').update(SI_IDENTITY).digest('base64url'),
    )
    expect(body.metadata.event_payload.newworld_delivery_part_index).toBe(0)
    expect(body.metadata.event_payload.newworld_delivery_part_count).toBe(1)
    expect(typeof body.metadata.event_payload.newworld_delivery_signature).toBe('string')
  })

  it('SI-2 歧义失败(HTTP 500) + 历史证明已发 -> 视为成功(不抛错, 记录线程参与)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockResolvedValueOnce(mockJsonResponse({
        ok: true,
        has_more: false,
        messages: [{
          ts: '111.222',
          thread_ts: '100.1',
          metadata: { event_payload: siMarker('C1', '100.1', 0, 1) },
        }],
      }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, threadId: '100.1' } as any)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch.mock.calls[1][0]).toBe('https://slack.com/api/conversations.replies')
    expect(hasSlackThreadParticipation('C1', '100.1')).toBe(true)
  })

  it('SI-3 歧义失败 + 历史无标记 -> 原错误保留', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, has_more: false, messages: [] }))
    await expect(
      channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any),
    ).rejects.toThrow(/HTTP 500/)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch.mock.calls[1][0]).toBe('https://slack.com/api/conversations.history')
  })

  it('SI-4 确定失败(HTTP 404) -> 不对账(仅一次发送请求)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({}, 404))
    await expect(
      channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any),
    ).rejects.toThrow(/HTTP 404/)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('SI-5 多块 -> 每块携带分块坐标(0..n-1 / n, 签名互异)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1.1' }))
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1.2' }))
    await channel.send({ id: 'm', text: 'x'.repeat(SLACK_TEXT_CHUNK_LIMIT + 1), channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
    const first = JSON.parse(mockFetch.mock.calls[0][1].body)
    const second = JSON.parse(mockFetch.mock.calls[1][1].body)
    expect(first.metadata.event_payload.newworld_delivery_part_index).toBe(0)
    expect(second.metadata.event_payload.newworld_delivery_part_index).toBe(1)
    expect(first.metadata.event_payload.newworld_delivery_part_count).toBe(2)
    expect(second.metadata.event_payload.newworld_delivery_part_count).toBe(2)
    expect(first.metadata.event_payload.newworld_delivery_signature).not.toBe(second.metadata.event_payload.newworld_delivery_signature)
  })

  it('SI-6 对账自身异常 -> 非致命(原错误保留)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockRejectedValueOnce(new Error('reconcile network down'))
    await expect(
      channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any),
    ).rejects.toThrow(/HTTP 500/)
  })
})

describe('SI-7/SI-8: inc-282 跨尝试身份对账（deliveryIdentity 附挂 + reconcileUnknownSend 钩子）', () => {
  it('SI-7a 歧义失败(HTTP 500) → 抛错错误对象携带本次尝试 deliveryIdentity(台账携带身份跨尝试)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, has_more: false, messages: [] }))
    const err = await channel
      .send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as { deliveryIdentity?: string }).deliveryIdentity).toBe(SI_IDENTITY)
  })

  it('SI-7b 确定失败(HTTP 404) → 不对账但错误仍携带 deliveryIdentity(身份与对账为独立事实)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({}, 404))
    const err = await channel
      .send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
      .catch((e: unknown) => e)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect((err as { deliveryIdentity?: string }).deliveryIdentity).toBe(SI_IDENTITY)
  })

  it('SI-8a reconcileUnknownSend: 历史证明已发 → { status sent, messageId }(conversations.history)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({
      ok: true,
      has_more: false,
      messages: [{ ts: '111.222', metadata: { event_payload: siMarker('C1', undefined, 0, 1) } }],
    }))
    const verdict = await channel.reconcileUnknownSend({ deliveryIdentity: SI_IDENTITY, channelId: 'C1', sentAt: Date.now() })
    expect(mockFetch.mock.calls[0][0]).toBe('https://slack.com/api/conversations.history')
    expect(verdict).toEqual({ status: 'sent', messageId: '111.222' })
  })

  it('SI-8b reconcileUnknownSend: 历史无标记 → { status unresolved, error }', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, has_more: false, messages: [] }))
    const verdict = await channel.reconcileUnknownSend({ deliveryIdentity: SI_IDENTITY, channelId: 'C1', sentAt: Date.now() })
    expect(verdict.status).toBe('unresolved')
    expect(typeof (verdict as { error?: string }).error).toBe('string')
  })

  it('SI-8c reconcileUnknownSend: threadTs 携带 → 查询 conversations.replies(线程扫描)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, has_more: false, messages: [] }))
    const verdict = await channel.reconcileUnknownSend({ deliveryIdentity: SI_IDENTITY, channelId: 'C1', threadTs: '100.1', sentAt: Date.now() })
    expect(mockFetch.mock.calls[0][0]).toBe('https://slack.com/api/conversations.replies')
    expect(verdict.status).toBe('unresolved')
  })
})


describe('SI-9: inc-283 跨尝试身份复用(msg.deliveryIdentity)', () => {
  it('SI-9a 携带 deliveryIdentity -> 标记以复用身份计算(跨尝试同签名)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.1' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, deliveryIdentity: 'inc283-reused-identity' } as any)
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.metadata.event_payload.newworld_delivery_id).toBe(
      createHash('sha256').update('inc283-reused-identity').digest('base64url'),
    )
    expect(body.metadata.event_payload.newworld_delivery_signature).toBe(
      createSlackDeliverySignature({ identity: 'inc283-reused-identity', channelId: 'C1', partIndex: 0, partCount: 1 }),
    )
  })

  it('SI-9b 空白 deliveryIdentity -> 诚实回落本次随机身份(缺位纪律)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.1' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, deliveryIdentity: '   ' } as any)
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.metadata.event_payload.newworld_delivery_id).toBe(
      createHash('sha256').update(SI_IDENTITY).digest('base64url'),
    )
  })
})

describe('SI-10: inc-288 平台回执全集面(send 回报逐块平台消息 id)', () => {
  it('SI-10a 成功发送 → 回报逐块 ts 全集(单块, Slack 消息 id 即 ts, openclaw platformMessageIds 等价)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1734567890.000100' }))
    const receipt = await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
    expect(receipt).toEqual({ platformMessageIds: ['1734567890.000100'] })
  })

  it('SI-10b 多块 → 回报全部块 ts(全集面, 主 id = platformMessageIds[0] 归一后首个)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1111111111.000001' }))
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1111111111.000002' }))
    const receipt = await channel.send({ id: 'm', text: 'x'.repeat(SLACK_TEXT_CHUNK_LIMIT + 1), channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
    expect(receipt).toEqual({ platformMessageIds: ['1111111111.000001', '1111111111.000002'] })
  })

  it('SI-10c 响应缺 ts → 如实返回 undefined(无身份不回执, openclaw hasProviderIdentity 纪律)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true }))
    const receipt = await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
    expect(receipt).toBeUndefined()
  })

  it('SI-10d 歧义失败经对账证明已投递 → 回报对账裁决 messageId(平台事实为准)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockResolvedValueOnce(mockJsonResponse({
        ok: true,
        has_more: false,
        messages: [{ ts: '999.888', metadata: { event_payload: siMarker('C1', undefined, 0, 1) } }],
      }))
    const receipt = await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any)
    expect(receipt).toEqual({ platformMessageIds: ['999.888'] })
  })
})

describe('SI-11: inc-291 部分失败证据 sentChunkIds(已投递块 ts 全集)', () => {
  it('多块首块成功后块失败 + 对账未决 → ChunkSendError 携带首块 ts', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '111.222' }))
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, has_more: false, messages: [] }))
    const err = await channel.send({ id: 'm', text: 'x'.repeat(SLACK_TEXT_CHUNK_LIMIT + 1), channel: 'im-slack', from: 'nw', to: 'C1', ts: 0 } as any).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(1)
      expect(err.sentChunkIds).toEqual(['111.222'])
      // inc-282 投递身份照常附挂(证据与身份为独立事实)
      expect((err as { deliveryIdentity?: string }).deliveryIdentity).toBe(SI_IDENTITY)
    }
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })
})

describe('SI-12: inc-292 逐块断点续投 resumeAfterChunks(Slack)', () => {
  it('跳过前 1 块只发剩余块, 回执仅含本次发送块 ts', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '222.333' }))
      .mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '333.444' }))
    const receipt = await channel.send({ id: 'm', text: 'x'.repeat(SLACK_TEXT_CHUNK_LIMIT * 2 + 10), channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, resumeAfterChunks: 1 } as any)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(receipt).toEqual({ platformMessageIds: ['222.333', '333.444'] })
  })

  it('supportsChunkResume 能力声明为 true(重投面消费依据)', () => {
    configSlack()
    expect(new SlackChannel().supportsChunkResume).toBe(true)
  })
})

describe('inc-304: SlackChannel 消息动作面(edit/delete/pin)', () => {
  it('editMessage → chat.update {channel, ts, text}(Bearer 鉴权)', async () => {
    configSlack()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true }))
    const channel = new SlackChannel()
    await channel.editMessage({ chatRef: 'C123', messageRef: '1733999999.000200', text: '新内容' })
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://slack.com/api/chat.update')
    expect(call[1].method).toBe('POST')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer xoxb-test')
    expect(JSON.parse(String(call[1].body))).toEqual({ channel: 'C123', ts: '1733999999.000200', text: '新内容' })
  })

  it('editMessage 空 text → 抛错不发请求', async () => {
    configSlack()
    const channel = new SlackChannel()
    await expect(channel.editMessage({ chatRef: 'C123', messageRef: '1.1', text: '  ' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('deleteMessage → chat.delete {channel, ts}', async () => {
    configSlack()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true }))
    const channel = new SlackChannel()
    await channel.deleteMessage({ chatRef: 'C123', messageRef: '1733999999.000200' })
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://slack.com/api/chat.delete')
    expect(JSON.parse(String(call[1].body))).toEqual({ channel: 'C123', ts: '1733999999.000200' })
  })

  it('setPinned → pins.add / pins.remove {channel, ts}', async () => {
    configSlack()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ ok: true }))
      .mockResolvedValueOnce(mockJsonResponse({ ok: true }))
    const channel = new SlackChannel()
    await channel.setPinned({ chatRef: 'C123', messageRef: '1733999999.000200', pinned: true })
    expect(String((mockFetch.mock.calls[0] as [string, RequestInit])[0])).toBe('https://slack.com/api/pins.add')
    await channel.setPinned({ chatRef: 'C123', messageRef: '1733999999.000200', pinned: false })
    const unpin = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(unpin[0])).toBe('https://slack.com/api/pins.remove')
    expect(JSON.parse(String(unpin[1].body))).toEqual({ channel: 'C123', ts: '1733999999.000200' })
  })

  it('envelope ok:false → 如实抛错透传; 未配置 → 抛错不发请求', async () => {
    configSlack()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: false, error: 'message_not_found' }))
    const channel = new SlackChannel()
    await expect(channel.deleteMessage({ chatRef: 'C123', messageRef: '999.999' })).rejects.toThrow('message_not_found')
    IMConfigStore.getInstance().set('im-slack' as never, { enabled: false, botToken: '' } as never)
    await expect(channel.setPinned({ chatRef: 'C123', messageRef: '1.1', pinned: true })).rejects.toThrow()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

describe('inc-306: SlackChannel 置顶存量盘点(openclaw listSlackPins 融合等价)', () => {
  it('listPinnedMessages → pins.list items 映射(ts 回落 thread_ts / pinned_by / pinned_ts 秒×1000, 缺位不造键)', async () => {
    configSlack()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, items: [
      { message: { ts: '1733999999.000200' }, pinned_by: 'U123', pinned_ts: '1733999999' },
      { message: { thread_ts: '111.222' } },
      { message: {} },
    ] }))
    const channel = new SlackChannel()
    const rows = await channel.listPinnedMessages({ chatRef: 'C123' })
    expect(rows).toEqual([
      { messageRef: '1733999999.000200', pinnedBy: 'U123', pinnedAtMs: 1733999999000 },
      { messageRef: '111.222' },
    ])
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://slack.com/api/pins.list')
    expect(JSON.parse(String(call[1].body))).toEqual({ channel: 'C123' })
  })

  it('items 非数组 → [](诚实空集); envelope ok:false → 抛错透传', async () => {
    configSlack()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true }))
    const channel = new SlackChannel()
    expect(await channel.listPinnedMessages({ chatRef: 'C123' })).toEqual([])
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: false, error: 'channel_not_found' }))
    await expect(channel.listPinnedMessages({ chatRef: 'C123' })).rejects.toThrow('channel_not_found')
  })
})

describe('inc-309: Slack 入站反应事件(reaction_added/removed 融合等价)', () => {
  it('reaction_added → added 单键(shortcode 原样) + operatorId + event_ts 毫秒', () => {
    const ev = mapSlackReactionEvent('reaction_added', {
      user: 'U777',
      reaction: 'thumbsup',
      event_ts: '1733999999.000200',
      item: { type: 'message', channel: 'C555', ts: '1733999998.000100' },
    }, 'UBOT')
    expect(ev).not.toBeNull()
    expect(ev!.chatRef).toBe('C555')
    expect(ev!.messageRef).toBe('1733999998.000100')
    expect(ev!.operatorId).toBe('U777')
    expect(ev!.added).toEqual(['thumbsup'])
    expect(ev!.removed).toEqual([])
    expect(ev!.atMs).toBe(1733999999000)
  })

  it('reaction_removed → removed 单键(added 空)', () => {
    const ev = mapSlackReactionEvent('reaction_removed', {
      user: 'U777',
      reaction: 'heart',
      event_ts: '1733999999.000200',
      item: { type: 'message', channel: 'C555', ts: '1733999998.000100' },
    }, null)
    expect(ev!.added).toEqual([])
    expect(ev!.removed).toEqual(['heart'])
  })

  it('item 非 message / item 缺位 → null(非消息对象反应不入审计面, openclaw item.type 守卫等价)', () => {
    expect(mapSlackReactionEvent('reaction_added', {
      user: 'U777', reaction: 'x', item: { type: 'file', channel: 'C555', ts: '1.000000' },
    }, null)).toBeNull()
    expect(mapSlackReactionEvent('reaction_added', { user: 'U777', reaction: 'x' }, null)).toBeNull()
    expect(mapSlackReactionEvent('reaction_added', null, null)).toBeNull()
  })

  it('本 bot 身份核对跳过 + user/参照/reaction 缺位 → null(畸形形态诚实跳过)', () => {
    const base = { user: 'UBOT', reaction: 'x', item: { type: 'message', channel: 'C555', ts: '1.000000' } }
    expect(mapSlackReactionEvent('reaction_added', base, 'UBOT')).toBeNull()
    expect(mapSlackReactionEvent('reaction_added', { ...base, user: '' }, 'UBOT')).toBeNull()
    expect(mapSlackReactionEvent('reaction_added', { ...base, user: 'U777', reaction: ' ' }, 'UBOT')).toBeNull()
    expect(mapSlackReactionEvent('reaction_added', { ...base, user: 'U777', item: { type: 'message', channel: 'C555' } }, 'UBOT')).toBeNull()
  })

  it('event_ts 缺位/非法 → atMs 缺位不造键', () => {
    const base = { user: 'U777', reaction: 'x', item: { type: 'message', channel: 'C555', ts: '1.000000' } }
    const ev1 = mapSlackReactionEvent('reaction_added', base, null)
    expect('atMs' in ev1!).toBe(false)
    const ev2 = mapSlackReactionEvent('reaction_added', { ...base, event_ts: 'not-a-number' }, null)
    expect('atMs' in ev2!).toBe(false)
  })

  it('SlackChannel 订阅面 + 有界留痕(共享 InboundReactionLedger 语义)', () => {
    const ch = new SlackChannel('sl-rx')
    const seen1: unknown[] = []
    const seen2: unknown[] = []
    const d1 = ch.onInboundReaction((ev) => { seen1.push(ev) })
    ch.onInboundReaction((ev) => { seen2.push(ev) })
    const ev = mapSlackReactionEvent('reaction_added', {
      user: 'U777', reaction: 'thumbsup', item: { type: 'message', channel: 'C555', ts: '1.000000' },
    }, null)!
    ch.__pushReactionEvent(ev)
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(1)
    d1.dispose()
    ch.__pushReactionEvent({ chatRef: 'C555', messageRef: '2.000000', added: [], removed: ['heart'] })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(2)
    expect(ch.recentReactionEvents()).toHaveLength(2)
    expect(ch.recentReactionEvents(1)[0].messageRef).toBe('2.000000')
  })
})

describe('inc-316: Slack 入站置顶事件(pin_added/pin_removed 融合等价)', () => {
  it('pin_added → pinned + operatorId + itemType + event_ts 毫秒取整', () => {
    const ev = mapSlackPinEvent('pin_added', {
      user: 'U777',
      event_ts: '1733999999.000200',
      channel_id: 'C555',
      item: { type: 'message', message: { ts: '1733999998.000100' } },
    })
    expect(ev).not.toBeNull()
    expect(ev!.chatRef).toBe('C555')
    expect(ev!.messageRef).toBe('1733999998.000100')
    expect(ev!.operatorId).toBe('U777')
    expect(ev!.action).toBe('pinned')
    expect(ev!.itemType).toBe('message')
    expect(ev!.atMs).toBe(1733999999000)
  })

  it('pin_removed → unpinned(方向映射; event_ts 缺位 → atMs 缺位)', () => {
    const ev = mapSlackPinEvent('pin_removed', {
      user: 'U777',
      channel_id: 'C555',
      item: { type: 'message', message: { ts: '1733999998.000100' } },
    })
    expect(ev!.action).toBe('unpinned')
    expect('atMs' in ev!).toBe(false)
  })

  it('messageRef 必备: item.message.ts 缺位 → null(event_ts 回落不融合, 不编造)', () => {
    expect(mapSlackPinEvent('pin_added', {
      user: 'U777', event_ts: '1733999999.000200', channel_id: 'C555', item: { type: 'message' },
    })).toBeNull()
    expect(mapSlackPinEvent('pin_added', { user: 'U777', channel_id: 'C555' })).toBeNull()
    expect(mapSlackPinEvent('pin_added', null)).toBeNull()
  })

  it('channel_id 缺位/空白 → null(必备参照缺位诚实跳过)', () => {
    expect(mapSlackPinEvent('pin_added', {
      user: 'U777', item: { type: 'message', message: { ts: '1.000000' } },
    })).toBeNull()
    expect(mapSlackPinEvent('pin_added', { channel_id: '  ', item: { type: 'message', message: { ts: '1.000000' } } })).toBeNull()
  })

  it('itemType 不筛型(file 原样留痕) + operatorId 缺位不造键 + event_ts 非法 → atMs 缺位', () => {
    const ev = mapSlackPinEvent('pin_added', { channel_id: 'C555', item: { type: 'file', message: { ts: 'F1' } } })
    expect(ev).not.toBeNull()
    expect(ev!.itemType).toBe('file')
    expect('operatorId' in ev!).toBe(false)
    expect('atMs' in ev!).toBe(false)
    const ev2 = mapSlackPinEvent('pin_added', { channel_id: 'C555', event_ts: 'not-a-number', item: { type: 'message', message: { ts: '1.000000' } } })
    expect('atMs' in ev2!).toBe(false)
  })

  it('本 bot 自置顶不过滤(审计语义全量留痕, 与反应面有意差异)', () => {
    const ev = mapSlackPinEvent('pin_added', {
      user: 'UBOT', channel_id: 'C555', item: { type: 'message', message: { ts: '1.000000' } },
    })
    expect(ev).not.toBeNull()
    expect(ev!.operatorId).toBe('UBOT')
  })

  it('SlackChannel 订阅面 + 有界留痕(共享 InboundPinLedger 语义)', () => {
    const ch = new SlackChannel('sl-pin')
    const seen1: unknown[] = []
    const seen2: unknown[] = []
    const d1 = ch.onInboundPinEvent((ev) => { seen1.push(ev) })
    ch.onInboundPinEvent((ev) => { seen2.push(ev) })
    const ev = mapSlackPinEvent('pin_added', {
      user: 'U777', channel_id: 'C555', item: { type: 'message', message: { ts: '1.000000' } },
    })!
    ch.__pushPinEvent(ev)
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(1)
    d1.dispose()
    ch.__pushPinEvent({ chatRef: 'C555', messageRef: '2.000000', action: 'unpinned' })
    expect(seen1).toHaveLength(1)
    expect(seen2).toHaveLength(2)
    expect(ch.recentPinEvents()).toHaveLength(2)
    expect(ch.recentPinEvents(1)[0].messageRef).toBe('2.000000')
  })

  it('inc-317: pinned_info.pinned_ts 优先为置顶时刻(官方 SDK 类型一等字段), 缺位回落 event_ts', () => {
    const ev = mapSlackPinEvent('pin_added', {
      user: 'U777',
      event_ts: '1733999999.000200',
      channel_id: 'C555',
      pinned_info: { channel: 'C555', pinned_by: 'U777', pinned_ts: 1733999995 },
      item: { type: 'message', message: { ts: '1733999998.000100' } },
    })
    expect(ev!.atMs).toBe(1733999995000)
    const ev2 = mapSlackPinEvent('pin_removed', {
      user: 'U777',
      event_ts: '1733999999.000200',
      channel_id: 'C555',
      pinned_info: { channel: 'C555', pinned_by: 'U777', pinned_ts: 'not-a-number' },
      item: { type: 'message', message: { ts: '1733999998.000100' } },
    })
    expect(ev2!.atMs).toBe(1733999999000)
    const ev3 = mapSlackPinEvent('pin_added', { channel_id: 'C555', item: { type: 'message', message: { ts: '1.000000' } } })
    expect('atMs' in ev3!).toBe(false)
  })
})
