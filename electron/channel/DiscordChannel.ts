/**
 * New World - Channel / DiscordChannel (W8)
 *
 * Discord REST API(真实 fetch 实现)。msg.to = 频道(channel) id。
 * 发消息: https://discord.com/api/v10/channels/{channelId}/messages
 * 健康检查: https://discord.com/api/v10/users/@me
 * 配置: IMConfigStore['im-discord'].botToken
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import {
  chunkForChannelLimit,
  sendChunksSequentially,
  DISCORD_TEXT_CHUNK_LIMIT,
  DISCORD_SOFT_MAX_LINES,
  normalizeResumeAfterChunks,
} from './MessageChunker'
import { normalizeDiscordReplyMessageId } from './ReplyReference'
import { normalizeDiscordReactionEmoji } from './DiscordReactionEmoji'

/** 【inc-300】操作者明细拉取封顶(openclaw fetchReactionsDiscord 无封顶 N+1 的收束纪律 —— 成本可控如实声明):
 *  每 emoji 用户列表 limit 100(Discord API 上限同 openclaw), emoji 类型数封顶 8; 超出者 operators 缺位(诚实, 不截断谎称完整)。 */
const REACTION_OPERATOR_USER_LIMIT = 100
const REACTION_OPERATOR_MAX_EMOJIS = 8
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelReactionRef,
  ChannelReactionSummary,
  ChannelSendReceipt,
  ChannelPinnedMessage,
  ChannelInboundReactionEvent,
} from '../contracts/types'
import { InboundReactionLedger } from './InboundReactionLedger'
import { InboundReactionLedgerStore } from './InboundReactionLedgerStore'

export class DiscordChannel implements Channel {
  /** 【inc-292】逐块断点续投 —— chunkForChannelLimit 确定性输出, 同文重分块块边界一致 */
  readonly supportsChunkResume = true
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private handlers: MessageHandler[] = []
  /** 【inc-308 → inc-311】入站反应事件订阅链 + 有界留痕台账(共享 InboundReactionLedger + 持久化快照, 通道专属文件) */
  private reactionLedgerBox: InboundReactionLedger

  constructor(id: string = 'discord-main') {
    this.id = id
    // 【inc-311】留痕持久化接线(通道专属文件; store 内部已收口失败非致命)
    this.reactionLedgerBox = new InboundReactionLedger({
      store: new InboundReactionLedgerStore(InboundReactionLedgerStore.defaultPath(id)),
    })
  }

  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const url = `https://discord.com/api/v10/channels/${msg.to}/messages`
    // 出站分块：Discord content 官方上限 2000 + 软行数上限 17（对标 openclaw，见 MessageChunker）；
    // 顺序逐块发送（sendChunksSequentially），任一块失败即抛出 ChunkSendError（携带已发块数/总块数，
    // 不发布成功事件）。空文本不产生请求。
    const chunks = chunkForChannelLimit(msg.text ?? '', DISCORD_TEXT_CHUNK_LIMIT, {
      softMaxLines: DISCORD_SOFT_MAX_LINES,
    })
    // 【inc-255】引用回复(openclaw reply-reference.ts + sendDiscordChunks 首块纪律等价):
    // message_reference.message_id(snowflake 严格纯数字归一, number 形态 2^53 精度有损如实拒);
    // fail_if_not_exists=false 显式锁定优雅语义(默认值未取证 —— 参照目标已删则正常发送不带参照,
    // 等价 Telegram allow_sending_without_reply / 飞书撤回回落, 取证见 ReplyReference)。
    const replyRefId = normalizeDiscordReplyMessageId(msg.replyToMessageId)
    // 【inc-288】平台回执全集(openclaw createDiscordSendResult result.id 等价): Discord 成功响应即消息 JSON(id snowflake),
    // 逐块捕获平台 id; 缺位 → 如实 undefined。
    const chunkMessageIds: (string | undefined)[] = []
    // 【inc-292】逐块断点续投: 重投时前 N 块已证明投递 → 跳过不重发; message_reference 首块纪律自然满足。
    const resumeFrom = normalizeResumeAfterChunks(msg.resumeAfterChunks)
    await sendChunksSequentially(chunks, async (chunk, index) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${config.botToken}`,
        },
        body: JSON.stringify({
          content: chunk,
          ...(index === 0 && replyRefId != null
            ? { message_reference: { message_id: replyRefId, fail_if_not_exists: false } }
            : {}),
        }),
      })
      if (!res.ok) {
        const errText = await res.text()
        throw new Error(`DiscordChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
      }
      // 【inc-288】回执捕获: 成功响应体即消息 JSON(openclaw result.id 等价); 解析失败非致命(回执面不重于投递事实)。
      // 【inc-291】返回捕获 id → 部分失败错误携带 sentChunkIds(块级证据)。
      const data = (await res.json().catch(() => ({}))) as { id?: unknown }
      if (typeof data.id === 'string' && data.id.trim()) {
        const sentId = data.id.trim()
        chunkMessageIds[index] = sentId
        return sentId
      }
      return
    }, { resumeAfterChunks: resumeFrom })
    void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'DiscordChannel')
    this.log.info(`DiscordChannel: 消息已发送到 ${msg.to}`)
    // 【inc-288】回执: 返回逐块捕获的平台 id 全集(全部缺位 → 如实 undefined, 无身份不回执)。
    const platformMessageIds = chunkMessageIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    return platformMessageIds.length ? { platformMessageIds } : undefined
  }

  /**
   * 输入状态指示器(inc-243): POST /channels/{id}/typing(openclaw send.typing.ts 实取
   * Routes.channelTyping 等价)。平台指示器自然过期, stop 为 no-op; keepalive 刷新由
   * TypingIndicator 统一治理。未配置时抛错(控制器跳闸纪律如实)。
   */
  async typing(action: 'start' | 'stop', ref: string): Promise<void> {
    if (action === 'stop') return
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const url = `https://discord.com/api/v10/channels/${ref}/typing`
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bot ${config.botToken}` },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`DiscordChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
  }
  /**
   * 消息反应(inc-244 → inc-298): PUT/DELETE /channels/{ch}/messages/{msg}/reactions/{emoji}/@me
   * (openclaw send.reactions.ts createOwnMessageReaction/deleteOwnMessageReaction 等价取证)。
   * emoji 归一(inc-298, openclaw send.shared.ts normalizeReactionEmoji 融合等价):
   * 自定义表情显示形态 <a?:name:id> 解包为 name:id 标识符; 其余剥离变体选择符(U+FE0E/U+FE0F);
   * 编码在 URL 拼装处完成(模块纯函数, 偏离声明)。
   * add → PUT(204); remove → DELETE 该 emoji 自己的反应。未配置抛错; 非 2xx 抛错(调用方句柄失败纪律如实)。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const emoji = normalizeDiscordReactionEmoji(ref.emoji)
    if (!emoji) throw new Error('DiscordChannel: reaction 需要非空 emoji')
    const url = `https://discord.com/api/v10/channels/${ref.chatRef}/messages/${ref.messageRef}/reactions/${encodeURIComponent(emoji)}/@me`
    const res = await fetch(url, {
      method: action === 'add' ? 'PUT' : 'DELETE',
      headers: { Authorization: `Bot ${config.botToken}` },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`DiscordChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
  }
  /**
   * 消息反应读取原语(inc-299 → inc-300, openclaw fetchReactionsDiscord 融合等价, send.reactions.ts 取证):
   * GET /channels/{ch}/messages/{msg} → reactions[] → buildReactionIdentifier 等价标识符(自定义 → name:id, 标准 → name) + count。
   * inc-300: includeOperators opt-in → 逐 emoji GET reactions/{emoji}?limit=100(openclaw listMessageReactionUsers 等价),
   * operators = 用户明细(kind=user, name = username 或 username#discriminator, discriminator '0'/缺位只留 username —— openclaw tag 等价加新用户名口径)。
   * 封顶纪律(超越 openclaw 无封顶 N+1): emoji 类型数封顶 REACTION_OPERATOR_MAX_EMOJIS, 超出者 operators 缺位(诚实声明)。
   * 非数组 → [](诚实空集, 与 inc-295 纪律一致); 未配置 / HTTP 非 2xx / 用户列表非数组抛错(平台事实如实透传)。
   */
  async listMessageReactions(params: { chatRef: string; messageRef: string; includeOperators?: boolean }): Promise<readonly ChannelReactionSummary[]> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const res = await fetch(`https://discord.com/api/v10/channels/${params.chatRef}/messages/${params.messageRef}`, {
      headers: { Authorization: `Bot ${config.botToken}` },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`DiscordChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
    const data = (await res.json().catch(() => ({}))) as { reactions?: unknown }
    if (!Array.isArray(data.reactions)) return []
    const out: ChannelReactionSummary[] = []
    for (const reaction of data.reactions) {
      if (reaction === null || typeof reaction !== 'object') continue
      const r = reaction as { count?: unknown; emoji?: unknown }
      const emoji = (typeof r.emoji === 'object' && r.emoji !== null ? r.emoji : {}) as { id?: unknown; name?: unknown }
      const name = typeof emoji.name === 'string' ? emoji.name : ''
      const id = typeof emoji.id === 'string' ? emoji.id : ''
      const identifier = name && id ? name + ':' + id : name
      if (!identifier) continue
      const count = typeof r.count === 'number' && Number.isFinite(r.count) ? r.count : 0
      out.push({ emoji: identifier, count })
    }
    if (!params.includeOperators) return out
    // 【inc-300】操作者明细 opt-in(openclaw listMessageReactionUsers 融合等价, N+1 封顶消费)
    const detailCount = Math.min(out.length, REACTION_OPERATOR_MAX_EMOJIS)
    for (let i = 0; i < detailCount; i++) {
      const summary = out[i] as ChannelReactionSummary
      const res = await fetch(
        'https://discord.com/api/v10/channels/' + params.chatRef + '/messages/' + params.messageRef + '/reactions/' + encodeURIComponent(summary.emoji) + '?limit=' + REACTION_OPERATOR_USER_LIMIT,
        { headers: { Authorization: 'Bot ' + config.botToken } },
      )
      if (!res.ok) {
        const errText = await res.text()
        throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
      }
      const users = await res.json().catch(() => null)
      if (!Array.isArray(users)) throw new Error('DiscordChannel: reaction users 响应非数组')
      const operators: Array<{ id: string; kind: 'user'; name?: string }> = []
      for (const u of users) {
        if (u === null || typeof u !== 'object') continue
        const uu = u as { id?: unknown; username?: unknown; discriminator?: unknown }
        const id = typeof uu.id === 'string' ? uu.id : ''
        const username = typeof uu.username === 'string' ? uu.username : ''
        const discriminator = typeof uu.discriminator === 'string' ? uu.discriminator : ''
        const name = username ? (discriminator && discriminator !== '0' ? username + '#' + discriminator : username) : undefined
        operators.push(name === undefined ? { id, kind: 'user' } : { id, kind: 'user', name })
      }
      out[i] = { emoji: summary.emoji, count: summary.count, operators }
    }
    return out
  }
  /**
   * 移除本 bot 全部反应(inc-301, openclaw removeOwnReactionsDiscord 融合等价, send.reactions.ts 取证):
   * GET 消息 → reactions[] 中 me 标志为真的反应 → 标识符构造(name:id / name, 空标识跳过, 与 listMessageReactions 同源)
   * → 逐个 DELETE reactions/{emoji}/@me(本 bot 自己的反应)。
   * 偏离声明: openclaw Promise.all 并行删除, 我们顺序删除(无重试治理面下限流更稳, 如实声明);
   * 无 me 反应 → [](诚实空集, 不发 DELETE); HTTP 非 2xx 抛错透传(平台事实)。
   */
  async removeOwnMessageReactions(params: { chatRef: string; messageRef: string }): Promise<readonly string[]> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const res = await fetch('https://discord.com/api/v10/channels/' + params.chatRef + '/messages/' + params.messageRef, {
      headers: { Authorization: 'Bot ' + config.botToken },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
    const data = (await res.json().catch(() => ({}))) as { reactions?: unknown }
    if (!Array.isArray(data.reactions)) return []
    const identifiers: string[] = []
    for (const reaction of data.reactions) {
      if (reaction === null || typeof reaction !== 'object') continue
      const r = reaction as { me?: unknown; emoji?: unknown }
      if (r.me !== true) continue
      const emoji = (typeof r.emoji === 'object' && r.emoji !== null ? r.emoji : {}) as { id?: unknown; name?: unknown }
      const name = typeof emoji.name === 'string' ? emoji.name : ''
      const id = typeof emoji.id === 'string' ? emoji.id : ''
      const identifier = name && id ? name + ':' + id : name
      if (!identifier || identifiers.includes(identifier)) continue
      identifiers.push(identifier)
    }
    if (identifiers.length === 0) return []
    const removed: string[] = []
    for (const identifier of identifiers) {
      const del = await fetch('https://discord.com/api/v10/channels/' + params.chatRef + '/messages/' + params.messageRef + '/reactions/' + encodeURIComponent(identifier) + '/@me', {
        method: 'DELETE',
        headers: { Authorization: 'Bot ' + config.botToken },
      })
      if (!del.ok) {
        const errText = await del.text()
        throw new Error('DiscordChannel: HTTP ' + del.status + ' ' + errText.slice(0, 200))
      }
      removed.push(identifier)
    }
    return removed
  }
  /**
   * 消息编辑(inc-302, openclaw editChannelMessage 融合等价, api.messages.ts 取证):
   * PATCH /channels/{ch}/messages/{msg} body {content}。messageRef 十进制校验
   * (normalizeDiscordMessageId 等价, 非法即抛); 空 text 抛; HTTP 非 2xx 抛错透传。
   */
  async editMessage(params: { chatRef: string; messageRef: string; text: string }): Promise<void> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    if (!/^\d+$/.test(params.messageRef)) throw new Error('DiscordChannel: messageRef 需为十进制数字消息 id')
    if (!params.text) throw new Error('DiscordChannel: editMessage 需要非空 text')
    const res = await fetch('https://discord.com/api/v10/channels/' + params.chatRef + '/messages/' + params.messageRef, {
      method: 'PATCH',
      headers: { Authorization: 'Bot ' + config.botToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: params.text }),
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
  }
  /**
   * 消息删除(inc-302, openclaw deleteChannelMessage 融合等价): DELETE /channels/{ch}/messages/{msg}。
   * 不可逆(消费面确认门禁); messageRef 十进制校验; HTTP 非 2xx 抛错透传。
   */
  async deleteMessage(params: { chatRef: string; messageRef: string }): Promise<void> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    if (!/^\d+$/.test(params.messageRef)) throw new Error('DiscordChannel: messageRef 需为十进制数字消息 id')
    const res = await fetch('https://discord.com/api/v10/channels/' + params.chatRef + '/messages/' + params.messageRef, {
      method: 'DELETE',
      headers: { Authorization: 'Bot ' + config.botToken },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
  }
  /**
   * 置顶/取消置顶(inc-302, openclaw pinChannelMessage/unpinChannelMessage 融合等价):
   * PUT/DELETE /channels/{ch}/pins/{msg}(messageMutation 等价)。messageRef 十进制校验; HTTP 非 2xx 抛错透传。
   */
  async setPinned(params: { chatRef: string; messageRef: string; pinned: boolean }): Promise<void> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    if (!/^\d+$/.test(params.messageRef)) throw new Error('DiscordChannel: messageRef 需为十进制数字消息 id')
    const res = await fetch('https://discord.com/api/v10/channels/' + params.chatRef + '/pins/' + params.messageRef, {
      method: params.pinned ? 'PUT' : 'DELETE',
      headers: { Authorization: 'Bot ' + config.botToken },
    })
    if (!res.ok) {
      const errText = await res.text()
      throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
  }
  /**
   * 置顶存量盘点(inc-306 openclaw listPinsDiscord 融合等价; 【inc-315】before 游标分页融合):
   * GET /channels/{ch}/pins → items[].message.id;【inc-315】openclaw listPinsDiscord 分页等价 ——
   * has_more true → 次页以前页末条 pinned_at 为 before 游标(discord-api-types v10 APIMessagePin 取证:
   * pinned_at 置顶时刻 + message; RESTGetAPIChannelMessagesPinsQuery.before = 置顶时刻游标),
   * 游标缺位或停滞 → 抛错(环守卫, openclaw 'pin pagination did not advance' 等价)。
   * 【inc-315】pinnedAtMs 消费: pinned_at(ISO8601) → Date.parse 有限 → 毫秒
   * (修正 inc-306 '平台未回报时间' 结论 —— 取证 pinned_at 实存);
   * pinnedBy 仍缺位(APIMessagePin 类型无置顶者字段, 不编造)。
   * items 非数组 → [](诚实空集); 无 id 条目跳过; 未配置 / HTTP 非 2xx 抛错透传。
   */
  async listPinnedMessages(params: { chatRef: string }): Promise<readonly ChannelPinnedMessage[]> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled) throw new Error('DiscordChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('DiscordChannel: 缺少 botToken')
    const out: ChannelPinnedMessage[] = []
    let before: string | undefined
    for (;;) {
      const url = 'https://discord.com/api/v10/channels/' + params.chatRef + '/pins?limit=50' + (before ? '&before=' + encodeURIComponent(before) : '')
      const res = await fetch(url, {
        headers: { Authorization: 'Bot ' + config.botToken },
      })
      if (!res.ok) {
        const errText = await res.text()
        throw new Error('DiscordChannel: HTTP ' + res.status + ' ' + errText.slice(0, 200))
      }
      const data = (await res.json().catch(() => ({}))) as { items?: unknown; has_more?: unknown }
      if (!Array.isArray(data.items)) return out
      for (const item of data.items) {
        if (item === null || typeof item !== 'object') continue
        const it = item as { message?: unknown; pinned_at?: unknown }
        const message = (typeof it.message === 'object' && it.message !== null ? it.message : {}) as { id?: unknown }
        const messageRef = typeof message.id === 'string' ? message.id : ''
        if (!messageRef) continue
        const pinnedAtMs = typeof it.pinned_at === 'string' ? Date.parse(it.pinned_at) : Number.NaN
        out.push(Number.isFinite(pinnedAtMs) ? { messageRef, pinnedAtMs } : { messageRef })
      }
      if (data.has_more !== true) break
      // 【inc-315】游标 = 前页末条 pinned_at(openclaw items.at(-1)?.pinned_at 等价, 原始末条含无 id 条目)
      const lastItem = data.items[data.items.length - 1] as { pinned_at?: unknown } | undefined
      const nextBefore = lastItem && typeof lastItem.pinned_at === 'string' ? lastItem.pinned_at.trim() : ''
      if (!nextBefore || nextBefore === before) {
        throw new Error('DiscordChannel: pin 分页游标未推进(has_more true 而游标缺位或停滞)')
      }
      before = nextBefore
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

  /** 【inc-308】入站反应事件订阅(openclaw DiscordReactionListener 消费面等价; 共享台账) */
  onInboundReaction(handler: (ev: ChannelInboundReactionEvent) => void): Disposable {
    return this.reactionLedgerBox.subscribe(handler)
  }

  /** 【inc-308】入站注入点: DiscordGatewayReceiver 将 MESSAGE_REACTION_ADD/REMOVE 映射后走这里 → 订阅链 + 有界留痕。 */
  __pushReactionEvent(ev: ChannelInboundReactionEvent): void {
    this.reactionLedgerBox.push(ev)
  }

  /** 【inc-308 → inc-311】近期入站反应事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。 */
  recentReactionEvents(limit?: number): readonly ChannelInboundReactionEvent[] {
    return this.reactionLedgerBox.recent(limit)
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-discord')
    if (!config?.enabled || !config.botToken) return { healthy: false, error: 'not configured' }
    const start = Date.now()
    try {
      const res = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${config.botToken}` },
      })
      if (!res.ok) return { healthy: false, error: `HTTP ${res.status}` }
      return { healthy: true, latencyMs: Date.now() - start }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }
}
