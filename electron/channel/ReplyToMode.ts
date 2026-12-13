/**
 * New World - electron/channel/ReplyToMode (inc-258)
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
 * 【v1 范围(如实声明)】
 *  - 仅实现 'off' | 'all': 本项目 InboundBridge 每事件单回复(一次 handle = 一条出站),
 *    turn 级单次语义下 'first'/'batched' 无可观测差异 —— 如实挂账 backlog, 不假接线;
 *    未知值(含 'first'/'batched')诚实回落缺省 'all', 不抛错不谎称支持。
 *  - 'off' 仅剥离回复元数据(replyToMessageId/threadId/rootMessageId); ack/typing 不受影响
 *    (反应级独立消息参照, openclaw typing keeps its target 纪律等价)。
 */

/** 回复线程治理模式(v1: off = 剥离回复元数据顶层发送; all = 正常携带, 缺省)。 */
export type ReplyToMode = 'off' | 'all'

/** 归一: 仅收显式 off/all; 未知值(openclaw first/batched 等) → undefined(调用方回落缺省)。 */
export function normalizeReplyToMode(raw: unknown): ReplyToMode | undefined {
  return raw === 'off' || raw === 'all' ? raw : undefined
}

/**
 * 解析回复线程治理模式(openclaw resolveConfiguredReplyToMode 优先序等价):
 * replyToModeByChatType[conversationType] ?? replyToMode ?? 'all'。
 * 非法值视同缺位(诚实回落下一层, 不抛错); 配置缺位 → 'all'(保持既有回复携带行为)。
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
