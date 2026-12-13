/**
 * New World - Channel / TelegramChannel (W8 → IM 真连通)
 *
 * Telegram Bot API 真实 fetch 实现，出站 / 健康检查 / 入站共用同一套请求管线。
 *  - 发消息:   POST {apiBase}/bot<token>/sendMessage
 *  - 健康检查: GET  {apiBase}/bot<token>/getMe
 *  - 入站轮询: POST {apiBase}/bot<token>/getUpdates (见 TelegramPoller)
 *
 * 【IM 真连通改动】
 *  1. apiBaseUrl 可注入（IMConfigStore.im-telegram.apiBaseUrl），默认官方 API；
 *     本机 mock server / 自托管 Bot API Server 都能做真往返验证。
 *  2. 所有请求带超时（自实现 signal，不依赖 jsdom 缺失的 AbortSignal.timeout）。
 *  3. 校验 Bot API envelope 的 ok 字段 —— HTTP 200 但 ok:false 也算失败，
 *     不再把「API 拒绝」误报成发送成功。
 *  4. callTelegramApi 导出为共享管线，TelegramPoller 复用同一套 URL / 超时 / 错误处理。
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import type { IMConfig } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { chunkForChannelLimit, sendChunksSequentially, normalizeResumeAfterChunks, TELEGRAM_TEXT_CHUNK_LIMIT } from './MessageChunker'
import { extractTelegramAllowedReactionEmoji } from './TelegramReactionEmoji'
import { TelegramAllowedReactionCache } from './TelegramAllowedReactionCache'
import { normalizeTelegramReplyToMessageId } from './ReplyReference'
import { buildTelegramReplyParameters, withTelegramNativeQuoteFallback } from './TelegramNativeQuote'
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelReactionRef,
  ChannelSendReceipt,
  ChannelInboundReactionEvent,
} from '../contracts/types'

export const TELEGRAM_DEFAULT_API_BASE = 'https://api.telegram.org'
/** 普通请求硬超时 */
export const TELEGRAM_REQUEST_TIMEOUT_MS = 15_000
/** getUpdates 长轮询硬超时（必须大于 Telegram 侧 50s long polling） */
export const TELEGRAM_POLL_TIMEOUT_MS = 65_000
/** 【inc-307】入站反应事件留痕台账上限(进程内存, FIFO 逐出最旧) */
export const TELEGRAM_REACTION_LEDGER_LIMIT = 200

/** 解析 API 根地址：默认官方，允许 config.apiBaseUrl 覆盖。 */
export function resolveTelegramApiBase(config?: IMConfig): string {
  const raw = config?.apiBaseUrl?.trim()
  if (!raw) return TELEGRAM_DEFAULT_API_BASE
  return raw.replace(/\/+$/, '')
}

/**
 * 构造 Bot API method URL。
 * token 保持原样拼接：Telegram token 只含数字/字母/:/-/_，均为 URL 路径安全字符，
 * encodeURIComponent 会把 ":" 编码成 %3A 反而导致官方 API 401。
 */
export function telegramMethodUrl(apiBase: string, botToken: string, method: string): string {
  const safeToken = botToken.trim().replace(/[\s/]/g, '')
  return `${apiBase}/bot${safeToken}/${method}`
}

export interface TelegramEnvelope<T> {
  ok: boolean
  result?: T
  description?: string
  error_code?: number
}

/**
 * 带超时的 AbortSignal（可再挂一个外部取消信号）。
 * 不用 AbortSignal.timeout —— jsdom / 部分 Node 环境没有该静态方法。
 */
export function withTimeoutSignal(
  ms: number,
  external?: AbortSignal,
): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController()
  const onExternalAbort = (): void => ctrl.abort()
  if (external) {
    if (external.aborted) ctrl.abort()
    else external.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => ctrl.abort(), ms)
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer)
      if (external) external.removeEventListener('abort', onExternalAbort)
    },
  }
}

/**
 * 真实 Bot API 调用：构造 URL → fetch → 校验 HTTP 状态 + envelope.ok。
 * 失败抛带 method 上下文的 Error，供上层退避 / 上报。
 */
export async function callTelegramApi<T>(
  apiBase: string,
  botToken: string,
  method: string,
  opts: {
    body?: Record<string, unknown>
    timeoutMs?: number
    fetchImpl?: typeof fetch
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const url = telegramMethodUrl(apiBase, botToken, method)
  const { signal, cancel } = withTimeoutSignal(
    opts.timeoutMs ?? TELEGRAM_REQUEST_TIMEOUT_MS,
    opts.signal,
  )
  const doFetch = opts.fetchImpl ?? fetch
  try {
    const init: RequestInit = { method: opts.body ? 'POST' : 'GET', signal }
    if (opts.body) {
      init.headers = { 'Content-Type': 'application/json' }
      init.body = JSON.stringify(opts.body)
    }
    const res = await doFetch(url, init)
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Telegram ${method}: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
    const data = (await res.json()) as TelegramEnvelope<T>
    if (!data.ok) {
      throw new Error(
        `Telegram ${method}: API ${data.error_code ?? '?'} ${data.description ?? 'unknown error'}`,
      )
    }
    return data.result as T
  } finally {
    cancel()
  }
}

/**
 * TelegramChannel 构造选项(inc-297) —— 缺省即生产口径; 测试可注入小 TTL/小上限验证缓存边界。
 */
export interface TelegramChannelOptions {
  /** 允许集缓存 TTL(ms), 缺省 5 分钟 */
  allowedReactionsCacheTtlMs?: number
  /** 允许集缓存条目上限(会话数), 缺省 64 */
  allowedReactionsCacheLimit?: number
}

export class TelegramChannel implements Channel {
  public readonly id: string
  /** 【inc-292】逐块断点续投 —— chunkForChannelLimit 为确定性输出, 同文重分块块边界一致, 跳过位置可信 */
  readonly supportsChunkResume = true
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private handlers: MessageHandler[] = []
  /** 【inc-307】入站反应事件订阅链 + 有界留痕台账(FIFO 上限 TELEGRAM_REACTION_LEDGER_LIMIT) */
  private reactionHandlers: Array<(ev: ChannelInboundReactionEvent) => void> = []
  private reactionLedger: ChannelInboundReactionEvent[] = []

  private allowedReactionCache: TelegramAllowedReactionCache

  constructor(id: string = 'telegram-main', opts: TelegramChannelOptions = {}) {
    this.id = id
    this.allowedReactionCache = new TelegramAllowedReactionCache(
      opts.allowedReactionsCacheTtlMs,
      opts.allowedReactionsCacheLimit,
    )
  }

  /** 当前生效的 API 根地址（Poller 与 UI 测试可读取） */
  getApiBase(): string {
    return resolveTelegramApiBase(this.configStore.get('im-telegram'))
  }

  private requireConfig(): { config: IMConfig; apiBase: string; botToken: string } {
    const config = this.configStore.get('im-telegram')
    if (!config?.enabled) throw new Error('TelegramChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('TelegramChannel: 缺少 botToken')
    return { config, apiBase: resolveTelegramApiBase(config), botToken: config.botToken }
  }

  /**
   * 出站发送：文本按 Telegram 4000 码点分块（Bot API 硬限 4096，见 MessageChunker），
   * 顺序逐块发送；任一块失败即抛出 ChunkSendError（携带已发块数/总块数，不发布成功事件）。空文本不产生请求。
   */
  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const { apiBase, botToken } = this.requireConfig()
    const chunks = chunkForChannelLimit(msg.text ?? '', TELEGRAM_TEXT_CHUNK_LIMIT)
    // 【inc-255】引用回复(openclaw buildTelegramThreadReplyParams legacy 路径等价):
    // replyToMessageId 严格归一(非法值诚实丢弃 → 正常发送); 回复参照仅挂首块
    // (first-chunk-only 纪律, Discord sendDiscordChunks 直接证据); allow_sending_without_reply=true =
    // Telegram 原生撤回回落(与飞书族撤回 → 直发回落纪律同构, 取证见 ReplyReference)。
    // 【inc-279】原生引用面(openclaw native-quote.ts + reply-parameters.ts 等价):
    // 引用文本存在 → reply_parameters(message_id + quote + quote_position + allow_sending_without_reply);
    // 无引用 → legacy 参照(纪律不变); 引用被拒(quote not found / QUOTE_TEXT_INVALID)→
    // 回落 legacy 参照重试一次, 回复目标不因引用被拒而丢弃(withTelegramNativeQuoteFallback 等价)。
    const replyToId = normalizeTelegramReplyToMessageId(msg.replyToMessageId)
    // 【inc-288】平台回执全集(openclaw MessageReceipt.platformMessageIds 等价): 捕获逐块 message_id ——
    // sendMessage 返回 Message 对象(message_id 数值), 回执面回报逐块 id(字符串形态);
    // 原生引用回落路径同样捕获(回执面与回复路径独立); 缺位 id 诚实过滤(无身份不编造)。
    const chunkMessageIds: (string | undefined)[] = []
    // 【inc-292】逐块断点续投: 重投时前 N 块已证明投递 → 跳过不重发; 回复锚首块挂附纪律自然满足
    // (锚已随首块投递, 续投块不再挂附, 不产生重复锚)。
    const resumeFrom = normalizeResumeAfterChunks(msg.resumeAfterChunks)
    await sendChunksSequentially(chunks, async (chunk, index) => {
      const body: Record<string, unknown> = { chat_id: msg.to, text: chunk }
      if (index === 0 && replyToId != null) {
        Object.assign(
          body,
          buildTelegramReplyParameters({
            replyToMessageId: replyToId,
            replyQuoteText: msg.replyQuoteText,
            replyQuotePosition: msg.replyQuotePosition,
          }),
        )
      }
      if (body.reply_parameters != null) {
        const outcome = await withTelegramNativeQuoteFallback<{ message_id?: number }>({
          label: 'telegram sendMessage',
          requestParams: body,
          request: (params) => callTelegramApi(apiBase, botToken, 'sendMessage', { body: params }),
          onFallback: (err) =>
            this.log.warn('TelegramChannel: 原生引用被拒, 回落 legacy 回复参照重试: ' + String(err)),
        })
        // 【inc-288】回执捕获(回落路径同样回报): 逐块 message_id。
        // 【inc-291】返回捕获 id → sendChunksSequentially 收集入部分失败证据 sentChunkIds。
        if (typeof outcome.result?.message_id === 'number') {
          const sentId = String(outcome.result.message_id)
          chunkMessageIds[index] = sentId
          return sentId
        }
        return
      }
      const sent = await callTelegramApi<{ message_id?: number }>(apiBase, botToken, 'sendMessage', { body })
      // 【inc-288】回执捕获: 逐块 message_id(常规路径)。
      // 【inc-291】返回捕获 id → 部分失败错误携带 sentChunkIds(块级证据)。
      if (typeof sent?.message_id === 'number') {
        const sentId = String(sent.message_id)
        chunkMessageIds[index] = sentId
        return sentId
      }
      return
    }, { resumeAfterChunks: resumeFrom })
    void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'TelegramChannel')
    this.log.info(`TelegramChannel: 消息已发送到 ${msg.to}`)
    // 【inc-288】回执: 返回逐块捕获的平台 id 全集(全部缺位 → 如实 undefined, 无身份不回执)。
    const platformMessageIds = chunkMessageIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    return platformMessageIds.length ? { platformMessageIds } : undefined
  }

  /**
   * 输入状态指示器(inc-243): sendChatAction typing —— 平台指示器约 5 秒过期(openclaw
   * chat-action-timing.ts 实取常量 4s 刷新纪律), keepalive 刷新由 TypingIndicator 统一治理。
   * stop 为 no-op: Telegram 无 typing 停止原语, 指示器自然过期。未配置时抛错(控制器跳闸纪律如实)。
   */
  async typing(action: 'start' | 'stop', ref: string): Promise<void> {
    if (action === 'stop') return
    const { apiBase, botToken } = this.requireConfig()
    await callTelegramApi(apiBase, botToken, 'sendChatAction', {
      body: { chat_id: ref, action: 'typing' },
    })
  }
  /**
   * 消息反应(inc-244 → inc-296): setMessageReaction —— 跨实现取证(openclaw reactMessageTelegram, send-actions.ts 实取)。
   * add → reaction: [{type:emoji, emoji}]; 纯数字 emoji → [{type:custom_emoji, custom_emoji_id}]
   * (inc-296, openclaw /^\d+$/ 数字判别纪律等价); remove → reaction: [] —— Telegram 无逐 emoji 移除原语,
   * 空列表整体清除(语义差异如实声明)。未配置抛错(调用方句柄失败纪律如实)。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const { apiBase, botToken } = this.requireConfig()
    const trimmed = ref.emoji.trim()
    const reaction = action === 'add' && trimmed
      ? /^\d+$/.test(trimmed)
        ? [{ type: 'custom_emoji', custom_emoji_id: trimmed }]
        : [{ type: 'emoji', emoji: trimmed }]
      : []
    await callTelegramApi(apiBase, botToken, 'setMessageReaction', {
      body: { chat_id: ref.chatRef, message_id: ref.messageRef, reaction },
    })
  }
  /**
   * 消息编辑(inc-302, openclaw send-edit.ts editMessageTelegram 族原语融合等价): editMessageText。
   * messageRef 数字校验(Telegram 消息 id 为数字, 非法即抛); 空 text 抛; 平台错误如实透传(callTelegramApi envelope 纪律)。
   */
  async editMessage(params: { chatRef: string; messageRef: string; text: string }): Promise<void> {
    const { apiBase, botToken } = this.requireConfig()
    if (!/^\d+$/.test(params.messageRef)) throw new Error('TelegramChannel: messageRef 需为数字消息 id')
    if (!params.text) throw new Error('TelegramChannel: editMessage 需要非空 text')
    await callTelegramApi(apiBase, botToken, 'editMessageText', {
      body: { chat_id: params.chatRef, message_id: Number(params.messageRef), text: params.text },
    })
  }
  /**
   * 消息删除(inc-302): deleteMessage —— 不可逆(消费面确认门禁); messageRef 数字校验; 平台错误如实透传。
   */
  async deleteMessage(params: { chatRef: string; messageRef: string }): Promise<void> {
    const { apiBase, botToken } = this.requireConfig()
    if (!/^\d+$/.test(params.messageRef)) throw new Error('TelegramChannel: messageRef 需为数字消息 id')
    await callTelegramApi(apiBase, botToken, 'deleteMessage', {
      body: { chat_id: params.chatRef, message_id: Number(params.messageRef) },
    })
  }
  /**
   * 置顶/取消置顶(inc-302, openclaw delivery.pin.ts pinChatMessage 融合等价):
   * pinChatMessage 携 disable_notification(静默置顶, openclaw notify 缺省关等价); unpinChatMessage 无该参数(如实)。
   */
  async setPinned(params: { chatRef: string; messageRef: string; pinned: boolean }): Promise<void> {
    const { apiBase, botToken } = this.requireConfig()
    if (!/^\d+$/.test(params.messageRef)) throw new Error('TelegramChannel: messageRef 需为数字消息 id')
    const messageId = Number(params.messageRef)
    if (params.pinned) {
      await callTelegramApi(apiBase, botToken, 'pinChatMessage', {
        body: { chat_id: params.chatRef, message_id: messageId, disable_notification: true },
      })
    } else {
      await callTelegramApi(apiBase, botToken, 'unpinChatMessage', {
        body: { chat_id: params.chatRef, message_id: messageId },
      })
    }
  }
  /**
   * 会话允许反应预取(inc-295 → inc-297, openclaw resolveTelegramAllowedReactions 融合等价:
   * 消息上下文快照优先(见 seedAllowedReactionsFromChat) + getChat 回落 + 跨消息有界 TTL 缓存):
   * 先查本进程缓存(命中即免平台往返); 未命中 getChat(chat_id) → available_reactions 逐项归一
   * (TelegramReactionEmoji 73 枚支持表 + 变体选择符剥离)后入缓存。
   * 缓存纪律(inc-297): 平台回报与平台未回报(undefined = 未知)均入缓存(TTL 内无谓重试无意义);
   * getChat 抛错不入缓存(平台事实如实透传, 下次调用重试); TTL 缺省 5 分钟(会话管理员配置变更陈旧度上界)。
   * 平台未回报 available_reactions → undefined(未知不编造); getChat 失败抛错(平台事实如实透传)。
   */
  async allowedReactions(chatRef: string): Promise<readonly string[] | undefined> {
    const cached = this.allowedReactionCache.get(chatRef)
    if (cached) return cached.allowed
    const { apiBase, botToken } = this.requireConfig()
    const chat = await callTelegramApi<Record<string, unknown>>(apiBase, botToken, 'getChat', {
      body: { chat_id: chatRef },
    })
    const allowed = extractTelegramAllowedReactionEmoji(chat)
    this.allowedReactionCache.put(chatRef, allowed)
    return allowed
  }
  /**
   * 消息上下文快照种子(inc-297, openclaw resolveTelegramAllowedReactions chat 参数消息上下文优先路径等价):
   * 入站消息 chat 对象若平台回报 available_reactions → 直接入缓存, 后续该会话预取免 getChat。
   * 平台未回报(extract undefined) → 跳过(不编造); 种子为机会路径 —— 消息上下文 chat 字段缺位是常态,
   * getChat 回落即事实来源(与 openclaw 双路径纪律一致)。
   */
  seedAllowedReactionsFromChat(chatRef: string, chat: unknown): void {
    const allowed = extractTelegramAllowedReactionEmoji(chat)
    if (allowed !== undefined) this.allowedReactionCache.put(chatRef, allowed)
  }
  onMessage(handler: MessageHandler): Disposable {
    this.handlers.push(handler)
    return {
      dispose: () => {
        const i = this.handlers.indexOf(handler)
        if (i >= 0) this.handlers.splice(i, 1)
      },
    }
  }

  /**
   * 入站注入点：TelegramPoller 拿到 getUpdates 结果后走这里，
   * 进入 ChannelRouter.register 注册的 handler 链（→ IMMessageRouter → EventBus）。
   * 保留同名方法以兼容既有单测的测试注入。
   */
  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) void h(msg)
  }

  /** 【inc-307】入站反应事件订阅(openclaw message_reaction 绑定消费面等价) */
  onInboundReaction(handler: (ev: ChannelInboundReactionEvent) => void): Disposable {
    this.reactionHandlers.push(handler)
    return {
      dispose: () => {
        const i = this.reactionHandlers.indexOf(handler)
        if (i >= 0) this.reactionHandlers.splice(i, 1)
      },
    }
  }

  /**
   * 【inc-307】入站注入点: TelegramPoller 将 message_reaction 更新映射后走这里 → 订阅链 + 有界留痕。
   * 订阅回调错误非致命(不阻断留痕与其他订阅者)。
   */
  __pushReactionEvent(ev: ChannelInboundReactionEvent): void {
    this.reactionLedger.push(ev)
    if (this.reactionLedger.length > TELEGRAM_REACTION_LEDGER_LIMIT) {
      this.reactionLedger.splice(0, this.reactionLedger.length - TELEGRAM_REACTION_LEDGER_LIMIT)
    }
    for (const h of this.reactionHandlers) {
      try {
        h(ev)
      } catch {
        // 非致命: 单订阅者失败不影响留痕与其他订阅者
      }
    }
  }

  /** 【inc-307】近期入站反应事件留痕(IPC 读取面) —— 进程内存台账, 重启即失(如实声明)。 */
  recentReactionEvents(limit?: number): readonly ChannelInboundReactionEvent[] {
    const n =
      typeof limit === 'number' && Number.isInteger(limit) && limit > 0
        ? Math.min(limit, this.reactionLedger.length)
        : this.reactionLedger.length
    return this.reactionLedger.slice(-n)
  }

  async healthCheck(): Promise<ChannelHealth> {
    let creds: { apiBase: string; botToken: string }
    try {
      const r = this.requireConfig()
      creds = { apiBase: r.apiBase, botToken: r.botToken }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
    const start = Date.now()
    try {
      await callTelegramApi<{ username?: string }>(creds.apiBase, creds.botToken, 'getMe')
      return { healthy: true, latencyMs: Date.now() - start }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }
}
