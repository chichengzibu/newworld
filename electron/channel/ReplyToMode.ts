/**
 * New World - electron/channel/ReplyToMode (inc-258/inc-284)
 *
 * 回复线程治理纯函数(openclaw src/auto-reply/reply/reply-threading.ts 等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc258-research-raw*.json, 活体实取)】
 *  - reply-threading.ts resolveConfiguredReplyToMode: accountConfig.replyToModeByChatType[chatType] ??
 *    accountConfig.replyToMode ?? channelConfig.replyToModeByChatType[chatType] ?? channelConfig.replyToMode ?? 'all'
 *    —— 每 chat-type 覆盖优先于通道缺省(本项目单账号通道, account 层省略, 同构简化)。
 *  - createReplyToModeFilterForChannel off 分支: mode 'off' → 剥离 replyToId(顶层发送);
 *    'all' → 原样放行; 单次模式(isSingleUseReplyToMode = 'first' | 'batched', reply-reference.ts 取证)
 *    → 同投递周期首个回复保留参照, 后续抑制(replyTargetSuppressed)。
 *  - 默认 'all'; 官方文档 docs/channels/slack.md: threading/history 配置族(replyToMode/replyToModeByChatType)。
 *
 * 【inc-284 范围(如实声明)】
 *  - 全集接受: openclaw channels.slack.replyToMode 文档全集 off|first|all|batched
 *    (threads-and-sessions.md 活体取证, 存档 inc284-openclaw-docs-*); first/batched 为单次
 *    使用模式(isSingleUseReplyToMode = first|batched, reply-reply-reference.ts 活体取证)。
 *  - 单次语义折叠: 本项目 InboundBridge 每事件单回复(一次 handle = 一条出站),
 *    每回合唯一回复即首个回复 —— first/batched 与 all 可观测等价(均携带回复参照)。
 *    接受全集 = 配置面忠实(外部配置携 first/batched 不再被静默改写); openclaw 多载荷
 *    回合单次规划器(createReplyReferencePlanner peek/use/markSent)无消费方, 挂账 backlog。
 *  - 'off' 仅剥离回复元数据(replyToMessageId/threadId/rootMessageId); ack/typing 不受影响
 *    (反应级独立消息参照, openclaw typing keeps its target 纪律等价)。
 *  - 显式参照同受治理: openclaw off 禁用可选出站回复线程化含显式 [[reply_to_*]] 标签
 *    (threads-and-sessions.md 活体取证) —— IPC channel:send replyToId 于 mode=off 同剥离。
 *  - 缺省偏离(如实): openclaw Slack 域缺省 off, 本项目缺省 all —— 保持 inc-253 至 inc-283
 *    线程/参照链接受体验为默认; 顶层发送可经 off 显式选择(通道级或每 chat-type)。
 */

/** 回复线程治理模式(openclaw 全集 off|first|all|batched; off = 剥离回复元数据顶层发送;
 * all = 正常携带, 缺省; first/batched = 单次使用模式, 本项目单回复回合等价 all —— 见头注)。 */
export type ReplyToMode = 'off' | 'first' | 'all' | 'batched'

/** 归一: 收显式全集 off/first/all/batched(openclaw 文档全集等价); 未知值 → undefined(调用方回落缺省)。 */
export function normalizeReplyToMode(raw: unknown): ReplyToMode | undefined {
  return raw === 'off' || raw === 'first' || raw === 'all' || raw === 'batched' ? raw : undefined
}

/** 单次使用模式判定(openclaw isSingleUseReplyToMode 等价, reply-reply-reference.ts 活体取证):
 * first/batched —— 同投递周期仅首个回复携带参照。本项目每事件单回复(每回合唯一回复即首个回复),
 * 单次与 all 可观测等价; 本判定为语义预留面(多载荷回合规划器接线时消费, backlog)。 */
export function isSingleUseReplyToMode(mode: ReplyToMode | undefined): boolean {
  return mode === 'first' || mode === 'batched'
}

/**
 * 解析回复线程治理模式(openclaw resolveConfiguredReplyToMode 优先序等价):
 * replyToModeByChatType[conversationType] ?? replyToMode ?? 'all'。
 * 非法值视同缺位(诚实回落下一层, 不抛错); 配置缺位 → 'all'(保持既有回复携带行为)。
 * 【inc-284】first/batched 为合法值(单次语义折叠, 见头注); 主动发送无 conversationType
 * 时仅通道级 ?? 缺省生效(每 chat-type 覆盖不越界, IPC 显式参照治理同此纪律)。
 */
export function resolveReplyToMode(
  config: { replyToMode?: unknown; replyToModeByChatType?: unknown } | undefined,
  conversationType: 'direct' | 'group' | undefined,
): ReplyToMode {
  if (config) {
    const byChatType = config.replyToModeByChatType
    if (conversationType && byChatType && typeof byChatType === 'object') {
      const perType = (byChatType as Record<string, unknown>)[conversationType]
      const normalized = normalizeReplyToMode(perType)
      if (normalized) return normalized
    }
    const channelMode = normalizeReplyToMode(config.replyToMode)
    if (channelMode) return channelMode
  }
  return 'all'
}
