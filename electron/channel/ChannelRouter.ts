/**
 * New World - Channel / ChannelRouter (W7.1 → IM 真连通)
 *
 * 管理所有 Channel 实例,提供统一入口。
 * - register / unregister channel
 * - send via channel id
 * - subscribe message via channel id
 * - list / get metadata
 *
 * 【IM 真连通改动】
 *  1. register 的入站事件带上原始 ChannelMessage 与 channelKind ——
 *     此前只发 RouteDecision，InboundBridge 拿不到回复目标(chat_id)，
 *     这是「入站事件有发布、却无法闭环回复」的根因之一。
 *  2. send 成功后把消息记入 IMMessageStore('out')，消息查看器能看到完整来回。
 *  3. subscribeChannel 的 handlers 不再是只写不读的死 Map：
 *     放行后的消息会旁路通知订阅者。
 */

import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { IMMessageRouter } from './IMMessageRouter'
import { IMMessageStore } from './IMMessageStore'
import { RetryPolicy } from '../agent/RetryPolicy'
import { ChannelSendGuard, normalizeSendGovernance } from './ChannelSendGuard'
import { IMConfigStore } from './IMConfigStore'
import { isChunkSendError } from './MessageChunker'
import { isPermanentDeliveryError } from './PermanentDeliveryError'
import { PlatformMessageNotDispatchedError } from './DispatchAccounting'
import { recordBotThreadOwnership } from './BotThreadOwnership'
import { buildMessageReceipt, resolveReceiptPrimaryId } from './MessageReceipt'
import type {
  Channel,
  ChannelMessage,
  ChannelHealth,
  MessageHandler,
} from '../contracts/types'
import type { ChannelMetadata, ChannelKind } from './ChannelTypes'

/**
 * ChannelRouter: 管理所有 Channel 实例,提供统一入口
 */
export class ChannelRouter {
  private static instance: ChannelRouter
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private messageRouter = IMMessageRouter.getInstance()
  private messageStore = IMMessageStore.getInstance()
  /** inc-236: 每通道发送失败冷却 + 发送失败台账（对标 openclaw 冷却族 + dead letter 纪律） */
  readonly sendGuard = new ChannelSendGuard()
  private channels: Map<string, Channel> = new Map()
  private metadata: Map<string, ChannelMetadata> = new Map()
  private handlers: Map<string, MessageHandler> = new Map()

  private constructor() {}

  public static getInstance(): ChannelRouter {
    if (!ChannelRouter.instance) ChannelRouter.instance = new ChannelRouter()
    return ChannelRouter.instance
  }

  /** 注册一个 channel 实例 */
  register(channel: Channel, meta: Omit<ChannelMetadata, 'createdAt'>): void {
    if (this.channels.has(channel.id)) {
      this.log.warn(`ChannelRouter: ${channel.id} 重复注册,覆盖`)
    }
    this.channels.set(channel.id, channel)
    this.metadata.set(channel.id, { ...meta, createdAt: Date.now() })
    // 【inc-261】配置化失败治理: 每通道失败阈值/冷却随注册应用(IMConfig.sendGovernance,
    // normalizeSendGovernance 有界归一); channel-config:save → refreshChannels → 重注册,
    // 策略自然跟随热更新(openclaw channels.<channel> 配置面等价)。
    const governance = normalizeSendGovernance(IMConfigStore.getInstance().get(meta.kind)?.sendGovernance)
    if (governance) this.sendGuard.setChannelPolicy(channel.id, governance)    // 订阅 channel 收到的消息
    channel.onMessage(async msg => {
      const m = this.metadata.get(channel.id)
      if (!m) return
      // 【inc-230】到达时刻单点收口: 信封与消息展示以路由接收时刻为准(openclaw admitted-message 时间等价);
      // 消息已带合法时间戳(未来 provider 原生时间)则保留原值, 缺位/非法盖印当前时刻。
      if (typeof msg.receivedAt !== 'number' || !Number.isFinite(msg.receivedAt)) {
        msg.receivedAt = Date.now()
      }
      const result = await this.messageRouter.handleIncoming(channel.id, m.kind, msg)
      void this.bus.publish('im:channel:incoming', {
        channelId: channel.id,
        channelKind: m.kind,
        message: msg,
        ...result,
      })
      // subscribeChannel 的旁路观察者：只收经 permission + security 放行的消息
      const observer = this.handlers.get(channel.id)
      if (observer && result.allowed && result.sanitized) {
        try {
          void observer({ ...msg, text: result.cleanContent ?? msg.text })
        } catch (e) {
          this.log.warn(`ChannelRouter: ${channel.id} 旁路订阅者失败`, e)
        }
      }
    })
    this.log.info(`ChannelRouter: 注册 ${channel.id} (${meta.kind})`)
  }

  unregister(channelId: string): boolean {
    const ok1 = this.channels.delete(channelId)
    const ok2 = this.metadata.delete(channelId)
    this.handlers.delete(channelId)
    // 【inc-261】通道注销即清除策略覆盖(重注册时按当时配置重新应用, 不残留旧策略)
    this.sendGuard.clearChannelPolicy(channelId)
    return ok1 || ok2
  }

  get(channelId: string): Channel | undefined {
    return this.channels.get(channelId)
  }

  getMetadata(channelId: string): ChannelMetadata | undefined {
    return this.metadata.get(channelId)
  }

  listMetadata(): ChannelMetadata[] {
    return [...this.metadata.values()]
  }

  listByKind(kind: ChannelKind): ChannelMetadata[] {
    return [...this.metadata.values()].filter(m => m.kind === kind)
  }

  /** 通过 channelId 发送消息 */
  async send(channelId: string, message: ChannelMessage): Promise<{ ok: boolean; error?: string; rejectedByCooldown?: boolean; platformMessageId?: string }> {
    const channel = this.channels.get(channelId)
    if (!channel) {
      // inc-270: 调度核算 —— 通道缺位 = 请求从未派发, 未派发终端入台账(openclaw
      // PlatformMessageNotDispatchedError 等价); 不臂冷却(无真实通道可保护),
      // 载荷保留供通道重注册后重投(resendFailed 复用)。
      const notDispatched = new PlatformMessageNotDispatchedError(`channel ${channelId} not found before dispatch`, { retryable: true })
      this.sendGuard.recordNotDispatched(channelId, notDispatched, { to: message.to, ...(message.from ? { from: message.from } : {}), text: message.text ?? '' })
      return { ok: false, error: notDispatched.message }
    }
    // inc-236: 冷却窗 fail-fast —— 连续失败达阈值后, 冷却窗内直接拒绝(0 请求, 诚实错误),
    // 防 InboundBridge 自动回复风暴猛敲已坏通道(openclaw 冷却族纪律, 详见 ChannelSendGuard)。
    const gate = this.sendGuard.canAttempt(channelId)
    if (!gate.allowed) {
      const cooldownErr = `channel ${channelId} in send cooldown, ${Math.ceil(gate.retryAfterMs / 1000)}s remaining`
      this.sendGuard.recordCooldownRejection(channelId, gate.retryAfterMs)
      void this.bus.publish('im:channel:send:fail', {
        channelId,
        error: cooldownErr,
        cooldown: true,
        retryAfterMs: gate.retryAfterMs,
      })
      // inc-242: 冷却门拒绝标志 —— 非真实投递尝试, resendFailed 不消耗尝试计数
      return { ok: false, error: cooldownErr, rejectedByCooldown: true }
    }
    // P3-04: 失败重试 (exponential backoff via RetryPolicy)
    // maxAttempts=3, baseDelay=1s, backoff 2x: 1s → 2s → 4s
    // 不可重试错误 (4xx 等) 会立即抛出,不走 retry
    const retry = new RetryPolicy({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 8000, backoffMultiplier: 2 })
    try {
      // 【inc-288】平台回执全集(openclaw MessageReceipt.platformMessageIds 等价): 通道回报逐块平台 id
      // (可回报通道: Slack/Telegram/Discord/飞书/Lark; 无法回报的通道如实 undefined)。
      const receipt = await retry.execute(() => channel.send(message), `channel-send:${channelId}`)
      this.sendGuard.recordSuccess(channelId)
      // 【inc-274】bot 线程所有权 —— 本机发送成功的线程消息记录(本地出站跟踪等价 openclaw
      // resolveBotThreadMentionPolicy 所有权事实面; 入站匹配以 (channelId, 会话, threadId) 为键)。
      if (message.threadId) recordBotThreadOwnership(channelId, message.to, message.threadId)
      // 【inc-288】回执聚合(openclaw createMessageReceiptFromOutboundResults 单发送投影等价):
      // 归一去重 + 主 id 解析(platformMessageIds[0]); 无身份 → 无聚合(诚实缺位, 不编造)。
      const builtReceipt = receipt ? buildMessageReceipt({ channelId, chunkIds: receipt.platformMessageIds }) : undefined
      const platformMessageId = builtReceipt ? resolveReceiptPrimaryId(builtReceipt) : undefined
      // 出站消息入台账：IM 回复 / UI 快速回复都能在消息查看器里看到
      // 【inc-288】回执回填全集(openclaw platformMessageIds 等价): providerMessageId = 主 id(inc-285 兼容面) +
      // providerMessageIds = 逐块全集(消息查看器快速回复可参照出站消息; 全集消费面为后续迭代, UI 零改动)。
      this.messageStore.record(channelId, 'out', builtReceipt && platformMessageId ? { ...message, providerMessageId: platformMessageId, providerMessageIds: builtReceipt.platformMessageIds } : message)
      void this.bus.publish('im:channel:send:ok', { channelId })
      return platformMessageId ? { ok: true, platformMessageId } : { ok: true }
    } catch (e) {
      // inc-236: 失败计数 + 台账入记; ChunkSendError 携带分块部分失败信息(已投递至第 N 块)
      // inc-239: 失败记录携带待重投载荷(openclaw 死信保留载荷等价 —— 无载荷不可重投)
      const fail = this.sendGuard.recordFailure(channelId, e, { to: message.to, ...(message.from ? { from: message.from } : {}), text: message.text ?? '', ...(message.threadId ? { threadId: message.threadId } : {}) })
      // 【inc-291】部分失败证据全集: sentChunkIds 携带已实际投递块的平台 id
      // (sentBeforeError id 全集, 随总线事件携带; 通道无法回报 id → 字段缺位 = 诚实缺位)。
      const partial = isChunkSendError(e)
        ? { sentChunks: e.sentChunks, totalChunks: e.totalChunks, ...(e.sentChunkIds.length > 0 ? { sentChunkIds: e.sentChunkIds } : {}) }
        : undefined
      void this.bus.publish('im:channel:send:fail', {
        channelId,
        error: String(e),
        cooldown: fail.cooldownArmed,
        retryAfterMs: fail.retryAfterMs,
        partial,
        // 【inc-293】永久投递错误标记随失败事件携带(非永久字段缺位 = 诚实缺位)
        ...(isPermanentDeliveryError(e) ? { permanent: true } : {}),
      })
      return { ok: false, error: String(e) }
    }
  }

  /**
   * 死信重投(inc-239, openclaw dead-letters resubmit 等价): 按台账条目的原目标原文本重发一次。
   * 成功 → 移出台账(已投递不再是死信); 失败 → 原条目尝试计数 +1(常规失败路径同时入记一条带载荷的新条目, 每次尝试留痕)。
   * 【inc-282】重投前对账门(openclaw delivery-queue-recovery 等价): 条目带投递身份且非确定未投递 → 先对账,
   * 证明已发即终结条目不重投(kind=reconciled)。
   * kind: reconciled(跨尝试对账证明原消息已投递, 条目终结移除) / resubmitted(已按载荷尝试发送) / failed(尝试后发送失败) / not-found(条目不存在) / unrecoverable(无保留载荷不可重投)。
   */
  async resendFailed(id: string): Promise<{ ok: boolean; kind: 'reconciled' | 'resubmitted' | 'failed' | 'not-found' | 'unrecoverable'; error?: string; duplicated?: boolean; resumedChunks?: number }> {
    const entry = this.sendGuard.ledger().find((r) => r.id === id)
    if (!entry) return { ok: false, kind: 'not-found' }
    if (!entry.payload) return { ok: false, kind: 'unrecoverable' }
    const payload = entry.payload
    // 【inc-292】逐块断点续投(超越 openclaw final-text-replay 全量回放面): 台账部分失败证据
    // (sentChunks 计数 = 失败前已投递前缀块数) 且通道声明断点续投能力 → 携带 resumeAfterChunks
    // 跳过已投递块(不重复投递); 无证据/未声明能力 → 诚实回落全量回放(旧行为不变)。
    const resumeAfterChunks =
      entry.partial && typeof entry.sentChunks === 'number' && entry.sentChunks > 0 && this.channels.get(entry.channelId)?.supportsChunkResume === true
        ? entry.sentChunks
        : undefined
    // 【inc-282】跨尝试身份对账(openclaw delivery-queue-recovery 重投前对账门等价):
    // 条目带本次尝试投递身份且确定性非 definitely-not-delivered → 先问通道原消息是否已投递;
    // 证明已发 → 条目终结(移出台账, 不再派发, 不发投递事件 —— 事实已在平台, 不制造新投递);
    // 未决 / 对账异常 → 非致命, 按原失败路径继续重投。
    const reconcileChannel = this.channels.get(entry.channelId)
    if (reconcileChannel?.reconcileUnknownSend && entry.deliveryIdentity && entry.certainty !== 'definitely-not-delivered') {
      try {
        const verdict = await reconcileChannel.reconcileUnknownSend({
          deliveryIdentity: entry.deliveryIdentity,
          channelId: entry.channelId,
          ...(payload.threadId ? { threadTs: payload.threadId } : {}),
          sentAt: entry.ts,
        })
        if (verdict.status === 'sent') {
          this.sendGuard.removeLedgerEntry(id)
          this.log.warn(`ChannelRouter: ${entry.channelId} 跨尝试对账证明原消息已投递, 条目移出台账不再重投: ${verdict.messageId}${verdict.duplicated ? '(同身份重复投递, 可能重复消息, 请人工核对)' : ''}`)
          // inc-283: 重复投递结论透传 UI(如实声明, 不阻断条目终结)
          return verdict.duplicated ? { ok: true, kind: 'reconciled', duplicated: true } : { ok: true, kind: 'reconciled' }
        }
        this.log.warn(`ChannelRouter: ${entry.channelId} 跨尝试对账未决, 按原失败路径继续重投`)
      } catch (e) {
        this.log.warn(`ChannelRouter: ${entry.channelId} 跨尝试对账异常(非致命, 按原失败路径继续重投)`, e)
      }
    }
    const result = await this.send(entry.channelId, {
      to: payload.to,
      ...(payload.from !== undefined ? { from: payload.from } : {}),
      text: payload.text,
      ...(payload.threadId ? { threadId: payload.threadId } : {}),
      // 【inc-283】跨尝试身份复用(openclaw queueId 稳定复用等价): 重投回放携带台账投递身份,
      // 多次尝试标记同身份可被扫描侧合并对账(不具备该能力的通道如实忽略)。
      ...(entry.deliveryIdentity ? { deliveryIdentity: entry.deliveryIdentity } : {}),
      ...(resumeAfterChunks !== undefined ? { resumeAfterChunks } : {}),
    })
    if (result.ok) {
      this.sendGuard.removeLedgerEntry(id)
      return { ok: true, kind: 'resubmitted', ...(resumeAfterChunks !== undefined ? { resumedChunks: resumeAfterChunks } : {}) }
    }
    // inc-242: 冷却门拒绝不构成真实投递尝试 —— 不消耗尝试计数(attempts 只在请求到达平台时递增,
    // openclaw attempts 纪律); 拒绝已另行入记台账(recordCooldownRejection, 无载荷不可重投)。
    if (!result.rejectedByCooldown) {
      this.sendGuard.markResubmitAttempt(id, result.error)
    }
    return { ok: false, kind: 'failed', error: result.error }
  }

  /** 订阅 channel 收到的事件(已通过 IMMessageRouter 处理) */
  subscribeChannel(channelId: string, handler: MessageHandler): void {
    this.handlers.set(channelId, handler)
  }

  /** 健康检查所有 channel */
  async healthCheckAll(): Promise<Record<string, ChannelHealth>> {
    const result: Record<string, ChannelHealth> = {}
    for (const [id, channel] of this.channels) {
      try {
        result[id] = await channel.healthCheck()
      } catch (e) {
        result[id] = { healthy: false, error: String(e) }
      }
    }
    return result
  }

  /** 健康检查单个 channel（channel:health IPC 用，不再恒返回 healthy:true） */
  async healthCheck(channelId: string): Promise<ChannelHealth> {
    const channel = this.channels.get(channelId)
    if (!channel) return { healthy: false, error: `channel ${channelId} not found` }
    try {
      return await channel.healthCheck()
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }
}
