/**
 * New World - Channel / DingTalkChannel (W7.2)
 *
 * 钉钉 IM 通道(真实 fetch 实现)。
 * API: https://oapi.dingtalk.com/gettoken (appKey + appSecret)
 * 发消息: https://oapi.dingtalk.com/robot/oos/send (或 topapi/message/corpconversation/asyncsend_v2)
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
  ChannelSendReceipt,
} from '../contracts/types'

export class DingTalkChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []

  constructor(id: string = 'dingtalk-main') {
    this.id = id
  }

  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    const config = this.configStore.get('im-dingtalk')
    if (!config?.enabled) {
      throw new Error('DingTalkChannel: 通道未启用或未配置')
    }
    const token = await this.getAccessToken()
    if (!token) {
      throw new Error('DingTalkChannel: accessToken 获取失败')
    }
    const body = {
      msg: {
        msgtype: 'text',
        text: { content: msg.text ?? '' },
      },
      userid_list: msg.to,
    }
    const res = await fetch(
      `https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2?access_token=${token}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`DingTalkChannel: HTTP ${res.status} ${errText.slice(0, 200)}`)
    }
    // inc-241: 钉钉业务错误同为 HTTP 200 + errcode≠0(oapi 语义) —— 此前只查 res.ok,
    // 提交失败被静默当成功; 现在进失败路径。诚实注记: asyncsend_v2 的 errcode 0 仅代表
    // 异步任务受理, 实际投递结果需 getsendresult 回查(官方页不可达, 回查面留 backlog)。
    const data = (await res.json()) as { errcode?: number; errmsg?: string }
    if (typeof data.errcode === 'number' && data.errcode !== 0) {
      throw new Error(`DingTalkChannel: errcode ${data.errcode} ${data.errmsg ?? ''}`.trim())
    }
    void this.bus.publish(
      'im:channel:send:ok',
      { channelId: this.id, msgTo: msg.to },
      'DingTalkChannel',
    )
    this.log.info(`DingTalkChannel: 消息已发送到 ${msg.to}`)
    // 【inc-285】回执面如实: asyncsend_v2 errcode 0 仅异步任务受理, task_id 是任务 id 非消息 id,
    // 实际投递需 getsendresult 回查(官方页不可达, backlog, inc-241 诚实注记同构) → 如实返回 undefined(无身份不回执)。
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
    const config = this.configStore.get('im-dingtalk')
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
    const config = this.configStore.get('im-dingtalk')
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + 60_000) {
      return this.accessToken
    }
    // IM 真连通:UI 表单保存的是 appKey(钉钉术语)，老配置用 appId —— 双向兼容
    // inc-241: 守卫此前只认 appId —— UI 实存字段是 appKey(见 ImManagement 钉钉表单),
    // 只存 appKey 的配置 token 获取恒失败; 改为先算兼容字段再守卫(守卫意图是凭证齐备, 非字段名限定)
    const appKey = config?.appKey ?? config?.appId ?? ''
    const appSecret = config?.appSecret ?? config?.corpSecret ?? ''
    if (!appKey || !appSecret) return null
    const url = `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(appKey)}&appsecret=${encodeURIComponent(appSecret)}`
    const res = await fetch(url, { method: 'GET' })
    if (!res.ok) return null
    const data = (await res.json()) as { errcode?: number; errmsg?: string; access_token?: string; expires_in?: number }
    if (data.errcode !== 0) {
      this.log.warn(`DingTalkChannel: auth fail ${data.errmsg}`)
      return null
    }
    this.accessToken = data.access_token ?? null
    this.accessTokenExpiresAt = Date.now() + ((data.expires_in ?? 7200) * 1000)
    return this.accessToken
  }
}