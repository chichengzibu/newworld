/**
 * v4.9 IM 免公网真入站 —— 单测
 *
 * 覆盖：
 *  ① WebSocketPoller 生命周期（启动/停止/退避重连/abort 可中断）
 *  ② Discord Gateway 协议解析（HELLO→IDENTIFY→MESSAGE_CREATE，filter bot，intents 缺失告警）
 *  ③ Slack Socket Mode（envelope ack、hello、禁止 subtype、缺 appToken 告警）
 *  ④ Rocket.Chat 轮询（增量拉取、去重、跳过自己、断点续读）
 *  ⑤ IMPermissionManager 修 from/to 语义 + 持久化
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'
import { clearSlackThreadParticipationCache, recordSlackThreadParticipation } from '../../electron/channel/SlackThreadParticipation'

const MEM_FILE = path.join(TEST_USER_DATA, 'im-permissions.json')

beforeEach(() => {
  fs.mkdirSync(TEST_USER_DATA, { recursive: true })
  if (fs.existsSync(MEM_FILE)) fs.unlinkSync(MEM_FILE)
})

// ── 最小的假 WebSocket ──────────────────────────────────────────────
class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  url: string
  sent: string[] = []
  private listeners = new Map<string, Array<(ev: any) => void>>()
  closed = false

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }
  addEventListener(type: string, fn: (ev: any) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(): void { /* not needed in tests */ }
  send(data: string): void { this.sent.push(data) }
  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close', {})
  }
  emit(type: string, ev: any): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }
  /** 模拟服务端推送 */
  push(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) })
  }
  sentJson(): any[] {
    return this.sent.map((s) => {
      try { return JSON.parse(s) } catch { return null }
    }).filter(Boolean)
  }
}

describe('② Discord Gateway 入站', () => {
  beforeEach(() => { FakeWebSocket.instances = [] })
  afterEach(async () => {
    const g = globalThis as { WebSocket?: unknown }
    delete g.WebSocket
  })

  it('HELLO → IDENTIFY → MESSAGE_CREATE 解析为 ChannelMessage', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket

    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 'fake-token',
      onMessage: (m) => got.push(m),
      gatewayUrl: 'wss://fake.gateway',
    })
    r.start()

    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]

    // ① 服务端发 HELLO
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })

    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })

    const identify = ws.sentJson().find((p) => p?.op === 2)
    expect(identify.d.token).toBe('fake-token')
    expect(identify.d.intents).toBeGreaterThan(0)

    // ② READY
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1', user: { id: 'bot-1' } } })

    // ③ 新消息
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: {
        id: 'msg-1',
        channel_id: 'chan-9',
        content: '你好，帮我整理桌面',
        author: { id: 'user-42', bot: false },
        timestamp: '2026-01-01T00:00:02.000Z',
      },
    })

    await vi.waitFor(() => expect(got.length).toBe(1), { timeout: 3000 })
    expect(got[0].to).toBe('chan-9')
    expect(got[0].from).toBe('user-42')
    expect(got[0].text).toBe('你好，帮我整理桌面')
    // 【inc-231】provider 原生时间: Discord MESSAGE_CREATE timestamp(ISO 8601)
    expect(got[0].receivedAt).toBe(Date.parse('2026-01-01T00:00:02.000Z'))

    await r.stop()
  })

  it('【inc-233】timestamp 缺位 → snowflake id 推导兜底(官方文档示例值)', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })
    // 无 timestamp 字段, 仅 snowflake id(官方文档示例: 175928847299117063 → 1462015105796)
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: '175928847299117063', channel_id: 'c1', content: '兜底测试', author: { id: 'u1', bot: false } },
    })
    await vi.waitFor(() => expect(got.length).toBe(1), { timeout: 3000 })
    expect(got[0].receivedAt).toBe(1462015105796)
    await r.stop()
  })

  it('【inc-244】MESSAGE_CREATE guild_id 有无 → conversationType group/direct + providerMessageId', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })
    // ① 服务器 guild 消息: guild_id 存在 → group
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: '9001', guild_id: '777', channel_id: 'c1', content: '群消息', author: { id: 'u1', bot: false } },
    })
    // ② 私聊 DM: 无 guild_id → direct
    ws.push({
      op: 0, s: 3, t: 'MESSAGE_CREATE',
      d: { id: '9002', channel_id: 'c2', content: '私聊消息', author: { id: 'u2', bot: false } },
    })
    await vi.waitFor(() => expect(got.length).toBe(2), { timeout: 3000 })
    expect(got[0].providerMessageId).toBe('9001')
    expect(got[0].conversationType).toBe('group')
    expect(got[1].providerMessageId).toBe('9002')
    expect(got[1].conversationType).toBe('direct')
    await r.stop()
  })

  it('【inc-245】MESSAGE_CREATE mentions/mention_everyone → mention 事实(群 ack 门控元数据)', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })
    // ① guild 消息: mentions 含本 bot
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: 'm1', guild_id: 'g1', channel_id: 'c1', content: '帮我看看', author: { id: 'u1', bot: false }, mentions: [{ id: 'bot-1' }] },
    })
    // ② guild 消息: @everyone(无显式 bot 提及 —— 作者非 bot 由过滤保证, 如实计入)
    ws.push({
      op: 0, s: 3, t: 'MESSAGE_CREATE',
      d: { id: 'm2', guild_id: 'g1', channel_id: 'c1', content: '大家看看', author: { id: 'u2', bot: false }, mention_everyone: true },
    })
    // ③ guild 消息: 无任何提及
    ws.push({
      op: 0, s: 4, t: 'MESSAGE_CREATE',
      d: { id: 'm3', guild_id: 'g1', channel_id: 'c1', content: '随便聊聊', author: { id: 'u3', bot: false } },
    })
    await vi.waitFor(() => expect(got.length).toBe(3), { timeout: 3000 })
    expect(got[0].conversationType).toBe('group')
    expect(got[0].canDetectMention).toBe(true) // READY 已捕获 botUserId
    expect(got[0].wasMentioned).toBe(true) // mentions 含本 bot
    expect(got[1].wasMentioned).toBe(true) // mention_everyone
    expect(got[2].wasMentioned).toBe(false)
    expect(got[2].canDetectMention).toBe(true)
    await r.stop()
  })
  it('【inc-247】MESSAGE_CREATE referenced_message 作者 = bot → reply_to_bot 隐式提及事实', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })
    // ① guild 回复消息: referenced_message 作者 = 本 bot
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: 'm1', guild_id: 'g1', channel_id: 'c1', content: '谢谢', author: { id: 'u1', bot: false }, referenced_message: { author: { id: 'bot-1' } } },
    })
    // ② guild 回复消息: referenced_message 作者是他人
    ws.push({
      op: 0, s: 3, t: 'MESSAGE_CREATE',
      d: { id: 'm2', guild_id: 'g1', channel_id: 'c1', content: '不是', author: { id: 'u2', bot: false }, referenced_message: { author: { id: 'u3' } } },
    })
    // ③ DM 回复(无 guild_id) → 不计
    ws.push({
      op: 0, s: 4, t: 'MESSAGE_CREATE',
      d: { id: 'm3', channel_id: 'c2', content: '私聊', author: { id: 'u4', bot: false }, referenced_message: { author: { id: 'bot-1' } } },
    })
    await vi.waitFor(() => expect(got.length).toBe(3), { timeout: 3000 })
    expect(got[0].implicitMentionKinds).toEqual(['reply_to_bot'])
    expect(got[1].implicitMentionKinds).toEqual([])
    expect(got[2].implicitMentionKinds).toEqual([]) // DM 回复不计(openclaw DM → kinds [] 等价)
    await r.stop()
  })
  it('过滤 bot 自己发的消息（防自问自答）', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })

    // bot 自己的消息
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: 'm1', channel_id: 'c1', content: '我是机器人', author: { id: 'bot-1', bot: true } },
    })
    // 同一 bot id 但 bot 标志缺失
    ws.push({
      op: 0, s: 3, t: 'MESSAGE_CREATE',
      d: { id: 'm2', channel_id: 'c1', content: '还是我', author: { id: 'bot-1' } },
    })

    await new Promise((res) => setTimeout(res, 150))
    expect(got.length).toBe(0)
    await r.stop()
  })

  it('content 为空时告警（提示 intents 未开）而不是静默丢弃', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { DiscordGatewayReceiver } = await import('../../electron/channel/DiscordGatewayReceiver')
    const got: any[] = []
    const r = new DiscordGatewayReceiver({
      botToken: 't', onMessage: (m) => got.push(m), gatewayUrl: 'wss://fake',
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 41250 } })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's', user: { id: 'bot-1' } } })
    ws.push({
      op: 0, s: 2, t: 'MESSAGE_CREATE',
      d: { id: 'm1', channel_id: 'c1', content: '', author: { id: 'u1', bot: false } },
    })
    await new Promise((res) => setTimeout(res, 120))
    expect(got.length).toBe(0) // 空内容不投递
    await r.stop()
  })
})

describe('③ Slack Socket Mode 入站', () => {
  beforeEach(() => { FakeWebSocket.instances = []; clearSlackThreadParticipationCache() })
  afterEach(() => {
    delete (globalThis as { WebSocket?: unknown }).WebSocket
    vi.restoreAllMocks()
  })

  it('缺 appToken 时不启动（并告警）', async () => {
    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const r = new SlackSocketReceiver({ botToken: 'xoxb-1', appToken: '', onMessage: () => {} })
    r.start()
    expect(r.isRunning()).toBe(false)
    await r.stop()
  })

  it('握手拿 wss URL → hello → events_api 并回 ack', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, url: 'wss://fake-slack' }),
    })) as unknown as typeof fetch

    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const got: any[] = []
    const r = new SlackSocketReceiver({
      botToken: 'xoxb-1', appToken: 'xapp-1', onMessage: (m) => got.push(m),
    })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]

    ws.push({ type: 'hello' })
    ws.push({
      type: 'events_api',
      envelope_id: 'env-1',
      payload: { event: { type: 'message', channel: 'C123', user: 'U456', text: '帮我查天气', ts: '1733999999.000200' } },
    })

    await vi.waitFor(() => expect(got.length).toBe(1), { timeout: 3000 })
    expect(got[0].to).toBe('C123')
    expect(got[0].from).toBe('U456')
    expect(got[0].text).toBe('帮我查天气')
    // 【inc-231】provider 原生时间: Slack event.ts(秒级 epoch 字符串, 含小数点视为秒)
    expect(got[0].receivedAt).toBe(1733999999000)

    // 必须回 ack，否则 Slack 会重投
    const ack = ws.sentJson().find((p) => p?.envelope_id === 'env-1')
    expect(ack).toBeTruthy()

    await r.stop()
  })

  it('忽略带 subtype 的 message（编辑/bot_message）', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn(async () => ({
      ok: true, json: async () => ({ ok: true, url: 'wss://fake' }),
    })) as unknown as typeof fetch

    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const got: any[] = []
    const r = new SlackSocketReceiver({ botToken: 'x', appToken: 'xapp-1', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ type: 'hello' })
    ws.push({
      type: 'events_api', envelope_id: 'e1',
      payload: { event: { type: 'message', subtype: 'message_changed', channel: 'C', user: 'U', text: '改了' } },
    })
    await new Promise((res) => setTimeout(res, 120))
    expect(got.length).toBe(0)
    await r.stop()
  })

  it('【inc-246】auth.test 身份 + <@bot> mention + app_mention + channel_type → 事实如实', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn(async (url: unknown) => {
      if (String(url).includes('auth.test')) {
        return { ok: true, json: async () => ({ ok: true, user: 'U_BOT' }) } as unknown as Response
      }
      return { ok: true, json: async () => ({ ok: true, url: 'wss://fake' }) } as unknown as Response
    }) as unknown as typeof fetch

    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const got: any[] = []
    const r = new SlackSocketReceiver({ botToken: 'xoxb-1', appToken: 'xapp-1', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ type: 'hello' })
    // ① 频道消息带 <@U_BOT> 提及
    ws.push({
      type: 'events_api', envelope_id: 'e1',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text: 'hey <@U_BOT> 看看', ts: '111.222' } },
    })
    // ② IM 私聊(channel_type im)
    ws.push({
      type: 'events_api', envelope_id: 'e2',
      payload: { event: { type: 'message', channel: 'D1', channel_type: 'im', user: 'U2', text: '私聊', ts: '222.333' } },
    })
    // ③ app_mention 事件(Slack 已把应用寻址给 bot)
    ws.push({
      type: 'events_api', envelope_id: 'e3',
      payload: { event: { type: 'app_mention', channel: 'C1', channel_type: 'channel', user: 'U3', text: '<@U_BOT> 帮我', ts: '333.444' } },
    })
    // ④ <!channel> 不计(Slack 无 everyone 路径, 平台不对称如实)
    ws.push({
      type: 'events_api', envelope_id: 'e4',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U4', text: '<!channel> 大家看看', ts: '444.555' } },
    })
    await vi.waitFor(() => expect(got.length).toBe(4), { timeout: 3000 })
    expect(got[0].providerMessageId).toBe('111.222') // reaction 参照 = ts
    expect(got[0].conversationType).toBe('group')
    expect(got[0].canDetectMention).toBe(true) // auth.test 捕获 U_BOT
    expect(got[0].wasMentioned).toBe(true) // <@U_BOT> 文本提及
    expect(got[1].conversationType).toBe('direct') // channel_type im
    expect(got[1].wasMentioned).toBe(false)
    expect(got[2].wasMentioned).toBe(true) // app_mention 事件
    expect(got[3].wasMentioned).toBe(false) // <!channel> 不计
    await r.stop()
  })

  it('【inc-247】线程回复 parent_user_id = bot → reply_to_bot 隐式提及事实', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn(async (url: unknown) => {
      if (String(url).includes('auth.test')) {
        return { ok: true, json: async () => ({ ok: true, user: 'U_BOT' }) } as unknown as Response
      }
      return { ok: true, json: async () => ({ ok: true, url: 'wss://fake' }) } as unknown as Response
    }) as unknown as typeof fetch

    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const got: any[] = []
    const r = new SlackSocketReceiver({ botToken: 'xoxb-1', appToken: 'xapp-1', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ type: 'hello' })
    // ① 房间线程回复, 父消息作者 = 本 bot
    ws.push({
      type: 'events_api', envelope_id: 'e1',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text: '接着说', ts: '111.1', thread_ts: '100.1', parent_user_id: 'U_BOT' } },
    })
    // ② 房间线程回复, 父消息作者是他人
    ws.push({
      type: 'events_api', envelope_id: 'e2',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U2', text: '接着说', ts: '222.1', thread_ts: '200.1', parent_user_id: 'U9' } },
    })
    // ③ 普通消息(无 thread_ts) → 不计
    ws.push({
      type: 'events_api', envelope_id: 'e3',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U3', text: '新消息', ts: '333.1' } },
    })
    // ④ 显式优先: 线程回复父 = bot 但文本已含 <@U_BOT> → !wasMentioned 守卫, 跳过隐式收集
    ws.push({
      type: 'events_api', envelope_id: 'e4',
      payload: { event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U4', text: '<@U_BOT> 看看', ts: '444.1', thread_ts: '400.1', parent_user_id: 'U_BOT' } },
    })
    await vi.waitFor(() => expect(got.length).toBe(4), { timeout: 3000 })
    expect(got[0].implicitMentionKinds).toEqual(['reply_to_bot'])
    expect(got[1].implicitMentionKinds).toEqual([])
    expect(got[2].implicitMentionKinds).toEqual([])
    expect(got[3].wasMentioned).toBe(true)
    expect(got[3].implicitMentionKinds).toEqual([]) // 显式提及优先, 守卫等价
    await r.stop()
  })

  it('【inc-260】线程参与缓存 → bot_thread_participant 隐式提及证据 + threadId 传播', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn(async (url: unknown) => {
      if (String(url).includes('auth.test')) {
        return { ok: true, json: async () => ({ ok: true, user: 'U_BOT' }) } as unknown as Response
      }
      return { ok: true, json: async () => ({ ok: true, url: 'wss://fake' }) } as unknown as Response
    }) as unknown as typeof fetch

    const { SlackSocketReceiver } = await import('../../electron/channel/SlackSocketReceiver')
    const got: any[] = []
    const r = new SlackSocketReceiver({ botToken: 'xoxb-1', appToken: 'xapp-1', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ type: 'hello' })
    // 预置参与: bot 曾在 C9 线程 100.1 与 D9 线程 300.1 中回复
    recordSlackThreadParticipation('C9', '100.1')
    recordSlackThreadParticipation('D9', '300.1')
    // ① 房间线程消息, 线程 = 已参与线程, 未显式提及 → bot_thread_participant + threadId 传播
    ws.push({
      type: 'events_api', envelope_id: 'e1',
      payload: { event: { type: 'message', channel: 'C9', channel_type: 'channel', user: 'U1', text: '继续', ts: '100.5', thread_ts: '100.1' } },
    })
    // ② 房间线程消息, 线程 = 未参与线程 → 无 bot_thread_participant
    ws.push({
      type: 'events_api', envelope_id: 'e2',
      payload: { event: { type: 'message', channel: 'C9', channel_type: 'channel', user: 'U2', text: '继续', ts: '200.5', thread_ts: '200.1' } },
    })
    // ③ 私聊(channel_type im)带已参与线程 ts → DM 守卫排除, 无 bot_thread_participant
    ws.push({
      type: 'events_api', envelope_id: 'e3',
      payload: { event: { type: 'message', channel: 'D9', channel_type: 'im', user: 'U3', text: '私聊', ts: '300.5', thread_ts: '300.1' } },
    })
    await vi.waitFor(() => expect(got.length).toBe(3), { timeout: 3000 })
    expect(got[0].implicitMentionKinds).toContain('bot_thread_participant')
    expect(got[0].threadId).toBe('100.1')
    expect(got[1].implicitMentionKinds).not.toContain('bot_thread_participant')
    expect(got[1].threadId).toBe('200.1')
    expect(got[2].implicitMentionKinds).not.toContain('bot_thread_participant')
    await r.stop()
  })
})

describe('④ Rocket.Chat 轮询入站', () => {
  it('增量拉取并按时间正序投递，跳过自己发的', async () => {
    const { RocketChatPoller } = await import('../../electron/channel/RocketChatPoller')
    const got: any[] = []
    const statePath = path.join(TEST_USER_DATA, 'rc-state-test.json')
    if (fs.existsSync(statePath)) fs.unlinkSync(statePath)

    // 预置 lastTs，跳过首次基线
    fs.writeFileSync(statePath, JSON.stringify({ lastTs: '2026-01-01T00:00:00.000Z', updatedAt: 0 }))

    let call = 0
    globalThis.fetch = vi.fn(async () => {
      call += 1
      return {
        ok: true,
        json: async () => ({
          success: true,
          messages: [
            { _id: 'a', msg: '第二条', rid: 'room1', ts: '2026-01-01T00:00:02.000Z', u: { _id: 'other' } },
            { _id: 'b', msg: '第一条', rid: 'room1', ts: '2026-01-01T00:00:01.000Z', u: { _id: 'other' } },
            { _id: 'me', msg: '我自己', rid: 'room1', ts: '2026-01-01T00:00:03.000Z', u: { _id: 'me-1' } },
          ],
        }),
      }
    }) as unknown as typeof fetch

    const p = new RocketChatPoller({
      serverUrl: 'https://rc.example.com',
      authToken: 'tok',
      userId: 'me-1',
      channelIds: ['room1'],
      intervalMs: 50,
      statePath,
      onMessage: (m) => got.push(m),
    })
    p.start()
    await vi.waitFor(() => expect(got.length).toBeGreaterThanOrEqual(2), { timeout: 3000 })
    await p.stop()

    // 按 ts 正序
    expect(got[0].text).toBe('第一条')
    expect(got[1].text).toBe('第二条')
    // 【inc-231】provider 原生时间: Rocket.Chat message.ts(ISO 字符串)
    expect(got[0].receivedAt).toBe(Date.parse('2026-01-01T00:00:01.000Z'))
    expect(got[1].receivedAt).toBe(Date.parse('2026-01-01T00:00:02.000Z'))
    // 自己发的不投递
    expect(got.every((m) => m.text !== '我自己')).toBe(true)
    expect(call).toBeGreaterThan(0)

    if (fs.existsSync(statePath)) fs.unlinkSync(statePath)
  })

  it('同一消息不会被重复投递（去重）', async () => {
    const { RocketChatPoller } = await import('../../electron/channel/RocketChatPoller')
    const got: any[] = []
    const statePath = path.join(TEST_USER_DATA, 'rc-state-dup.json')
    fs.writeFileSync(statePath, JSON.stringify({ lastTs: '2026-01-01T00:00:00.000Z', updatedAt: 0 }))

    // 每次返回同一条
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        messages: [{ _id: 'same', msg: '重复消息', rid: 'r1', ts: '2026-01-01T00:00:01.000Z', u: { _id: 'u2' } }],
      }),
    })) as unknown as typeof fetch

    const p = new RocketChatPoller({
      serverUrl: 'https://rc.example.com', authToken: 't', userId: 'me',
      channelIds: ['r1'], intervalMs: 30, statePath, onMessage: (m) => got.push(m),
    })
    p.start()
    await new Promise((res) => setTimeout(res, 250))
    await p.stop()

    expect(got.length).toBe(1)
    if (fs.existsSync(statePath)) fs.unlinkSync(statePath)
  })
})

describe('⑤ IMPermissionManager 修 from/to 语义 + 持久化', () => {
  it('用 from（发送者）判定，不是 to（会话）', async () => {
    const { IMPermissionManager } = await import('../../electron/channel/IMPermissionManager')
    const m = IMPermissionManager.getInstance()
    m.clearAll()

    // 只授权 user-1
    m.grant('im-telegram' as any, 'user-1')

    // 私聊：to 和 from 相同 → 放行
    expect(m.isAllowed({ to: 'user-1', from: 'user-1', text: 'hi' } as any, 'im-telegram' as any)).toBe(true)
    // 群聊：from=user-1, to=group-99 → 仍应放行（旧实现会用 to=group-99 判定 → 误拒）
    expect(m.isAllowed({ to: 'group-99', from: 'user-1', text: 'hi' } as any, 'im-telegram' as any)).toBe(true)
    // 群里另一个成员 → 拒绝
    expect(m.isAllowed({ to: 'group-99', from: 'user-2', text: 'hi' } as any, 'im-telegram' as any)).toBe(false)
  })

  it('授权写盘，重启后可读回（不再重启即失效）', async () => {
    const { IMPermissionManager } = await import('../../electron/channel/IMPermissionManager')
    const m = IMPermissionManager.getInstance()
    m.clearAll()
    m.grant('im-discord' as any, 'user-abc')

    // 直接读磁盘文件，验证已持久化
    const raw = fs.readFileSync(MEM_FILE, 'utf-8')
    const data = JSON.parse(raw)
    expect(data['im-discord']).toContain('user-abc')
  })

  it('空白名单默认拒绝，缺少发送者 ID 也拒绝', async () => {
    const { IMPermissionManager } = await import('../../electron/channel/IMPermissionManager')
    const m = IMPermissionManager.getInstance()
    m.clearAll()
    expect(m.isAllowed({ to: 'x', from: 'y', text: 'hi' } as any, 'im-slack' as any)).toBe(false)
    m.grant('im-slack' as any, 'x')
    expect(m.isAllowed({ to: 'x', text: 'hi' } as any, 'im-slack' as any)).toBe(false)
  })
})
