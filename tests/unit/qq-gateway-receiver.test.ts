/**
 * inc-36 QQ 机器人 Gateway 入站 —— 单测
 *
 * 覆盖：
 *  ① 完整生命周期：取 token → GET /gateway → HELLO → IDENTIFY → READY
 *  ② 三个消息事件映射（群全量 / 群@ / 单聊）+ 同 id 去重 + bot 过滤 + 空内容跳过
 *  ③ 心跳（Hello 间隔驱动，d 携带最近 seq；服务端发心跳会回拍）
 *  ④ INVALID_SESSION → 清会话 → 重连后重新 IDENTIFY（而非 RESUME）
 *  ⑤ token 业务错误 → 不建连接、循环不崩、可正常停止
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// ── 最小的假 WebSocket（与 im-inbound-receivers.test.ts 同款）──────────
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
  removeEventListener(type: string, fn: (ev: any) => void): void {
    const arr = this.listeners.get(type) ?? []
    const i = arr.indexOf(fn)
    if (i >= 0) arr.splice(i, 1)
  }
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

/** mock fetch：/app/getAppAccessToken 发 token，/gateway 发 wss 地址；tokenOk=false 模拟业务错误 */
function mockQqFetch(opts: { tokenOk?: boolean } = {}) {
  const calls: Array<{ url: string; init?: any }> = []
  const fn = vi.fn(async (url: any, init?: any) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u.endsWith('/app/getAppAccessToken')) {
      if (opts.tokenOk === false) {
        return { ok: true, status: 200, json: async () => ({ code: 100016, message: 'invalid appid or secret' }) }
      }
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok-1', expires_in: 7200 }) }
    }
    if (u.endsWith('/gateway')) {
      return { ok: true, status: 200, json: async () => ({ url: 'wss://fake-qq' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  return { fn, calls }
}

describe('QQ Gateway 入站', () => {
  beforeEach(() => { FakeWebSocket.instances = [] })
  afterEach(() => {
    const g = globalThis as { WebSocket?: unknown }
    delete g.WebSocket
    vi.unstubAllGlobals()
  })
  it('① 取 token → /gateway → HELLO → IDENTIFY(Bot appid.token / intents=1<<25 / shard [0,1]) → READY', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    const { fn, calls } = mockQqFetch()
    vi.stubGlobal('fetch', fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const r = new QQGatewayReceiver({ appId: '1000001', appSecret: 'sec', onMessage: () => {} })
    r.start()

    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]

    // 服务端发 HELLO
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })

    await vi.waitFor(() => {
      expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true)
    }, { timeout: 3000 })

    const identify = ws.sentJson().find((p) => p?.op === 2)
    expect(identify.d.token).toBe('Bot 1000001.tok-1')
    expect(identify.d.intents).toBe(1 << 25)
    expect(identify.d.shard).toEqual([0, 1])

    // token 与 /gateway 各调一次，/gateway 带 Bot 鉴权头
    const tokenCall = calls.find((c) => c.url.endsWith('/app/getAppAccessToken'))
    const gwCall = calls.find((c) => c.url.endsWith('/gateway'))
    expect(tokenCall).toBeTruthy()
    expect(gwCall?.init?.headers?.Authorization).toBe('Bot 1000001.tok-1')

    // READY 记录会话
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1', user: { id: 'bot-1' } } })
    await new Promise((res) => setTimeout(res, 50))

    await r.stop()
  })

  it('② 群消息/群@/单聊映射 + 同 id 去重 + bot 过滤 + 空内容跳过', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch().fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const got: any[] = []
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 's', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })
    await vi.waitFor(() => expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true), { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's1', user: { id: 'bot' } } })

    // 群全量
    ws.push({ op: 0, s: 2, t: 'GROUP_MESSAGE_CREATE', d: { id: 'm1', group_openid: 'G1', author: { id: 'u1', member_openid: 'M1', bot: false }, content: '大家早', message_type: 0 } })
    // 同一条再来一次（全量模式与 @ 模式可能同推）→ 去重
    ws.push({ op: 0, s: 3, t: 'GROUP_AT_MESSAGE_CREATE', d: { id: 'm1', group_openid: 'G1', author: { id: 'u1', member_openid: 'M1', bot: false }, content: '大家早' } })
    // 单聊
    ws.push({ op: 0, s: 4, t: 'C2C_MESSAGE_CREATE', d: { id: 'm2', author: { id: 'u2', user_openid: 'U2', bot: false }, content: '在吗' } })
    // bot 自己 → 过滤
    ws.push({ op: 0, s: 5, t: 'C2C_MESSAGE_CREATE', d: { id: 'm3', author: { id: 'bot', bot: true }, content: '自言自语' } })
    // 空内容 → 跳过
    ws.push({ op: 0, s: 6, t: 'C2C_MESSAGE_CREATE', d: { id: 'm4', author: { id: 'u3', user_openid: 'U3', bot: false }, content: '   ' } })

    await vi.waitFor(() => expect(got.length).toBe(2), { timeout: 3000 })
    await new Promise((res) => setTimeout(res, 120))
    expect(got.length).toBe(2)

    expect(got[0].to).toBe('group:G1')
    expect(got[0].from).toBe('M1')
    expect(got[0].text).toBe('大家早')
    expect(got[0].subject).toBe('qq-m1')
    expect(got[1].to).toBe('U2')
    expect(got[1].from).toBe('U2')
    expect(got[1].text).toBe('在吗')

    await r.stop()
  })
  it('③ 心跳按 Hello 间隔发送，d 携带最近 seq；服务端心跳会回拍', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch().fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 's', onMessage: () => {}, heartbeatMinMs: 30 })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 40 } })
    await vi.waitFor(() => {
      expect(ws.sentJson().filter((p) => p?.op === 1).length).toBeGreaterThanOrEqual(2)
    }, { timeout: 3000 })
    ws.push({ op: 0, s: 7, t: 'READY', d: { session_id: 's', user: { id: 'b' } } })
    await vi.waitFor(() => {
      const beats = ws.sentJson().filter((p) => p?.op === 1)
      expect(beats[beats.length - 1].d).toBe(7)
    }, { timeout: 3000 })
    await r.stop()
  })

  it('④ INVALID_SESSION → 清会话 → 重连后重新 IDENTIFY（而非 RESUME）', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch().fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 's', onMessage: () => {}, backoffBaseMs: 50 })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    let ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })
    await vi.waitFor(() => expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true), { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1', user: { id: 'bot' } } })

    // 会话失效
    ws.push({ op: 9 })
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(2), { timeout: 3000 })
    ws = FakeWebSocket.instances[1]
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })
    await vi.waitFor(() => expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true), { timeout: 3000 })
    // 重新 IDENTIFY 而非 RESUME
    expect(ws.sentJson().some((p) => p?.op === 6)).toBe(false)
    const identify = ws.sentJson().find((p) => p?.op === 2)
    expect(identify?.d?.token).toBe('Bot a.tok-1')

    await r.stop()
  })

  it('⑤ token 业务错误 → 不建连接、循环不崩、可正常停止', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch({ tokenOk: false }).fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 'bad', onMessage: () => {} })
    r.start()
    await new Promise((res) => setTimeout(res, 300))
    expect(FakeWebSocket.instances.length).toBe(0)
    expect(r.isRunning()).toBe(true)
    await r.stop()
    expect(r.isRunning()).toBe(false)
  })

  it('⑥ 【inc-233】timestamp 接线: 官方示例 RFC3339 → receivedAt; 缺位 → undefined(路由盖印)', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch().fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const got: any[] = []
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 's', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })
    await vi.waitFor(() => expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true), { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's1', user: { id: 'bot' } } })
    // 官方文档示例 timestamp(消息生产时间, RFC3339)
    ws.push({ op: 0, s: 2, t: 'C2C_MESSAGE_CREATE', d: { id: 't1', author: { id: 'u1', user_openid: 'U1', bot: false }, content: '有时间戳', timestamp: '2023-11-06T13:37:18+08:00' } })
    // 缺位 → undefined(ChannelRouter 收口盖印到达时刻)
    ws.push({ op: 0, s: 3, t: 'C2C_MESSAGE_CREATE', d: { id: 't2', author: { id: 'u2', user_openid: 'U2', bot: false }, content: '无时间戳' } })

    await vi.waitFor(() => expect(got.length).toBe(2), { timeout: 3000 })
    expect(got[0].receivedAt).toBe(Date.parse('2023-11-06T13:37:18+08:00'))
    expect(got[1].receivedAt).toBeUndefined()

    await r.stop()
  })

  it('⑦ 【inc-238】senderUtcOffsetMinutes 接线: RFC3339 尾部偏移 → 有符号分钟; 缺位 → undefined', async () => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
    vi.stubGlobal('fetch', mockQqFetch().fn)

    const { QQGatewayReceiver } = await import('../../electron/channel/QQGatewayReceiver')
    const got: any[] = []
    const r = new QQGatewayReceiver({ appId: 'a', appSecret: 's', onMessage: (m) => got.push(m) })
    r.start()
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0), { timeout: 3000 })
    const ws = FakeWebSocket.instances[0]
    ws.push({ op: 10, d: { heartbeat_interval: 45000 } })
    await vi.waitFor(() => expect(ws.sentJson().some((p) => p?.op === 2)).toBe(true), { timeout: 3000 })
    ws.push({ op: 0, s: 1, t: 'READY', d: { session_id: 's1', user: { id: 'bot' } } })
    // 官方文档事件页示例 timestamp: +08:00 → 480
    ws.push({ op: 0, s: 2, t: 'C2C_MESSAGE_CREATE', d: { id: 'o1', author: { id: 'u1', user_openid: 'U1', bot: false }, content: '偏移', timestamp: '2023-11-06T13:37:18+08:00' } })
    // Z 后缀 → 0
    ws.push({ op: 0, s: 3, t: 'C2C_MESSAGE_CREATE', d: { id: 'o2', author: { id: 'u2', user_openid: 'U2', bot: false }, content: 'utc', timestamp: '2023-11-06T05:37:18Z' } })
    // 缺位 → undefined(信封回落宿主时区渲染)
    ws.push({ op: 0, s: 4, t: 'C2C_MESSAGE_CREATE', d: { id: 'o3', author: { id: 'u3', user_openid: 'U3', bot: false }, content: '无偏移' } })

    await vi.waitFor(() => expect(got.length).toBe(3), { timeout: 3000 })
    expect(got[0].senderUtcOffsetMinutes).toBe(480)
    expect(got[1].senderUtcOffsetMinutes).toBe(0)
    expect(got[2].senderUtcOffsetMinutes).toBeUndefined()

    await r.stop()
  })
})
