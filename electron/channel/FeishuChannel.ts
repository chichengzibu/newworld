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
 * 发送编排(inc-253): send 迁移至 FeishuFamilySend —— 直发/引用回复/撤回回落单实现双域共享, envelope 诚实纪律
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
  ChannelReactionSummary,
  ChannelSendReceipt,
  ChannelPinnedMessage,
  ChannelInboundReactionEvent,
} from '../contracts/types'
import { InboundReactionLedger } from './InboundReactionLedger'
import { InboundReactionLedgerStore } from './InboundReactionLedgerStore'
import { FeishuFamilySend } from './FeishuFamilySend'
import { FeishuFamilyLiveness } from './FeishuFamilyLiveness'

export class FeishuChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private handlers: MessageHandler[] = []
  /** 【inc-310 → inc-311】入站反应事件订阅链 + 有界留痕台账(共享 InboundReactionLedger + 持久化快照, 通道专属文件) */
  private reactionLedgerBox: InboundReactionLedger
  /** inc-252: 飞书/Lark 族活性原语共享状态机(openclaw 单实现双域等价) —— reaction_id 配对/keepalive 抑制/backoff 熔断只实现一次。 */
  private readonly liveness = new FeishuFamilyLiveness({
    channelLabel: 'FeishuChannel',
    getBaseUrl: () => 'https://open.feishu.cn',
    getConfig: () => this.configStore.get('im-feishu'),
    getAccessToken: () => this.getAccessToken(),
    logWarn: (message) => this.log.warn(message),
  })
  /** inc-253: 飞书/Lark 族发送编排共享(openclaw sendReplyOrFallbackDirect 等价) —— 直发/引用回复/撤回回落单一实现。 */
  private readonly familySend = new FeishuFamilySend({
    channelLabel: 'FeishuChannel',
    getBaseUrl: () => 'https://open.feishu.cn',
    getConfig: () => this.configStore.get('im-feishu'),
    getAccessToken: () => this.getAccessToken(),
    logInfo: (message) => this.log.info(message),
    logWarn: (message) => this.log.warn(message),
    publishSendOk: (msgTo) => void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo }, 'FeishuChannel'),
  })

  constructor(id: string = 'feishu-main') {
    this.id = id
    // 【inc-311】留痕持久化接线(通道专属文件; store 内部已收口失败非致命)
    this.reactionLedgerBox = new InboundReactionLedger({
      store: new InboundReactionLedgerStore(InboundReactionLedgerStore.defaultPath(id)),
    })
  }

  /**
   * 发送消息(inc-253: 编排迁移至 FeishuFamilySend —— openclaw sendReplyOrFallbackDirect 等价)。
   * 直发(receive_id_type 自目标推断, inc-250) + 引用回复(replyToMessageId) + 撤回回落(230011/231003) + envelope 诚实纪律。
   */
  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
    return this.familySend.send(msg)
  }

  /**
   * 消息反应原语(inc-249, openclaw extensions/feishu/src/reactions.ts 等价; inc-252 双域共享)。
   * 实现迁移至 FeishuFamilyLiveness(openclaw 单实现双域等价) —— 纪律逐字保留, 见该文件头部。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    return this.liveness.reaction(action, ref)
  }

  /**
   * 消息反应读取原语(inc-299, openclaw listReactionsFeishu 融合等价; inc-252 双域共享)。
   * 实现迁移至 FeishuFamilyLiveness —— 分页纪律/环守卫/聚合口径见该文件。
   */
  listMessageReactions(params: { chatRef: string; messageRef: string; includeOperators?: boolean }): Promise<readonly ChannelReactionSummary[]> {
    void params.chatRef // 飞书族反应锚定消息 id, 会话参照本原语不使用(与 typing 同纪律)
    void params.includeOperators // inc-300: 飞书族操作者逐实例自带(无 N+1 成本), 该参数无额外语义(如实忽略)
    return this.liveness.listMessageReactions(params.messageRef)
  }

  /**
   * 消息置顶/取消置顶(inc-303, openclaw pins.ts 融合等价; inc-252 双域共享)。
   * 实现迁移至 FeishuFamilyLiveness —— 置顶锚定消息 id, 会话参照不使用(与 typing 同纪律)。
   */
  async setPinned(params: { chatRef: string; messageRef: string; pinned: boolean }): Promise<void> {
    void params.chatRef // 飞书族置顶锚定消息 id, 会话参照本原语不使用(与 typing 同纪律)
    return this.liveness.setPinned(params.messageRef, params.pinned)
  }

  /**
   * 置顶存量盘点(inc-306, openclaw listPinsFeishu 融合等价; inc-252 双域共享)。
   * 置顶枚举锚定会话 chat_id(与反应/消息动作的消息锚定不同 —— 平台端点形态事实)。
   */
  listPinnedMessages(params: { chatRef: string }): Promise<readonly ChannelPinnedMessage[]> {
    return this.liveness.listPinnedMessages(params.chatRef)
  }

  /**
   * 消息编辑(inc-305, openclaw send.ts im.message.update 融合等价; inc-252 双域共享)。
   * 编辑锚定消息 id, 会话参照不使用(与 typing 同纪律)。
   */
  async editMessage(params: { chatRef: string; messageRef: string; text: string }): Promise<void> {
    void params.chatRef // 飞书族编辑锚定消息 id, 会话参照本原语不使用(与 typing 同纪律)
    return this.liveness.editMessage(params.messageRef, params.text)
  }

  /**
   * 消息删除(inc-305, openclaw streaming-card.ts im.message.delete 融合等价; inc-252 双域共享)。
   * 删除锚定消息 id, 会话参照不使用(与 typing 同纪律)。
   */
  async deleteMessage(params: { chatRef: string; messageRef: string }): Promise<void> {
    void params.chatRef // 飞书族删除锚定消息 id, 会话参照本原语不使用(与 typing 同纪律)
    return this.liveness.deleteMessage(params.messageRef)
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

  /** 【inc-310】入站反应事件订阅(openclaw resolveReactionSyntheticEvent 消费面等价; 共享台账) */
  onInboundReaction(handler: (ev: ChannelInboundReactionEvent) => void): Disposable {
    return this.reactionLedgerBox.subscribe(handler)
  }

  /** 【inc-310】入站注入点: FeishuCallbackServer 将 reaction.created/deleted_v1 映射后走这里 → 订阅链 + 有界留痕。 */
  __pushReactionEvent(ev: ChannelInboundReactionEvent): void {
    this.reactionLedgerBox.push(ev)
  }

  /** 【inc-310 → inc-311】近期入站反应事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。 */
  recentReactionEvents(limit?: number): readonly ChannelInboundReactionEvent[] {
    return this.reactionLedgerBox.recent(limit)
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
