/**
 * New World - electron/channel/FeishuFamilySend (inc-253)
 *
 * 飞书/Lark 族发送编排共享单实现双域(openclaw sendReplyOrFallbackDirect 架构等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc253-*)】
 *  - openclaw extensions/feishu/src/message-send.ts(1542B): sendFeishuMessage —— 有 replyToMessageId →
 *    client.im.message.reply({path:{message_id}, data:{content, msg_type, uuid, ...(replyInThread ? {reply_in_thread: true} : {})}});
 *    无 → message.create({params:{receive_id_type}, data:{receive_id, ...}}); uuid = randomUUID()
 *    ("Feishu deduplicates create/reply by UUID for one hour, including lost responses").
 *  - openclaw extensions/feishu/src/send.ts(17668B): sendReplyOrFallbackDirect —— 回复目标已撤回/删除
 *    (WITHDRAWN_REPLY_ERROR_CODES = {230011, 231003}) → 直发回落; replyInThread 且
 *    allowTopLevelReplyFallback !== true → 不回落如实抛错; 其余错误不回落。
 *  - inc-250 纪律全保留: receive_id_type 自目标前缀推断(oc_ → chat_id 群回复落群, 其余 → open_id),
 *    resolveFeishuReceiveIdType 原样。
 *  - openclaw assertFeishuApiSuccess 纪律: HTTP 200 但 envelope code!==0 → 如实抛错(不谎称成功) ——
 *    本项目原 send 仅检 HTTP 层, inc-253 升级 envelope 诚实纪律(失败进 ChannelSendGuard 台账治理)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 无线程模式(reply_in_thread)/root_id 线程接线: 话题群检测需 im.chat.get chat_mode
 *    (openclaw bot-topic-context.ts 证据: 原生话题会话以 chat_type group 到达), 本项目无该检测面,
 *    引用回复(非线程)先行, 线程模式留 backlog(随话题检测)。
 *  - 无 SDK 重试包装: openclaw requestFeishuApi retryTransient 在 SDK 层; 本项目为原生 fetch 面(W7 既有形态),
 *    uuid 去重字段保留(未来重试接线的幂等基础)。
 *  - 撤回回落语义同构: 230011/231003 → 直发回落 + warn 日志; 无线程模式故 openclaw
 *    「线程模式不回落」分支不适用(留线程迭代)。
 */
import { randomUUID } from 'node:crypto'
import type { ChannelMessage } from '../contracts/types'
import type { IMConfig } from './IMConfigStore'
import { resolveFeishuReceiveIdType } from './FeishuLiveness'

/** 回复目标已撤回/删除 envelope 码 —— openclaw send.ts WITHDRAWN_REPLY_ERROR_CODES 原样。 */
export const FEISHU_WITHDRAWN_REPLY_ERROR_CODES = new Set([230011, 231003])

/** openclaw isWithdrawnReplyError 码级等价: 回复目标消息已撤回/删除 → 可直发回落。 */
export function isWithdrawnReplyErrorCode(code: unknown): boolean {
  return typeof code === 'number' && FEISHU_WITHDRAWN_REPLY_ERROR_CODES.has(code)
}

/** 域注入点 —— 各通道绑定自身配置源 / API base / 标签; 编排自身域无关。 */
export interface FeishuFamilySendDeps {
  /** 错误消息前缀(FeishuChannel / LarkChannel) —— 保留既有错误子串断言。 */
  channelLabel: string
  /** API base(无尾斜杠): 飞书 = https://open.feishu.cn; Lark = apiBaseUrl 或 https://open.larksuite.com。 */
  getBaseUrl: () => string
  /** 配置源(im-feishu / im-lark)。 */
  getConfig: () => IMConfig | undefined
  /** 访问令牌(通道实例内缓存)。 */
  getAccessToken: () => Promise<string | null>
  /** 成功日志。 */
  logInfo: (message: string) => void
  /** 回落日志(非致命)。 */
  logWarn: (message: string) => void
  /** bus im:channel:send:ok 发布(通道实例闭包, channelId/标签已捕获)。 */
  publishSendOk: (msgTo: string) => void
}

export class FeishuFamilySend {
  private readonly deps: FeishuFamilySendDeps

  constructor(deps: FeishuFamilySendDeps) {
    this.deps = deps
  }

  /**
   * 发送编排(openclaw sendMessageFeishu + sendReplyOrFallbackDirect 等价):
   * 配置/token 门 → 有 replyToMessageId → reply 端点引用回复(撤回 → 直发回落);
   * 无 → 直发(receive_id_type 自目标推断, inc-250)。envelope code!==0 两路如实抛错。
   */
  async send(msg: ChannelMessage): Promise<void> {
    const config = this.deps.getConfig()
    if (!config?.enabled) {
      throw new Error(this.deps.channelLabel + ': 通道未启用或未配置')
    }
    const token = await this.deps.getAccessToken()
    if (!token) {
      throw new Error(this.deps.channelLabel + ': accessToken 获取失败')
    }
    const msgType = msg.text ? 'text' : 'post'
    const content = JSON.stringify({ text: msg.text ?? '' })
    if (msg.replyToMessageId) {
      const verdict = await this.tryReply(token, msg.replyToMessageId, msgType, content)
      if (verdict === 'replied') {
        this.succeed(msg)
        return
      }
      // withdrawn → 直发回落(openclaw sendReplyOrFallbackDirect 纪律; 无线程模式, 无「不回落」分支)
      this.deps.logWarn(this.deps.channelLabel + ': 引用回复目标不可用(已撤回/删除), 回落直发: ' + msg.replyToMessageId)
    }
    await this.sendDirect(token, msg, msgType, content)
    this.succeed(msg)
  }

  private succeed(msg: ChannelMessage): void {
    this.deps.publishSendOk(msg.to)
    this.deps.logInfo(this.deps.channelLabel + ': 消息已发送到 ' + msg.to)
  }

  /**
   * 引用回复(openclaw message-send.ts reply 分支等价): POST im/v1/messages/{id}/reply。
   * replied = 成功; withdrawn = 目标不可用(调用方回落直发); 其余错误如实抛错。
   * uuid: 飞书按 UUID 一小时去重(含响应丢失场景) —— openclaw message-send.ts 纪律等价。
   */
  private async tryReply(token: string, replyToMessageId: string, msgType: string, content: string): Promise<'replied' | 'withdrawn'> {
    const res = await fetch(
      this.deps.getBaseUrl() + '/open-apis/im/v1/messages/' + encodeURIComponent(replyToMessageId) + '/reply',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ msg_type: msgType, content, uuid: randomUUID() }),
      },
    )
    const payload = (await res.json().catch(() => ({}))) as { code?: unknown; msg?: unknown }
    if (res.ok && payload.code === 0) return 'replied'
    if (isWithdrawnReplyErrorCode(payload.code)) return 'withdrawn'
    if (!res.ok) {
      throw new Error(this.deps.channelLabel + ': reply HTTP ' + res.status)
    }
    throw new Error(this.deps.channelLabel + ': ' + (typeof payload.msg === 'string' ? payload.msg : 'unknown error') + ' (code ' + String(payload.code) + ')')
  }

  /**
   * 直发(openclaw message-send.ts create 分支 + inc-250 纪律等价):
   * receive_id_type 自目标前缀推断; HTTP 非 2xx 抛错; envelope code!==0 如实抛错(assertFeishuApiSuccess 等价)。
   */
  private async sendDirect(token: string, msg: ChannelMessage, msgType: string, content: string): Promise<void> {
    const receiveIdType = resolveFeishuReceiveIdType(msg.to)
    const res = await fetch(
      this.deps.getBaseUrl() + '/open-apis/im/v1/messages?receive_id_type=' + receiveIdType,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receive_id: msg.to, msg_type: msgType, content, uuid: randomUUID() }),
      },
    )
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(this.deps.channelLabel + ': HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
    const payload = (await res.json().catch(() => ({}))) as { code?: number; msg?: string }
    if (payload.code !== 0) {
      throw new Error(this.deps.channelLabel + ': ' + (payload.msg ?? 'unknown error') + ' (code ' + String(payload.code) + ')')
    }
  }
}
