/**
 * inc-255: 回复参照归一纯函数测试 —— ReplyReference 归一表。
 *
 * 锁住红线(openclaw reply-parameters.ts / thread-ts.ts / reply-reference.ts 等价):
 *  ① Telegram: 严格正整数(数字字符串/整数 number); 非法/零/负/非整数/安全溢出 → undefined 诚实丢弃;
 *  ② Slack: trim + /^\d+\.\d+$/ 模式; number 形态不收(接收端一律字符串化);
 *  ③ Discord: 严格纯数字字符串; number 形态如实拒(snowflake 超 2^53 精度有损)。
 */
import { describe, it, expect } from 'vitest'
import {
  normalizeTelegramReplyToMessageId,
  normalizeSlackThreadTs,
  normalizeDiscordReplyMessageId,
} from '../../electron/channel/ReplyReference'

describe('RR-1: normalizeTelegramReplyToMessageId(parseStrictInteger 等价)', () => {
  it('数字字符串/正整数 → 保留', () => {
    expect(normalizeTelegramReplyToMessageId('123')).toBe(123)
    expect(normalizeTelegramReplyToMessageId('42')).toBe(42)
    expect(normalizeTelegramReplyToMessageId(7)).toBe(7)
  })

  it('非法/零/负/非整数/安全溢出 → 丢弃', () => {
    expect(normalizeTelegramReplyToMessageId(undefined)).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('abc')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('1.5')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId(' 12')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('-5')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('0')).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId(0)).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId(-3)).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId(1.5)).toBeUndefined()
    expect(normalizeTelegramReplyToMessageId('99999999999999999999')).toBeUndefined()
  })
})

describe('RR-2: normalizeSlackThreadTs(SLACK_THREAD_TS_PATTERN 等价)', () => {
  it('数字.数字 → 原样保留; 带空白 → trim 后保留', () => {
    expect(normalizeSlackThreadTs('1234567890.123456')).toBe('1234567890.123456')
    expect(normalizeSlackThreadTs(' 1234567890.1 ')).toBe('1234567890.1')
  })

  it('无点分/非数字/number 形态/缺位 → 丢弃', () => {
    expect(normalizeSlackThreadTs('1234567890')).toBeUndefined()
    expect(normalizeSlackThreadTs('abc.def')).toBeUndefined()
    expect(normalizeSlackThreadTs('123.456.789')).toBeUndefined()
    expect(normalizeSlackThreadTs(1234567890.123)).toBeUndefined()
    expect(normalizeSlackThreadTs(undefined)).toBeUndefined()
    expect(normalizeSlackThreadTs('')).toBeUndefined()
  })
})

describe('RR-3: normalizeDiscordReplyMessageId(snowflake 归一)', () => {
  it('纯数字 snowflake 字符串 → 原样保留', () => {
    expect(normalizeDiscordReplyMessageId('1234567890123456789')).toBe('1234567890123456789')
  })

  it('含非数字/number 形态/缺位 → 丢弃(snowflake 超 2^53 精度有损)', () => {
    expect(normalizeDiscordReplyMessageId('12a')).toBeUndefined()
    expect(normalizeDiscordReplyMessageId('')).toBeUndefined()
    expect(normalizeDiscordReplyMessageId(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined()
    expect(normalizeDiscordReplyMessageId(undefined)).toBeUndefined()
    expect(normalizeDiscordReplyMessageId(' 123 ')).toBeUndefined()
  })
})
