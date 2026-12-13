/**
 * New World - Channel / FeishuChannel (W7.2)
 *
 * 飞书 IM 通道(真实 fetch 实现)。
 * API: https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
 * 鉴权: appId + appSecret → tenant_access_token
 * 发消息: https://open.feishu.cn/open-apis/im/v1/messages
 * 活性原语(inc-249): reaction(ack 反应, emoji_type 封闭枚举) + typing("Typing" 反应, backoff 熔断)
 * 发送目标(inc-250): receive_id_type 自目标推断 —— 群会话 to = chat_id(oc_) 回复落群, 单聊 to = open_id(ou_)
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelReactionRef,
} from '../contracts/types'
import {
  resolveFeishuEmojiType,
  resolveFeishuReceiveIdType,
  FEISHU_TYPING_EMOJI_TYPE,
  getBackoffCodeFromResponse,
  isFeishuBackoffError,
  FeishuBackoffError,
} from './FeishuLiveness'

export class FeishuChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []
  /** inc-249: ack 反应内存映射 —— messageRef+emojiType → reaction_id(飞书移除须 reaction_id, openclaw removeReactionFeishu 等价) */
  private readonly ackReactionIds = new Map<string, string>()
  /** inc-249: typing 反应状态 —— msgRef → reaction_id("Typing" 反应持久至显式移除, openclaw typingState 等价) */
  private readonly typingReactionIds = new Map<string, string>()

  constructor(id: string = 'feishu-main') {
    this.id = id
  }

  async send(msg: ChannelMessage): Promise<void> {
    const config = this.configStore.get('im-feishu')
    if (!config?.enabled) {
      throw new Error('FeishuChannel: 通道未启用或未配置')
    }
    const token = await this.getAccessToken()
    if (!token) {
      throw new Error('FeishuChannel: accessToken 获取失败')
    }
    const body = {
      receive_id: msg.to,
      msg_type: msg.text ? 'text' : 'post',
      content: JSON.stringify({ text: msg.text ?? '' }),
    }
    // 【inc-250】receive_id_type 自目标推断(openclaw resolveFeishuSendTarget 等价):
    // 群会话 to = chat_id(oc_) → 回复落群; 单聊 to = open_id(ou_) → 既有约定不变。
    const receiveIdType = resolveFeishuReceiveIdType(msg.to)
    const res = await fetch(
      'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=' + receiveIdType,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    )
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`FeishuChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
    void this.bus.publish(
      'im:channel:send:ok',
      { channelId: this.id, msgTo: msg.to },
      'FeishuChannel',
    )
    this.log.info(`FeishuChannel: 消息已发送到 ${msg.to}`)
  }

  /**
   * 消息反应原语(inc-249, openclaw extensions/feishu/src/reactions.ts 等价)。
   * add: POST im/v1/messages/{message_id}/reactions {reaction_type:{emoji_type}} → 记录 reaction_id
   *     (飞书移除须 reaction_id, 附加必须记录 —— openclaw removeReactionFeishu 等价);
   * remove: DELETE im/v1/messages/{message_id}/reactions/{reaction_id}。
   * 字形 → emoji_type: 封闭枚举映射(resolveFeishuEmojiType, 未映射字形如实抛错)。
   * 偏离声明: openclaw react 工具面以 listReactions 分页发现自身反应后按 reaction_id 移除;
   * 本项目 ack 流程 add→remove 配对(AckReaction 句柄仅发送成功后移除), 内存映射即可,
   * 未知键 = 防御性边界 → 如实抛错。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const config = this.configStore.get('im-feishu')
    if (!config?.enabled) {
      throw new Error('FeishuChannel: 通道未启用或未配置')
    }
    const emojiType = resolveFeishuEmojiType(ref.emoji)
    const memoryKey = ref.messageRef + '\u0000' + emojiType
    if (action === 'remove') {
      const reactionId = this.ackReactionIds.get(memoryKey)
      if (!reactionId) {
        throw new Error('FeishuChannel: 未找到反应记录, 无法移除(add 须先于 remove)')
      }
      const token = await this.getAccessToken()
      if (!token) {
        throw new Error('FeishuChannel: accessToken 获取失败')
      }
      await this.feishuApi(
        token,
        'DELETE',
        '/open-apis/im/v1/messages/' + encodeURIComponent(ref.messageRef) + '/reactions/' + encodeURIComponent(reactionId),
      )
      this.ackReactionIds.delete(memoryKey)
      return
    }
    const token = await this.getAccessToken()
    if (!token) {
      throw new Error('FeishuChannel: accessToken 获取失败')
    }
    const data = await this.feishuApi(
      token,
      'POST',
      '/open-apis/im/v1/messages/' + encodeURIComponent(ref.messageRef) + '/reactions',
      { reaction_type: { emoji_type: emojiType } },
    )
    const reactionId = data.reaction_id
    if (typeof reactionId !== 'string' || !reactionId) {
      // openclaw addReactionFeishu 纪律: code 0 但无 reaction_id → 视为失败(后续无法移除)
      throw new Error('FeishuChannel: reaction 附加成功但未返回 reaction_id')
    }
    this.ackReactionIds.set(memoryKey, reactionId)
  }

  /**
   * typing 指示器原语(inc-249, openclaw extensions/feishu/src/typing.ts 等价)。
   * 飞书无 bot typing API —— typing = 给入站消息加 "Typing" emoji 反应(emoji.go EmojiTypeTyping);
   * stop = 移除该反应(飞书反应持久至显式移除, 与 Telegram/Discord 自然过期不同)。
   * 纪律(openclaw requestTypingReaction + reply-dispatcher typing 接线等价):
   *  - 未配置 / 无 msgRef / token 瞬态缺失 → no-op(死通道无诚实指示器可示);
   *  - reactionId 状态抑制重复附加: keepalive 重复 start 为 no-op(同一 emoji 重复附加每次触发新推送);
   *  - 限流/配额(backoff 码 + HTTP 429) → 抛 FeishuBackoffError 触发 TypingController 跳闸;
   *  - 其余错误吞没并记录(瞬态失败不杀指示器, keepalive 重试);
   *  - stop 瞬态失败亦清状态(控制器 stop 一次性; 孤儿反应风险与 openclaw 相同, 如实声明)。
   * ref(会话参照)本平台不使用: typing 反应作用于 msgRef(入站消息), 非会话。
   */
  async typing(action: 'start' | 'stop', ref: string, msgRef?: string): Promise<void> {
    void ref
    const config = this.configStore.get('im-feishu')
    if (!config?.enabled) return
    if (!msgRef) return
    if (action === 'start') {
      if (this.typingReactionIds.has(msgRef)) return
      const token = await this.resolveTypingToken()
      if (!token) return
      const data = await this.typingRequest(
        'add',
        '/open-apis/im/v1/messages/' + encodeURIComponent(msgRef) + '/reactions',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reaction_type: { emoji_type: FEISHU_TYPING_EMOJI_TYPE } }),
        },
      )
      const reactionId = data?.reaction_id
      if (typeof reactionId === 'string' && reactionId) {
        this.typingReactionIds.set(msgRef, reactionId)
      }
      return
    }
    const reactionId = this.typingReactionIds.get(msgRef)
    if (!reactionId) return
    const token = await this.resolveTypingToken()
    if (!token) {
      // token 瞬态缺失: 无法移除 → 清状态认输(孤儿 "Typing" 反应留存至手动移除, openclaw no-op 等价)
      this.typingReactionIds.delete(msgRef)
      return
    }
    await this.typingRequest(
      'remove',
      '/open-apis/im/v1/messages/' + encodeURIComponent(msgRef) + '/reactions/' + encodeURIComponent(reactionId),
      { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } },
    )
    // 瞬态失败亦清状态(openclaw reply-dispatcher stop: await 后 typingState = null);
    // backoff 错误经 typingRequest 上抛 → 状态保留(等价: typingState 未清)。
    this.typingReactionIds.delete(msgRef)
  }

  /** typing token 解析: 获取失败/瞬态拒绝 → null(no-op 纪律); 活性信号永不因 token 问题抛错。 */
  private async resolveTypingToken(): Promise<string | null> {
    try {
      return await this.getAccessToken()
    } catch {
      return null
    }
  }

  /**
   * typing 请求治理(openclaw typing.ts requestTypingReaction 等价):
   * 限流/配额错误 re-throw(熔断跳闸停 keepalive); 其余错误吞没并记录(瞬态失败不杀指示器)。
   * 返回响应 data; null = 瞬态失败。
   */
  private async typingRequest(
    operation: 'add' | 'remove',
    path: string,
    init: RequestInit,
  ): Promise<{ reaction_id?: string } | null> {
    try {
      const res = await fetch('https://open.feishu.cn' + path, init)
      if (res.status === 429) throw new FeishuBackoffError(429)
      const payload = (await res.json().catch(() => ({}))) as {
        code?: unknown
        msg?: string
        data?: { reaction_id?: string }
      }
      const backoffCode = getBackoffCodeFromResponse(payload)
      if (backoffCode !== undefined) throw new FeishuBackoffError(backoffCode)
      if (!res.ok || payload.code !== 0) {
        // 瞬态失败: 吞没并记录(openclaw requestTypingReaction 非 backoff 错误纪律), keepalive 重试
        this.log.warn(
          'FeishuChannel: typing ' + operation + ' 瞬态失败(非致命): HTTP ' + res.status +
            ' code ' + String(payload.code) + ' ' + (payload.msg ?? ''),
        )
        return null
      }
      return payload.data ?? {}
    } catch (err) {
      // 限流/配额 → 跳闸(openclaw 熔断纪律); 其余错误 → 吞没记录
      if (isFeishuBackoffError(err)) throw err
      this.log.warn(
        'FeishuChannel: typing ' + operation + ' 失败(非致命): ' +
          (err instanceof Error ? err.message : String(err)),
      )
      return null
    }
  }

  /** 飞书 open API 调用 —— HTTP 非 2xx 抛错; envelope code!==0 抛错(openclaw assertFeishuApiSuccess 等价); 返回 data。 */
  private async feishuApi(
    token: string,
    method: 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch('https://open.feishu.cn' + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (!res.ok) throw new Error('FeishuChannel: HTTP ' + res.status);
    const payload = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: Record<string, unknown> }
    if (payload.code !== 0) {
      throw new Error('FeishuChannel: ' + (payload.msg ?? 'unknown error') + ' (code ' + String(payload.code) + ')')
    }
    return payload.data ?? {}
  }

  onMessage(handler: MessageHandler): Disposable {
    this.handlers.push(handler)
    return {
      dispose: () => {
        const idx = this.handlers.indexOf(handler)
        if (idx >= 0) this.handlers.splice(idx, 1)
      },
    }
  }

  /** W7 阶段没有真实 WebSocket 收消息;此方法只供测试时 push */
  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) {
      void h(msg)
    }
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-feishu')
    if (!config?.enabled) {
      return { healthy: false, error: 'not configured' }
    }
    const startMs = Date.now()
    try {
      const token = await this.getAccessToken()
      if (!token) return { healthy: false, error: 'auth fail' }
      return { healthy: true, latencyMs: Date.now() - startMs }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }

  private async getAccessToken(): Promise<string | null> {
    const config = this.configStore.get('im-feishu')
    if (!config?.appId || !config?.appSecret) return null
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + 60_000) {
      return this.accessToken
    }
    const url = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { code?: number; msg?: string; tenant_access_token?: string; expire?: number }
    if (data.code !== 0) {
      this.log.warn(`FeishuChannel: auth fail ${data.msg}`)
      return null
    }
    this.accessToken = data.tenant_access_token ?? null
    this.accessTokenExpiresAt = Date.now() + ((data.expire ?? 7200) * 1000)
    return this.accessToken
  }
}
