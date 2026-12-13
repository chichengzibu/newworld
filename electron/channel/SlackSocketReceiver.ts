/**
 * New World — SlackSocketReceiver（Slack Socket Mode 真入站）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么是 Socket Mode 而不是 Events API】
 * Slack 的入站两条路：
 *   · Events API —— 需要公网 HTTPS + 签名校验，本机不可能
 *   · Socket Mode —— 先用 app-level token 调 `apps.connections.open`
 *     拿一个 WSS URL，连上去收 envelope，**纯出站**，不需要公网
 *
 * 【协议要点】
 *   ① `POST https://slack.com/api/apps.connections.open`
 *      Header: `Authorization: Bearer <appToken>`（xapp- 开头）
 *   ② 拿到 `url`（wss://wss-primary.slack.com/...）
 *   ③ 连上后收 `{type:'hello'}` 表示就绪
 *   ④ 收 `{type:'events_api', envelope_id, payload:{event:{type:'message',...}}}`
 *   ⑤ **必须回 ack**：`{envelope_id}`，否则 Slack 会重投同一条
 *
 * 【两个 token 的区别（最容易踩的坑）】
 *   · botToken (xoxb-) —— 发消息用（chat.postMessage）
 *   · appToken (xapp-) —— 仅在 Socket Mode 握手用
 *   只配 botToken 是连不上的，必须额外生成 app-level token 并开启 Socket Mode。
 *   这里在缺 appToken 时给出明确错误，而不是静默不工作。
 *
 * 【红线】
 *   · ack 一定要回（否则消息会被无限重投，且 Slack 会降权）
 *   · bot 自己发的消息要过滤（event.bot_id / event.subtype === 'bot_message'）
 *   · token 绝不进日志
 */

import { LogManager } from '../core/LogManager'
import type { ChannelMessage, ChannelInboundReactionEvent, ChannelInboundPinEvent } from '../contracts/types'
import { normalizeProviderTimestamp } from './InboundEnvelope'
import { hasSlackBotMention } from './MentionDetection'
import { normalizeSlackThreadTs } from './ReplyReference'
import { hasSlackThreadParticipation } from './SlackThreadParticipation'
import { WebSocketPoller, type WsConnection, type WsConnectionContext } from './WebSocketPoller'

export interface SlackReceiverOptions {
  /** xoxb- bot token（发消息用，这里只用于日志判断是否配了） */
  botToken: string
  /** xapp- app-level token（Socket Mode 握手必需） */
  appToken: string
  onMessage: (msg: ChannelMessage) => void
  /** 【inc-309】入站反应事件回调(reaction_added/reaction_removed 映射后); 缺位 = 无事件路径; sink 错误非致命 */
  onReactionEvent?: (ev: ChannelInboundReactionEvent) => void
  /** 【inc-316】入站置顶事件回调(pin_added/pin_removed 映射后); 缺位 = 无事件路径; sink 错误非致命 */
  onPinEvent?: (ev: ChannelInboundPinEvent) => void
  /** 测试可注入 */
  apiBaseUrl?: string
}

/**
 * 【inc-309】Slack reaction_added/reaction_removed 事件 → ChannelInboundReactionEvent 纯映射(测试接缝)。
 * openclaw monitor/events.ts 融合等价: item.type 必须 message(非消息对象的反应不入审计面);
 * emoji 键为平台原生 shortcode 名(与出站 inc-246 shortcode 口径同源, 不做字形映射 —— 平台回报即事实);
 * 本 bot 身份核对跳过(auth.test botUserId, 零额外 API 成本);
 * 事件不携带 is_bot 标记 —— 除本 bot 外无法零成本判别操作者是否 bot(不编造, 如实声明);
 * event_ts(秒级浮点字符串) → 毫秒(取整为表出选择, 如实声明); 缺位/非法 → atMs 缺位不编造。
 * 返回 null 表示忽略。
 */
export function mapSlackReactionEvent(
  t: 'reaction_added' | 'reaction_removed',
  event: unknown,
  botUserId: string | null,
): ChannelInboundReactionEvent | null {
  if (!event || typeof event !== 'object') return null
  const e = event as {
    user?: unknown
    reaction?: unknown
    event_ts?: unknown
    item?: { type?: unknown; channel?: unknown; ts?: unknown }
  }
  if (!e.item || e.item.type !== 'message') return null
  const userId = e.user != null ? String(e.user) : ''
  if (!userId) return null
  if (botUserId && userId === botUserId) return null
  const channelId = e.item.channel != null ? String(e.item.channel) : ''
  const messageRef = e.item.ts != null ? String(e.item.ts) : ''
  if (!channelId || !messageRef) return null
  const name = typeof e.reaction === 'string' ? e.reaction.trim() : ''
  if (!name) return null
  const ev: ChannelInboundReactionEvent = {
    chatRef: channelId,
    messageRef,
    added: t === 'reaction_added' ? [name] : [],
    removed: t === 'reaction_removed' ? [name] : [],
  }
  ev.operatorId = userId
  const tsSec = typeof e.event_ts === 'string' || typeof e.event_ts === 'number' ? Number(e.event_ts) : NaN
  if (Number.isFinite(tsSec) && tsSec > 0) ev.atMs = Math.round(tsSec * 1000)
  return ev
}

/**
 * 【inc-316】Slack pin_added/pin_removed 事件 → ChannelInboundPinEvent 纯映射(测试接缝)。
 * openclaw monitor/events.ts pin 事件订阅融合等价(审计语义):
 *   · chatRef = channel_id(必备); messageRef = item.message.ts(必备 —— openclaw 系统事件便利的
 *     event_ts 回落不融合: event_ts 非消息参照, 缺位如实跳过不编造);
 *   · itemType = item.type 原样(message/file 等平台回报即事实, 不筛型 —— openclaw 通知面 label 用);
 *   · operatorId = user(缺位不编造); 本 bot 自置顶不过滤(审计语义全量留痕, 与反应面 botUserId 过滤
 *     有意差异 —— 置顶是治理事实, openclaw 亦不滤);
 *   · 置顶时刻取数(inc-317 官方类型取证融合): pinned_info.pinned_ts(Slack 官方 node-slack-sdk
 *     PinAddedEvent/PinRemovedEvent 一等字段, 秒级数值)优先; 缺位回落 event_ts(秒级浮点);
 *     毫秒取整为表出选择(与反应面同口径); 两者皆缺位/非法 → atMs 缺位不编造。
 * 返回 null 表示忽略。
 */
export function mapSlackPinEvent(
  t: 'pin_added' | 'pin_removed',
  event: unknown,
): ChannelInboundPinEvent | null {
  if (!event || typeof event !== 'object') return null
  const e = event as {
    channel_id?: unknown
    user?: unknown
    event_ts?: unknown
    pinned_info?: { pinned_ts?: unknown }
    item?: { type?: unknown; message?: unknown }
  }
  const chatRef = typeof e.channel_id === 'string' ? e.channel_id.trim() : ''
  if (!chatRef) return null
  const item = e.item && typeof e.item === 'object' ? e.item : undefined
  const message = item && item.message && typeof item.message === 'object' ? (item.message as { ts?: unknown }) : undefined
  const messageRef = message && typeof message.ts === 'string' ? message.ts.trim() : ''
  if (!messageRef) return null
  const ev: ChannelInboundPinEvent = {
    chatRef,
    messageRef,
    action: t === 'pin_added' ? 'pinned' : 'unpinned',
  }
  const userId = typeof e.user === 'string' ? e.user.trim() : ''
  if (userId) ev.operatorId = userId
  const itemType = item && typeof item.type === 'string' ? item.type.trim() : ''
  if (itemType) ev.itemType = itemType
  // 【inc-317】置顶时刻取数: 官方 pinned_info.pinned_ts 优先(置顶事实时刻), event_ts 回落(事件发出时刻)
  const pinnedInfo = e.pinned_info && typeof e.pinned_info === 'object' ? (e.pinned_info as { pinned_ts?: unknown }) : undefined
  const pinnedTsRaw = pinnedInfo && (typeof pinnedInfo.pinned_ts === 'number' || typeof pinnedInfo.pinned_ts === 'string') ? Number(pinnedInfo.pinned_ts) : NaN
  let tsSec = Number.isFinite(pinnedTsRaw) && pinnedTsRaw > 0 ? pinnedTsRaw : NaN
  if (!Number.isFinite(tsSec)) {
    tsSec = typeof e.event_ts === 'string' || typeof e.event_ts === 'number' ? Number(e.event_ts) : NaN
  }
  if (Number.isFinite(tsSec) && tsSec > 0) ev.atMs = Math.round(tsSec * 1000)
  return ev
}

export class SlackSocketReceiver {
  private log = LogManager.getInstance()
  private opts: SlackReceiverOptions
  private poller: WebSocketPoller
  private botUserId: string | null = null
  private warnedNoAppToken = false

  constructor(opts: SlackReceiverOptions) {
    this.opts = opts
    this.poller = new WebSocketPoller({
      channelKind: 'im-slack',
      heartbeatMs: 30_000,
      // Slack 的 WSS 不要求应用层 ping，用 ws 自带 ping 即可；这里不发心跳帧
      connect: (ctx) => this.connect(ctx),
      backoffBaseMs: 2000,
      backoffMaxMs: 60_000,
    })
  }

  start(): void {
    if (!this.opts.appToken) {
      if (!this.warnedNoAppToken) {
        this.warnedNoAppToken = true
        this.log.warn(
          '[SlackSocket] 未配置 App-Level Token (xapp-)，Socket Mode 无法建立。' +
          '请在 Slack App 设置里：① 开启 Socket Mode ② 生成 App-Level Token（connections:write 权限）',
        )
      }
      return
    }
    this.poller.start()
  }

  async stop(): Promise<void> { await this.poller.stop() }
  isRunning(): boolean { return this.poller.isRunning() }
  getMessageCount(): number { return this.poller.getMessageCount() }

  private async connect(ctx: WsConnectionContext): Promise<WsConnection> {
    const base = this.opts.apiBaseUrl ?? 'https://slack.com'
    const res = await fetch(`${base}/api/apps.connections.open`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.opts.appToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: '',
    })
    if (!res.ok) throw new Error(`apps.connections.open HTTP ${res.status}`)
    const data = (await res.json()) as { ok?: boolean; url?: string; error?: string }
    if (!data.ok || !data.url) {
      throw new Error(`apps.connections.open 返回失败: ${data.error ?? 'unknown'}`)
    }

    // 【inc-246】bot 身份(auth.test) —— mention 检测需要 botUserId(<@botUserId> 文本提及判定 + 自过滤);
    // 失败非致命(告警, mention 检测关闭 canDetectMention false; 重连时会再试); token 不进日志。
    if (!this.botUserId && this.opts.botToken) {
      try {
        const authRes = await fetch(base + '/api/auth.test', {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.opts.botToken}`, },
        })
        const authData = (await authRes.json().catch(() => ({}))) as { ok?: boolean; user?: string }
        if (authRes.ok && authData.ok && authData.user) this.botUserId = String(authData.user)
      } catch {
        this.log.warn('[SlackSocket] auth.test 失败(非致命, mention 检测关闭)')
      }
    }

    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WS) throw new Error('当前 Node 运行时没有全局 WebSocket（需 Node 22+）')

    const socket = new WS(data.url)
    let alive = true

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

    socket.addEventListener('error', () => {
      this.log.warn('[SlackSocket] socket error')
    })

    return {
      close: () => {
        alive = false
        try { socket.close() } catch { /* ignore */ }
      },
      send: (d: unknown) => {
        try { socket.send(JSON.stringify(d)) } catch { /* ignore */ }
      },
    }
  }

  private handlePayload(payload: any, ctx: WsConnectionContext, socket: WebSocket): void {
    const type = payload?.type

    if (type === 'hello') {
      this.log.info('[SlackSocket] 已连接（hello）')
      return
    }

    if (type === 'disconnect') {
      this.log.info('[SlackSocket] 服务端断开请求，等待重连')
      try { socket.close() } catch { /* ignore */ }
      return
    }

    if (type !== 'events_api') return

    // ① 无条件 ack —— 不回会被重投并降权
    const envelopeId = payload?.envelope_id
    if (envelopeId) {
      try {
        socket.send(JSON.stringify({ envelope_id: envelopeId }))
      } catch {
        /* ignore */
      }
    }

    const event = payload?.payload?.event
    if (!event) return

    // 【inc-309】入站反应事件 —— reaction_added/reaction_removed 映射后交 sink(sink 错误非致命, 不阻断入站分发;
    // ack 已在上方无条件回投, 反应事件不重投)
    if (event.type === 'reaction_added' || event.type === 'reaction_removed') {
      if (this.opts.onReactionEvent) {
        try {
          const ev = mapSlackReactionEvent(event.type, event, this.botUserId)
          if (ev) this.opts.onReactionEvent(ev)
        } catch {
          // 非致命: 单条反应事件失败不影响后续分发
        }
      }
      return
    }

    // 【inc-316】入站置顶事件 —— pin_added/pin_removed 映射后交 sink(sink 错误非致命, 不阻断入站分发;
    // ack 已在上方无条件回投, 置顶事件不重投)
    if (event.type === 'pin_added' || event.type === 'pin_removed') {
      if (this.opts.onPinEvent) {
        try {
          const ev = mapSlackPinEvent(event.type, event)
          if (ev) this.opts.onPinEvent(ev)
        } catch {
          // 非致命: 单条置顶事件失败不影响后续分发
        }
      }
      return
    }

    // ② 只处理普通文本消息 + app_mention(【inc-246】Slack 已把应用寻址给 bot 的显式事件, openclaw 等价接受)
    if (event.type !== 'message' && event.type !== 'app_mention') return
    if (event.bot_id) return                      // bot 消息
    if (event.subtype) return                     // message_changed / bot_message 等
    if (this.botUserId && event.user === this.botUserId) return

    const text = String(event.text ?? '').trim()
    if (!text) return

    // 【inc-247】mention + 隐式提及事实前置计算(隐式守卫需先有显式结果 —— 显式优先, 跳过隐式收集,
    // openclaw prepare-thread-mentions 的 !wasMentioned 守卫等价)
    const slackWasMentioned = hasSlackBotMention({ text, botUserId: this.botUserId, eventType: event.type })
    const slackImplicitKinds =
      event.channel_type != null && event.channel_type !== 'im' &&
      event.thread_ts != null &&
      !slackWasMentioned &&
      Boolean(this.botUserId) && event.parent_user_id === this.botUserId
        ? ['reply_to_bot']
        : []
    // 【inc-260】线程上下文 + 线程参与证据(openclaw prepare-thread-mentions.ts bot_thread_participant 等价):
    // 入站 thread_ts 归一捕获 → threadId 传播(出站线程纪律 + 参与记录锚点);
    // 非 DM + 有 thread_ts + 未显式提及 + bot 曾参与该线程 → bot_thread_participant 隐式提及证据。
    const slackThreadTs = normalizeSlackThreadTs(event.thread_ts)
    const slackThreadParticipantKinds =
      event.channel_type != null && event.channel_type !== 'im' &&
      slackThreadTs != null &&
      !slackWasMentioned &&
      hasSlackThreadParticipation(String(event.channel), slackThreadTs)
        ? ['bot_thread_participant']
        : []

    ctx.onMessage(payload)
    this.opts.onMessage({
      // 回复目标 = 频道 id
      to: String(event.channel),
      from: String(event.user ?? 'unknown'),
      text,
      subject: `slack-${event.ts ?? ''}`,
      // 【inc-246】平台消息 id(reaction 参照 = event.ts, openclaw ackReactionMessageTs = message.ts 等价)
      // + 会话类型(channel_type im→direct, channel/group→group; 缺位 → undefined 诚实不猜) + mention 事实
      providerMessageId: event.ts != null ? String(event.ts) : undefined,
      // 【inc-260】线程上下文(openclaw thread_ts 等价): 入站 thread_ts 归一 → threadId 传播
      threadId: slackThreadTs,
      conversationType: event.channel_type === 'im' ? 'direct' : (event.channel_type ? 'group' : undefined),
      // 【inc-246】mention 事实(openclaw slack prepare.ts 等价): app_mention 事件或文本 <@botUserId> 提及;
      // <!channel>/<!everyone> 不计(Slack 无 everyone 计入路径, 与 Discord 平台不对称如实); 身份来自 auth.test
      wasMentioned: slackWasMentioned,
      // 【inc-247】隐式提及事实(openclaw prepare-thread-mentions 等价): 仅房间消息;
      // 线程回复且父消息作者 = 本 bot → reply_to_bot。parent_user_id 线程回复事件自带(零 API 调用);
      // thread_broadcast subtype 已在上方过滤; bot_thread_participant 线程参与缓存已接线(inc-260)。
      implicitMentionKinds: [...slackImplicitKinds, ...slackThreadParticipantKinds],
      canDetectMention: Boolean(this.botUserId),
      // 【inc-231】provider 原生时间: Slack event.ts(秒级 epoch 字符串); 非法 → undefined, 路由收口盖印
      receivedAt: normalizeProviderTimestamp(event.ts),
    })
  }
}