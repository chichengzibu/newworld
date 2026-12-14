/**
 * New World - Channel / InboundBridge (IM 真连通 · 入站 → agent → 出站闭环)
 *
 * 订阅 EventBus 的 `im:channel:incoming`，把经 IMMessageRouter 判定放行的消息
 * 交给 ReplyGenerator 生成回复，再用 ChannelRouter.send 发回 IM 通道。
 *
 * 这是此前整条链路唯一缺失的一段：
 *   send()/healthCheck() 一直是真 fetch，__pushIncoming 却只有测试在调，
 *   im:channel:incoming 没有订阅者，RouteDecision.matchedRule 没有消费方。
 *
 * 设计约束：
 *   - 不改 IMMessageRouter 的判定语义（既有单测仍成立）：
 *     无匹配规则时 allowed/sanitized 仍为 true，默认回原通道；
 *     有 matchedRule 时按 targetChannel / targetUserId 转发。
 *   - ReplyGenerator 可注入，便于本机 mock server 做真往返测试；
 *     生产由 bootstrap 注入 createLlmReplyGenerator（真 LLM 调用）。
 *   - 生成失败不静默吞掉：回一条明确、可操作的提示，并发布 reply:failed 事件。
 *   - 出站消息由 ChannelRouter.send 记入 IMMessageStore('out')，
 *     消息查看器能看到完整来回，而不是只有入站。
 */

import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { ChannelRouter } from './ChannelRouter'
import { formatInboundEnvelope } from './InboundEnvelope'
import { createTypingController, TYPING_INDICATOR_MAX_AGE_MS } from './TypingIndicator'
import type { TypingController } from './TypingIndicator'
import {
  createAckReactionHandle,
  removeAckReactionAfterReply,
  shouldAckReaction,
  ACK_REACTION_EMOJI,
  resolveAckScope,
} from './AckReaction'
import type { AckReactionHandle } from './AckReaction'
import { resolveImplicitMentionDecision, normalizeImplicitMentionsConfig, resolveBotThreadMentionPolicy } from './MentionDetection'
import { IMConfigStore } from './IMConfigStore'
import { normalizeGroupRequireMention, normalizeRequireMentionInBotThreads, resolveGroupReplyDecision, normalizeGroupMentions, resolveGroupMentionOverride, resolveGroupBotThreadMentionOverride } from './GroupReplyPolicy'
import { resolvePromptHistoryLimit, recordGroupHistoryEntry, buildGroupHistoryContext, readGroupHistory } from './ChannelHistoryWindow'
import { isBotThreadOwned } from './BotThreadOwnership'
import { resolveReplyToMode } from './ReplyToMode'
import { buildTelegramNativeQuoteCandidate } from './TelegramNativeQuote'
import { parseReplyDirectives } from './ReplyDirectives'
import { parseAttachDirectives } from './ReplyAttachDirectives'
import type { AttachDeliveryFn } from './AttachDelivery'
import {
  FailureNoticeGuard,
  makeFailureNoticeScopeKey,
  resolveFailureNoticeGovernanceFor,
} from './FailureNoticeGuard'
import type { ResolvedFailureNoticeGovernance } from './FailureNoticeGuard'
import type { Unsubscribe } from '../runtime/bridge/EventBus'
import type { ChannelKind, RouteRule } from './ChannelTypes'
import type { ChannelMessage, InboundMediaInfo } from '../contracts/types'
import { describeInboundMediaFacts } from './InboundMediaUnderstanding'

/** ChannelRouter.register 发布的入站事件载荷（含原始消息，见其 register 实现） */
export interface InboundEvent {
  channelId: string
  channelKind: ChannelKind
  message: ChannelMessage
  allowed: boolean
  sanitized: boolean
  matchedRule?: RouteRule
  rejectReason?: string
  cleanContent?: string
}

export interface ReplyContext {
  channelId: string
  channelKind: ChannelKind
  from?: string
  to: string
  cleanContent: string
  /** 【inc-230】时间信封: [通道 发送者 星期 日期 时间 偏移]; 生成器拼进用户消息, 消息时序对模型可见 */
  envelope?: string
  /** 【inc-278】群聊待处理历史上下文(openclaw buildPendingContext 等价): [历史标记 + 历史条目 + 当前消息标记 + 当前消息]
   * 包装形态; 仅群消息且历史非空时产出; 生成器优先消费(当前消息已含于上下文, 不再另行拼接)。 */
  historyContext?: string
  /** 【inc-324】入站媒体事实(inc-321 契约原事实透传) —— 生成器文本化为理解提示事实行
   * (describeInboundMediaFacts); 已下载图片经原生视觉路径直达模型。 */
  media?: InboundMediaInfo[]
  matchedRule?: RouteRule
}

export type ReplyGenerator = (ctx: ReplyContext) => Promise<string>

export interface InboundBridgeOptions {
  replyGenerator?: ReplyGenerator
  /** 单条回复最大长度（Telegram 单消息上限 4096 字符） */
  maxReplyLength?: number
  /** 【inc-326】附件投递面([[attach:<path>]] 根守卫 + 上传编排; 缺位 = 附件指令诚实丢弃) */
  attachDelivery?: AttachDeliveryFn
}

const DEFAULT_MAX_REPLY_LENGTH = 4000
/** 未配置模型时的确定性兜底生成器（测试 / 无模型环境用，不编造内容） */
const echoGenerator: ReplyGenerator = async (ctx) =>
  `[New World] 已收到你的消息（${ctx.cleanContent.slice(0, 60)}）`

export class InboundBridge {
  private static instance: InboundBridge
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private router = ChannelRouter.getInstance()
  private replyGenerator: ReplyGenerator
  private maxReplyLength: number
  /** 【inc-326】附件投递函数(缺位 null = 附件指令诚实丢弃) */
  private attachDelivery: AttachDeliveryFn | null = null
  /** 【inc-263】失败通知治理状态机(生成失败 / 发送失败回执去重 + 冷却 + 阈值; 内存态, 时钟缺省 Date.now) */
  private failureNoticeGuard = new FailureNoticeGuard()
  private unsubscribe: Unsubscribe | null = null
  private started = false

  private constructor(opts: InboundBridgeOptions = {}) {
    this.replyGenerator = opts.replyGenerator ?? echoGenerator
    this.maxReplyLength = opts.maxReplyLength ?? DEFAULT_MAX_REPLY_LENGTH
    this.attachDelivery = opts.attachDelivery ?? null
  }

  public static getInstance(opts: InboundBridgeOptions = {}): InboundBridge {
    if (!InboundBridge.instance) InboundBridge.instance = new InboundBridge(opts)
    else if (opts.replyGenerator) InboundBridge.instance.replyGenerator = opts.replyGenerator
    else if (opts.attachDelivery) InboundBridge.instance.attachDelivery = opts.attachDelivery
    return InboundBridge.instance
  }

  /** 仅供单测隔离单例状态 */
  public static reset(): void {
    if (InboundBridge.instance) InboundBridge.instance.stop()
    InboundBridge.instance = undefined as unknown as InboundBridge
  }

  /** 注入 / 替换回复生成器（配置热更新或测试用） */
  setReplyGenerator(gen: ReplyGenerator): void {
    this.replyGenerator = gen
  }

  isStarted(): boolean { return this.started }

  start(): void {
    if (this.started) return
    this.started = true
    this.unsubscribe = this.bus.subscribe('im:channel:incoming', (payload) =>
      this.handle(payload),
    )
    this.log.info('InboundBridge: 入站 → 回复闭环已启动')
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  /** 处理一条入站事件。公开以便测试直调（不依赖 EventBus 时序）。 */
  async handle(payload: unknown): Promise<void> {
    const ev = payload as InboundEvent | undefined
    if (!ev || typeof ev !== 'object') return
    if (!ev.channelId || !ev.message) return
    if (!ev.allowed || !ev.sanitized) {
      this.log.debug(`InboundBridge: 消息被拒绝，跳过 (${ev.rejectReason ?? 'unknown'})`)
      return
    }
    const clean = (ev.cleanContent ?? '').trim()
    // 【inc-324】纯媒体消息不再丢弃(openclaw agent-turn-attachments hasInboundMedia
    // 分派纪律等价): 文本缺位时媒体事实即理解对象, 经 ctx.media 传生成器。
    const media = Array.isArray(ev.message.media) ? ev.message.media : []
    const mediaFactsText = describeInboundMediaFacts(media)
    if (!clean && !mediaFactsText) return

    const ctx: ReplyContext = {
      channelId: ev.channelId,
      channelKind: ev.channelKind,
      from: ev.message.from,
      to: ev.message.to,
      cleanContent: clean,
      // 【inc-324】媒体事实透传(缺位 = 空数组, 不造键)
      ...(media.length > 0 ? { media } : {}),
      envelope: formatInboundEnvelope({
        channelKind: ev.channelKind,
        sender: ev.message.from,
        receivedAt: ev.message.receivedAt,
        senderUtcOffsetMinutes: ev.message.senderUtcOffsetMinutes,
      }),
      ...(ev.matchedRule ? { matchedRule: ev.matchedRule } : {}),
    }

    // 【inc-254】隐式提及决策(策略层纯函数, 群回复门与 ack 门两处复用一次计算; 自原 ack 段前移)
    // 【inc-248】策略输入读通道 implicitMentions 开关(openclaw resolveChannelImplicitMentions
    // account → channel → defaults → shipped 解析本项目无对应物 —— 单账号通道只读本通道配置;
    // 配置缺位 → 归一为空对象 → allowlist 全允许, 等价 shipped defaults)。
    // normalizeImplicitMentionsConfig 为运行时归一层(只收显式布尔, 未知键/非布尔值丢弃)。
    const channelConfig = IMConfigStore.getInstance().get(ev.channelKind)
    const implicitMentionsConfig = normalizeImplicitMentionsConfig(channelConfig?.implicitMentions)

    // 【inc-278】群消息待处理历史窗口上限(openclaw resolvePromptHistoryLimit 等价: 通道级配置
    // 缺省 50 / 上限 200 / 0 = 禁用; openclaw 每通道 historyLimit ?? 全局 groupChat 两层, 本项目
    // 单账号通道仅通道级面, 如实声明)。仅群消息消费(直聊无历史面)。
    const historyLimit = resolvePromptHistoryLimit(channelConfig?.groupHistoryLimit)
    // 【inc-274】bot 线程提及策略(openclaw resolveBotThreadMentionPolicy 等价):
    // 所有权事实 = 本地出站跟踪(本机在该线程发送过携带 threadId 的消息 —— openclaw 根作者判定的
    // 参与近似, 通道无消息读取 API, 偏离如实声明); 三态覆盖: true = 仅显式提及有效(隐式提及过滤为
    // 仅 native); false = 免提及; undefined = 跟随通道级门控。
    const isBotOwnedThread = ev.message.threadId
      ? isBotThreadOwned(ev.channelId, ev.message.to ?? '', ev.message.threadId)
      : false
    // 【inc-275】每群提及策略覆盖(openclaw groups.<chatId>.requireMention 等价):
    // 级联 = 每群显式布尔 > 通道级 requireMention; 有效值作为 bot 线程三态覆盖的基值
    // (openclaw 层叠纪律: 群级 requireMention 解析后 bot 线程覆盖再叠加)。
    const groupMentions = normalizeGroupMentions(channelConfig?.groupMentions)
    const effectiveGroupRequireMention =
      resolveGroupMentionOverride(groupMentions, ev.message.to) ?? normalizeGroupRequireMention(channelConfig)
    const botThreadPolicy = resolveBotThreadMentionPolicy({
      isBotOwnedThread,
      // 【inc-276】每群 bot 线程覆盖优先(openclaw group ?? account 继承等价), 缺位 = 通道级三态
      requireMentionInBotThreads:
        resolveGroupBotThreadMentionOverride(groupMentions, ev.message.to) ??
        normalizeRequireMentionInBotThreads(channelConfig),
      requireMention: effectiveGroupRequireMention, // 【inc-275】每群覆盖基值(未命中 = 通道级原值)
      implicitMentionKinds: ev.message.implicitMentionKinds,
    })
    const mentionDecision = resolveImplicitMentionDecision({
      facts: {
        wasMentioned: ev.message.wasMentioned === true,
        implicitMentionKinds: botThreadPolicy.implicitMentionKinds,
      },
      policy: { implicitMentions: implicitMentionsConfig },
    })
    // 【inc-254】群回复门控(openclaw resolveFeishuReplyPolicy + mentionedBot || !requireMention 分派纪律等价):
    // 配置 requireMention=true 时群消息未检测提及 bot → 不生成不发送(静默日志回执),
    // 避免群聊逐条刷屏; 直聊永不门控; 平台缺 mention 事实不静默(无法评估 → 保持可响应);
    // 缺省 false = 保持既有逐条回复行为(显式 opt-in)。取证见 GroupReplyPolicy。
    const groupReplyDecision = resolveGroupReplyDecision({
      conversationType: ev.message.conversationType,
      requireMention: botThreadPolicy.requireMention, // 【inc-274】bot 线程策略覆盖后值(未命中覆盖 = 通道级原值)
      canDetectMention: ev.message.canDetectMention === true,
      effectiveWasMentioned: mentionDecision.effectiveWasMentioned,
    })
    if (!groupReplyDecision.dispatch) {
      // 【inc-278】门控静默消息待处理历史记录(openclaw bot.ts 432-450 等价: ingress.admission !== dispatch
      // → record({historyKey, limit, entry}); 仅群消息 —— bot 后续被触发时获得「静默期间群内说了什么」的上下文。
      if (ev.message.conversationType === 'group') {
        recordGroupHistoryEntry(ev.channelId, ev.message.to ?? '', {
          sender: ev.message.from ?? 'unknown',
          // 【inc-324】纯媒体消息静默记录以事实行兜底(历史条目诚实, 不留空 body)
          body: clean || mediaFactsText,
          ...(ev.message.receivedAt !== undefined ? { timestamp: ev.message.receivedAt } : {}),
          ...(ev.message.providerMessageId ? { messageId: ev.message.providerMessageId } : {}),
        }, historyLimit)
      }
      this.log.info(
        'InboundBridge: 群消息回复门控静默(' + (groupReplyDecision.suppressReason ?? 'mention-required') + ', 通道=' + ev.channelId + ', 会话=' + (ev.message.to ?? 'unknown') + ')',
      )
      return
    }

    // 【inc-278】分派侧待处理历史(openclaw turn 管线 history 参数等价 —— 本项目单轮生成器在本层记录):
    // 先自既有历史构建上下文(当前消息未入历史, 避免历史与当前重复), 再记录当前消息(历史恒持最近 limit 条群会话流)。
    if (ev.message.conversationType === 'group' && historyLimit > 0) {
      const understood = clean || mediaFactsText
      const ctxContent = ctx.envelope ? `${ctx.envelope} ${understood}` : understood
      if (readGroupHistory(ev.channelId, ev.message.to ?? '', historyLimit).length > 0) {
        ctx.historyContext = buildGroupHistoryContext(ev.channelId, ev.message.to ?? '', ctxContent, historyLimit)
      }
      recordGroupHistoryEntry(ev.channelId, ev.message.to ?? '', {
        sender: ev.message.from ?? 'unknown',
        // 【inc-324】纯媒体消息历史条目以事实行兜底
        body: clean || mediaFactsText,
        ...(ev.message.receivedAt !== undefined ? { timestamp: ev.message.receivedAt } : {}),
        ...(ev.message.providerMessageId ? { messageId: ev.message.providerMessageId } : {}),
      }, historyLimit)
    }

    // inc-243: typing 指示器生命周期 —— 仅实现了 typing 原语的平台启用(Telegram/Discord 原生,
    // 其余平台如实不启用); 生命周期失败一律非致命 —— typing 指示器是活性信号, 永不影响回复路径。
    // typing 发生在入站通道(用户在等待这个会话), 路由改道回复目标也不改变。
    const channel = this.router.get(ev.channelId)
    const typingFn = channel?.typing ? channel.typing.bind(channel) : undefined
    let typing: TypingController | null = null
    // 【inc-249】新鲜度门(openclaw extensions/feishu reply-dispatcher.ts TYPING_INDICATOR_MAX_AGE_MS = 2min 等价):
    // 陈旧重放(投递积压/压缩后重放)不复活活性信号; openclaw 仅对飞书适用(飞书 reaction typing
    // 持久 + 每次附加推送才有泛洪危害), 本项目泛化到全部通道 —— 更严格的重放卫生,
    // 无 receivedAt 的消息不受影响。
    const typingTargetFresh =
      ev.message.receivedAt === undefined ||
      !Number.isFinite(ev.message.receivedAt) ||
      Date.now() - ev.message.receivedAt <= TYPING_INDICATOR_MAX_AGE_MS
    if (typingFn && ev.message.to && typingTargetFresh) {
      const typingRef = ev.message.to
      typing = createTypingController({
        // 【inc-249】msgRef 透传 —— 飞书 typing = 给入站消息加 "Typing" 反应, 需消息级参照
        // (openclaw typingTargetMessageId 等价); 不需消息参照的平台忽略之(Telegram/Discord 作用于会话)。
        start: () => typingFn('start', typingRef, ev.message.providerMessageId),
        // inc-243: stop 原语透传 —— 无停止原语的平台(Telegram/Discord)实现为 no-op, 有实现的平台如实被调用
        stop: () => typingFn('stop', typingRef, ev.message.providerMessageId),
        onStartError: (err) =>
          this.log.warn('InboundBridge: typing 指示器启动失败(非致命): ' + (err instanceof Error ? err.message : String(err))),
      })
      void typing.onReplyStart()
    }

    // inc-244: ack 反应 —— 回复回合开始给入站消息加「已见」反应(openclaw ack-reactions 等价)。
    // 门控(shouldAckReaction, 【inc-245】scope 按会话类型解析): DM = direct, 群 = group-mentions;
    // 均需平台实现 reaction 原语 + 平台消息 id; 群消息另需平台 mention 事实(接收端接线, 缺位不 ack)。
    // 【inc-254】隐式提及决策(mentionDecision)已前移至 typing 门之前 ——
    // 群回复门与 ack 门两处复用一次计算(inc-247/248 归一纪律不变, 见前移位注释)。
    const reactionFn = channel?.reaction ? channel.reaction.bind(channel) : undefined
    let ackHandle: AckReactionHandle | null = null
    if (
      reactionFn &&
      ev.message.providerMessageId &&
      ev.message.to &&
      shouldAckReaction({
        // 【inc-245】scope 按会话类型解析: DM = direct(保留 inc-244 行为), 群 = group-mentions(openclaw 缺省 scope)
        scope: resolveAckScope(ev.message.conversationType),
        inboundEventKind: 'user_request',
        isDirect: ev.message.conversationType === 'direct',
        isGroup: ev.message.conversationType === 'group',
        // 【inc-245】openclaw 调用点等价(telegram bot-message-context / discord process-reactions): isMentionableGroup: isGroup
        isMentionableGroup: ev.message.conversationType === 'group',
        // 【inc-245】平台 mention 事实 —— 接收端已接线(Telegram getMe + entities / Discord READY + mentions);
        // 其余平台无事实 → false(保守如实)
        canDetectMention: ev.message.canDetectMention === true,
        // 【inc-247】隐式提及策略层(openclaw resolveInboundMentionDecision 等价):
        // effectiveWasMentioned = 显式提及 || 隐式提及(allowlist 过滤; v1 无策略配置 → 收集到的种类一律计入,
        // 等价 openclaw shipped defaults replyToBot=true; config-driven implicitMentions 开关留 backlog)
        effectiveWasMentioned: mentionDecision.effectiveWasMentioned,
      })
    ) {
      const chatRef = ev.message.to
      const messageRef = ev.message.providerMessageId
      ackHandle = createAckReactionHandle({
        ackReactionValue: ACK_REACTION_EMOJI,
        send: () => reactionFn('add', { chatRef, messageRef, emoji: ACK_REACTION_EMOJI }),
        remove: () => reactionFn('remove', { chatRef, messageRef, emoji: ACK_REACTION_EMOJI }),
        onSendError: (err) =>
          this.log.warn('InboundBridge: ack 反应附加失败(非致命): ' + (err instanceof Error ? err.message : String(err))),
      })
    }

    // 【inc-263】失败通知治理: 生成失败诚实回执经 FailureNoticeGuard 去重 + 冷却 + 阈值门控
    // (openclaw sent-thread-cache failure-notice 族 + telegram-error-policy 冷却族 + failure-alerts
    // after 阈值族三族融合; 策略面 IMConfig.failureNoticeGovernance, 缺省 always / 1h / 1)。
    // 抑制不吞事件: reply:failed 照常发布(附 noticeSuppressed 抑制原因), 仅不发用户可见回执。
    // 【inc-268】每会话解析(openclaw errorPolicy 层叠等价): 精确会话键 > '*' 通配 > 通道级 > 缺省;
    // 【inc-272】话题级覆盖(openclaw topics 字段合并等价): 携带 threadId 时话题级字段优先于会话级。
    const noticeGov = resolveFailureNoticeGovernanceFor(channelConfig?.failureNoticeGovernance, ev.message.to, ev.message.threadId)
    const noticeScopeKey = makeFailureNoticeScopeKey(ev.channelId, ev.message.to, ev.message.threadId)
    let reply: string
    let failureFingerprint = ''
    try {
      reply = (await this.replyGenerator(ctx)).trim()
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      this.log.warn(`InboundBridge: 生成回复失败: ${reason}`)
      this.failureNoticeGuard.noteFailure(noticeScopeKey)
      const decision = this.failureNoticeGuard.shouldNotify(noticeScopeKey, reason, noticeGov)
      void this.bus.publish('im:channel:reply:failed', {
        channelId: ev.channelId,
        stage: 'generate',
        error: reason,
        ...(decision.notify ? {} : { noticeSuppressed: decision.reason }),
      })
      if (!decision.notify) {
        this.log.info(
          'InboundBridge: 生成失败回执被治理抑制(' + (decision.reason ?? 'unknown') + ', 通道=' + ev.channelId + ')',
        )
        typing?.onCleanup()
        return
      }
      // 诚实回执：把可操作的原因告诉 IM 用户，而不是伪造一个回答
      reply = `[New World] 暂时无法生成回复：${reason}`
      failureFingerprint = reason
    }
    // inc-243: 回复生成完毕(成功/失败均计) —— 发送最终消息前停 typing 刷新
    typing?.onCleanup()
    if (!reply) return

    // 【inc-286】手动回复标签消费面(openclaw reply directive tag 融合等价):
    // 模型可携带 [[reply_to_current]] / [[reply_to:<id>]] 投递指令标签,
    // 投递前剥离(卫生: 标签永不抵达 IM 用户; replyToMode off 显式参照同剥离)。
    const directives = parseReplyDirectives(reply)
    // 【inc-326】附件指令解析(独立标签面: 附件参照与投递指令语义不同; 围栏代码块内不消费)
    const attachParsed = parseAttachDirectives(directives.text)
    const attachPaths = attachParsed.paths
    if (!attachParsed.text) {
      // 回复仅为指令/附件标签 → 有附件独立投递; 无正文不发空消息(诚实)
      if (attachPaths.length > 0) await this.deliverAttachments(ev, attachPaths)
      this.log.info(
        'InboundBridge: reply contains only directive tags, skipping empty send (channel=' + ev.channelId + ')',
      )
      return
    }

    const target = this.resolveTarget(ev)
    const outbound: ChannelMessage = {
      to: target.to,
      from: 'new-world',
      text: attachParsed.text.slice(0, this.maxReplyLength),
    }
    // 【inc-253】引用回复接线(openclaw defaultReplyTargetMessageId 等价):
    // 回原通道时携带入站消息 id —— 飞书/Lark 族发送编排经 reply 端点引用回复,
    // 目标撤回/删除(230011/231003)自动回落直发; 跨通道改道不携带(源平台消息 id 在目标通道无意义);
    // 其它平台暂不消费该字段(如实: 仅飞书/Lark 族接线, 其余留 backlog)。
    // 【inc-256】线程锚点携带: 入站 threadId(飞书事件 root_id/thread_id) → 出站线程纪律
    // (reply_in_thread 钉住 + 线程回复不回落顶层); 同样仅同通道, 其余平台不消费。
    // 【inc-257】话题根锚点携带: 入站 rootMessageId(飞书话题事件 root_id) → 出站直发话题钉住
    // (create root_id) + 线程回复撤回话题锚定回落(openclaw reply-dispatcher.ts rootId 等价)。
    // 【inc-258】replyToMode 治理(openclaw reply-threading.ts createReplyToModeFilterForChannel off 分支等价):
    // 'off' → 剥离回复元数据(顶层发送); ack/typing 不受影响(反应级独立参照)。
    // 非法值诚实回落 'all'(resolveReplyToMode 归一); 配置缺位 → 'all' 保持既有行为。
    if (target.channelId === ev.channelId) {
      if (resolveReplyToMode(channelConfig, ev.message.conversationType) !== 'off') {
        if (directives.replyToExplicitId) {
          // 【inc-286】显式回复指令参照(openclaw replyToId lastExplicitId 优先等价):
          // 模型明确指定消息 id → 作为出站参照。诚实缺位: 显式参照不携带原生引用文本 ——
          // 引用 tied 于入站原文, 平台不提供任意 id 的内容拉取(backlog)。
          outbound.replyToMessageId = directives.replyToExplicitId
        } else if (ev.message.providerMessageId) {
          outbound.replyToMessageId = ev.message.providerMessageId
          // 【inc-279】原生引用(openclaw native-quote.ts buildTelegramNativeQuoteCandidate 等价):
          // 入站原文前缀截断 1024 UTF-16 码元 + position 0(前缀引用纪律); 仅 Telegram 消费
          // (sendMessage reply_parameters.quote), 其余平台如实忽略; 引用被拒时发送端
          // 回落 legacy 参照重试一次(withTelegramNativeQuoteFallback 等价), 回复目标不丢。
          const quote = buildTelegramNativeQuoteCandidate({ text: ev.message.text })
          if (quote) {
            outbound.replyQuoteText = quote.text
            outbound.replyQuotePosition = quote.position
          }
        }
        if (ev.message.threadId) {
          outbound.threadId = ev.message.threadId
        }
        if (ev.message.rootMessageId) {
          outbound.rootMessageId = ev.message.rootMessageId
        }
      }
    }
    const result = await this.router.send(target.channelId, outbound)
    void this.bus.publish(result.ok ? 'im:channel:reply:sent' : 'im:channel:reply:failed', {
      channelId: ev.channelId,
      targetChannelId: target.channelId,
      to: target.to,
      ...(result.ok ? {} : { stage: 'send', error: result.error }),
    })
    // 【inc-263】治理状态推进: 失败回执已送达 → 臂冷却窗; 健康回复 → 恢复重置
    // (openclaw recordSlackThreadFailureNotice + complete()/recovery 清除事件等价)。
    if (result.ok) {
      if (failureFingerprint) this.failureNoticeGuard.record(noticeScopeKey, failureFingerprint, noticeGov)
      else this.failureNoticeGuard.reset(noticeScopeKey)
    } else if (!failureFingerprint) {
      // 【inc-263】发送失败诚实回执: 常规回复发送失败不再对用户静默 —— 同治理尝试一条回执
      // (回执自身送达失败不再通知 —— 无递归; 失败事件上方已发布)。
      await this.sendFailureNotice(ev, target, result.error ?? 'unknown', noticeGov)
    } else {
      // 【inc-267】生成失败回执发送失败 —— openclaw lastFailureNotificationDelivery* 追踪等价:
      // 未送达事实入追踪(跨重启可见, IPC 可见面), 不再零痕迹静默丢失;
      // 指纹未 record → 同因下次失败再通知(隐式重试语义不变)。
      this.failureNoticeGuard.markReceiptUndelivered(noticeScopeKey, result.error ?? 'unknown')
      this.log.warn('InboundBridge: 生成失败回执发送失败(非致命, 已记未送达追踪): ' + (result.error ?? 'unknown'))
    }
    // 【inc-326】附件投递 —— 与文本正文独立(附件失败仅记日志, 不影响已送达文本与已报失败)
    if (attachPaths.length > 0) await this.deliverAttachments(ev, attachPaths)

    // inc-244: 回复路径已结束 —— 移除 ack 反应(仅附加真正成功才移除, openclaw removeAckReactionAfterReply 纪律; 非致命)
    removeAckReactionAfterReply({
      removeAfterReply: true,
      handle: ackHandle,
      onError: (err) =>
        this.log.warn('InboundBridge: ack 反应移除失败(非致命): ' + (err instanceof Error ? err.message : String(err))),
    })
  }

  /**
   * 【inc-326】附件投递(非致命): 投递面异常仅记日志 —— 附件是回复的附加物,
   * 永不反噬已送达的文本正文与既有失败治理。
   */
  private async deliverAttachments(ev: InboundEvent, paths: string[]): Promise<void> {
    if (paths.length === 0) return
    if (!this.attachDelivery) {
      // 未接投递面 → 附件指令诚实丢弃(留痕, 不假装已发送)
      this.log.info('InboundBridge: 附件指令被诚实丢弃(未接投递面; channel=' + ev.channelId + ')')
      return
    }
    try {
      await this.attachDelivery({
        channelKind: ev.channelKind,
        channelId: ev.channelId,
        targetUserId: ev.message.from ?? '',
        paths,
      })
    } catch (error) {
      this.log.warn('InboundBridge: 附件投递失败(非致命): ' + (error instanceof Error ? error.message : String(error)))
    }
  }

  /**
   * 【inc-263】发送失败诚实回执: 常规回复发送失败时尝试一条用户可见回执(openclaw terminal
   * failure notification 纪律等价)。同治理: 阈值未到 / 窗内已通知 → 抑制; 送达 → 臂冷却窗。
   * 回执送达失败不再通知(无递归, 诚实静默); 失败事件已由主路径发布。
   */
  private async sendFailureNotice(
    ev: InboundEvent,
    target: { channelId: string; to: string },
    errorText: string,
    gov: ResolvedFailureNoticeGovernance,
  ): Promise<void> {
    const scopeKey = makeFailureNoticeScopeKey(ev.channelId, ev.message.to, ev.message.threadId)
    this.failureNoticeGuard.noteFailure(scopeKey)
    const decision = this.failureNoticeGuard.shouldNotify(scopeKey, errorText, gov)
    if (!decision.notify) {
      this.log.info(
        'InboundBridge: 发送失败回执被治理抑制(' + (decision.reason ?? 'unknown') + ', 通道=' + ev.channelId + ')',
      )
      return
    }
    try {
      const notice = await this.router.send(target.channelId, {
        to: target.to,
        from: 'new-world',
        text: `[New World] 消息发送失败：${errorText}`.slice(0, this.maxReplyLength),
      })
      if (notice.ok) {
        this.failureNoticeGuard.record(scopeKey, errorText, gov)
      } else {
        // 【inc-267】回执未送达追踪(openclaw delivery trace 等价): 无递归通知, 诚实记录。
        this.failureNoticeGuard.markReceiptUndelivered(scopeKey, notice.error ?? 'unknown')
        this.log.warn('InboundBridge: 发送失败回执未送达(非致命, 已记追踪): ' + (notice.error ?? 'unknown'))
      }
    } catch (e) {
      const errText = e instanceof Error ? e.message : String(e)
      this.failureNoticeGuard.markReceiptUndelivered(scopeKey, errText)
      this.log.warn('InboundBridge: 发送失败回执发送异常(非致命): ' + errText)
    }
  }
  /** inc-267: 未送达失败回执追踪快照(IPC 可见面; openclaw 送达追踪读投影等价)。 */
  noticeReceiptTraces(): Array<{ scopeKey: string; atMs: number; error: string }> {
    return this.failureNoticeGuard.receiptTraces()
  }

  /**
   * 决定回复目标：
   *   - 无规则 / 规则指向本通道 → 回原通道原会话；
   *   - 规则指向其它通道 → 找该 kind 已注册的通道，发到 targetUserId；
   *   - 目标通道未注册 → 回退原通道原会话，避免把消息发到错误的人。
   */
  private resolveTarget(ev: InboundEvent): { channelId: string; to: string } {
    const rule = ev.matchedRule
    if (!rule?.targetChannel || rule.targetChannel === ev.channelKind) {
      return { channelId: ev.channelId, to: ev.message.to }
    }
    const target = this.router.listByKind(rule.targetChannel)[0]
    if (!target) {
      this.log.warn(`InboundBridge: 目标通道 ${rule.targetChannel} 未注册，回退原通道`)
      return { channelId: ev.channelId, to: ev.message.to }
    }
    return {
      channelId: target.id,
      to: rule.targetUserId?.trim() || ev.message.to,
    }
  }
}
