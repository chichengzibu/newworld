/**
 * New World - electron/channel/FeishuLiveness (inc-249)
 *
 * 飞书活性原语治理层(openclaw extensions/feishu/src/reactions.ts + typing.ts + typing-backoff.ts 等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc249-*)】
 *  - extensions/feishu/src/reactions.ts(3531B): addReactionFeishu —— im.messageReaction.create({message_id}, {reaction_type:{emoji_type}})
 *    返回 reaction_id; removeReactionFeishu —— im.messageReaction.delete({message_id, reaction_id}), 移除须 reaction_id,
 *    附加必须记录; listReactionsFeishu —— 分页 + seenPageTokens 防环(本项目 ack 为 add→remove 配对,
 *    无需 list 发现, 偏离如实声明)。
 *  - extensions/feishu/src/typing.ts(3702B): typing 指示器 = 给入站消息加 "Typing" emoji 反应(飞书无 bot typing API);
 *    TYPING_EMOJI = "Typing"(go-lark/lark emoji.go EmojiTypeTyping, typing.ts 注引全表);
 *    state = {messageId, reactionId}; requestTypingReaction —— 限流/配额错误 re-throw(熔断跳闸),
 *    其余错误吞没(瞬态错误不杀指示器, keepalive 重试)。
 *  - extensions/feishu/src/typing-backoff.ts(1123B): FEISHU_BACKOFF_CODES = {99991400, 99991403, 429};
 *    isFeishuBackoffError —— err.response.status===429 或 response.data.code 在集合 或 err.code 在集合;
 *    getBackoffCodeFromResponse —— response.code 在集合(SDK 可能返回错误体而非抛错)。
 *  - extensions/feishu/src/reply-dispatcher.ts(175-240): typing 接线纪律 —— typingTargetMessageId = 入站消息 id;
 *    TYPING_INDICATOR_MAX_AGE_MS = 2min 新鲜度(压缩后重放不得泛洪过期通知);
 *    reactionId 状态抑制重复附加(同一 emoji 重复附加每次触发新推送)。
 *  - go-lark/lark emoji.go(180 行): emoji_type 为封闭枚举 —— 无 👀 原字形; 眼/看族最接近为 GLANCE;
 *    Typing 类型确认(EmojiTypeTyping = "Typing")。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 无 listReactions 分页发现: 本项目 ack 流程 add→remove 配对(AckReaction 句柄仅在发送成功后移除),
 *    内存 reaction_id 映射即可; openclaw list 发现服务其 react 工具面(channel.ts 1279-1296)。
 *  - 字形映射表仅覆盖 👀(ack 路径唯一字形): 飞书 emoji_type 为封闭枚举, 未映射字形如实抛错
 *    (透传必在平台侧失败, 早失败比平台错误更诚实); Slack 的透传纪律不适用(Slack shortcode 命名空间可扩展)。
 *  - 👀 → GLANCE: 飞书 emoji 表无 👀, GLANCE 为眼/看族中最接近 👀 「已阅」语义者;
 *    与原字形的差异如实披露(open.feishu.cn 不可达, 本环境无法视觉确认)。
 */

/** 飞书 emoji 字形 → emoji_type 映射(飞书 reaction 只收 emoji_type 封闭枚举, 永不收 Unicode 字形)。
 *  仅覆盖 ack 路径的 👀; 其余字形经 resolveFeishuEmojiType 如实抛错。 */
export const FEISHU_EMOJI_TYPE_BY_GLYPH = new Map([
  ['👀', 'GLANCE'],
])

/** typing 指示器 emoji_type —— openclaw typing.ts TYPING_EMOJI = "Typing"(emoji.go EmojiTypeTyping)。 */
export const FEISHU_TYPING_EMOJI_TYPE = 'Typing'

/** 应触发 typing 熔断的飞书 API 码 —— openclaw typing-backoff.ts FEISHU_BACKOFF_CODES 原样。 */
export const FEISHU_BACKOFF_CODES = new Set([99991400, 99991403, 429])

/** 限流/配额错误 —— openclaw FeishuBackoffError 等价; 上抛触发 TypingController 跳闸停 keepalive。 */
export class FeishuBackoffError extends Error {
  code: number

  constructor(code: number) {
    super('Feishu API backoff: code ' + code)
    this.name = 'FeishuBackoffError'
    this.code = code
  }
}

/** 飞书 emoji 字形 → emoji_type 解析: 空 → 抛错; 不在表 → 如实抛错(封闭枚举, 透传必失败)。 */
export function resolveFeishuEmojiType(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('Feishu reaction 需要非空 emoji')
  // 变化选择符剥离防御(Slack normalizeSlackEmojiName 同纪律)
  const glyphKey = trimmed.replace(/[\uFE0E\uFE0F]/g, '')
  const emojiType = FEISHU_EMOJI_TYPE_BY_GLYPH.get(glyphKey)
  if (!emojiType) throw new Error('Feishu reaction: emoji 字形不在飞书 emoji_type 表: ' + trimmed)
  return emojiType
}

/** openclaw getBackoffCodeFromResponse 等价: response.code 在熔断集合 → 返回 code(SDK 可能返回错误体而非抛错)。 */
export function getBackoffCodeFromResponse(response: unknown): number | undefined {
  if (typeof response !== 'object' || response === null) return undefined
  const code = (response as { code?: unknown }).code
  return typeof code === 'number' && FEISHU_BACKOFF_CODES.has(code) ? code : undefined
}

/** openclaw isFeishuBackoffError 等价: err.response.status===429 或 response.data.code 或 err.code 在熔断集合。 */
export function isFeishuBackoffError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const response = (err as { response?: { status?: number; data?: { code?: number } } }).response
  if (response) {
    if (response.status === 429) return true
    if (getBackoffCodeFromResponse(response.data) !== undefined) return true
  }
  return getBackoffCodeFromResponse(err) !== undefined
}

/** 飞书 receive_id_type —— openclaw targets.ts resolveReceiveIdType 前缀检测部分等价。 */
export type FeishuReceiveIdType = 'chat_id' | 'open_id'

/**
 * 目标字符串自身推断 receive_id_type(openclaw targets.ts detectIdType/resolveReceiveIdType 等价)。
 * 飞书 id 前缀稳定: 会话群 oc_, 用户 ou_; 群会话回复落群(chat_id), 单聊回复落用户(open_id)
 * —— openclaw bot.ts feishuTo = isGroup ? chat:chatId : user:openId 纪律等价。
 * 偏离(如实声明): openclaw 另有路由前缀(chat:/group:/user:/dm:/open_id:)与 provider 前缀
 * (feishu:/lark:)剥离, 且未识别默认 user_id; 本项目目标均为 provider 原生裸 id(代码库约定裸 id,
 * 无路由前缀机制), 故仅取前缀检测; 未识别 → open_id 回落(既有约定, 非法目标平台侧如实拒绝, 不猜)。
 */
export function resolveFeishuReceiveIdType(target: string): FeishuReceiveIdType {
  const trimmed = target.trim()
  if (trimmed.startsWith('oc_')) return 'chat_id'
  return 'open_id'
}

/**
 * 飞书 chat_type → 会话类型归一(inc-253, openclaw chat-type.ts normalizeFeishuChatType 等价):
 * group/topic_group → group; p2p/undefined(v1 旧 schema 无 chat_type) → direct。
 * 话题群(chat_type topic_group)不得误判为单聊 —— 误判 direct 会丢失群语义
 * (回复目标/ack 门控/mention 检测全错)。openclaw 证据: 原生话题会话以 chat_type group 到达,
 * topic_group 为 im.chat.get/旧形态值(bot-topic-context.ts 注释取证);
 * 本项目无 im.chat.get chat_mode 检测(话题线程回复留 backlog), 归一即止。
 */
export function resolveFeishuConversationType(chatType: unknown): 'group' | 'direct' {
  return chatType === 'group' || chatType === 'topic_group' ? 'group' : 'direct'
}

/**
 * 飞书原生消息 id 纪律(inc-256, openclaw threading-reply.ts normalizeFeishuNativeMessageId 等价):
 * 飞书消息 id 为 om_*; 内部 run/event id(UUID)不是合法回复锚点 —— reply API 会以
 * 99992354 拒绝。只认 trim 后 om_ 前缀的非空 id, 其余 → undefined(调用方如实丢弃锚点转直发,
 * 不转发合成锚点)。
 */
export function isFeishuNativeMessageId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const id = raw.trim()
  return id.startsWith('om_') ? id : undefined
}
