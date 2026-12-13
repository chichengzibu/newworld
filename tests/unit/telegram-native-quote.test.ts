/**
 * inc-279 · TelegramNativeQuote 原生引用面纯函数测试
 *
 * TQ-1 truncateUtf16Safe 代理对安全截断
 * TQ-2 buildTelegramNativeQuoteCandidate 引用候选构造(1024 前缀纪律)
 * TQ-3 buildTelegramReplyParameters 引用参数构造(reply_parameters / legacy 双分支)
 * TQ-4 isTelegramQuoteParamError 引用拒绝判别(QUOTE_PARAM_RE 等价)
 * TQ-5 getTelegramNativeQuoteReplyMessageId 引用目标读取
 * TQ-6 stripTelegramNativeQuoteParams legacy 参照恢复
 * TQ-7 withTelegramNativeQuoteFallback 引用拒绝回落重试
 */
import { describe, it, expect, vi } from 'vitest'
import {
  TELEGRAM_NATIVE_QUOTE_MAX_LENGTH,
  truncateUtf16Safe,
  buildTelegramNativeQuoteCandidate,
  isTelegramQuoteParamError,
  getTelegramNativeQuoteReplyMessageId,
  buildTelegramReplyParameters,
  stripTelegramNativeQuoteParams,
  withTelegramNativeQuoteFallback,
} from '../../electron/channel/TelegramNativeQuote'

describe('TQ-1: truncateUtf16Safe 代理对安全截断', () => {
  it('长度在限内 → 原样返回', () => {
    expect(truncateUtf16Safe('hello', 10)).toBe('hello')
    expect(truncateUtf16Safe('hello', 5)).toBe('hello')
  })

  it('超长 → 截断至 maxLength', () => {
    expect(truncateUtf16Safe('abcdefgh', 3)).toBe('abc')
  })

  it('截断点切断代理对 → 丢弃尾部半对', () => {
    // 😀 为代理对(2 码元); maxLength 6 使 head 以孤立高代理项结尾
    const text = 'aaaaa' + String.fromCodePoint(0x1F600)
    expect(text.length).toBe(7)
    expect(truncateUtf16Safe(text, 6)).toBe('aaaaa')
    // 完整代理对在限内 → 原样保留
    expect(truncateUtf16Safe(text, 7)).toBe(text)
  })

  it('非有限/非正 maxLength → 空串', () => {
    expect(truncateUtf16Safe('abc', 0)).toBe('')
    expect(truncateUtf16Safe('abc', -3)).toBe('')
    expect(truncateUtf16Safe('abc', Number.NaN)).toBe('')
    expect(truncateUtf16Safe('abc', Number.POSITIVE_INFINITY)).toBe('')
  })
})

describe('TQ-2: buildTelegramNativeQuoteCandidate 引用候选构造', () => {
  it('正常文本 → {text, position: 0}(前缀引用纪律)', () => {
    const c = buildTelegramNativeQuoteCandidate({ text: '群内讨论内容' })
    expect(c).toEqual({ text: '群内讨论内容', position: 0 })
  })

  it('空/纯空白文本 → undefined', () => {
    expect(buildTelegramNativeQuoteCandidate({ text: '' })).toBeUndefined()
    expect(buildTelegramNativeQuoteCandidate({ text: '   \t ' })).toBeUndefined()
    expect(buildTelegramNativeQuoteCandidate({})).toBeUndefined()
  })

  it('超 1024 → 截断为 1024 前缀', () => {
    const c = buildTelegramNativeQuoteCandidate({ text: 'x'.repeat(1500) })
    expect(c?.text.length).toBe(TELEGRAM_NATIVE_QUOTE_MAX_LENGTH)
    expect(c?.text).toBe('x'.repeat(1024))
  })

  it('自定义 maxLength → 按参数截断', () => {
    const c = buildTelegramNativeQuoteCandidate({ text: 'abcdefgh', maxLength: 4 })
    expect(c?.text).toBe('abcd')
  })

  it('截断后纯空白 → undefined(截后再空检)', () => {
    expect(buildTelegramNativeQuoteCandidate({ text: ' \t x', maxLength: 2 })).toBeUndefined()
  })
})

describe('TQ-3: buildTelegramReplyParameters 引用参数构造', () => {
  it('引用文本存在 → reply_parameters(message_id + quote + allow_sending_without_reply)', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 123, replyQuoteText: '被引用的消息' })
    expect(p).toEqual({
      reply_parameters: { message_id: 123, quote: '被引用的消息', allow_sending_without_reply: true },
    })
    expect(p).not.toHaveProperty('reply_to_message_id')
  })

  it('引用文本两端空白 → trim 后携带', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 1, replyQuoteText: '  内容  ' })
    expect((p.reply_parameters as { quote?: string }).quote).toBe('内容')
  })

  it('quote_position 有限数 → 携带且 trunc', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 1, replyQuoteText: 'q', replyQuotePosition: 7.9 })
    expect((p.reply_parameters as { quote_position?: number }).quote_position).toBe(7)
  })

  it('quote_position 非有限 → 不携带', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 1, replyQuoteText: 'q', replyQuotePosition: Number.POSITIVE_INFINITY })
    expect(p.reply_parameters).not.toHaveProperty('quote_position')
  })

  it('引用文本纯空白 → legacy 分支(reply_to_message_id + allow_sending_without_reply)', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 456, replyQuoteText: '   ' })
    expect(p).toEqual({ reply_to_message_id: 456, allow_sending_without_reply: true })
    expect(p).not.toHaveProperty('reply_parameters')
  })

  it('无引用文本 → legacy 分支(inc-255 纪律不变)', () => {
    const p = buildTelegramReplyParameters({ replyToMessageId: 456 })
    expect(p).toEqual({ reply_to_message_id: 456, allow_sending_without_reply: true })
  })
})

describe('TQ-4: isTelegramQuoteParamError 引用拒绝判别', () => {
  it('quote not found → true(Error 形态)', () => {
    expect(isTelegramQuoteParamError(new Error('Telegram sendMessage: API 400 Bad Request: quote not found'))).toBe(true)
  })

  it('QUOTE_TEXT_INVALID / Quote Text Invalid → true(大小写不敏感)', () => {
    expect(isTelegramQuoteParamError(new Error('Bad Request: QUOTE_TEXT_INVALID'))).toBe(true)
    expect(isTelegramQuoteParamError(new Error('Bad Request: Quote Text Invalid'))).toBe(true)
  })

  it('字符串形态消息 → 同样判别', () => {
    expect(isTelegramQuoteParamError('quote not found')).toBe(true)
    expect(isTelegramQuoteParamError('chat not found')).toBe(false)
  })

  it('无关错误 → false(不吞不重试)', () => {
    expect(isTelegramQuoteParamError(new Error('Bad Request: chat not found'))).toBe(false)
    expect(isTelegramQuoteParamError(undefined)).toBe(false)
  })
})

describe('TQ-5: getTelegramNativeQuoteReplyMessageId 引用目标读取', () => {
  it('reply_parameters.message_id 有限数 → 数值', () => {
    expect(getTelegramNativeQuoteReplyMessageId({ reply_parameters: { message_id: 42 } })).toBe(42)
  })

  it('message_id 非有限数(字符串/缺失) → undefined', () => {
    expect(getTelegramNativeQuoteReplyMessageId({ reply_parameters: { message_id: '42' } })).toBeUndefined()
    expect(getTelegramNativeQuoteReplyMessageId({ reply_parameters: {} })).toBeUndefined()
  })

  it('无 reply_parameters / 参数缺位 → undefined', () => {
    expect(getTelegramNativeQuoteReplyMessageId({ reply_to_message_id: 42 })).toBeUndefined()
    expect(getTelegramNativeQuoteReplyMessageId(undefined)).toBeUndefined()
  })
})

describe('TQ-6: stripTelegramNativeQuoteParams legacy 参照恢复', () => {
  it('剥离 reply_parameters → 恢复 reply_to_message_id + allow_sending_without_reply', () => {
    const params = { chat_id: 'c', text: 'hi', reply_parameters: { message_id: 7, quote: 'q' } }
    const stripped = stripTelegramNativeQuoteParams(params, 7)
    expect(stripped).toEqual({ chat_id: 'c', text: 'hi', reply_to_message_id: 7, allow_sending_without_reply: true })
    expect(stripped).not.toHaveProperty('reply_parameters')
  })

  it('无 reply_parameters → 仅恢复 legacy 字段, 其余不变', () => {
    const stripped = stripTelegramNativeQuoteParams({ chat_id: 'c' }, 9)
    expect(stripped).toEqual({ chat_id: 'c', reply_to_message_id: 9, allow_sending_without_reply: true })
  })
})

describe('TQ-7: withTelegramNativeQuoteFallback 引用拒绝回落重试', () => {
  const quoteParams = () => ({ chat_id: 'c', text: 'hi', reply_parameters: { message_id: 42, quote: 'q' } })

  it('请求成功 → result + acceptedParams 为原参数, 单次请求', async () => {
    const request = vi.fn(async (p: Record<string, unknown>, label: string) => ({ ok: true, label }))
    const r = await withTelegramNativeQuoteFallback({ label: 'send', requestParams: quoteParams(), request })
    expect(r.result).toEqual({ ok: true, label: 'send' })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][1]).toBe('send')
  })

  it('引用被拒 → legacy 参照重试一次, acceptedParams 为 legacy 形态', async () => {
    const request = vi.fn(async (p: Record<string, unknown>) => {
      if (p.reply_parameters != null) throw new Error('Bad Request: quote not found')
      return { ok: true }
    })
    const onFallback = vi.fn()
    const r = await withTelegramNativeQuoteFallback({ label: 'send', requestParams: quoteParams(), request, onFallback })
    expect(request).toHaveBeenCalledTimes(2)
    expect(r.result).toEqual({ ok: true })
    expect(r.acceptedParams).toEqual({ chat_id: 'c', text: 'hi', reply_to_message_id: 42, allow_sending_without_reply: true })
    expect(onFallback).toHaveBeenCalledOnce()
  })

  it('回落重试携带 -legacy-reply 标签', async () => {
    const request = vi.fn(async (p: Record<string, unknown>, label: string) => {
      if (p.reply_parameters != null) throw new Error('Bad Request: quote not found')
      return label
    })
    const r = await withTelegramNativeQuoteFallback({ label: 'send', requestParams: quoteParams(), request })
    expect(r.result).toBe('send-legacy-reply')
  })

  it('非引用错误 → 原样抛出, 不重试', async () => {
    const request = vi.fn(async () => { throw new Error('Bad Request: chat not found') })
    const onFallback = vi.fn()
    await expect(withTelegramNativeQuoteFallback({ label: 'send', requestParams: quoteParams(), request, onFallback })).rejects.toThrow('chat not found')
    expect(request).toHaveBeenCalledOnce()
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('参数无原生引用目标 → 引用错误也不重试', async () => {
    const legacy = { chat_id: 'c', text: 'hi', reply_to_message_id: 42, allow_sending_without_reply: true }
    const request = vi.fn(async () => { throw new Error('Bad Request: quote not found') })
    await expect(withTelegramNativeQuoteFallback({ label: 'send', requestParams: legacy, request })).rejects.toThrow('quote not found')
    expect(request).toHaveBeenCalledOnce()
  })

  it('重试仍失败 → 第二错误上抛', async () => {
    let calls = 0
    const request = vi.fn(async () => {
      calls++
      if (calls === 1) throw new Error('Bad Request: quote not found')
      throw new Error('Bad Request: chat not found')
    })
    await expect(withTelegramNativeQuoteFallback({ label: 'send', requestParams: quoteParams(), request })).rejects.toThrow('chat not found')
    expect(request).toHaveBeenCalledTimes(2)
  })
})
