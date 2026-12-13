/**
 * New World - electron/channel/TelegramNativeQuote (inc-279)
 *
 * Telegram 原生引用面 —— 纯函数(无 IO): 入站引用候选构造 + sendMessage 引用参数构造 + 引用拒绝回落。
 *
 * 【对标取证(归档 .tmp-build-logs/inc279-*, api.github.com contents 端点活体实取)】
 *  - extensions/telegram/src/bot/native-quote.ts(3164B, sha 81da95f): TELEGRAM_NATIVE_QUOTE_MAX_LENGTH = 1024;
 *    buildTelegramNativeQuoteCandidate: trim 空检 → truncateUtf16Safe(source, maxLength) → 截后再 trim 空检,
 *    候选 {text, position: 0}(前缀引用纪律); entities 切片(sliceTelegramEntitiesForQuote)为 openclaw 扩展面 ——
 *    本项目入站 ChannelMessage 不携带 entities, 引用为纯文本(偏离如实声明)。
 *  - extensions/telegram/src/reply-parameters.ts(5560B, sha 8c86401):
 *    buildTelegramThreadReplyParams —— 引用文本仅在引用源 === 回复目标时生效(本项目单源模型: 引用恒挂回复目标,
 *    绑定纪律在构造器内); 无引用文本 → legacy reply_to_message_id + allow_sending_without_reply;
 *    有引用 → reply_parameters{message_id, quote, quote_position?, allow_sending_without_reply};
 *    quote_position 有限数 → Math.trunc。QUOTE_PARAM_RE = 正则 /\bquote not found\b|\bQUOTE_TEXT_INVALID\b|
 *    \bquote text invalid\b/i(大小写不敏感)。withTelegramNativeQuoteFallback —— 引用被拒不得丢弃回复目标:
 *    warn 后以 legacy 参照重试一次("Model quotes can drift from the source text" 纪律)。
 *  - extensions/telegram/src/bot/delivery.replies.ts(32188B, sha a29363f) 生产者面佐证: resolveReplyQuoteForSend
 *    按 replyToId 先自缓存解析(本项目单轮架构回复目标恒为当前入站消息, 引用文本组装时直取入站文本,
 *    无 messageId 缓存, 偏离如实声明); 引用文本仅在回复目标存在时携带(replyToMessageId ? quote?.text : undefined);
 *    多块仅首块携带引用(quoteOnlyOnFirstChunk)。
 *
 * 【本项目映射(偏离如实声明)】
 *  - 无 entities: openclaw 消息实体切片入 quote_entities —— 本项目 ChannelMessage 不携带 entities,
 *    引用为纯文本(未来接线 entities 时循 sliceTelegramEntitiesForQuote 裁剪纪律)。
 *  - 无 messageId 缓存: openclaw replyQuoteByMessageId 支持回复任意历史消息 —— 本项目单轮回复目标恒为
 *    当前入站消息, 引用文本在 InboundBridge 组装出站时直取; DeadLetterAutoRetry 重发的是出站消息本身,
 *    引用随消息携带, 无需缓存。
 *  - 无 nativeReply 分支: openclaw 无引用文本仍保留 reply_parameters(draft-stream 面) —— 本项目 v1 无
 *    draft-stream 面, 无引用 → legacy 参照(inc-255 纪律不变)。
 *  - truncateUtf16Safe: openclaw plugin-sdk 实现未取证, 本项目做等价纪律(不切断代理对)。
 */

/** Telegram 原生引用最大长度(openclaw native-quote.ts TELEGRAM_NATIVE_QUOTE_MAX_LENGTH 同口径) */
export const TELEGRAM_NATIVE_QUOTE_MAX_LENGTH = 1024

/** 引用候选(openclaw TelegramNativeQuoteCandidate 等价; v1 无 entities 面, 如实声明) */
export interface TelegramNativeQuoteCandidate {
  text: string
  position: number
}

/** 引用参数拒绝判别(openclaw QUOTE_PARAM_RE 原正则等价: 大小写不敏感) */
const QUOTE_PARAM_RE = /\bquote not found\b|\bQUOTE_TEXT_INVALID\b|\bquote text invalid\b/i

/** UTF-16 安全截断 —— 不切断代理对(openclaw truncateUtf16Safe 等价纪律; plugin-sdk 实现未取证, 如实声明) */
export function truncateUtf16Safe(text: string, maxLength: number): string {
  if (!Number.isFinite(maxLength) || maxLength <= 0) return ''
  const max = Math.trunc(maxLength)
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const last = head.charCodeAt(head.length - 1)
  // 尾位孤立高代理项 → 截断点切断了代理对, 丢弃半对(不产出损坏码元)
  if (last >= 0xd800 && last <= 0xdbff) return head.slice(0, -1)
  return head
}

/** 引用候选构造(openclaw buildTelegramNativeQuoteCandidate 等价: trim 空检 → 截断 → 截后再空检, position 恒 0) */
export function buildTelegramNativeQuoteCandidate(params: {
  text?: string
  maxLength?: number
}): TelegramNativeQuoteCandidate | undefined {
  const source = params.text
  if (!source?.trim()) return undefined
  const maxLength = params.maxLength ?? TELEGRAM_NATIVE_QUOTE_MAX_LENGTH
  const text = truncateUtf16Safe(source, maxLength)
  if (!text.trim()) return undefined
  return { text, position: 0 }
}

/** 引用参数拒绝判别(openclaw isTelegramQuoteParamError 等价: 错误消息文本正则匹配) */
export function isTelegramQuoteParamError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err)
  return QUOTE_PARAM_RE.test(text)
}

/** 读取请求参数中的原生引用目标 id(openclaw getTelegramNativeQuoteReplyMessageId 等价: reply_parameters.message_id 有限数) */
export function getTelegramNativeQuoteReplyMessageId(
  params: Record<string, unknown> | undefined,
): number | undefined {
  const rp = params?.reply_parameters
  if (!rp || typeof rp !== 'object') return undefined
  const messageId = (rp as { message_id?: unknown }).message_id
  return typeof messageId === 'number' && Number.isFinite(messageId) ? messageId : undefined
}

/** 引用参数构造(openclaw buildTelegramThreadReplyParams 语义等价):
 *  有引用文本 → reply_parameters{message_id, quote, quote_position?, allow_sending_without_reply};
 *  无引用文本 → legacy reply_to_message_id + allow_sending_without_reply(inc-255 纪律不变)。
 *  单源模型: 引用源恒为回复目标(openclaw replyQuoteMessageId === replyToMessageId 绑定纪律等价)。 */
export function buildTelegramReplyParameters(opts: {
  replyToMessageId: number
  replyQuoteText?: string
  replyQuotePosition?: number
}): Record<string, unknown> {
  const quoteText = typeof opts.replyQuoteText === 'string' ? opts.replyQuoteText.trim() : ''
  if (quoteText) {
    const replyParameters: Record<string, unknown> = {
      message_id: opts.replyToMessageId,
      quote: quoteText,
      allow_sending_without_reply: true,
    }
    if (typeof opts.replyQuotePosition === 'number' && Number.isFinite(opts.replyQuotePosition)) {
      replyParameters.quote_position = Math.trunc(opts.replyQuotePosition)
    }
    return { reply_parameters: replyParameters }
  }
  return { reply_to_message_id: opts.replyToMessageId, allow_sending_without_reply: true }
}

/** 剥离原生引用参数恢复 legacy 参照(openclaw removeTelegramNativeQuoteParam 等价) */
export function stripTelegramNativeQuoteParams(
  params: Record<string, unknown>,
  replyMessageId: number,
): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...params }
  delete rest.reply_parameters
  rest.reply_to_message_id = replyMessageId
  rest.allow_sending_without_reply = true
  return rest
}

/** 引用拒绝回落包装(openclaw withTelegramNativeQuoteFallback 等价):
 *  请求成功 → {result, acceptedParams: 原参数};
 *  引用参数被拒(且参数含原生引用目标) → onFallback 回调 → legacy 参照重试一次;
 *  其余错误 → 原样抛出(不吞)。 */
export async function withTelegramNativeQuoteFallback<T>(opts: {
  label: string
  requestParams: Record<string, unknown>
  request: (requestParams: Record<string, unknown>, label: string) => Promise<T>
  onFallback?: (err: unknown) => void
}): Promise<{ result: T; acceptedParams: Record<string, unknown> }> {
  try {
    const result = await opts.request(opts.requestParams, opts.label)
    return { result, acceptedParams: opts.requestParams }
  } catch (err) {
    const replyMessageId = getTelegramNativeQuoteReplyMessageId(opts.requestParams)
    if (replyMessageId == null || !isTelegramQuoteParamError(err)) throw err
    opts.onFallback?.(err)
    const acceptedParams = stripTelegramNativeQuoteParams(opts.requestParams, replyMessageId)
    const result = await opts.request(acceptedParams, opts.label + '-legacy-reply')
    return { result, acceptedParams }
  }
}
