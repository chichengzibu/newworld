import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * inc-235: 四通道长度限制分块发送接线矩阵
 * Slack 8000 码点(openclaw SLACK_TEXT_LIMIT)/ WhatsApp 4000 码点(openclaw DEFAULT_CHUNK_LIMIT,
 * 生态 4096 保守)/ 企业微信 2048 字节(官方实取)/ 公众号 2048 字节(社区多源 + 企微同族佐证)。
 * 沿用 DiscordChannel.test.ts 模式:单例重置 + vi.stubGlobal('fetch') 按 URL 分支应答。
 */
import { SlackChannel } from '../../electron/channel/SlackChannel'
import { WhatsAppChannel } from '../../electron/channel/WhatsAppChannel'
import { WechatWorkChannel } from '../../electron/channel/WechatWorkChannel'
import { WeChatChannel } from '../../electron/channel/WeChatChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import {
  SLACK_TEXT_CHUNK_LIMIT,
  WHATSAPP_TEXT_CHUNK_LIMIT,
  WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES,
  WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES,
} from '../../electron/channel/MessageChunker'

interface Call { url: string; init: any }
let calls: Call[] = []

function routeResponse(url: string): Response {
  const body = url.includes('chat.postMessage')
    ? { ok: true, ts: '1700000000.000100' }
    : url.includes('graph.facebook.com')
      ? { messages: [{ id: 'w1' }] }
      : url.includes('gettoken') || url.includes('cgi-bin/token')
        ? { errcode: 0, errmsg: 'ok', access_token: 'tk', expires_in: 7200 }
        : { errcode: 0, errmsg: 'ok' }
  return {
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response
}

function resetChannelSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
}

beforeEach(() => {
  resetChannelSingletons()
  calls = []
  const mockFetch = vi.fn(async (url: string | URL, init: any) => {
    const u = String(url)
    calls.push({ url: u, init })
    return routeResponse(u)
  })
  vi.stubGlobal('fetch', mockFetch)
  EventBus.getInstance().clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('inc-235: Slack 8000 码点分块发送', () => {
  it('9000 字符文本 → 2 次 POST(8000+1000),每块达限内且顺序保真', async () => {
    IMConfigStore.getInstance().set('im-slack' as never, { enabled: true, botToken: 'xoxb-t' } as never)
    const text = 's'.repeat(9000)
    await new SlackChannel('slack-test').send({ id: 'm1', text, channel: 'slack', from: 'u', to: 'C123', ts: 0 } as any)
    const posts = calls.filter((c) => c.url.includes('chat.postMessage'))
    expect(posts).toHaveLength(2)
    const texts = posts.map((c) => JSON.parse(c.init.body).text as string)
    expect(Array.from(texts[0]).length).toBe(SLACK_TEXT_CHUNK_LIMIT)
    expect(Array.from(texts[1]).length).toBe(1000)
    expect(texts.join('')).toBe(text)
  })

  it('空文本不产生请求', async () => {
    IMConfigStore.getInstance().set('im-slack' as never, { enabled: true, botToken: 'xoxb-t' } as never)
    await new SlackChannel('slack-test').send({ id: 'm1', text: '', channel: 'slack', from: 'u', to: 'C1', ts: 0 } as any)
    expect(calls.filter((c) => c.url.includes('chat.postMessage'))).toHaveLength(0)
  })
})

describe('inc-235: WhatsApp 4000 码点分块发送', () => {
  it('5000 字符文本 → 2 次 POST(4000+1000),每块达限内且 body 保真', async () => {
    IMConfigStore.getInstance().set('im-whatsapp' as never, { enabled: true, botToken: 'wa-t', phoneNumberId: 'pn-1' } as never)
    const text = 'w'.repeat(5000)
    await new WhatsAppChannel('wa-test').send({ id: 'm1', text, channel: 'whatsapp', from: 'u', to: '8613800000000', ts: 0 } as any)
    const posts = calls.filter((c) => c.url.includes('/messages'))
    expect(posts).toHaveLength(2)
    const bodies = posts.map((c) => JSON.parse(c.init.body))
    expect(Array.from(bodies[0].text.body).length).toBe(WHATSAPP_TEXT_CHUNK_LIMIT)
    expect(bodies.map((b) => b.text.body).join('')).toBe(text)
  })
})

describe('inc-235: 企业微信 2048 字节分块发送', () => {
  it('3000 CJK 字符 → 多次 POST,每块 text.content 字节达限内且字节保真', async () => {
    IMConfigStore.getInstance().set('im-wechat-work' as never, { enabled: true, corpId: 'corp-1', corpSecret: 'sec-1', agentId: 'agent-1' } as never)
    const text = '企'.repeat(3000) // 9000 UTF-8 字节
    await new WechatWorkChannel('ww-test').send({ id: 'm1', text, channel: 'wechat-work', from: 'u', to: 'user1', ts: 0 } as any)
    const sends = calls.filter((c) => c.url.includes('message/send'))
    expect(sends.length).toBeGreaterThan(1)
    const contents = sends.map((c) => JSON.parse(c.init.body).text.content as string)
    for (const ct of contents) {
      expect(Buffer.byteLength(ct, 'utf8')).toBeLessThanOrEqual(WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES)
    }
    expect(contents.join('')).toBe(text)
    expect(calls.some((c) => c.url.includes('gettoken'))).toBe(true)
  })
})

describe('inc-235: 公众号 2048 字节分块发送', () => {
  it('2500 CJK 字符 → 多次 POST,每块 text.content 字节达限内且字节保真', async () => {
    IMConfigStore.getInstance().set('im-wechat' as never, { enabled: true, appId: 'wx-app', appSecret: 'wx-sec' } as never)
    const text = '公'.repeat(2500) // 7500 UTF-8 字节
    await new WeChatChannel('mp-test').send({ id: 'm1', text, channel: 'wechat-mp', from: 'u', to: 'openid-1', ts: 0 } as any)
    const sends = calls.filter((c) => c.url.includes('custom/send'))
    expect(sends.length).toBeGreaterThan(1)
    const contents = sends.map((c) => JSON.parse(c.init.body).text.content as string)
    for (const ct of contents) {
      expect(Buffer.byteLength(ct, 'utf8')).toBeLessThanOrEqual(WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES)
    }
    expect(contents.join('')).toBe(text)
    expect(calls.some((c) => c.url.includes('cgi-bin/token'))).toBe(true)
  })
})
