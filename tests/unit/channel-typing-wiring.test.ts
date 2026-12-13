/**
 * inc-243: typing 指示器接驳测试 —— Telegram/Discord 原生原语 + InboundBridge 生命周期集成。
 *
 * 锁住红线:
 *  ① Telegram start → sendChatAction(chat_id + action typing); stop 为 no-op(平台无停止原语);
 *  ② Discord start → POST /channels/{ref}/typing(Bot 鉴权); stop 为 no-op;
 *  ③ 未配置如实抛错(控制器跳闸纪律, 不静默);
 *  ④ InboundBridge: 有 typing 原语的通道 → 生成前 start, 生成完毕 cleanup(停刷新 + stop), 回复照常;
 *     typing 失败非致命(回复路径不受影响); 无原语通道不启用; 被拒绝消息不触发 typing。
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
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { ChannelRouter } from '../../electron/channel/ChannelRouter'
import { InboundBridge } from '../../electron/channel/InboundBridge'
import type { InboundEvent } from '../../electron/channel/InboundBridge'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import { IMMessageStore } from '../../electron/channel/IMMessageStore'
import type { Channel, ChannelMessage, ChannelHealth } from '../../electron/contracts/types'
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

describe('inc-243: TelegramChannel.typing 原生原语', () => {
  it('start → sendChatAction(chat_id + action typing); stop → no-op 无请求', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: true, result: true })
    const ch = new TelegramChannel('im-telegram')
    await ch.typing('start', 'chat-777')
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toContain('/sendChatAction')
    expect(String(call[0])).toContain('/bot123:abc/')
    expect(JSON.parse(String(call[1].body))).toMatchObject({ chat_id: 'chat-777', action: 'typing' })
    await ch.typing('stop', 'chat-777')
    expect(mockFetch).toHaveBeenCalledTimes(1) // stop 为 no-op: 平台无 typing 停止原语
  })

  it('未配置 → start 如实抛错, 不发请求(控制器跳闸纪律)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: false, botToken: '' })
    const ch = new TelegramChannel('im-telegram')
    await expect(ch.typing('start', 'chat-777')).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('envelope ok:false → 抛错(HTTP 200 但 API 拒绝不谎称成功)', async () => {
    IMConfigStore.getInstance().set('im-telegram', { enabled: true, botToken: '123:abc' })
    mockOkJson({ ok: false, error_code: 400, description: 'Bad Request: chat not found' })
    const ch = new TelegramChannel('im-telegram')
    await expect(ch.typing('start', 'chat-777')).rejects.toThrow('chat not found')
  })
})

describe('inc-243: DiscordChannel.typing 原生原语', () => {
  it('start → POST /channels/{ref}/typing(Bot 鉴权); stop → no-op 无请求', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '' })
    const ch = new DiscordChannel('im-discord')
    await ch.typing('start', 'chan-42')
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const call = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(String(call[0])).toBe('https://discord.com/api/v10/channels/chan-42/typing')
    expect(call[1].method).toBe('POST')
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bot tok-1')
    await ch.typing('stop', 'chan-42')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('HTTP 非 2xx → 抛错; 未配置 → 抛错', async () => {
    IMConfigStore.getInstance().set('im-discord', { enabled: true, botToken: 'tok-1' })
    mockFetch.mockResolvedValue({ ok: false, status: 403, text: async () => 'Forbidden' })
    const ch = new DiscordChannel('im-discord')
    await expect(ch.typing('start', 'chan-42')).rejects.toThrow('HTTP 403')
    IMConfigStore.getInstance().set('im-discord', { enabled: false, botToken: '' })
    await expect(ch.typing('start', 'chan-42')).rejects.toThrow()
  })
})

describe('inc-243: InboundBridge typing 生命周期集成', () => {
  function stubWithTyping(id: string, typingImpl: (action: string, ref: string) => Promise<void>) {
    const events: string[] = []
    const sendSpy = vi.fn(async () => { events.push('send') })
    const ch: Channel = {
      id,
      send: sendSpy,
      typing: async (action, ref) => {
        events.push('typing-' + action + ':' + ref)
        await typingImpl(action, ref)
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
    }
    return { ch, sendSpy, events }
  }

  it('有 typing 原语 → 生成前 start, 生成完毕 stop, 回复照常发出', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTyping('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => { stub.events.push('generate'); return '回复内容' })
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent())
    expect(stub.sendSpy).toHaveBeenCalledOnce()
    expect(stub.events[0]).toBe('typing-start:chat-777') // typing 先于生成
    expect(stub.events.indexOf('typing-stop:chat-777')).toBeGreaterThan(stub.events.indexOf('generate')) // 生成完毕停刷新
    expect(stub.events).toContain('send')
  })

  it('typing 原语失败 → 非致命, 回复照常发出', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTyping('im-telegram', async () => { throw new Error('platform down') })
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent())
    expect(generator).toHaveBeenCalledOnce()
    expect(stub.sendSpy).toHaveBeenCalledOnce() // typing 失败不影响回复路径
  })

  it('无 typing 原语的通道 → 不启用, 回复路径不受影响', async () => {
    const router = ChannelRouter.getInstance()
    const sendSpy = vi.fn(async () => {})
    const ch: Channel = {
      id: 'im-feishu',
      send: sendSpy,
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
    }
    router.register(ch, meta('im-feishu', 'im-feishu'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({ channelId: 'im-feishu', channelKind: 'im-feishu' }))
    expect(sendSpy).toHaveBeenCalledOnce()
  })

  it('被拒绝的消息 → 不触发 typing(拒绝消息不进回复路径)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTyping('im-telegram', async () => {})
    router.register(stub.ch, meta('im-telegram', 'im-telegram'))
    const bridge = InboundBridge.getInstance({ replyGenerator: async () => 'x' })
    await bridge.handle(inboundEvent({ allowed: false, rejectReason: 'denied' }))
    expect(stub.events).toHaveLength(0)
  })
})

describe('inc-249: InboundBridge typing msgRef 透传与新鲜度门', () => {
  function stubWithTypingCapture(id: string) {
    const events: string[] = []
    const sendSpy = vi.fn(async () => { events.push('send') })
    const ch: Channel = {
      id,
      send: sendSpy,
      typing: async (action, ref, msgRef) => {
        events.push('typing-' + action + ':' + ref + ':' + String(msgRef))
      },
      onMessage: () => ({ dispose: () => {} }),
      healthCheck: async (): Promise<ChannelHealth> => ({ healthy: true }),
    }
    return { ch, sendSpy, events }
  }

  it('typing start/stop 透传 providerMessageId(飞书 Typing 反应需消息级参照)', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTypingCapture('im-feishu')
    router.register(stub.ch, meta('im-feishu', 'im-feishu'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({
      channelId: 'im-feishu',
      channelKind: 'im-feishu',
      message: { to: 'ou_sender', from: 'ou_sender', text: 'hello', providerMessageId: 'om_9' },
    }))
    expect(stub.events[0]).toBe('typing-start:ou_sender:om_9')
    expect(stub.events).toContain('typing-stop:ou_sender:om_9')
    expect(stub.sendSpy).toHaveBeenCalledOnce()
  })

  it('陈旧重放(receivedAt 超 2min) → 不启用 typing(新鲜度门), 回复照常', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTypingCapture('im-feishu')
    router.register(stub.ch, meta('im-feishu', 'im-feishu'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({
      channelId: 'im-feishu',
      channelKind: 'im-feishu',
      message: {
        to: 'ou_sender',
        from: 'ou_sender',
        text: 'old replay',
        providerMessageId: 'om_old',
        receivedAt: Date.now() - 5 * 60_000,
      },
    }))
    expect(stub.events.filter((e) => e.startsWith('typing-'))).toHaveLength(0)
    expect(stub.sendSpy).toHaveBeenCalledOnce() // 新鲜度门只作用于活性信号, 回复路径不受影响
  })

  it('receivedAt 新鲜(2min 内) → typing 照常启用', async () => {
    const router = ChannelRouter.getInstance()
    const stub = stubWithTypingCapture('im-feishu')
    router.register(stub.ch, meta('im-feishu', 'im-feishu'))
    const generator = vi.fn(async () => '回复内容')
    const bridge = InboundBridge.getInstance({ replyGenerator: generator })
    await bridge.handle(inboundEvent({
      channelId: 'im-feishu',
      channelKind: 'im-feishu',
      message: {
        to: 'ou_sender',
        from: 'ou_sender',
        text: 'fresh',
        providerMessageId: 'om_fresh',
        receivedAt: Date.now() - 1_000,
      },
    }))
    expect(stub.events[0]).toBe('typing-start:ou_sender:om_fresh')
    expect(stub.sendSpy).toHaveBeenCalledOnce()
  })
})
