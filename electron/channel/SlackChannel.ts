/**
 * New World - Channel / SlackChannel (W8)
 *
 * Slack Web API(真实 fetch 实现)。
 * 发消息: https://slack.com/api/chat.postMessage
 * 健康检查: https://slack.com/api/auth.test
 * 配置: IMConfigStore['im-slack'].botToken(xoxb-...)
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { chunkForChannelLimit, sendChunksSequentially, normalizeResumeAfterChunks, SLACK_TEXT_CHUNK_LIMIT } from './MessageChunker'
import { normalizeSlackThreadTs } from './ReplyReference'
import { recordSlackThreadParticipation } from './SlackThreadParticipation'
import { randomUUID } from 'node:crypto'
import { classifyDeliveryCertainty } from './DeliveryCertainty'
import {
  withSlackDeliveryMetadata,
  reconcileUnknownSlackSend,
  SLACK_RECONCILE_REQUEST_TIMEOUT_MS,
  type SlackConversationLookupQuery,
  type SlackConversationLookupResponse,
} from './SlackDeliveryReconcile'

import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelReactionRef,
  ChannelSendReceipt,
  ChannelPinnedMessage,
  ChannelInboundReactionEvent,
  ChannelInboundPinEvent,
} from '../contracts/types'
import { InboundReactionLedger } from './InboundReactionLedger'
import { InboundReactionLedgerStore } from './InboundReactionLedgerStore'
import { InboundPinLedger } from './InboundPinLedger'
import { InboundPinLedgerStore } from './InboundPinLedgerStore'

/**
 * 【inc-246】Slack emoji shortcode 映射(openclaw extensions/slack/src/actions.ts SLACK_EMOJI_SHORTNAME_BY_GLYPH 等价)。
 * Slack reactions.add/remove 只收 shortcode 名, 永不收原始 Unicode 字形 —— 映射常见项使反应不被静默丢弃;
 * 未知字形原样透传(无回归)。肤色修饰符剥离后按 shortname::skin-tone-N 组合(openclaw 同)。
 */
const SLACK_EMOJI_SKIN_TONE_MODIFIER_RE = /[\u{1F3FB}-\u{1F3FF}]/u
const SLACK_EMOJI_VARIATION_SELECTOR_RE = /[\uFE0E\uFE0F]/g
const SLACK_EMOJI_SKIN_TONE_BY_MODIFIER = new Map([
  ['🏻', 2],
  ['🏼', 3],
  ['🏽', 4],
  ['🏾', 5],
  ['🏿', 6],
])
const SLACK_EMOJI_SHORTNAME_BY_GLYPH = new Map([
  ['✅', 'white_check_mark'],
  ['❌', 'x'],
  ['👍', 'thumbsup'],
  ['👎', 'thumbsdown'],
  ['🎉', 'tada'],
  ['❤', 'heart'],
  ['😄', 'smile'],
  ['😂', 'joy'],
  ['🚀', 'rocket'],
  ['👀', 'eyes'],
  ['🙏', 'pray'],
  ['🔥', 'fire'],
  ['🞯', '100'],
  ['⚠', 'warning'],
  ['➕', 'heavy_plus_sign'],
  ['➖', 'heavy_minus_sign'],
  ['🤔', 'thinking_face'],
  ['👨‍💻', 'male-technologist'],
  ['👨💻', 'male-technologist'],
  ['👩‍💻', 'female-technologist'],
  ['⚡', 'zap'],
  ['🌐', 'globe_with_meridians'],
  ['😱', 'scream'],
  ['🥱', 'yawning_face'],
  ['😨', 'fearful'],
  ['⏳', 'hourglass_flowing_sand'],
  ['✍', 'writing_hand'],
  ['🗜', 'compression'],
  ['🧠', 'brain'],
  ['🛠', 'hammer_and_wrench'],
  ['💻', 'computer'],
])

/** openclaw normalizeSlackEmojiName 等价: 去冒号/剥肤色修饰/剥变化选择符/字形→shortcode 映射; 空 → 抛错 */
function normalizeSlackEmojiName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('SlackChannel: reaction 需要非空 emoji')
  const withoutColons = trimmed.replace(/^:+|:+$/g, '')
  const modifier = withoutColons.match(SLACK_EMOJI_SKIN_TONE_MODIFIER_RE)?.[0]
  const glyphKey = withoutColons
    .replace(SLACK_EMOJI_SKIN_TONE_MODIFIER_RE, '')
    .replace(SLACK_EMOJI_VARIATION_SELECTOR_RE, '')
  const shortname = SLACK_EMOJI_SHORTNAME_BY_GLYPH.get(glyphKey)
  const skinTone = modifier ? SLACK_EMOJI_SKIN_TONE_BY_MODIFIER.get(modifier) : undefined
  if (!shortname || !skinTone) return shortname ?? withoutColons
  return shortname + '::skin-tone-' + skinTone
}
/** 对账扫描 fetch(inc-280, openclaw scanSlackConversationForDelivery IO 等价):
 * 线程作用域 → conversations.replies, 通道作用域 → conversations.history;
 * 10s 硬超时(有界纪律); envelope ok:false / 非 2xx → 抛错(对账入口 catch → unresolved)。 */
async function performSlackReconcileLookup(
  query: SlackConversationLookupQuery,
  botToken: string,
): Promise<SlackConversationLookupResponse> {
  const method = query.ts != null ? 'conversations.replies' : 'conversations.history'
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), SLACK_RECONCILE_REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch('https://slack.com/api/' + method, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: 'Bearer ' + botToken,
      },
      body: JSON.stringify(query),
      signal: ctrl.signal,
    })
    const data = (await res.json().catch(() => ({}))) as SlackConversationLookupResponse
    if (!res.ok || data.ok === false) {
      throw new Error('SlackChannel: ' + (data.error ?? 'HTTP ' + res.status))
    }
    return data
  } finally {
    clearTimeout(timer)
  }
}

export class SlackChannel implements Channel {
  /** 【inc-292】逐块断点续投 —— chunkForChannelLimit 确定性输出, 同文重分块块边界一致 */
  readonly supportsChunkResume = true
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private handlers: MessageHandler[] = []
  /** 【inc-309 → inc-311】入站反应事件订阅链 + 有界留痕台账(共享 InboundReactionLedger + 持久化快照, 通道专属文件) */
  private reactionLedgerBox: InboundReactionLedger
  /** 【inc-316】入站置顶事件订阅链 + 有界留痕台账(共享 InboundPinLedger + 持久化快照, 通道专属文件) */
  private pinLedgerBox: InboundPinLedger

  constructor(id: string = 'slack-main') {
    this.id = id
    // 【inc-311】留痕持久化接线(通道专属文件; store 内部已收口失败非致命)
    this.reactionLedgerBox = new InboundReactionLedger({
      store: new InboundReactionLedgerStore(InboundReactionLedgerStore.defaultPath(id)),
    })
    // 【inc-316】置顶事件留痕持久化接线(通道专属文件; store 内部已收口失败非致命)
    this.pinLedgerBox = new InboundPinLedger({
      store: new InboundPinLedgerStore(InboundPinLedgerStore.defaultPath(id)),
    })
  }

  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled) throw new Error('SlackChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('SlackChannel: 缺少 botToken')
    const botToken = config.botToken
    // inc-235: 出站分块发送 —— Slack 官方硬限 40000 字符(超过截断 + message_truncated 警告)/
    // 推荐值 4000 / openclaw SLACK_TEXT_LIMIT = 8000(extensions/slack/src/limits.ts);
    // inc-236: 顺序发送走 sendChunksSequentially —— 中途失败抛 ChunkSendError 携带已发块数/总块数。
    const chunks = chunkForChannelLimit(msg.text ?? '', SLACK_TEXT_CHUNK_LIMIT)
    // 【inc-255】引用回复(openclaw thread-ts.ts 等价): thread_ts = 父消息 ts(Slack 消息 id 即 ts 本身,
    // 接收端已接线 String(event.ts)); trim + /^\d+\.\d+$/ 归一, 非法值诚实丢弃 → 正常发送; 仅挂首块。
    // 偏离如实声明: 父消息已删场景无回落(官方错误码未取证, 失败如实抛错, 留 backlog);
    // replyToMode 'off'|'first'|'thread' 配置面未接(字段本身 opt-in, 取证见 ReplyReference)。
    // 【inc-260】线程锚点优先(openclaw resolveSlackReplyThreadTs threadId ?? replyToId 等价):
    // 入站 threadId(线程根 ts)优先于 replyToMessageId(父消息 ts)—— 线程内回复钉住根 ts, 直发回复钉住父 ts。
    const threadTs = normalizeSlackThreadTs(msg.threadId) ?? normalizeSlackThreadTs(msg.replyToMessageId)
    // 【inc-280】投递身份(openclaw queueId 等价 —— 本项目单进程直接发送模型:
    // 每次 send() 内 randomUUID(), 通道内部事实不入 ChannelMessage 契约;
    // 对账标记 = sha256(identity) 公开, 签名密钥 = 原始 identity 秘密(openclaw 同构分离)。
    // 【inc-283】跨尝试身份复用(openclaw deliveryIntentId/queueId 稳定复用 + reusePendingDeliveryIntent 等价):
    // 重投回放携带台账投递身份(ChannelMessage.deliveryIdentity, opt-in 消费) → 复用为本次尝试身份,
    // 多次尝试的标记同身份可被扫描侧合并对账; 空白/缺位 → 诚实回落本次随机身份。
    const reusedIdentity = typeof msg.deliveryIdentity === 'string' ? msg.deliveryIdentity.trim() : ''
    const identity = reusedIdentity || randomUUID()
    const sentAt = Date.now()
    // 【inc-288】平台回执全集(openclaw MessageReceipt.platformMessageIds 等价): 捕获逐块 ts ——
    // Slack 消息 id 即 ts 本身; 多块发送回报全部块 id(主 id = platformMessageIds[0]);
    // 对账证明路径以表对账裁决 messageId 为准(平台事实); 响应缺 ts → 如实 undefined。
    const chunkTsList: (string | undefined)[] = []
    // 【inc-292】逐块断点续投: 重投时前 N 块已证明投递 → 跳过不重发; thread_ts 首块纪律自然满足
    // (线程锚已随首块投递, 续投块不再挂附)。partIndex/partCount 投递元数据仍按原始块位置(证据口径不变)。
    const resumeFrom = normalizeResumeAfterChunks(msg.resumeAfterChunks)
    try {
      await sendChunksSequentially(chunks, async (chunk, index) => {
        const metadata = withSlackDeliveryMetadata(undefined, {
          identity,
          channelId: msg.to,
          threadTs,
          partIndex: index,
          partCount: chunks.length,
        })
        const res = await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${config.botToken}`,
          },
          body: JSON.stringify({
            channel: msg.to,
            text: chunk,
            ...(index === 0 && threadTs ? { thread_ts: threadTs } : {}),
            ...(metadata ? { metadata } : {}),
          }),
        })
        const data = (await res.json()) as { ok?: boolean; error?: string; ts?: string }
        if (!res.ok || !data.ok) {
          throw new Error(`SlackChannel: ${data.error ?? 'HTTP ' + res.status}`)
        }
        // 【inc-288】回执捕获: Slack chat.postMessage 成功响应携 ts(消息 id 即 ts), 逐块捕获。
        // 【inc-291】返回捕获 ts → 部分失败错误携带 sentChunkIds(块级证据; 对账路径同样受益)。
        if (typeof data.ts === 'string' && data.ts.trim()) {
          const sentTs = data.ts.trim()
          chunkTsList[index] = sentTs
          return sentTs
        }
        return
      }, { resumeAfterChunks: resumeFrom })
    } catch (err) {
      // 【inc-282】台账携带投递身份: 本次尝试身份随错误对象抛出(openclaw queueId 跨重试稳定等价 ——
      // 单进程模型无队列层, 身份经台账失败记录携带跨尝试, 供重投前对账门查询)。Error 与 ChunkSendError 均适用。
      const errObj = err as { deliveryIdentity?: string }
      if (!errObj.deliveryIdentity) errObj.deliveryIdentity = identity
      // 【inc-280】未知发送对账(openclaw delivery-queue-reconciliation.ts + send.ts 对账融合等价):
      // 歧义失败(投递确定性 != definitely-not-delivered, inc-241 分类器单一真源)→
      // 扫描会话历史对账持久投递标记; 证明已发 → 视为成功(事实已在平台, 不制造假失败,
      // 人工重投无重复投递风险); unresolved → 抛出原错误(既有行为); 对账过程自身一律非致命。
      if (classifyDeliveryCertainty(err).certainty !== 'definitely-not-delivered') {
        try {
          const verdict = await reconcileUnknownSlackSend({
            lookup: (query) => performSlackReconcileLookup(query, botToken),
            identity,
            channelId: msg.to,
            ...(threadTs ? { threadTs } : {}),
            sentAt,
          })
          if (verdict.status === 'sent') {
            this.log.warn('SlackChannel: 未知发送失败经历史对账证明已投递, 按已发送处理: ' + verdict.messageId)
            if (threadTs) recordSlackThreadParticipation(msg.to, threadTs)
            void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'SlackChannel')
            this.log.info('SlackChannel: 消息已发送到 ' + msg.to + '(对账证明已投递)')
            // 【inc-288】回执: 对账证明已投递 → 表对账裁决 messageId 即平台事实(单消息回执)。
            return { platformMessageIds: [verdict.messageId] }
          }
          this.log.warn('SlackChannel: 未知发送对账未决(' + verdict.error + '), 保持原失败')
        } catch (reconcileErr) {
          this.log.warn('SlackChannel: 未知发送对账异常(非致命): ' + String(reconcileErr))
        }
      }
      throw err
    }
    // 【inc-260】线程参与记录(openclaw sent-thread-cache.ts recordSlackThreadParticipation 等价):
    // 成功投递且处于线程(thread_ts 可解析)→ 记录参与, 同线程后续消息免 @提及(bot_thread_participant 证据)。
    if (threadTs) recordSlackThreadParticipation(msg.to, threadTs)
    void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'SlackChannel')
    this.log.info(`SlackChannel: 消息已发送到 ${msg.to}`)
    // 【inc-288】回执: 返回逐块捕获的平台 id 全集(全部缺位 → 如实 undefined, 无身份不回执)。
    const platformMessageIds = chunkTsList.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    return platformMessageIds.length ? { platformMessageIds } : undefined
  }

  /**
   * 未知发送对账（inc-282, openclaw delivery-queue-recovery 重投前对账门等价）: 以台账持久化的投递身份
   * 对账上一次尝试的发送是否已实际到达平台。inc-280 通道内联对账覆盖同尝试; 本钩子覆盖跨尝试人工重投 ——
   * 单进程模型无队列层（身份为 send 内事实, 尝试结束即不再保留), 台账失败记录把身份携带回来,
   * 此为台账携带身份的融合形态。配置调用时读取(token 变更即生效); 对账异常抛错, 调用方非致命治理。
   */
  async reconcileUnknownSend(params: {
    deliveryIdentity: string
    channelId: string
    threadTs?: string
    sentAt: number
  }): Promise<{ status: 'sent'; messageId: string; duplicated?: boolean } | { status: 'unresolved'; error: string }> {
    const config = this.configStore.get('im-slack')
    if (!config?.botToken) {
      return { status: 'unresolved', error: 'SlackChannel: 缺少 botToken, 无法对账' }
    }
    return reconcileUnknownSlackSend({
      lookup: (query) => performSlackReconcileLookup(query, config.botToken ?? ''),
      identity: params.deliveryIdentity,
      channelId: params.channelId,
      ...(params.threadTs ? { threadTs: params.threadTs } : {}),
      sentAt: params.sentAt,
    })
  }

  /**
   * 消息反应(inc-246): reactions.add / reactions.remove —— openclaw extensions/slack/src/actions.ts 取证等价。
   * Slack 只收 shortcode 名(openclaw SLACK_EMOJI_SHORTNAME_BY_GLYPH 映射, 👀 → eyes);
   * 幂等纪律(openclaw createSlackReactionUpdater 等价): add 遇 already_reacted / remove 遇 no_reaction 视为无操作,
   * 其余 envelope ok:false 与非 2xx 如实抛错(调用方句柄失败纪律); 未配置抛错。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled) throw new Error('SlackChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('SlackChannel: 缺少 botToken')
    const name = normalizeSlackEmojiName(ref.emoji)
    const method = action === 'add' ? 'add' : 'remove'
    const res = await fetch('https://slack.com/api/reactions.' + method, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${config.botToken}`,
      },
      body: JSON.stringify({ channel: ref.chatRef, timestamp: ref.messageRef, name }),
    })
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
    if (!res.ok) throw new Error('SlackChannel: HTTP ' + res.status)
    if (!data.ok) {
      // openclaw 幂等纪律: 仅本方法的 unchangedError 视为无操作, 其余如实抛错
      const unchanged = action === 'add' ? 'already_reacted' : 'no_reaction'
      if (data.error === unchanged) return
      throw new Error('SlackChannel: ' + (data.error ?? 'unknown error'))
    }
  }

  /**
   * Slack Web API 公共调用面(inc-304): POST https://slack.com/api/{method} + Bearer 鉴权 + JSON body。
   * 非 2xx 抛错; envelope ok:false 抛错(与 reaction 同纪律 —— 消息动作面无幂等无操作码, 平台事实如实透传)。
   */
  private async slackApiCall(method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled) throw new Error('SlackChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('SlackChannel: 缺少 botToken')
    const res = await fetch('https://slack.com/api/' + method, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: 'Bearer ' + config.botToken,
      },
      body: JSON.stringify(body),
    })
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown> & { ok?: boolean; error?: string }
    if (!res.ok) throw new Error('SlackChannel: HTTP ' + res.status)
    if (!payload.ok) throw new Error('SlackChannel: ' + (payload.error ?? 'unknown error'))
    return payload
  }

  /**
   * 消息编辑(inc-304, openclaw applySlackMessageEdit 融合等价): chat.update {channel, ts, text}。
   * messageRef = Slack ts; 空 text 抛; openclaw blocks/native data 回落面未融合(偏离声明, backlog)。
   */
  async editMessage(params: { chatRef: string; messageRef: string; text: string }): Promise<void> {
    if (!params.text || !params.text.trim()) throw new Error('SlackChannel: editMessage 需要非空 text')
    await this.slackApiCall('chat.update', { channel: params.chatRef, ts: params.messageRef, text: params.text })
  }

  /**
   * 消息删除(inc-304, openclaw deleteSlackMessage 融合等价): chat.delete {channel, ts}。
   * 不可逆(消费面确认门禁); message_not_found 等 envelope 错误如实透传(不吞, 平台事实可见性优先)。
   */
  async deleteMessage(params: { chatRef: string; messageRef: string }): Promise<void> {
    await this.slackApiCall('chat.delete', { channel: params.chatRef, ts: params.messageRef })
  }

  /**
   * 置顶/取消置顶(inc-304, openclaw createSlackPinUpdater 融合等价):
   * pins.add / pins.remove {channel, ts}(messageRef = ts)。
   */
  async setPinned(params: { chatRef: string; messageRef: string; pinned: boolean }): Promise<void> {
    await this.slackApiCall(params.pinned ? 'pins.add' : 'pins.remove', { channel: params.chatRef, ts: params.messageRef })
  }

  /**
   * 置顶存量盘点(inc-306, openclaw listSlackPins 融合等价, actions.ts 取证):
   * pins.list {channel} → items[] 映射: messageRef = message.ts(回落 thread_ts), pinnedBy = pinned_by,
   * pinnedAtMs = pinned_ts 秒 × 1000(缺位如实不编造)。items 非数组 → [](诚实空集); 无 ts 条目跳过;
   * 未配置 / envelope ok:false 抛错透传(slackApiCall 同纪律)。
   */
  async listPinnedMessages(params: { chatRef: string }): Promise<readonly ChannelPinnedMessage[]> {
    const payload = await this.slackApiCall('pins.list', { channel: params.chatRef })
    const items = Array.isArray(payload.items) ? payload.items : []
    const out: ChannelPinnedMessage[] = []
    for (const item of items) {
      if (item === null || typeof item !== 'object') continue
      const it = item as { message?: unknown; pinned_by?: unknown; pinned_ts?: unknown }
      const message = (typeof it.message === 'object' && it.message !== null ? it.message : {}) as { ts?: unknown; thread_ts?: unknown }
      const messageRef = typeof message.ts === 'string' && message.ts ? message.ts : typeof message.thread_ts === 'string' ? message.thread_ts : ''
      if (!messageRef) continue
      const entry: ChannelPinnedMessage = { messageRef }
      if (typeof it.pinned_by === 'string' && it.pinned_by) entry.pinnedBy = it.pinned_by
      const pinnedTs = typeof it.pinned_ts === 'number' ? it.pinned_ts : typeof it.pinned_ts === 'string' && /^\d+(\.\d+)?$/.test(it.pinned_ts) ? Number(it.pinned_ts) : Number.NaN
      if (Number.isFinite(pinnedTs)) entry.pinnedAtMs = Math.round(pinnedTs * 1000)
      out.push(entry)
    }
    return out
  }

  onMessage(handler: MessageHandler): Disposable {
    this.handlers.push(handler)
    return { dispose: () => { const i = this.handlers.indexOf(handler); if (i >= 0) this.handlers.splice(i, 1) } }
  }

  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) void h(msg)
  }

  /** 【inc-309】入站反应事件订阅(openclaw reaction_added/removed 消费面等价; 共享台账) */
  onInboundReaction(handler: (ev: ChannelInboundReactionEvent) => void): Disposable {
    return this.reactionLedgerBox.subscribe(handler)
  }

  /** 【inc-309】入站注入点: SlackSocketReceiver 将 reaction_added/removed 映射后走这里 → 订阅链 + 有界留痕。 */
  __pushReactionEvent(ev: ChannelInboundReactionEvent): void {
    this.reactionLedgerBox.push(ev)
  }

  /** 【inc-309 → inc-311】近期入站反应事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。 */
  recentReactionEvents(limit?: number): readonly ChannelInboundReactionEvent[] {
    return this.reactionLedgerBox.recent(limit)
  }

  /** 【inc-316】入站置顶事件订阅(openclaw pin_added/pin_removed 消费面等价; 共享台账) */
  onInboundPinEvent(handler: (ev: ChannelInboundPinEvent) => void): Disposable {
    return this.pinLedgerBox.subscribe(handler)
  }

  /** 【inc-316】入站注入点: SlackSocketReceiver 将 pin_added/pin_removed 映射后走这里 → 订阅链 + 有界留痕。 */
  __pushPinEvent(ev: ChannelInboundPinEvent): void {
    this.pinLedgerBox.push(ev)
  }

  /** 【inc-316】近期入站置顶事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。 */
  recentPinEvents(limit?: number): readonly ChannelInboundPinEvent[] {
    return this.pinLedgerBox.recent(limit)
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled || !config.botToken) return { healthy: false, error: 'not configured' }
    const start = Date.now()
    try {
      const res = await fetch('https://slack.com/api/auth.test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.botToken}` },
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; url?: string }
      if (!res.ok || !data.ok) return { healthy: false, error: data.error ?? `HTTP ${res.status}` }
      return { healthy: true, latencyMs: Date.now() - start }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }
}
