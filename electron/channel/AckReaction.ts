/**
 * New World - electron/channel/AckReaction (inc-244)
 *
 * 确认反应(ack reaction)门控与句柄(openclaw ack-reactions.ts 等价纪律)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc244-research-raw1.json + inc243-research-raw1.json 活体实取)】
 *  - src/channels/ack-reactions.ts(4165B): shouldAckReaction 门控(scope: all/direct/group-all/group-mentions/off/none,
 *    默认 group-mentions; 环境群事件 room_event 静默除非显式 all; group-mentions 需 mentionable+canDetect+mentioned,
 *    上游门已证明会话归属时可 bypass) + createAckReactionHandle(eager send + Promise<boolean> + 空值返 null) +
 *    removeAckReactionAfterReply(仅附加成功才移除, 失败已由句柄上报, 非致命)。
 *  - src/channels/status-reactions.ts DEFAULT_EMOJIS: queued = 👀(消息已见/处理中)。
 *  - extensions/telegram/src/send-actions.ts reactMessageTelegram: setMessageReaction(chatId, messageId, reactions);
 *    附加 = [{type:emoji, emoji}], 移除 = 空列表(无逐 emoji 移除原语)。
 *  - extensions/discord/src/send.reactions.ts: createOwnMessageReaction / deleteOwnMessageReaction
 *    (PUT/DELETE /channels/{ch}/messages/{msg}/reactions/{emoji}/@me)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 【inc-245】scope 按会话类型解析(resolveAckScope): DM = direct(保留 inc-244 已发布行为), 群 = group-mentions
 *    (openclaw 缺省 scope, 需平台 mention 事实 —— MentionDetection.ts 取证接线)。openclaw 缺省 group-mentions 不 ack
 *    DM(isMentionableGroup: isGroup 调用点取证, 见 inc-245 调研文档) —— 本项目保留 DM ack 属产品决策, 偏离如实声明。
 *  - 句柄错误回调单一化(openclaw 二级 catch 链简化为单 catch —— onError 为日志回调不再抛)。
 */

/** ack 反应 emoji —— openclaw status-reactions.ts DEFAULT_EMOJIS.queued = 👀(消息已见/回复在途) */
export const ACK_REACTION_EMOJI = '👀'
/**
 * DM 的 ack scope —— 保留 inc-244 已发布行为(inc-245 起群走 group-mentions, 见 resolveAckScope)。
 */
export const ACK_REACTION_SCOPE_DM: AckReactionScope = 'direct'

export type AckReactionScope = 'all' | 'direct' | 'group-all' | 'group-mentions' | 'off' | 'none'

/**
 * 【inc-245】ack scope 按会话类型解析 —— DM 走 direct(保留 inc-244 已发布行为), 群走 group-mentions
 * (openclaw 缺省 scope, 需平台 mention 事实: canDetectMention + effectiveWasMentioned, MentionDetection.ts 接线)。
 * conversationType 缺位 → direct(isDirect 亦 false → 门控 false, 诚实不 ack)。
 */
export function resolveAckScope(conversationType: 'direct' | 'group' | undefined): AckReactionScope {
  return conversationType === 'group' ? 'group-mentions' : ACK_REACTION_SCOPE_DM
}

export interface AckReactionGateParams {
  scope: AckReactionScope | undefined
  /** 入站事件种类 —— 'user_request' 用户消息; 'room_event' 环境群事件(openclaw 同名语义) */
  inboundEventKind?: 'user_request' | 'room_event'
  isDirect: boolean
  isGroup: boolean
  /** 群是否可 mention 机器人(openclaw isMentionableGroup) */
  isMentionableGroup: boolean
  /** 是否可检测 mention(openclaw canDetectMention) */
  canDetectMention: boolean
  /** 消息是否实际 @ 了机器人(含通道侧 mention 归一) */
  effectiveWasMentioned: boolean
  /** 上游门已证明该消息属于活跃会话(如群激活态), 可代替字面 mention(openclaw shouldBypassMention) */
  shouldBypassMention?: boolean
}

/**
 * ack 反应门控(openclaw ack-reactions.ts shouldAckReaction 等价, 纯函数无 IO)。
 * scope 缺省 = group-mentions(openclaw 同); 未知 scope 值一律 false(不猜)。
 */
export function shouldAckReaction(params: AckReactionGateParams): boolean {
  const scope = params.scope ?? 'group-mentions'
  if (scope === 'off' || scope === 'none') return false
  // 环境群事件保持静默, 除非操作者显式选了无条件 scope(openclaw 同纪律 —— 所有通道同一 all 契约)
  if (params.inboundEventKind === 'room_event' && scope !== 'all') return false
  if (scope === 'all') return true
  if (scope === 'direct') return params.isDirect
  if (scope === 'group-all') return params.isGroup
  if (scope === 'group-mentions') {
    if (!params.isMentionableGroup || !params.canDetectMention) return false
    // 群是否「必须」mention 是另一层策略: 应答所有消息的群仍然 ack 寻址本体的消息;
    // 群激活态可代替字面 mention(openclaw 注记同)
    return params.effectiveWasMentioned || params.shouldBypassMention === true
  }
  return false
}

export interface AckReactionHandle {
  /** 附加结果 —— true = 反应已附加(仅附加成功才尝试移除) */
  ackReactionPromise: Promise<boolean>
  ackReactionValue: string
  remove: () => Promise<void>
}

/**
 * 创建 ack 反应句柄(openclaw createAckReactionHandle 等价): eager send —— 调用方在平台 API
 * 解析期间继续处理; 空 emoji 返 null(无物可加); 同步抛出也折算进同一 Promise<boolean> 流。
 */
export function createAckReactionHandle(params: {
  ackReactionValue: string
  send: () => Promise<void>
  remove: () => Promise<void>
  onSendError?: (err: unknown) => void
}): AckReactionHandle | null {
  const ackReactionValue = params.ackReactionValue.trim()
  if (!ackReactionValue) return null
  let sendPromise: Promise<void>
  try {
    // eager send: 创建即发起, 调用方不被平台延迟阻塞(openclaw 纪律)
    sendPromise = params.send()
  } catch (err) {
    // 同步抛出折算为与异步失败相同的 Promise<boolean> 流
    sendPromise = Promise.reject(err instanceof Error ? err : new Error(String(err)))
  }
  return {
    ackReactionPromise: sendPromise.then(() => true, (err: unknown) => {
      if (params.onSendError) params.onSendError(err)
      return false
    }),
    ackReactionValue,
    remove: params.remove,
  }
}

/**
 * 回复路径结束后移除 ack 反应(openclaw removeAckReactionAfterReply 等价):
 * 仅附加真正成功才移除(失败的已由句柄 onSendError 上报); 移除失败经 onError 上报, 非致命。
 */
export function removeAckReactionAfterReply(params: {
  removeAfterReply: boolean
  handle: AckReactionHandle | null | undefined
  onError?: (err: unknown) => void
}): void {
  if (!params.removeAfterReply || !params.handle) return
  const { ackReactionPromise, remove } = params.handle
  void ackReactionPromise
    .then((didAck) => (didAck ? remove() : undefined))
    .catch((err: unknown) => {
      if (params.onError) params.onError(err)
    })
}
