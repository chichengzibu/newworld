/**
 * New World - tests/unit/discord-reaction-emoji.test.ts (inc-298)
 *
 * Discord 反应 emoji 归一单测(openclaw normalizeReactionEmoji 融合等价):
 * 自定义显示形态解包 / 裸 name:id 通过 / 变体选择符剥离 /
 * 空与非字符串诚实 undefined / 非数字 id 显示形态不解包(原样透传)。
 */
import { describe, it, expect } from 'vitest'
import { normalizeDiscordReactionEmoji } from '../../electron/channel/DiscordReactionEmoji'

describe('inc-298: DiscordReactionEmoji 反应 emoji 归一', () => {
  it('自定义表情显示形态解包: <:name:id> 与 <a:name:id> → name:id', () => {
    expect(normalizeDiscordReactionEmoji('<:party:123456789>')).toBe('party:123456789')
    expect(normalizeDiscordReactionEmoji('<a:party:123456789>')).toBe('party:123456789')
    expect(normalizeDiscordReactionEmoji('  <:party:123456789>  ')).toBe('party:123456789')
  })

  it('裸 name:id 原样通过(端点即接受此形态)', () => {
    expect(normalizeDiscordReactionEmoji('party:123456789')).toBe('party:123456789')
  })

  it('变体选择符剥离: U+FE0F emoji 呈现 / U+FE0E 文本呈现', () => {
    expect(normalizeDiscordReactionEmoji('\u2764\uFE0F')).toBe('\u2764')
    expect(normalizeDiscordReactionEmoji('\u2764\uFE0E')).toBe('\u2764')
    expect(normalizeDiscordReactionEmoji('\u{1F44D}\uFE0F')).toBe('\u{1F44D}')
  })

  it('空 / 仅变体选择符 / 非字符串 → undefined(诚实拒绝)', () => {
    expect(normalizeDiscordReactionEmoji('')).toBeUndefined()
    expect(normalizeDiscordReactionEmoji('   ')).toBeUndefined()
    expect(normalizeDiscordReactionEmoji('\uFE0F')).toBeUndefined()
    expect(normalizeDiscordReactionEmoji(undefined)).toBeUndefined()
    expect(normalizeDiscordReactionEmoji(42)).toBeUndefined()
  })

  it('非数字 id 显示形态不解包(原样透传, 平台拒绝如实)', () => {
    expect(normalizeDiscordReactionEmoji('<:party:abc>')).toBe('<:party:abc>')
    expect(normalizeDiscordReactionEmoji('<:a:b:c>')).toBe('<:a:b:c>')
  })
})
