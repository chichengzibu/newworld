/**
 * New World - Channel / FeishuChannel (W7.2)
 *
 * 飞书 IM 通道(真实 fetch 实现)。
 * API: https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
 * 鉴权: appId + appSecret → tenant_access_token
 * 发消息: https://open.feishu.cn/open-apis/im/v1/messages
 * 活性原语(inc-249): reaction(ack 反应, emoji_type 封闭枚举) + typing("Typing" 反应, backoff 熔断)
 * 发送目标(inc-250): receive_id_type 自目标推断 —— 群会话 to = chat_id(oc_) 回复落群, 单聊 to = open_id(ou_)
 * 活性原语(inc-252): reaction/typing 迁移至 FeishuFamilyLiveness —— 单实现双域, Lark 共享同一状态机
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
import { resolveFeishuReceiveIdType } from './FeishuLiveness'
import { FeishuFamilyLiveness } from './FeishuFamilyLiveness'

export class FeishuChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []
  /** inc-252: 飞书/Lark 族活性原语共享状态机(openclaw 单实现双域等价) —— reaction_id 配对/keepalive 抑制/backoff 熔断只实现一次。 */
  private readonly liveness = new FeishuFamilyLiveness({
    channelLabel: 'FeishuChannel',
    getBaseUrl: () => 'https://open.feishu.cn',
    getConfig: () => this.configStore.get('im-feishu'),
    getAccessToken: () => this.getAccessToken(),
    logWarn: (message) => this.log.warn(message),
  })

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
   * 消息反应原语(inc-249, openclaw extensions/feishu/src/reactions.ts 等价; inc-252 双域共享)。
   * 实现迁移至 FeishuFamilyLiveness(openclaw 单实现双域等价) —— 纪律逐字保留, 见该文件头部。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    return this.liveness.reaction(action, ref)
  }

  /**
   * typing 指示器原语(inc-249, openclaw extensions/feishu/src/typing.ts 等价; inc-252 双域共享)。
   * 实现迁移至 FeishuFamilyLiveness —— 纪律逐字保留(keepalive 抑制/backoff 跳闸/孤儿认输), 见该文件头部。
   */
  async typing(action: 'start' | 'stop', ref: string, msgRef?: string): Promise<void> {
    return this.liveness.typing(action, ref, msgRef)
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
