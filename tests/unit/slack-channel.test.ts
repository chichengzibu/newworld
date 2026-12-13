/**
 * inc-255: SlackChannel 出站测试 —— 基本往返 + chat.postMessage thread_ts 引用回复接线。
 *
 * 验证(openclaw thread-ts.ts 等价):
 *  - 基本发送 body = {channel, text} + Bearer 鉴权;
 *  - envelope ok:false → 如实抛错(Slack 错误形态回归);
 *  - replyToMessageId 合法 ts → thread_ts 携带(trim + /^\d+\.\d+$/ 归一);
 *  - 非法 ts → 诚实丢弃(不带 thread_ts);
 *  - 多块文本 → 仅首块携带 thread_ts(first-chunk-only 纪律)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import { SlackChannel } from '../../electron/channel/SlackChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { SLACK_TEXT_CHUNK_LIMIT } from '../../electron/channel/MessageChunker'
import { hasSlackThreadParticipation, clearSlackThreadParticipationCache, slackThreadParticipationSize } from '../../electron/channel/SlackThreadParticipation'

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
    expect(JSON.parse(init.body)).toEqual({ channel: 'C123', text: 'hello' })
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
    expect(JSON.parse(init.body)).toEqual({ channel: 'C1', text: 'hi', thread_ts: '1234567890.1' })
  })

  it('replyToMessageId 非法(无点分) → 诚实丢弃(不带 thread_ts)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, replyToMessageId: '1234567890' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ channel: 'C1', text: 'hi' })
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
    expect(JSON.parse(init.body)).toEqual({ channel: 'C1', text: 'hi', thread_ts: '100.1' })
  })

  it('threadId 非法 + replyToMessageId 合法 → thread_ts = replyToMessageId(回落)', async () => {
    configSlack()
    const channel = new SlackChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ ok: true, ts: '1234567890.2' }))
    await channel.send({ id: 'm', text: 'hi', channel: 'im-slack', from: 'nw', to: 'C1', ts: 0, threadId: 'bad', replyToMessageId: '200.1' } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ channel: 'C1', text: 'hi', thread_ts: '200.1' })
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
