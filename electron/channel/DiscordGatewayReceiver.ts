/**
 * New World — DiscordGatewayReceiver（Discord Gateway WebSocket 真入站）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么是 Gateway 而不是 Interactions HTTP】
 * Discord 的入站有两条路：
 *   · HTTP Interactions —— 需要公网 HTTPS 端点 + Ed25519 验签，本机不可能
 *   · Gateway WebSocket —— `wss://gateway.discord.gg`，**纯客户端出站**，
 *     不需要公网 IP、域名、证书。本机可直接跑通。
 *
 * 【协议要点（Discord Gateway v10）】
 *   ① 连接后服务端先发 op=10 (HELLO)，带 heartbeat_interval
 *   ② 客户端按间隔发 op=1 (HEARTBEAT)，否则会被断开
 *   ③ 发 op=2 (IDENTIFY) 带上 token + intents
 *   ④ 收 op=0 (DISPATCH)，t=MESSAGE_CREATE 就是新消息
 *   ⑤ 收 op=11 (HEARTBEAT_ACK) 表示心跳成功
 *   ⑥ 断线重连时若拿到 session_id + resume_gateway_url，可发 op=6 (RESUME)
 *
 * 【intents】
 *   MESSAGE_CONTENT (1<<15 = 32768) 是**特权 intent** ——
 *   需要在 Discord Developer Portal 里为 bot 手动开启，否则收到的
 *   message.content 会是空的。这里默认请求它，并在收到空内容时
 *   给出明确提示（而不是静默丢弃，那会让人以为"通了但没反应"）。
 *
 * 【红线】
 *   · token 绝不进日志
 *   · bot 自己发的消息必须过滤（否则自问自答死循环）
 *   · 解析失败只丢这一条，不断连接
 */

import { LogManager } from '../core/LogManager'
import type { ChannelMessage, ChannelInboundReactionEvent } from '../contracts/types'
import { normalizeProviderTimestamp, deriveSnowflakeTimestamp } from './InboundEnvelope'
import { hasDiscordBotMention } from './MentionDetection'
import { WebSocketPoller, type WsConnection, type WsConnectionContext } from './WebSocketPoller'

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json'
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

/** GUILDS | GUILD_MESSAGES | GUILD_MESSAGE_REACTIONS | DIRECT_MESSAGES | DIRECT_MESSAGE_REACTIONS | MESSAGE_CONTENT
 *  【inc-308】reaction intents(1<<10 / 1<<13) —— MESSAGE_REACTION_ADD/REMOVE 派发的前提(未开启则收不到反应事件) */
const INTENTS = (1 << 0) | (1 << 9) | (1 << 10) | (1 << 12) | (1 << 13) | (1 << 15)

export interface DiscordReceiverOptions {
  botToken: string
  /** 收到消息回调 */
  onMessage: (msg: ChannelMessage) => void
  /** 【inc-308】入站反应事件回调(MESSAGE_REACTION_ADD/REMOVE 映射后); 缺位 = 无事件路径; sink 错误非致命 */
  onReactionEvent?: (ev: ChannelInboundReactionEvent) => void
  /** 测试可注入 mock gateway URL */
  gatewayUrl?: string
}

/**
 * 【inc-308】Gateway 反应派发 → ChannelInboundReactionEvent 纯映射(测试接缝)。
 * openclaw monitor/listeners.reactions.ts 融合等价: 跳过 bot 反应(user.bot / 本 bot 身份核对);
 * emoji 键取 Discord 原生口径 name 或 name:id(与 inc-299 反应读取面同构);
 * ADD → added / REMOVE → removed 单向差分(平台按事件粒度派发, 无快照差分);
 * 事件不携带时间戳 —— atMs 缺位不编造; 操作者身份 user.id 缺位回落 user_id, 双双缺位 → null(畸形形态诚实跳过)。
 * 返回 null 表示忽略。
 */
export function mapDiscordReactionEvent(
  t: 'MESSAGE_REACTION_ADD' | 'MESSAGE_REACTION_REMOVE',
  d: unknown,
  botUserId: string | null,
): ChannelInboundReactionEvent | null {
  if (!d || typeof d !== 'object') return null
  const p = d as {
    user?: { id?: unknown; bot?: unknown }
    user_id?: unknown
    channel_id?: unknown
    message_id?: unknown
    emoji?: unknown
  }
  if (p.user?.bot) return null
  const rawUserId = p.user?.id ?? p.user_id
  if (rawUserId == null) return null
  const userId = String(rawUserId)
  if (!userId) return null
  if (botUserId && userId === botUserId) return null
  const channelId = p.channel_id != null ? String(p.channel_id) : ''
  const messageId = p.message_id != null ? String(p.message_id) : ''
  if (!channelId || !messageId) return null
  const key = discordReactionEventKey(p.emoji)
  if (!key) return null
  const ev: ChannelInboundReactionEvent = {
    chatRef: channelId,
    messageRef: messageId,
    added: t === 'MESSAGE_REACTION_ADD' ? [key] : [],
    removed: t === 'MESSAGE_REACTION_REMOVE' ? [key] : [],
  }
  ev.operatorId = userId
  return ev
}

/** 【inc-308】反应 emoji → Discord 原生键(name 或 name:id; 与 inc-299 反应读取面口径同构)。未知/缺名 → undefined 诚实缺位 */
export function discordReactionEventKey(emoji: unknown): string | undefined {
  if (!emoji || typeof emoji !== 'object') return undefined
  const e = emoji as { name?: unknown; id?: unknown }
  const name = typeof e.name === 'string' ? e.name.trim() : ''
  if (!name) return undefined
  return e.id != null && String(e.id) ? name + ':' + String(e.id) : name
}

export class DiscordGatewayReceiver {
  private log = LogManager.getInstance()
  private opts: DiscordReceiverOptions
  private poller: WebSocketPoller
  private heartbeatTimer: NodeJS.Timeout | null = null
  private seq: number | null = null
  private sessionId: string | null = null
  private resumeUrl: string | null = null
  private botUserId: string | null = null
  private warnedIntents = false

  constructor(opts: DiscordReceiverOptions) {
    this.opts = opts
    this.poller = new WebSocketPoller({
      channelKind: 'im-discord',
      heartbeatMs: 0, // 心跳间隔由 HELLO 动态决定，不用基座固定心跳
      connect: (ctx) => this.connect(ctx),
      backoffBaseMs: 2000,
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

  private async connect(ctx: WsConnectionContext): Promise<WsConnection> {
    const url = this.resumeUrl ?? this.opts.gatewayUrl ?? GATEWAY_URL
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
      socket.addEventListener('message', (ev: MessageEvent) => {
        let payload: any
        try {
          payload = JSON.parse(String(ev.data))
        } catch {
          return
        }
        if (payload?.op === OP.HELLO) {
          clearTimeout(timer)
          resolve(Number(payload?.d?.heartbeat_interval ?? 41_250))
        }
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('WebSocket 连接失败'))
      })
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
      this.log.warn('[DiscordGateway] socket error', (e as ErrorEvent)?.message ?? '')
    })

    const interval = await helloPromise

    // 启动心跳
    this.startHeartbeat(interval, socket)

    // IDENTIFY 或 RESUME
    if (this.sessionId && this.seq !== null) {
      socket.send(JSON.stringify({
        op: OP.RESUME,
        d: { token: this.opts.botToken, session_id: this.sessionId, seq: this.seq },
      }))
      this.log.info('[DiscordGateway] 尝试 RESUME 恢复会话')
    } else {
      socket.send(JSON.stringify({
        op: OP.IDENTIFY,
        d: {
          token: this.opts.botToken,
          intents: INTENTS,
          properties: { os: process.platform, browser: 'new-world', device: 'new-world' },
        },
      }))
      this.log.info('[DiscordGateway] 已发送 IDENTIFY')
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
    // 首次心跳按规范要带随机抖动（0~interval），这里简化成立即发一次
    const beat = (): void => {
      try {
        socket.send(JSON.stringify({ op: OP.HEARTBEAT, d: this.seq }))
      } catch {
        /* socket 已断，基座会重连 */
      }
    }
    beat()
    this.heartbeatTimer = setInterval(beat, Math.max(5000, intervalMs))
    this.heartbeatTimer.unref?.()
  }

  private handlePayload(payload: any, ctx: WsConnectionContext, socket: WebSocket): void {
    const op = payload?.op

    if (typeof payload?.s === 'number') this.seq = payload.s

    switch (op) {
      case OP.DISPATCH: {
        this.handleDispatch(payload, ctx)
        break
      }
      case OP.HEARTBEAT_ACK:
        break
      case OP.RECONNECT:
        this.log.info('[DiscordGateway] 服务端要求重连')
        try { socket.close() } catch { /* ignore */ }
        break
      case OP.INVALID_SESSION:
        this.log.warn('[DiscordGateway] 会话失效，清空 resume 状态')
        this.sessionId = null
        this.seq = null
        this.resumeUrl = null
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
      this.resumeUrl = d?.resume_gateway_url ? `${d.resume_gateway_url}/?v=10&encoding=json` : null
      this.botUserId = d?.user?.id ?? null
      this.log.info('[DiscordGateway] READY', { botId: this.botUserId })
      return
    }

    // 【inc-308】入站反应事件 —— ADD/REMOVE 派发映射后交 sink(sink 错误非致命, 不阻断 Gateway 分发)
    if (t === 'MESSAGE_REACTION_ADD' || t === 'MESSAGE_REACTION_REMOVE') {
      if (this.opts.onReactionEvent) {
        try {
          const ev = mapDiscordReactionEvent(t, d, this.botUserId)
          if (ev) this.opts.onReactionEvent(ev)
        } catch {
          // 非致命: 单条反应事件失败不影响后续分发
        }
      }
      return
    }

    if (t !== 'MESSAGE_CREATE') return

    // 过滤 bot 自己的消息（防自问自答）
    if (d?.author?.bot) return
    if (this.botUserId && d?.author?.id === this.botUserId) return

    const content = String(d?.content ?? '').trim()
    if (!content) {
      if (!this.warnedIntents) {
        this.warnedIntents = true
        this.log.warn(
          '[DiscordGateway] 收到 MESSAGE_CREATE 但 content 为空 —— ' +
          '通常是 MESSAGE_CONTENT (特权 intent) 未在 Developer Portal 开启。' +
          '请在 Bot 页面开启「Message Content Intent」后重启应用。',
        )
      }
      return
    }

    ctx.onMessage(payload)
    this.opts.onMessage({
      // 回复目标 = 频道 id
      to: String(d.channel_id),
      from: String(d.author?.id ?? 'unknown'),
      text: content,
      subject: `dc-${d.id}`,
      // 【inc-244】平台消息 id(reaction 参照) + 会话类型(guild_id 有 = guild 消息 → group, 无/null = DM → direct; ack 门控元数据)
      providerMessageId: d?.id != null ? String(d.id) : undefined,
      conversationType: d?.guild_id != null ? 'group' : 'direct',
      // 【inc-245】mention 检测事实(openclaw resolveDiscordMentionState 等价): mentions 数组含本 bot 或 mention_everyone
      // (bot 消息过滤已保证作者非 bot, everyone 如实计入); canDetectMention 依赖 READY 捕获的 botUserId —— 缺位不猜
      wasMentioned: hasDiscordBotMention({ mentions: d?.mentions, mentionEveryone: d?.mention_everyone, botUserId: this.botUserId }),
      canDetectMention: Boolean(this.botUserId),
      // 【inc-247】隐式提及事实(openclaw preflight-helpers 等价): 仅 guild 消息;
      // referenced_message 作者 = 本 bot → reply_to_bot。gateway 可能不附 referenced_message(仅 message_reference) ——
      // 缺位即无事实, 诚实不猜; DM 回复不计(DM → kinds [] 等价)。
      implicitMentionKinds: d?.guild_id != null && Boolean(this.botUserId) && d?.referenced_message?.author?.id === this.botUserId ? ['reply_to_bot'] : [],
      // 【inc-231】provider 原生时间: Discord MESSAGE_CREATE timestamp(ISO 8601); 非法 → undefined
      // 【inc-233】snowflake 推导兜底: timestamp 缺位/非法时由消息 id 推导(高 41 位 = 距 Discord Epoch 毫秒数) ——
      // openclaw ingress 纪律: snowflake 是 MESSAGE_CREATE 必带字段, 比可选的 timestamp 更可靠; 仍 undefined → 路由收口盖印
      receivedAt: normalizeProviderTimestamp(d?.timestamp) ?? deriveSnowflakeTimestamp(d?.id),
    })
  }
}