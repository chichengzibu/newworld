/**
 * New World - Channel / WechatWorkChannel (W7.2)
 *
 * 企业微信 IM 通道(真实 fetch 实现)。
 * API: https://qyapi.weixin.qq.com/cgi-bin/gettoken (corpid + corpsecret)
 * 发消息: https://qyapi.weixin.qq.com/cgi-bin/message/send (应用消息)
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { chunkForChannelLimit, sendChunksSequentially, WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES } from './MessageChunker'
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelSendReceipt,
} from '../contracts/types'

export class WechatWorkChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []

  constructor(id: string = 'wechat-work-main') {
    this.id = id
  }

  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const config = this.configStore.get('im-wechat-work')
    if (!config?.enabled) {
      throw new Error('WechatWorkChannel: 通道未启用或未配置')
    }
    const token = await this.getAccessToken()
    if (!token) {
      throw new Error('WechatWorkChannel: accessToken 获取失败')
    }
    // inc-235: 出站分块发送 —— 企业微信应用消息 text content 官方上限 2048 字节(超过截断,
    // developer.work.weixin.qq.com/document/path/90236 实取);字节上限必须 unit: 'utf8bytes'。
    // inc-236: 顺序发送走 sendChunksSequentially —— 中途失败抛 ChunkSendError 携带已发块数/总块数。
    const chunks = chunkForChannelLimit(msg.text ?? '', WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES, {
      unit: 'utf8bytes',
    })
    await sendChunksSequentially(chunks, async (chunk) => {
      const body = {
        touser: msg.to,
        msgtype: 'text',
        // IM 真连通:agentId 此前与 corpId 都挤在 appId 里，现按 UI 原名字段优先
        agentid: config.agentId ?? config.appId,
        text: { content: chunk },
      }
      const res = await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${token}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      if (!res.ok) {
        const errText = await res.text()
        throw new Error(`WechatWorkChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
      }
      // inc-241: 企微业务错误返回 HTTP 200 + errcode≠0(官方 API 语义) —— 此前只查 res.ok,
      // 业务失败(如频率超限/token 失效)被静默当成功发送; 现在进失败路径(冷却/台账/确定性可见)。
      // 响应体非合法 JSON 时 json() 抛出同样进失败路径 —— 无法确认的投递不得谎称成功。
      const data = (await res.json()) as { errcode?: number; errmsg?: string }
      if (typeof data.errcode === 'number' && data.errcode !== 0) {
        throw new Error(`WechatWorkChannel: errcode ${data.errcode} ${data.errmsg ?? ''}`.trim())
      }
    })
    void this.bus.publish(
      'im:channel:send:ok',
      { channelId: this.id, msgTo: msg.to },
      'WechatWorkChannel',
    )
    this.log.info(`WechatWorkChannel: 消息已发送到 ${msg.to}`)
    // 【inc-285】回执面如实: 企微 message/send 响应形态未在证据链取证,
    // 不编造 → 如实返回 undefined(无身份不回执, backlog)。
    return undefined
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

  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) {
      void h(msg)
    }
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-wechat-work')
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
    const config = this.configStore.get('im-wechat-work')
    // IM 真连通:优先读 UI 原名 corpId/corpSecret，回退老配置 appId/appSecret
    const corpId = config?.corpId ?? config?.appId
    const corpSecret = config?.appSecret ?? config?.corpSecret
    if (!corpId || !corpSecret) return null
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + 60_000) {
      return this.accessToken
    }
    const url = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`
    const res = await fetch(url, { method: 'GET' })
    if (!res.ok) return null
    const data = (await res.json()) as { errcode?: number; errmsg?: string; access_token?: string; expires_in?: number }
    if (data.errcode !== 0) {
      this.log.warn(`WechatWorkChannel: auth fail ${data.errmsg}`)
      return null
    }
    this.accessToken = data.access_token ?? null
    this.accessTokenExpiresAt = Date.now() + ((data.expires_in ?? 7200) * 1000)
    return this.accessToken
  }
}
