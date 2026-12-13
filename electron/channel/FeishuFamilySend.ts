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
 *  - 【inc-256】线程纪律已接线(取证: threading-reply.ts om_ 锚点 + 99992354 拒绝 / message-send.ts
 *    reply_in_thread opt-in / send.ts replyInThread && allowTopLevelReplyFallback !== true 不回落):
 *    回复锚点须为原生 om_ id(UUID 等合成锚点丢弃 → 直发 + warn); 线程上下文(入站 threadId) →
 *    reply_in_thread=true 钉住 + 线程回复撤回不回落顶层(如实抛错, 回落会逃出线程)。
 *    残余 backlog: im.chat.get chat_mode 话题检测 / thread_id 水合
 *    (openclaw bot-topic-context.ts getMessageFeishu 等价, 需新 API 面 + 缓存)。
 *  - 【inc-257】话题根锚点接线(取证: message-send.ts create 分支 root_id —— "Feishu accepts root_id
 *    although the SDK omits it from create's type" / reply-dispatcher.ts allowTopLevelReplyFallback =
 *    threadReplyMode && rootId && anchor && anchor !== rootId): rootMessageId(入站 root_id, 仅收原生
 *    om_) → ① 直发话题钉住(create root_id, 不逃逸顶层); ② 线程回复撤回 → 话题根锚定直发回落
 *    (仍在话题内); 话题根缺位或与回复锚点相同 → 如实抛错(inc-256 纪律保留)。
 *  - 无 SDK 重试包装: openclaw requestFeishuApi retryTransient 在 SDK 层; 本项目为原生 fetch 面(W7 既有形态),
 *    uuid 去重字段保留(未来重试接线的幂等基础)。
 *  - 撤回回落语义同构: 230011/231003 → 直发回落 + warn 日志; 线程上下文例外(inc-256/257) ——
 *    仅话题根(root_id)存在且不同于回复锚点时允许话题锚定回落(openclaw reply-dispatcher.ts
 *    allowTopLevelReplyFallback 等价), 否则如实抛错。
 */
import { randomUUID } from 'node:crypto'
import type { ChannelMessage, ChannelSendReceipt } from '../contracts/types'
import type { IMConfig } from './IMConfigStore'
import { resolveFeishuReceiveIdType, isFeishuNativeMessageId } from './FeishuLiveness'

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
   * 配置/token 门 → 有 replyToMessageId → om_ 原生锚点纪律(inc-256) → reply 端点引用回复
   * (线程上下文 reply_in_thread 钉住; 撤回 → 直发回落, 线程上下文话题锚定回落 inc-257);
   * 无 → 直发(receive_id_type 自目标推断 inc-250 + 话题钉住 root_id inc-257)。envelope code!==0 两路如实抛错。
   */
  async send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined> {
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
    // 【inc-256】om_ 原生锚点纪律(openclaw threading-reply.ts 等价): UUID 等合成锚点会被
    // reply API 以 99992354 拒绝 —— 如实丢弃锚点转直发, 不转发。
    const replyAnchor = isFeishuNativeMessageId(msg.replyToMessageId)
    if (msg.replyToMessageId && !replyAnchor) {
      this.deps.logWarn(this.deps.channelLabel + ': 回复目标非原生消息 id(om_), 丢弃锚点转直发: ' + msg.replyToMessageId)
    }
    // 【inc-257】话题根锚点纪律(openclaw message-send.ts create 分支 root_id + reply-dispatcher.ts rootId 等价):
    // 仅原生 om_ 根为合法话题锚点 —— omt_ 线程 id/合成 id 不是 root_id(诚实缺位);
    // 用途: ① 直发话题钉住(create root_id); ② 线程回复撤回 → 话题锚定直发回落(见下)。
    const topicRoot = isFeishuNativeMessageId(msg.rootMessageId)
    if (replyAnchor) {
      // 【inc-256】线程上下文(入站 threadId, 飞书事件 root_id/thread_id 等价):
      // reply_in_thread=true 钉住回复于线程内; 线程回复撤回 → 话题锚定回落或抛错(inc-257, 见下)。
      const inThread = Boolean(msg.threadId)
      const verdict = await this.tryReply(token, replyAnchor, msgType, content, inThread)
      if (verdict.status === 'replied') {
        this.succeed(msg)
        // 【inc-288】回执: reply 端点 data.message_id 单消息回执(缺位 → 如实 undefined, 无身份不回执)。
        return verdict.messageId ? { platformMessageIds: [verdict.messageId] } : undefined
      }
      if (inThread) {
        // 【inc-257】openclaw reply-dispatcher.ts allowTopLevelReplyFallback 等价:
        // threadReplyMode && rootId && anchor && anchor !== rootId —— 话题根存在且不同于回复锚点时,
        // 直发回落经 root_id 钉住话题(仍在话题内, 非逃逸顶层); 否则如实抛错(inc-256 纪律保留)。
        if (!topicRoot || replyAnchor === topicRoot) {
          throw new Error(this.deps.channelLabel + ': 线程回复目标不可用(已撤回/删除), 线程回复不回落顶层: ' + replyAnchor)
        }
        this.deps.logWarn(this.deps.channelLabel + ': 线程回复目标不可用(已撤回/删除), 回落话题根锚定直发(root_id, 仍在话题内): ' + replyAnchor)
      } else {
        // withdrawn → 直发回落(openclaw sendReplyOrFallbackDirect 纪律; 非线程上下文)
        this.deps.logWarn(this.deps.channelLabel + ': 引用回复目标不可用(已撤回/删除), 回落直发: ' + replyAnchor)
      }
    }
    // 【inc-288】回执: 直发 data.message_id 单消息回执(缺位 → 如实 undefined, 无身份不回执)。
    const directMessageId = await this.sendDirect(token, msg, msgType, content)
    this.succeed(msg)
    return directMessageId ? { platformMessageIds: [directMessageId] } : undefined
  }

  private succeed(msg: ChannelMessage): void {
    this.deps.publishSendOk(msg.to)
    this.deps.logInfo(this.deps.channelLabel + ': 消息已发送到 ' + msg.to)
  }

  /**
   * 引用回复(openclaw message-send.ts reply 分支等价): POST im/v1/messages/{id}/reply。
   * replied = 成功; withdrawn = 目标不可用(调用方回落直发); 其余错误如实抛错。
   * uuid: 飞书按 UUID 一小时去重(含响应丢失场景) —— openclaw message-send.ts 纪律等价。
   * 【inc-256】replyInThread → reply_in_thread=true(线程上下文钉住); 撤回判定后的回落/不回落
   * 由调用方裁决(openclaw sendReplyOrFallbackDirect 分工等价)。
   */
  private async tryReply(token: string, replyToMessageId: string, msgType: string, content: string, replyInThread: boolean): Promise<{ status: 'replied'; messageId?: string } | { status: 'withdrawn' }> {
    const res = await fetch(
      this.deps.getBaseUrl() + '/open-apis/im/v1/messages/' + encodeURIComponent(replyToMessageId) + '/reply',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        // 【inc-256】reply_in_thread opt-in(openclaw message-send.ts 等价: ...(replyInThread ? {reply_in_thread: true} : {}))
        body: JSON.stringify({ msg_type: msgType, content, uuid: randomUUID(), ...(replyInThread ? { reply_in_thread: true } : {}) }),
      },
    )
    // 【inc-285】回执解析: reply 端点成功响应 data.message_id(openclaw receipt.platformMessageIds 等价);
    // 缺位 → 无身份不回执(如实 undefined), 投递事实仍由 envelope code 治理。
    const payload = (await res.json().catch(() => ({}))) as { code?: unknown; msg?: unknown; data?: { message_id?: unknown } }
    if (res.ok && payload.code === 0) {
      const messageId = payload.data && typeof payload.data.message_id === 'string' ? payload.data.message_id.trim() : ''
      return messageId ? { status: 'replied', messageId } : { status: 'replied' }
    }
    if (isWithdrawnReplyErrorCode(payload.code)) return { status: 'withdrawn' }
    if (!res.ok) {
      throw new Error(this.deps.channelLabel + ': reply HTTP ' + res.status)
    }
    throw new Error(this.deps.channelLabel + ': ' + (typeof payload.msg === 'string' ? payload.msg : 'unknown error') + ' (code ' + String(payload.code) + ')')
  }

  /**
   * 直发(openclaw message-send.ts create 分支 + inc-250 纪律等价):
   * receive_id_type 自目标前缀推断; HTTP 非 2xx 抛错; envelope code!==0 如实抛错(assertFeishuApiSuccess 等价);
   * 【inc-257】话题钉住 root_id(仅原生 om_ 锚点)。
   */
  private async sendDirect(token: string, msg: ChannelMessage, msgType: string, content: string): Promise<string | undefined> {
    const receiveIdType = resolveFeishuReceiveIdType(msg.to)
    // 【inc-257】话题钉住(openclaw message-send.ts create 分支等价: Feishu accepts root_id although the SDK
    // omits it from create's type) —— 有话题上下文的直发钉住话题根; 仅收原生 om_ 锚点(isFeishuNativeMessageId 验证)。
    const topicRoot = isFeishuNativeMessageId(msg.rootMessageId)
    const res = await fetch(
      this.deps.getBaseUrl() + '/open-apis/im/v1/messages?receive_id_type=' + receiveIdType,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receive_id: msg.to, msg_type: msgType, content, uuid: randomUUID(), ...(topicRoot ? { root_id: topicRoot } : {}) }),
      },
    )
    if (!res.ok) {
      const errText = await res.text()
      throw new Error(this.deps.channelLabel + ': HTTP ' + res.status + ' ' + errText.slice(0, 200))
    }
    // 【inc-285】回执解析: 直发响应 data.message_id(openclaw receipt.platformMessageIds 等价); 缺位 → 如实 undefined。
    const payload = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: { message_id?: unknown } }
    if (payload.code !== 0) {
      throw new Error(this.deps.channelLabel + ': ' + (payload.msg ?? 'unknown error') + ' (code ' + String(payload.code) + ')')
    }
    const messageId = payload.data && typeof payload.data.message_id === 'string' ? payload.data.message_id.trim() : ''
    return messageId || undefined
  }
}
