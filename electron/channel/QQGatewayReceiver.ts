/**
 * New World — QQGatewayReceiver（QQ 机器人 Gateway WebSocket 真入站）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么是 Gateway 而不是 HTTP 回调】
 * QQ 机器人开放平台的入站有两条路：
 *   · HTTP 回调 —— 需要公网 HTTPS 端点 + Ed25519 验签，本机不可能
 *   · Gateway WebSocket —— 纯客户端出站，不需要公网 IP、域名、证书，本机可直接跑通。
 * 与 Discord/Slack 同属「免公网真入站」家族，生命周期基座复用 WebSocketPoller。
 *
 * 【协议要点（官方 openapi/wss 文档 + qq-guild-bot SDK 实证）】
 *   ① GET {base}/gateway（Authorization: Bot {appid}.{access_token}）→ { url: "wss://..." }
 *   ② 连接后服务端先发 op=10 (HELLO)，带 heartbeat_interval（毫秒）
 *   ③ 发 op=2 (IDENTIFY)：token = "Bot {appid}.{access_token}"，
 *      intents = GROUP_AND_C2C_EVENT (1<<25)，shard = [0,1]（不分片）
 *   ④ 鉴权成功下发 op=0 t=READY（带 session_id）
 *   ⑤ 按心跳周期发 op=1 (HEARTBEAT)，d = 最近收到的 s（首次 null）；op=11 是 ACK
 *   ⑥ 断线重连：有 session_id + seq 则发 op=6 (RESUME) 补发遗漏事件；
 *      收到 op=9 (INVALID_SESSION) 则清空会话状态，重新走 IDENTIFY
 *
 * 【消息事件（三个都挂 1<<25；全量模式与 @ 模式可能同推一条 → 按消息 id 去重）】
 *   · GROUP_MESSAGE_CREATE    群聊全量（需开「接收所有消息」）→ to = "group:" + group_openid
 *   · GROUP_AT_MESSAGE_CREATE 群内 @ 机器人（content 已去 @ 前缀）→ 同上
 *   · C2C_MESSAGE_CREATE      单聊 → to = author.user_openid
 *   "group:" 前缀是本项目内部约定（见 QQChannel.QQ_GROUP_TARGET_PREFIX）：
 *   QQChannel.send 见到它走群聊端点，无前缀走单聊端点（两个不同的 openapi）。
 *
 * 【红线】
 *   · appSecret / access_token 绝不进日志
 *   · bot 自己发的消息必须过滤（防自问自答死循环）
 *   · 解析失败只丢这一条，不断连接；token 获取失败由基座退避重试
 */

import { LogManager } from '../core/LogManager'
import type { ChannelMessage } from '../contracts/types'
import { WebSocketPoller, type WsConnection, type WsConnectionContext } from './WebSocketPoller'
import { QQ_GROUP_TARGET_PREFIX } from './QQChannel'
import { normalizeProviderTimestamp, extractProviderUtcOffsetMinutes } from './InboundEnvelope'

/** 默认开放平台统一域名（官方文档现网地址；apiBaseUrl 可覆盖，便于自托管/测试） */
const DEFAULT_API_BASE = 'https://api.bot.qq.com'
const OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const

/**
 * GROUP_AND_C2C_EVENT (1<<25 = 33554432)。
 * 官方文档里群聊全量 / 群 @ / 单聊三个消息事件的 Intent 都标注为它，
 * 只收消息场景不需要申请其它 intent。
 */
const QQ_INTENTS = 1 << 25

/** 本接收器关心的三个消息事件名（op=0 Dispatch 的 t 字段） */
const MESSAGE_EVENTS = new Set(['GROUP_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'C2C_MESSAGE_CREATE'])

/** 已处理消息 id 的去重上限（全量模式与 @ 模式可能推同一条，FIFO 淘汰最旧） */
const DEDUP_LIMIT = 512

export interface QQGatewayReceiverOptions {
  appId: string
  appSecret: string
  /** 收到消息回调 */
  onMessage: (msg: ChannelMessage) => void
  /** 测试可注入 mock API base（同时影响 token 与 /gateway 两个端点） */
  apiBaseUrl?: string
  /** 测试可注入 mock gateway URL（给了就跳过 /gateway 查询） */
  gatewayUrl?: string
  /** 心跳最小间隔下限（默认 5s，防服务端下发异常小值；测试可压低） */
  heartbeatMinMs?: number
  /** 重连退避基数（默认 2s，与 Discord 接收器一致） */
  backoffBaseMs?: number
}

export class QQGatewayReceiver {
  private log = LogManager.getInstance()
  private opts: QQGatewayReceiverOptions
  private poller: WebSocketPoller
  private heartbeatTimer: NodeJS.Timeout | null = null
  private seq: number | null = null
  private sessionId: string | null = null
  private botUserId: string | null = null
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private seenIds = new Set<string>()

  constructor(opts: QQGatewayReceiverOptions) {
    this.opts = opts
    this.poller = new WebSocketPoller({
      channelKind: 'im-qq',
      heartbeatMs: 0, // 心跳间隔由 HELLO 动态决定，不用基座固定心跳
      connect: (ctx) => this.connect(ctx),
      backoffBaseMs: opts.backoffBaseMs ?? 2000,
      backoffMaxMs: 60_000,
    })
  }

  start(): void { this.poller.start() }
  async stop(): Promise<void> {
    this.clearHeartbeat()
    await this.poller.stop()
  }
  isRunning(): boolean { return this.poller.isRunning() }
  getMessageCount(): number { return this.poller.getMessageCount() }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private apiBase(): string {
    return (this.opts.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '')
  }

  /** 取 access_token（带缓存，过期前 60s 刷新；业务错误只记 code/message，不记密钥） */
  private async getAccessToken(): Promise<string | null> {
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + 60_000) return this.accessToken
    const res = await fetch(this.apiBase() + '/app/getAppAccessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: this.opts.appId, clientSecret: this.opts.appSecret }),
    })
    if (!res.ok) {
      this.log.warn('[QQGateway] getAppAccessToken HTTP ' + res.status)
      return null
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number; code?: number; message?: string }
    if (!data.access_token) {
      // 官方约定：业务错误也走 HTTP 200，靠 code 判断（100016 = appid/secret 错）
      this.log.warn('[QQGateway] getAppAccessToken 失败 code=' + (data.code ?? '?') + ' ' + (data.message ?? ''))
      return null
    }
    this.accessToken = data.access_token
    this.accessTokenExpiresAt = Date.now() + (data.expires_in ?? 7200) * 1000
    return this.accessToken
  }

  /** 查询 WSS 接入点（GET /gateway，鉴权头与 Identify 同格式） */
  private async fetchGatewayUrl(identifyToken: string): Promise<string> {
    const res = await fetch(this.apiBase() + '/gateway', {
      headers: { Authorization: identifyToken },
    })
    if (!res.ok) throw new Error('[QQGateway] /gateway HTTP ' + res.status)
    const data = (await res.json()) as { url?: string }
    if (!data.url) throw new Error('[QQGateway] /gateway 未返回 url')
    return data.url
  }
  private async connect(ctx: WsConnectionContext): Promise<WsConnection> {
    const token = await this.getAccessToken()
    if (!token) throw new Error('QQ access_token 获取失败')
    // 官方 SDK 实证：Identify / Resume / /gateway 的 token 都是 "Bot {appid}.{access_token}"
    const identifyToken = 'Bot ' + this.opts.appId + '.' + token
    const url = this.opts.gatewayUrl ?? (await this.fetchGatewayUrl(identifyToken))

    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WS) {
      throw new Error('当前 Node 运行时没有全局 WebSocket（需 Node 22+）')
    }

    const socket = new WS(url)
    let alive = true

    const close = (): void => {
      alive = false
      this.clearHeartbeat()
      try { socket.close() } catch { /* ignore */ }
    }

    // 等 HELLO，然后 IDENTIFY（或 RESUME）
    const helloPromise = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待 HELLO 超时（15s）')), 15_000)
      const onMessage = (ev: MessageEvent): void => {
        let payload: any
        try {
          payload = JSON.parse(String(ev.data))
        } catch {
          return
        }
        if (payload?.op === OP.HELLO) {
          clearTimeout(timer)
          socket.removeEventListener('message', onMessage)
          resolve(Number(payload?.d?.heartbeat_interval ?? 45_000))
        }
      }
      socket.addEventListener('message', onMessage)
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('WebSocket 连接失败'))
      }, { once: true })
    })

    socket.addEventListener('message', (ev: MessageEvent) => {
      let payload: any
      try {
        payload = JSON.parse(String(ev.data))
      } catch {
        return
      }
      this.handlePayload(payload, ctx, socket)
    })

    socket.addEventListener('close', () => {
      if (alive) ctx.onClose('socket closed')
    })

    socket.addEventListener('error', (e: Event) => {
      this.log.warn('[QQGateway] socket error', (e as ErrorEvent)?.message ?? '')
    })

    let interval: number
    try {
      interval = await helloPromise
    } catch (e) {
      // HELLO 没等到就把已建的 socket 关掉，避免泄漏一条没人管的连接
      close()
      throw e
    }

    // 启动心跳
    this.startHeartbeat(interval, socket)

    // IDENTIFY 或 RESUME（官方：断线重连不需要重新 Identify，发 Resume 即补发遗漏事件）
    if (this.sessionId && this.seq !== null) {
      socket.send(JSON.stringify({
        op: OP.RESUME,
        d: { token: identifyToken, session_id: this.sessionId, seq: this.seq },
      }))
      this.log.info('[QQGateway] 尝试 RESUME 恢复会话')
    } else {
      socket.send(JSON.stringify({
        op: OP.IDENTIFY,
        d: {
          token: identifyToken,
          intents: QQ_INTENTS,
          shard: [0, 1],
          properties: { $os: process.platform, $browser: 'new-world', $device: 'new-world' },
        },
      }))
      this.log.info('[QQGateway] 已发送 IDENTIFY')
    }

    return {
      close,
      send: (data: unknown) => {
        try { socket.send(JSON.stringify(data)) } catch { /* ignore */ }
      },
    }
  }

  private startHeartbeat(intervalMs: number, socket: WebSocket): void {
    this.clearHeartbeat()
    // 立即补一拍，之后按 Hello 下发的周期走（d = 最近收到的 seq，首次为 null）
    this.sendHeartbeat(socket)
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(socket), Math.max(this.opts.heartbeatMinMs ?? 5000, intervalMs))
    this.heartbeatTimer.unref?.()
  }

  private sendHeartbeat(socket: WebSocket): void {
    try {
      socket.send(JSON.stringify({ op: OP.HEARTBEAT, d: this.seq }))
    } catch {
      /* socket 已断，基座会重连 */
    }
  }

  private handlePayload(payload: any, ctx: WsConnectionContext, socket: WebSocket): void {
    const op = payload?.op

    if (typeof payload?.s === 'number') this.seq = payload.s

    switch (op) {
      case OP.DISPATCH:
        this.handleDispatch(payload, ctx)
        break
      case OP.HEARTBEAT:
        // 心跳文档标注 Send/Receive —— 服务端也可能发，收到就回一拍
        this.sendHeartbeat(socket)
        break
      case OP.HEARTBEAT_ACK:
        break
      case OP.RECONNECT:
        this.log.info('[QQGateway] 服务端要求重连')
        try { socket.close() } catch { /* ignore */ }
        break
      case OP.INVALID_SESSION:
        this.log.warn('[QQGateway] 会话失效，清空 resume 状态')
        this.sessionId = null
        this.seq = null
        try { socket.close() } catch { /* ignore */ }
        break
      default:
        break
    }
  }

  private handleDispatch(payload: any, ctx: WsConnectionContext): void {
    const t = payload?.t
    const d = payload?.d

    if (t === 'READY') {
      this.sessionId = d?.session_id ?? null
      this.botUserId = d?.user?.id ?? null
      this.log.info('[QQGateway] READY', { botId: this.botUserId })
      return
    }
    if (t === 'RESUMED') {
      this.log.info('[QQGateway] RESUMED，遗漏事件已补发')
      return
    }
    if (!MESSAGE_EVENTS.has(t)) return

    // bot 自己的消息必须过滤（防自问自答死循环）
    if (d?.author?.bot) return

    const msgId = String(d?.id ?? '')
    if (!msgId || this.seenIds.has(msgId)) return

    const isC2c = t === 'C2C_MESSAGE_CREATE'
    const to = isC2c
      ? String(d?.author?.user_openid ?? d?.author?.id ?? '')
      : String(d?.group_openid ?? '')
    if (!to) return

    const text = this.extractText(d)
    if (!text) return

    this.rememberId(msgId)
    ctx.onMessage(payload)
    this.opts.onMessage({
      // 群聊目标带 'group:' 前缀，QQChannel.send 据此走群聊端点
      to: isC2c ? to : QQ_GROUP_TARGET_PREFIX + to,
      from: String(d?.author?.member_openid ?? d?.author?.user_openid ?? d?.author?.id ?? 'unknown'),
      text,
      subject: 'qq-' + msgId,
      // 【inc-233】provider 原生时间: QQ v2 消息事件 timestamp = 消息生产时间(RFC3339, tencent-connect/bot-docs 官方文档实取:
      // C2C_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE 等事件均带); 缺位/非法 → undefined, 路由收口盖印到达时刻
      receivedAt: normalizeProviderTimestamp(d?.timestamp),
      // 【inc-238】provider 上报发送者 UTC 偏移: QQ RFC3339 timestamp 尾部偏移 = 消息生产时刻发送者客户端偏移;
      // 缺位/非法/越界 → undefined, 信封回落宿主时区渲染(readSenderArrival 等价纪律, 偏离依据见 InboundEnvelope 注记)
      senderUtcOffsetMinutes: extractProviderUtcOffsetMinutes(d?.timestamp),
    })
  }

  /** 文本提取：优先 content；空内容时退到第一个 msg_element（引用/合并转发场景） */
  private extractText(d: any): string {
    const content = String(d?.content ?? '').trim()
    if (content) return content
    const first = Array.isArray(d?.msg_elements) ? d.msg_elements[0] : null
    return String(first?.content ?? '').trim()
  }

  private rememberId(id: string): void {
    this.seenIds.add(id)
    if (this.seenIds.size > DEDUP_LIMIT) {
      // Set 迭代序 = 插入序，淘汰最旧
      const oldest = this.seenIds.values().next().value
      if (oldest !== undefined) this.seenIds.delete(oldest)
    }
  }
}
