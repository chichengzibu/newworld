/**
 * New World - Channel / WeChatChannel (W8)
 *
 * 微信(公众号)开放平台 API(真实 fetch 实现)。
 * 取 token: https://api.weixin.qq.com/cgi-bin/token (appId + appSecret)
 * 发消息: https://api.weixin.qq.com/cgi-bin/message/custom/send
 * 配置: IMConfigStore['im-wechat'].appId / appSecret
 * 注:微信个人号无官方 API;本通道对接公众号(唯一官方路径),msg.to 为关注用户的 openid。
 *   若需个人号,可后续接入 wechaty(第三方 SDK)。
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { chunkForChannelLimit, sendChunksSequentially, WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES } from './MessageChunker'
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelSendReceipt,
} from '../contracts/types'

export class WeChatChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []

  constructor(id: string = 'wechat-main') {
    this.id = id
  }

  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const config = this.configStore.get('im-wechat')
    if (!config?.enabled) throw new Error('WeChatChannel: 通道未启用或未配置')
    const token = await this.getAccessToken()
    if (!token) throw new Error('WeChatChannel: access_token 获取失败')
    // inc-235: 出站分块发送 —— 公众号客服消息 text content 上限 2048 字节(社区多源 + 企微同族官方
    // 交叉佐证,官方文档不可达,证据级如实标注见 MessageChunker 常量注释);字节上限必须 unit: 'utf8bytes'。
    // inc-236: 顺序发送走 sendChunksSequentially —— 中途失败抛 ChunkSendError 携带已发块数/总块数。
    const chunks = chunkForChannelLimit(msg.text ?? '', WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES, {
      unit: 'utf8bytes',
    })
    await sendChunksSequentially(chunks, async (chunk) => {
      const res = await fetch(`https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ touser: msg.to, msgtype: 'text', text: { content: chunk } }),
      })
      const data = (await res.json()) as { errcode?: number; errmsg?: string }
      if (data.errcode !== 0) throw new Error(`WeChatChannel: ${data.errmsg ?? 'send failed'}`)
    })
    void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'WeChatChannel')
    this.log.info(`WeChatChannel: 消息已发送到 ${msg.to}`)
    // 【inc-285】回执面如实: 公众号客服消息接口响应形态未在证据链取证(官方文档不可达),
    // 不编造 → 如实返回 undefined(无身份不回执, backlog)。
    return undefined
  }

  onMessage(handler: MessageHandler): Disposable {
    this.handlers.push(handler)
    return { dispose: () => { const i = this.handlers.indexOf(handler); if (i >= 0) this.handlers.splice(i, 1) } }
  }

  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) void h(msg)
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-wechat')
    if (!config?.enabled) return { healthy: false, error: 'not configured' }
    const start = Date.now()
    try {
      const token = await this.getAccessToken()
      if (!token) return { healthy: false, error: 'auth fail' }
      return { healthy: true, latencyMs: Date.now() - start }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }

  private async getAccessToken(): Promise<string | null> {
    const config = this.configStore.get('im-wechat')
    if (!config?.appId || !config?.appSecret) return null
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + 60_000) return this.accessToken
    const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(config.appId)}&secret=${encodeURIComponent(config.appSecret)}`
    const res = await fetch(url, { method: 'GET' })
    if (!res.ok) return null
    const data = (await res.json()) as { access_token?: string; expires_in?: number; errcode?: number; errmsg?: string }
    if (data.errcode) { this.log.warn(`WeChatChannel: auth fail ${data.errmsg}`); return null }
    this.accessToken = data.access_token ?? null
    this.accessTokenExpiresAt = Date.now() + ((data.expires_in ?? 7200) * 1000)
    return this.accessToken
  }
}
