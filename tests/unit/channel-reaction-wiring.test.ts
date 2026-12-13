/**
 * inc-244: ack 反应接驳测试 —— Telegram/Discord 原生 reaction 原语 + InboundBridge ack 生命周期集成。
 *
 * 锁住红线:
 *  ① Telegram reaction add → setMessageReaction(chat_id + message_id + reaction:[{type:emoji, emoji}]);
 *    remove → reaction: [](Telegram 无逐 emoji 移除原语, 空列表整体清除 —— 语义差异如实声明);
 *  ② Discord add → PUT /channels/{ch}/messages/{msg}/reactions/{emoji}/@me; remove → DELETE(Bot 鉴权);
 *  ③ 未配置 / 平台拒绝 → 如实抛错(调用方句柄失败纪律, 不静默不谎称);
 *  ④ InboundBridge: 直聊消息带平台消息 id → 生成前加反应, 回复路径结束后移除;
 *    群消息 / 无平台消息 id → 不 ack(v1 scope=direct, 保守如实);
 *    ack 附加失败非致命(回复路径照常)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { TelegramChannel } from '../../electron/channel/TelegramChannel'
import { DiscordChannel } from '../../electron/channel/DiscordChannel'
import { SlackChannel } from '../../electron/channel/SlackChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import type { IMConfig } from '../../electron/channel/IMConfigStore'
import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { InboundBridge } from '../../electron/channel/InboundBridge'
import type { InboundEvent } from '../../electron/channel/InboundBridge'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import type { Channel, ChannelHealth } from '../../electron/contracts/types'
import type { ChannelMetadata, ChannelKind } from '../../electron/channel/ChannelTypes'

let mockFetch: any

function resetSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  ;(ChannelRouter as unknown as { instance: unknown }).instance = null
  InboundBridge.reset()
  EventBus.getInstance().clear()
  IMMessageStore.getInstance().clear()
}

beforeEach(() => {
  resetSingletons()
  mockFetch = vi.fn()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockOkJson(payload: unknown): void {
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  })
}

function meta(id: string, kind: ChannelKind): Omit<ChannelMetadata, 'createdAt'> {
  return { id, kind, displayName: id, enabled: true, priority: 1, configRef: id }
}

function inboundEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  return {
    channelId: 'im-telegram',
    channelKind: 'im-telegram',
    message: { to: 'chat-777', from: 'user-555', text: '帮我总结一下' },
    allowed: true,
    sanitized: true,
    cleanContent: '帮我总结一下',
    ...overrides,
  }
}

describe('inc-244: TelegramChannel.reaction 原生原语', () => {
  it('add → setMessageReaction(chat_id + message_id + reaction 列表)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: true, result: true })
    const ch = new TelegramChannel('im-telegram')
    await ch.reaction('add', { chatRef: 'chat-777', messageRef: 'msg-42', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/setMessageReaction')
    expect(String(call[0])).toContain('/bot123:abc/')
    expect(JSON.parse(String(call[1].body))).toEqual({
      chat_id: 'chat-777',
      message_id: 'msg-42',
      reaction: [{ type: 'emoji', emoji: '👀' }],
    })
  })

  it('remove → reaction: [](Telegram 无逐 emoji 移除原语, 空列表整体清除)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: true, result: true })
    const ch = new TelegramChannel('im-telegram')
    await ch.reaction('remove', { chatRef: 'chat-777', messageRef: 'msg-42', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/setMessageReaction')
    expect(JSON.parse(String(call[1].body)).reaction).toEqual([])
  })

  it('add 纯数字 emoji → custom_emoji payload(inc-296, openclaw 数字判别纪律等价)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: true, result: true })
    const ch = new TelegramChannel('im-telegram')
    await ch.reaction('add', { chatRef: 'chat-777', messageRef: 'msg-42', emoji: ' 5368324173794760822 ' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(call[1].body)).reaction).toEqual([
      { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' },
    ])
  })

  it('未配置 → 如实抛错, 不发请求(调用方句柄失败纪律)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: false, botToken: '' })
    const ch = new TelegramChannel('im-telegram')
    await expect(ch.reaction('add', { chatRef: 'chat-777', messageRef: 'msg-42', emoji: '👀' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('envelope ok:false → 抛错(HTTP 200 但 API 拒绝不谎称成功)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: false, error_code: 400, description: 'Bad Request: reaction unavailable' })
    const ch = new TelegramChannel('im-telegram')
    await expect(ch.reaction('add', { chatRef: 'chat-777', messageRef: 'msg-42', emoji: '👀' })).rejects.toThrow('reaction unavailable')
  })
})

describe('inc-244: DiscordChannel.reaction 原生原语', () => {
  it('add → PUT /channels/{ch}/messages/{msg}/reactions/{emoji}/@me(Bot 鉴权)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.reaction('add', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://discord.com/api/v10/channels/ch-42/messages/msg-7/reactions/%F0%9F%91%80/@me')
    expect(call[1].method).toBe('PUT')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bot tok-1')
  })

  it('remove → DELETE 同一 URL(移除自己的 emoji 反应)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.reaction('remove', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://discord.com/api/v10/channels/ch-42/messages/msg-7/reactions/%F0%9F%91%80/@me')
    expect(call[1].method).toBe('DELETE')
  })

  it('add 自定义表情显示形态 <:name:id> → 解包 name:id 标识符(inc-298, openclaw normalizeReactionEmoji 等价)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.reaction('add', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '<:party:123456789>' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/reactions/party%3A123456789/@me')
  })

  it('add 变体选择符形态 → 剥离 U+FE0F 后编码(inc-298, 与 Telegram 同族纪律)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.reaction('add', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '\u2764\uFE0F' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/reactions/%E2%9D%A4/@me')
  })

  it('inc-299 listMessageReactions → GET message reactions[] 映射标识符+count(openclaw fetchReactionsDiscord 等价)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'msg-7', reactions: [{ count: 2, me: false, emoji: { id: null, name: '👀' } }, { count: 1, emoji: { id: '123456789', name: 'party' } }, { count: 0, emoji: {} }] }),
    })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })
    expect(rows).toEqual([
      { emoji: '👀', count: 2 },
      { emoji: 'party:123456789', count: 1 },
    ])
  })

  it('inc-299 listMessageReactions reactions 缺位 → [](诚实空集); 未配置 → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-7' }) })
    const ch = new DiscordChannel('im-discord')
    expect(await ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).toEqual([])
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).rejects.toThrow()
  })

  it('inc-300 includeOperators → 逐 emoji 拉用户列表(limit 100) → operators 明细 + name 口径', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [{ count: 3, emoji: { id: null, name: '👀' } }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [
        { id: 'u1', username: 'alice', discriminator: '0' },
        { id: 'u2', username: 'bob', discriminator: '1234' },
        { id: 'u3' },
      ] })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7', includeOperators: true })
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(String(mockFetch.mock.calls[1][0])).toContain('/channels/ch-42/messages/msg-7/reactions/')
    expect(String(mockFetch.mock.calls[1][0])).toContain('?limit=100')
    expect(rows).toEqual([
      { emoji: '👀', count: 3, operators: [
        { id: 'u1', kind: 'user', name: 'alice' },
        { id: 'u2', kind: 'user', name: 'bob#1234' },
        { id: 'u3', kind: 'user' },
      ] },
    ])
  })

  it('inc-300 封顶纪律: emoji 类型超封顶只拉前 8 个明细, 其余 operators 诚实缺位', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    const reactions = Array.from({ length: 10 }, (_, i) => ({ count: 1, emoji: { id: null, name: 'e' + String(i) } }))
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions }) })
      .mockResolvedValue({ ok: true, status: 200, json: async () => [] })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7', includeOperators: true })
    expect(mockFetch).toHaveBeenCalledTimes(9)
    expect(rows.length).toBe(10)
    for (let i = 0; i < 8; i++) expect(rows[i].operators).toEqual([])
    expect(rows[8].operators).toBeUndefined()
    expect(rows[9].operators).toBeUndefined()
  })

  it('inc-300 用户列表非数组 → 抛错(平台事实如实透传)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [{ count: 1, emoji: { id: null, name: '👀' } }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ message: 'err' }) })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7', includeOperators: true })).rejects.toThrow('reaction users 响应非数组')
  })

  it('inc-300 includeOperators 缺省 → 不拉用户列表(存量盘点口径, N+1 不自动触发)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [{ count: 2, emoji: { id: null, name: '👀' } }] }) })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(rows[0].operators).toBeUndefined()
  })

  it('inc-301 removeOwnMessageReactions → me 过滤逐 emoji DELETE(顺序), 回报移除清单', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [
        { me: true, count: 1, emoji: { id: null, name: '👀' } },
        { me: false, count: 2, emoji: { id: null, name: '🎉' } },
        { me: true, count: 1, emoji: { id: '123456789', name: 'party' } },
      ] }) })
      .mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    const removed = await ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })
    expect(removed).toEqual(['👀', 'party:123456789'])
    expect(mockFetch).toHaveBeenCalledTimes(3)
    const del1 = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(del1[1].method).toBe('DELETE')
    expect(String(del1[0])).toContain('/reactions/%F0%9F%91%80/@me')
    const del2 = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(del2[0])).toContain('/reactions/party%3A123456789/@me')
  })

  it('inc-301 无 me 反应 → [](诚实空集, 不发 DELETE); reactions 缺位同', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [{ me: false, count: 2, emoji: { id: null, name: '🎉' } }] }) })
    const ch = new DiscordChannel('im-discord')
    expect(await ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).toEqual([])
    expect(mockFetch).toHaveBeenCalledTimes(1)
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-7' }) })
    expect(await ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).toEqual([])
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).rejects.toThrow()
  })

  it('inc-301 DELETE 非 2xx → 抛错透传(平台事实); 未配置 → 抛错不发请求', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [{ me: true, count: 1, emoji: { id: null, name: '👀' } }] }) })
      .mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'oops' })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).rejects.toThrow('HTTP 500')
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })).rejects.toThrow()
  })

  it('inc-301 重复 me 标识符去重(同标识只删一次)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'msg-7', reactions: [
        { me: true, count: 1, emoji: { id: '111', name: 'party' } },
        { me: true, count: 1, emoji: { id: '111', name: 'party' } },
      ] }) })
      .mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    const removed = await ch.removeOwnMessageReactions({ chatRef: 'ch-42', messageRef: 'msg-7' })
    expect(removed).toEqual(['party:111'])
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('inc-302 Discord editMessage → PATCH content + 十进制 id 校验 + 空 text 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: '9007199254740993' }) })
    const ch = new DiscordChannel('im-discord')
    await ch.editMessage({ chatRef: 'ch-42', messageRef: '9007199254740993', text: '新内容' })
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/channels/ch-42/messages/9007199254740993')
    expect(call[1].method).toBe('PATCH')
    expect(JSON.parse(String(call[1].body))).toEqual({ content: '新内容' })
    await expect(ch.editMessage({ chatRef: 'ch-42', messageRef: 'abc', text: 'x' })).rejects.toThrow('十进制')
    await expect(ch.editMessage({ chatRef: 'ch-42', messageRef: '123', text: '' })).rejects.toThrow()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('inc-302 Discord deleteMessage → DELETE 消息; setPinned → PUT/DELETE pins', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.deleteMessage({ chatRef: 'ch-42', messageRef: '9007199254740993' })
    const del = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(del[0])).toContain('/channels/ch-42/messages/9007199254740993')
    expect(del[1].method).toBe('DELETE')
    await ch.setPinned({ chatRef: 'ch-42', messageRef: '9007199254740993', pinned: true })
    const pin = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(pin[0])).toContain('/channels/ch-42/pins/9007199254740993')
    expect(pin[1].method).toBe('PUT')
    await ch.setPinned({ chatRef: 'ch-42', messageRef: '9007199254740993', pinned: false })
    const unpin = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(unpin[1].method).toBe('DELETE')
    expect(String(unpin[0])).toContain('/channels/ch-42/pins/9007199254740993')
  })

  it('inc-302 Telegram editMessage/deleteMessage/setPinned → Bot API 原语 + 数字 id 校验', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: true, result: true })
    const ch = new TelegramChannel('im-telegram')
    await ch.editMessage({ chatRef: 'chat-777', messageRef: '42', text: '新内容' })
    let call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/editMessageText')
    expect(JSON.parse(String(call[1].body))).toEqual({ chat_id: 'chat-777', message_id: 42, text: '新内容' })
    await ch.deleteMessage({ chatRef: 'chat-777', messageRef: '42' })
    call = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(call[0])).toContain('/deleteMessage')
    expect(JSON.parse(String(call[1].body))).toEqual({ chat_id: 'chat-777', message_id: 42 })
    await ch.setPinned({ chatRef: 'chat-777', messageRef: '42', pinned: true })
    call = mockFetch.mock.calls[2] as [string, RequestInit]
    expect(String(call[0])).toContain('/pinChatMessage')
    expect(JSON.parse(String(call[1].body))).toEqual({ chat_id: 'chat-777', message_id: 42, disable_notification: true })
    await ch.setPinned({ chatRef: 'chat-777', messageRef: '42', pinned: false })
    call = mockFetch.mock.calls[3] as [string, RequestInit]
    expect(String(call[0])).toContain('/unpinChatMessage')
    expect(JSON.parse(String(call[1].body))).toEqual({ chat_id: 'chat-777', message_id: 42 })
    await expect(ch.editMessage({ chatRef: 'chat-777', messageRef: 'abc', text: 'x' })).rejects.toThrow('数字')
    expect(mockFetch).toHaveBeenCalledTimes(4)
  })

  it('inc-306 Discord listPinnedMessages → GET pins items[].message.id 映射(无 id 跳过)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [{ message: { id: '9007199254740993' } }, { message: {} }, null, { message: { id: '2' } }] }) })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listPinnedMessages({ chatRef: 'ch-42' })
    expect(rows).toEqual([{ messageRef: '9007199254740993' }, { messageRef: '2' }])
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/channels/ch-42/pins?limit=50')
  })

  it('inc-315 Discord listPinnedMessages 游标分页: has_more → before=前页末条 pinned_at; pinnedAtMs 消费', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          items: [
            { message: { id: '1' }, pinned_at: '2026-01-01T00:00:00.000Z' },
            { message: { id: '2' }, pinned_at: '2026-01-02T00:00:00.000Z' },
          ],
          has_more: true,
        }),
      })
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ items: [{ message: { id: '3' }, pinned_at: '2026-01-03T00:00:00.000Z' }], has_more: false }),
      })
    const ch = new DiscordChannel('im-discord')
    const rows = await ch.listPinnedMessages({ chatRef: 'ch-42' })
    expect(rows).toEqual([
      { messageRef: '1', pinnedAtMs: Date.parse('2026-01-01T00:00:00.000Z') },
      { messageRef: '2', pinnedAtMs: Date.parse('2026-01-02T00:00:00.000Z') },
      { messageRef: '3', pinnedAtMs: Date.parse('2026-01-03T00:00:00.000Z') },
    ])
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const second = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(second[0])).toContain('/channels/ch-42/pins?limit=50&before=' + encodeURIComponent('2026-01-02T00:00:00.000Z'))
  })

  it('inc-315 Discord listPinnedMessages has_more 而游标缺位 → 抛错(环守卫, openclaw did not advance 等价)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [{ message: { id: '1' } }], has_more: true }) })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.listPinnedMessages({ chatRef: 'ch-42' })).rejects.toThrow('游标未推进')
  })

  it('inc-315 Discord listPinnedMessages 游标停滞(次页末条同前页) → 抛错(环守卫)', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ items: [{ message: { id: '1' }, pinned_at: '2026-01-01T00:00:00.000Z' }], has_more: true }),
      })
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ items: [{ message: { id: '2' }, pinned_at: '2026-01-01T00:00:00.000Z' }], has_more: true }),
      })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.listPinnedMessages({ chatRef: 'ch-42' })).rejects.toThrow('游标未推进')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('inc-306 Discord listPinnedMessages items 非数组 → [](诚实空集); 未配置 → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    const ch = new DiscordChannel('im-discord')
    expect(await ch.listPinnedMessages({ chatRef: 'ch-42' })).toEqual([])
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.listPinnedMessages({ chatRef: 'ch-42' })).rejects.toThrow()
  })

  it('HTTP 非 2xx → 抛错; 未配置 → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: false, status: 403, text: async () => 'Forbidden' })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.reaction('add', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '👀' })).rejects.toThrow('HTTP 403')
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.reaction('add', { chatRef: 'ch-42', messageRef: 'msg-7', emoji: '👀' })).rejects.toThrow()
  })
})

describe('inc-244: InboundBridge ack 反应生命周期集成', () => {
  function stubWithReaction(id: string, reactionImpl: () => Promise<void>) {
    const events: string[] = []
    const sendSpy = vi.fn(async () => { events.push('send') })
    const ch: Channel = {
      id,
      send: sendSpy,
      reaction: async (action, ref) => {
        events.push('reaction-' + action + ':' + ref.chatRef + ':' + ref.messageRef)
        await reactionImpl()
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
    }
    return { ch, sendSpy, events }
  }

  it('直聊消息带平台消息 id → 生成前加反应, 回复路径结束后移除', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => { stub.events.push('generate'); return '回复内容' })
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '帮我总结一下', providerMessageId: '1001', conversationType: 'direct' } }))
    expect(stub.events[0]).toBe('reaction-add:chat-777:1001') // ack 反应在回合开始 eager 发出
    expect(stub.events.indexOf('generate')).toBeGreaterThan(0) // 先于生成
    await new Promise((r) => setTimeout(r, 0)) // remove 是回复路径后的 fire-and-forget 微任务链
    expect(stub.events.indexOf('reaction-remove:chat-777:1001')).toBeGreaterThan(stub.events.indexOf('send'))
    expect(stub.sendSpy).toHaveBeenCalledOnce()
  })

  it('群消息无 mention 事实 → 不 ack(group-mentions 需平台 mention 事实)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '群消息', providerMessageId: '1002', conversationType: 'group' } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events).toEqual(['send'])
    expect(stub.sendSpy).toHaveBeenCalledOnce()
  })

  it('群消息 + mention 事实 → ack(group-mentions 门通过: 生成前加反应, 回复路径结束后移除)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => { stub.events.push('generate'); return '回复内容' })
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '@bot 帮我看看', providerMessageId: '1003', conversationType: 'group', wasMentioned: true, canDetectMention: true } }))
    expect(stub.events[0]).toBe('reaction-add:chat-777:1003') // 生成前 eager 附加
    expect(stub.events.indexOf('generate')).toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events.indexOf('reaction-remove:chat-777:1003')).toBeGreaterThan(stub.events.indexOf('send'))
    expect(stub.sendSpy).toHaveBeenCalledOnce()
  })

  it('群消息有身份但无提及 → 不 ack(canDetectMention true 而 wasMentioned false)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '群里随便聊聊', providerMessageId: '1004', conversationType: 'group', canDetectMention: true } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events).toEqual(['send'])
  })

  it('缺少平台消息 id → 不 ack(无物可加, 如实不猜)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '无消息 id', conversationType: 'direct' } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events).toEqual(['send'])
  })

  it('ack 附加失败 → 非致命, 回复照常发出(且不尝试移除)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => { throw new Error('platform down') })
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '帮我总结一下', providerMessageId: '1001', conversationType: 'direct' } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(generator).toHaveBeenCalledOnce()
    expect(stub.sendSpy).toHaveBeenCalledOnce() // ack 失败不影响回复路径
    expect(stub.events).toEqual(['reaction-add:chat-777:1001', 'send']) // 附加未成功 → 不尝试移除
  })

  it('【inc-247】群消息无显式提及但带隐式提及事实 → ack(回复 bot 消息 = 消息级确认)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '谢谢帮忙', providerMessageId: '1005', conversationType: 'group', canDetectMention: true, implicitMentionKinds: ['reply_to_bot'] } }))
    expect(stub.events[0]).toBe('reaction-add:chat-777:1005') // 隐式提及通过 group-mentions 门
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events.indexOf('reaction-remove:chat-777:1005')).toBeGreaterThan(stub.events.indexOf('send'))
  })

  it('【inc-247】群消息隐式事实但无身份(canDetectMention false) → 不 ack(保守如实)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '谢谢', providerMessageId: '1006', conversationType: 'group', implicitMentionKinds: ['reply_to_bot'] } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events).toEqual(['send'])
  })

  it('【inc-248】配置 replyToBot: false + 隐式事实 → 不 ack(策略层 allowlist 拦截)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { implicitMentions: { replyToBot: false } })
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '谢谢帮忙', providerMessageId: '1007', conversationType: 'group', canDetectMention: true, implicitMentionKinds: ['reply_to_bot'] } }))
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events).toEqual(['send'])
  })

  it('【inc-248】配置 replyToBot: true + 隐式事实 → ack(显式允许)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { implicitMentions: { replyToBot: true } })
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '谢谢帮忙', providerMessageId: '1008', conversationType: 'group', canDetectMention: true, implicitMentionKinds: ['reply_to_bot'] } }))
    expect(stub.events[0]).toBe('reaction-add:chat-777:1008')
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.events.indexOf('reaction-remove:chat-777:1008')).toBeGreaterThan(stub.events.indexOf('send'))
  })

  it('【inc-248】配置形态非法(非布尔) → 按缺位处理仍允许(运行时归一层, zod 严格性等价)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithReaction('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    IMConfigStore.getInstance().set('im-telegram', { implicitMentions: { replyToBot: 'yes' } } as unknown as Partial<IMConfig>)
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => '回复内容' })
    await bridge.handle(inboundEvent({ message: { to: 'chat-777', from: 'user-555', text: '谢谢帮忙', providerMessageId: '1009', conversationType: 'group', canDetectMention: true, implicitMentionKinds: ['reply_to_bot'] } }))
    expect(stub.events[0]).toBe('reaction-add:chat-777:1009')
    await new Promise((r) => setTimeout(r, 0))
  })
})

describe('inc-246: SlackChannel.reaction 原生原语', () => {
  it('add → POST reactions.add(channel + timestamp + name shortcode 映射 👀→eyes, Bearer 鉴权)', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: true })
    const ch = new SlackChannel('im-slack')
    await ch.reaction('add', { chatRef: 'C123', messageRef: '1733999999.000200', emoji: '👀' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://slack.com/api/reactions.add')
    expect(call[1].method).toBe('POST')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer xoxb-1')
    expect(JSON.parse(String(call[1].body))).toEqual({ channel: 'C123', timestamp: '1733999999.000200', name: 'eyes' })
  })

  it('remove → reactions.remove 同形状', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: true })
    const ch = new SlackChannel('im-slack')
    await ch.reaction('remove', { chatRef: 'C123', messageRef: '1733999999.000200', emoji: '👀' })
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://slack.com/api/reactions.remove')
    expect(JSON.parse(String(call[1].body)).name).toBe('eyes')
  })

  it('already_reacted (add) / no_reaction (remove) → 幂等无操作不抛(openclaw 纪律)', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: false, error: 'already_reacted' })
    const ch = new SlackChannel('im-slack')
    await expect(ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).resolves.toBeUndefined()
    mockOkJson({ ok: false, error: 'no_reaction' })
    await expect(ch.reaction('remove', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).resolves.toBeUndefined()
  })

  it('交叉 idempotency 码不视为无操作(add 不吞 no_reaction, remove 不吞 already_reacted)', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: false, error: 'no_reaction' })
    const ch = new SlackChannel('im-slack')
    await expect(ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).rejects.toThrow('no_reaction')
    mockOkJson({ ok: false, error: 'already_reacted' })
    await expect(ch.reaction('remove', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).rejects.toThrow('already_reacted')
  })

  it('其余 envelope ok:false → 如实抛错; 未配置 → 抛错不发请求', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: false, error: 'channel_not_found' })
    const ch = new SlackChannel('im-slack')
    await expect(ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).rejects.toThrow('channel_not_found')
    IMConfigStore.getInstance().set('im-slack', { enabled: false, botToken: '' })
    await expect(ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '👀' })).rejects.toThrow()
  })

  it('shortcode 冒号形态剥离; 未知字形原样透传(openclaw normalizeSlackEmojiName 等价)', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: true })
    const ch = new SlackChannel('im-slack')
    await ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: ':eyes:' })
    expect(JSON.parse(String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body)).name).toBe('eyes')
    await ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '🀄' })
    expect(JSON.parse(String((mockFetch.mock.calls[1] as [string, RequestInit])[1].body)).name).toBe('🀄')
  })

  it('空 emoji → 抛错不发请求', async () => {
    IMConfigStore.getInstance().set('im-slack', { enabled: true, botToken: 'xoxb-1' })
    mockOkJson({ ok: true })
    const ch = new SlackChannel('im-slack')
    await expect(ch.reaction('add', { chatRef: 'C123', messageRef: 't1', emoji: '  ' })).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
