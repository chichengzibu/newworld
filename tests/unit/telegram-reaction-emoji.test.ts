/**
 * New World - tests/unit/telegram-reaction-emoji.test.ts (inc-295)
 *
 * Telegram 会话允许反应解析单测(openclaw status-reaction-variants.ts 融合等价)。
 * 覆盖: 支持表规模 / 变体选择符剥离归一 / 表外 emoji 诚实 undefined / 非字符串输入 /
 * available_reactions 缺位 undefined(未知不编造) / 非数组空集 / 表外逐项丢弃 / 去重保序 /
 * custom_emoji 以 custom:<id> 标记消费(inc-296) / 非对象输入 undefined。
 */
import { describe, it, expect } from 'vitest'
import {
  TELEGRAM_SUPPORTED_REACTION_EMOJIS,
  TELEGRAM_CUSTOM_REACTION_PREFIX,
  normalizeTelegramReactionEmoji,
  extractTelegramAllowedReactionEmoji,
} from '../../electron/channel/TelegramReactionEmoji'

describe('inc-295: TelegramReactionEmoji 会话允许反应解析', () => {
  it('支持表 73 枚(openclaw TELEGRAM_SUPPORTED_REACTION_EMOJI_LIST 融合等价)', () => {
    expect(TELEGRAM_SUPPORTED_REACTION_EMOJIS).toHaveLength(73)
    expect(TELEGRAM_SUPPORTED_REACTION_EMOJIS).toContain('👍')
    expect(TELEGRAM_SUPPORTED_REACTION_EMOJIS).toContain('👀')
    expect(TELEGRAM_SUPPORTED_REACTION_EMOJIS).toContain('❤')
  })

  it('变体选择符剥离归一(U+FE0F emoji 呈现 / U+FE0E 文本呈现)', () => {
    expect(normalizeTelegramReactionEmoji('👍\uFE0F')).toBe('👍')
    expect(normalizeTelegramReactionEmoji('❤\uFE0E')).toBe('❤')
    expect(normalizeTelegramReactionEmoji('  👍  ')).toBe('👍')
  })

  it('表外 emoji / 非法输入 → undefined(诚实不猜)', () => {
    expect(normalizeTelegramReactionEmoji('🚀')).toBeUndefined()
    expect(normalizeTelegramReactionEmoji('')).toBeUndefined()
    expect(normalizeTelegramReactionEmoji(undefined)).toBeUndefined()
    expect(normalizeTelegramReactionEmoji(42)).toBeUndefined()
  })

  it('available_reactions 缺位 → undefined(未知不编造); 非数组 → [](诚实空集)', () => {
    expect(extractTelegramAllowedReactionEmoji({})).toBeUndefined()
    expect(extractTelegramAllowedReactionEmoji({ available_reactions: undefined })).toBeUndefined()
    expect(extractTelegramAllowedReactionEmoji({ available_reactions: null })).toBeUndefined()
    expect(extractTelegramAllowedReactionEmoji({ available_reactions: 'not-an-array' })).toEqual([])
  })

  it('emoji 类型逐项归一: 表外丢弃 / 变体选择符归一 / 去重保序', () => {
    const chat = {
      available_reactions: [
        { type: 'emoji', emoji: '👍' },
        { type: 'emoji', emoji: '👍\uFE0F' },
        { type: 'emoji', emoji: '🚀' },
        { type: 'emoji', emoji: '🎉\uFE0E' },
        { type: 'emoji', emoji: '' },
      ],
    }
    expect(extractTelegramAllowedReactionEmoji(chat)).toEqual(['👍', '🎉'])
  })

  it('custom_emoji 以 custom:<id> 标记消费(inc-296); id 缺位/非字符串跳过; 非对象项跳过', () => {
    const chat = {
      available_reactions: [
        { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' },
        { type: 'custom_emoji', custom_emoji_id: '5368324173794760822' },
        { type: 'custom_emoji' },
        { type: 'custom_emoji', custom_emoji_id: 42 },
        null,
        'junk',
        { type: 'emoji', emoji: '👀' },
      ],
    }
    expect(extractTelegramAllowedReactionEmoji(chat)).toEqual(['custom:5368324173794760822', '👀'])
    expect(TELEGRAM_CUSTOM_REACTION_PREFIX).toBe('custom:')
  })

  it('非对象 chat → undefined', () => {
    expect(extractTelegramAllowedReactionEmoji(null)).toBeUndefined()
    expect(extractTelegramAllowedReactionEmoji('chat')).toBeUndefined()
    expect(extractTelegramAllowedReactionEmoji(undefined)).toBeUndefined()
  })
})
