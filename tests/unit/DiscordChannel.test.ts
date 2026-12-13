import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * P1-01: Discord 通道测试(W8 真实 API)
 *
 * 重写说明(2026-10-08):旧版针对 setConfig/validateToken/listMessages/pollMessages
 * 等"全功能 API"编写,而 W8 实现是精简真实版 — 只有 send / onMessage / healthCheck,
 * 配置统一走 IMConfigStore.set('im-discord', { enabled, botToken })。
 * 按实现重写真实存在的链路;实现中不存在的方法保留占位 skip 并注明,
 * 禁止为通过测试在实现里补造能力。
 */

import { DiscordChannel } from '../../electron/channel/DiscordChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { DISCORD_TEXT_CHUNK_LIMIT, DISCORD_SOFT_MAX_LINES, isChunkSendError } from '../../electron/channel/MessageChunker'

let mockFetch: any

function resetChannelSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
}

beforeEach(() => {
  resetChannelSingletons()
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

function configDiscord(extra: Partial<Record<string, unknown>> = {}): void {
  IMConfigStore.getInstance().set('im-discord' as never, {
    enabled: true,
    botToken: 'tk',
    ...extra,
  } as never)
}

describe('P1-01: DiscordChannel.send', () => {
  it('POST 到 /channels/{id}/messages + Bot Authorization', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({ id: 'msg-1', channel_id: 'ch-1', content: 'hi' }),
    )
    await channel.send({
      id: 'm1',
      text: 'hello',
      channel: 'discord',
      from: 'nwWorld',
      to: 'ch-123456',
      ts: Date.now(),
    } as any)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('https://discord.com/api/v10/channels/ch-123456/messages')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bot tk')
    expect(JSON.parse(init.body)).toEqual({ content: 'hello' })
  })

  it('未启用通道 → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord' as never, { enabled: false, botToken: 'tk' } as never)
    const channel = new DiscordChannel()
    await expect(
      channel.send({ id: 'm', text: 'x', channel: 'discord', from: 'me', to: 'ch', ts: 0 } as any),
    ).rejects.toThrow(/通道未启用或未配置/)
  })

  it('enabled 但缺 botToken → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord' as never, { enabled: true } as never)
    const channel = new DiscordChannel()
    await expect(
      channel.send({ id: 'm', text: 'x', channel: 'discord', from: 'me', to: 'ch', ts: 0 } as any),
    ).rejects.toThrow(/缺少 botToken/)
  })

  it('HTTP 429 → 抛错透传状态码', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ message: 'rate limited' }, 429))
    await expect(
      channel.send({ id: 'm', text: 'x', channel: 'discord', from: 'me', to: 'ch-1', ts: 0 } as any),
    ).rejects.toThrow(/HTTP 429/)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it.skip('msg.to 为空 → 抛错(W8 实现未做入参校验,补入参校验前不验证)', async () => {})
})

describe('P1-01: DiscordChannel.healthCheck', () => {
  it('未配置 → healthy=false', async () => {
    const channel = new DiscordChannel()
    const h = await channel.healthCheck()
    expect(h.healthy).toBe(false)
    expect(h.error).toContain('not configured')
  })

  it('token 有效 → healthy=true + latencyMs', async () => {
    configDiscord({ botToken: 'valid' })
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({ id: '999', username: 'MyBot', discriminator: '0', bot: true }),
    )
    const h = await channel.healthCheck()
    expect(h.healthy).toBe(true)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('https://discord.com/api/v10/users/@me')
    expect(init.headers.Authorization).toBe('Bot valid')
  })

  it('HTTP 401 → healthy=false + 状态码', async () => {
    configDiscord({ botToken: 'bad' })
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ message: 'Invalid' }, 401))
    const h = await channel.healthCheck()
    expect(h.healthy).toBe(false)
    expect(h.error).toContain('HTTP 401')
  })
})

describe('P1-01: DiscordChannel.onMessage 回调', () => {
  it('__pushIncoming 触发 handler + dispose 后不再触发', () => {
    IMConfigStore.getInstance().set('im-discord' as never, { enabled: true, botToken: 'tk' } as never)
    const channel = new DiscordChannel()
    const handler = vi.fn()
    const disposable = channel.onMessage(handler)
    channel.__pushIncoming({ id: 'x', text: 'hello', channel: 'discord', from: 'u', to: '', ts: 0 } as any)
    expect(handler).toHaveBeenCalledTimes(1)
    disposable.dispose()
    channel.__pushIncoming({ id: 'y', text: 'again', channel: 'discord', from: 'u', to: '', ts: 0 } as any)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('P1-01: 未实现能力占位(W8 范围外,勿当作已交付)', () => {
  it.skip('validateToken — W8 未实现(实现中无此方法)', () => {})
  it.skip('listMessages / lastSeenMessageId — W8 未实现(实现中无此方法)', () => {})
  it.skip('pollMessages 拉取式轮询 — W8 未实现(实现中无此方法)', () => {})
  it.skip('setConfig 通道内配置 — W8 配置统一走 IMConfigStore', () => {})
})

describe('P1-01: inc-234 长度限制分块发送', () => {
  it('超 2000 字符文本 → 多次 POST，每块 content 达限内、行数守软上限且顺序保真', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    const line = 'd'.repeat(100)
    const text = Array.from({ length: 40 }, () => line).join('\n')
    mockFetch.mockResolvedValue(mockJsonResponse({ id: 'm', channel_id: 'c', content: '' }))
    await channel.send({ id: 'm1', text, channel: 'discord', from: 'nwWorld', to: 'ch-1', ts: Date.now() } as any)
    expect(mockFetch.mock.calls.length).toBeGreaterThan(1)
    const contents = mockFetch.mock.calls.map((call: any[]) => JSON.parse(call[1].body).content as string)
    for (const c of contents) {
      expect(Array.from(c).length).toBeLessThanOrEqual(DISCORD_TEXT_CHUNK_LIMIT)
      expect(c.split('\n').length).toBeLessThanOrEqual(DISCORD_SOFT_MAX_LINES)
    }
    expect(contents.join('\n')).toBe(text)
  })

  it('空文本不产生请求', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    await channel.send({ id: 'm1', text: '', channel: 'discord', from: 'nwWorld', to: 'ch-1', ts: 0 } as any)
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('P1-01: inc-255 引用参照 message_reference', () => {
  it('replyToMessageId 合法 snowflake → message_reference + fail_if_not_exists=false', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: 'msg-2', channel_id: 'ch-1' }))
    await channel.send({
      id: 'm1', text: 'hello', channel: 'discord', from: 'nwWorld', to: 'ch-123456', ts: Date.now(),
      replyToMessageId: '1234567890123456789',
    } as any)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('https://discord.com/api/v10/channels/ch-123456/messages')
    expect(JSON.parse(init.body)).toEqual({
      content: 'hello',
      message_reference: { message_id: '1234567890123456789', fail_if_not_exists: false },
    })
  })

  it('replyToMessageId 非法(含非数字) → 诚实丢弃(正常发送不带参照)', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: 'msg-3', channel_id: 'ch-1' }))
    await channel.send({
      id: 'm1', text: 'hello', channel: 'discord', from: 'nwWorld', to: 'ch-123456', ts: Date.now(),
      replyToMessageId: '12a',
    } as any)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ content: 'hello' })
  })

  it('多块文本 → 仅首块携带 message_reference(first-chunk-only)', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: 'msg-4', channel_id: 'ch-1' }))
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: 'msg-5', channel_id: 'ch-1' }))
    await channel.send({
      id: 'm1', text: 'x'.repeat(DISCORD_TEXT_CHUNK_LIMIT + 1), channel: 'discord', from: 'nwWorld', to: 'ch-1', ts: Date.now(),
      replyToMessageId: '1234567890123456789',
    } as any)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const first = JSON.parse(mockFetch.mock.calls[0][1].body)
    const second = JSON.parse(mockFetch.mock.calls[1][1].body)
    expect(first.message_reference).toEqual({ message_id: '1234567890123456789', fail_if_not_exists: false })
    expect(second.message_reference).toBeUndefined()
  })
})

describe('inc-288: 平台回执全集面(send 回报逐块消息 id)', () => {
  it('成功发送 → 回报成功响应体 id(openclaw createDiscordSendResult result.id 等价)', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: '1234567890123456789', channel_id: 'ch-1' }))
    const receipt = await channel.send({ id: 'm1', text: 'hello', channel: 'discord', from: 'nw', to: 'ch-1', ts: Date.now() } as any)
    expect(receipt).toEqual({ platformMessageIds: ['1234567890123456789'] })
  })

  it('多块文本 → 回报全部块 id(全集面, 主 id = platformMessageIds[0] 归一后首个)', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: '111', channel_id: 'ch-1' }))
    mockFetch.mockResolvedValueOnce(mockJsonResponse({ id: '222', channel_id: 'ch-1' }))
    const receipt = await channel.send({ id: 'm1', text: 'x'.repeat(DISCORD_TEXT_CHUNK_LIMIT + 1), channel: 'discord', from: 'nw', to: 'ch-1', ts: Date.now() } as any)
    expect(receipt).toEqual({ platformMessageIds: ['111', '222'] })
  })

  it('响应缺 id → 如实返回 undefined(无身份不回执)', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch.mockResolvedValueOnce(mockJsonResponse({}))
    const receipt = await channel.send({ id: 'm1', text: 'hello', channel: 'discord', from: 'nw', to: 'ch-1', ts: Date.now() } as any)
    expect(receipt).toBeUndefined()
  })
})

describe('inc-291: 部分失败证据 sentChunkIds(已投递块 id 全集)', () => {
  it('多块文本首块成功后块 HTTP 500 → ChunkSendError 携带首块 id', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ id: '111', channel_id: 'ch-1' }))
      .mockResolvedValueOnce(mockJsonResponse({}, 500))
    const err = await channel.send({ id: 'm1', text: 'x'.repeat(DISCORD_TEXT_CHUNK_LIMIT + 1), channel: 'discord', from: 'nw', to: 'ch-1', ts: Date.now() } as any).catch((e: unknown) => e)
    expect(isChunkSendError(err)).toBe(true)
    if (isChunkSendError(err)) {
      expect(err.sentChunks).toBe(1)
      expect(err.sentChunkIds).toEqual(['111'])
    }
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})

describe('inc-292: 逐块断点续投 resumeAfterChunks(Discord)', () => {
  it('跳过前 1 块只发剩余块, 回执仅含本次发送块 id', async () => {
    configDiscord()
    const channel = new DiscordChannel()
    mockFetch
      .mockResolvedValueOnce(mockJsonResponse({ id: '222' }))
      .mockResolvedValueOnce(mockJsonResponse({ id: '333' }))
    const receipt = await channel.send({ to: 'ch-123', text: 'x'.repeat(DISCORD_TEXT_CHUNK_LIMIT * 2 + 10), resumeAfterChunks: 1 } as any)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(receipt).toEqual({ platformMessageIds: ['222', '333'] })
  })

  it('supportsChunkResume 能力声明为 true(重投面消费依据)', () => {
    configDiscord()
    expect(new DiscordChannel().supportsChunkResume).toBe(true)
  })
})
