/**
 * inc-245: mention 检测纯函数测试 —— Telegram hasBotMention 等价 + Discord resolveDiscordMentionState 等价。
 *
 * 锁住红线:
 *  ① Telegram 词界语义: @mention 相邻字符为 [a-z0-9_] 时不算独立提及(@botnameX / x@botname);
 *  ② entity 路径大小写不敏感; text_mention 按 botId; bot_command 按 /cmd@botname 形态;
 *  ③ 身份缺位(无 username 且无 botId) → 除 text_mention(需 botId)外一律 false, 不猜;
 *  ④ Discord: mentions 含 botUserId 或 mention_everyone(严格 true) → true; 无身份不显式检测。
 */
import { describe, it, expect } from 'vitest'
import {
  hasStandaloneTelegramMention,
  isBotCommandAddressedToMention,
  hasTelegramBotMention,
  hasDiscordBotMention,
} from '../../electron/channel/MentionDetection'

describe('inc-245: hasStandaloneTelegramMention 词界语义(openclaw 等价)', () => {
  it('独立 @mention → true; 词字符相邻 → false', () => {
    expect(hasStandaloneTelegramMention('hi @botname ok', '@botname')).toBe(true)
    expect(hasStandaloneTelegramMention('@botname', '@botname')).toBe(true)
    expect(hasStandaloneTelegramMention('(@botname)', '@botname')).toBe(true)
    expect(hasStandaloneTelegramMention('@botnameX', '@botname')).toBe(false) // 后邻词字符
    expect(hasStandaloneTelegramMention('x@botname', '@botname')).toBe(false) // 前邻词字符
    expect(hasStandaloneTelegramMention('say nothing here', '@botname')).toBe(false)
  })

  it('多处出现: 任一独立即 true', () => {
    expect(hasStandaloneTelegramMention('@botnameX @botname!', '@botname')).toBe(true)
  })
})

describe('inc-245: isBotCommandAddressedToMention(openclaw 等价)', () => {
  it('/cmd@mention 形态 → true; 其余 → false', () => {
    expect(isBotCommandAddressedToMention('/help@botname', '@botname')).toBe(true)
    expect(isBotCommandAddressedToMention('/HELP@BOTNAME', '@botname')).toBe(true) // 大小写不敏感
    expect(isBotCommandAddressedToMention('/help@otherbot', '@botname')).toBe(false)
    expect(isBotCommandAddressedToMention('help@botname', '@botname')).toBe(false) // 无 / 前缀
    expect(isBotCommandAddressedToMention('/help', '@botname')).toBe(false)
    expect(isBotCommandAddressedToMention('/@botname', '@botname')).toBe(false) // @ 位 > 1 边界
  })
})

describe('inc-245: hasTelegramBotMention(openclaw hasBotMention 等价)', () => {
  it('独立文本 @username(无 entities)→ true', () => {
    expect(hasTelegramBotMention({ text: 'hey @test_bot help', botUsername: 'test_bot' })).toBe(true)
    expect(hasTelegramBotMention({ text: 'hey @test_botX help', botUsername: 'test_bot' })).toBe(false)
  })

  it('username 带前导 @ 归一; 大小写不敏感', () => {
    expect(hasTelegramBotMention({ text: 'hey @TEST_BOT', botUsername: '@Test_Bot' })).toBe(true)
  })

  it('mention entity 切片匹配 → true; 他人 entity → false', () => {
    expect(hasTelegramBotMention({
      text: 'Hey @BotName help',
      entities: [{ type: 'mention', offset: 4, length: 8 }],
      botUsername: 'botname',
    })).toBe(true)
    expect(hasTelegramBotMention({
      text: 'Hey @someone help',
      entities: [{ type: 'mention', offset: 4, length: 8 }],
      botUsername: 'botname',
    })).toBe(false)
  })

  it('text_mention 按 botId 识别(无用户名 bot)→ true; 异 id → false', () => {
    expect(hasTelegramBotMention({
      text: 'hey',
      entities: [{ type: 'text_mention', offset: 0, length: 4, user: { id: 555001 } }],
      botId: 555001,
    })).toBe(true)
    expect(hasTelegramBotMention({
      text: 'hey',
      entities: [{ type: 'text_mention', offset: 0, length: 4, user: { id: 777 } }],
      botId: 555001,
    })).toBe(false)
  })

  it('bot_command 寻址本 bot → true; 寻址他 bot → false', () => {
    expect(hasTelegramBotMention({
      text: '/start@test_bot',
      entities: [{ type: 'bot_command', offset: 0, length: 15 }],
      botUsername: 'test_bot',
    })).toBe(true)
    expect(hasTelegramBotMention({
      text: '/start@otherbot',
      entities: [{ type: 'bot_command', offset: 0, length: 15 }],
      botUsername: 'test_bot',
    })).toBe(false)
  })

  it('身份缺位(无 username 且无 botId)→ 一律 false, 不猜', () => {
    expect(hasTelegramBotMention({ text: 'hey @anyone help' })).toBe(false)
    expect(hasTelegramBotMention({
      text: 'hey',
      entities: [{ type: 'text_mention', offset: 0, length: 4, user: { id: 555001 } }],
    })).toBe(false)
  })

  it('畸形 entity(缺 offset/length)→ 跳过不抛', () => {
    expect(hasTelegramBotMention({
      text: 'hey @test_bot',
      entities: [{ type: 'mention' } as unknown as { type: string; offset: number; length: number }],
      botUsername: 'test_bot',
    })).toBe(true) // 独立文本路径仍生效
    expect(hasTelegramBotMention({
      text: 'hey',
      entities: [{ type: 'text_mention', offset: 0, length: 4 }],
      botId: 555001,
    })).toBe(false) // user 缺位 → 不匹配
  })
})

describe('inc-245: hasDiscordBotMention(openclaw resolveDiscordMentionState 等价)', () => {
  it('mentions 数组含 botUserId → true', () => {
    expect(hasDiscordBotMention({ mentions: [{ id: 'other' }, { id: 'bot-1' }], botUserId: 'bot-1' })).toBe(true)
  })

  it('mentions 不含 bot → false', () => {
    expect(hasDiscordBotMention({ mentions: [{ id: 'other' }], botUserId: 'bot-1' })).toBe(false)
  })

  it('mention_everyone 严格 true → true(作者非 bot 由接收端过滤保证)', () => {
    expect(hasDiscordBotMention({ mentionEveryone: true, botUserId: 'bot-1' })).toBe(true)
    expect(hasDiscordBotMention({ mentionEveryone: false, botUserId: 'bot-1' })).toBe(false)
    expect(hasDiscordBotMention({ mentionEveryone: 'true', botUserId: 'bot-1' })).toBe(false) // 非布尔不猜
  })

  it('无身份(botUserId null)→ 显式检测不启用; @everyone 仍如实', () => {
    expect(hasDiscordBotMention({ mentions: [{ id: 'bot-1' }], botUserId: null })).toBe(false)
    expect(hasDiscordBotMention({ mentions: [{ id: 'bot-1' }] })).toBe(false)
    expect(hasDiscordBotMention({ mentionEveryone: true, botUserId: null })).toBe(true)
  })

  it('数字 id 经 String 归一匹配', () => {
    expect(hasDiscordBotMention({ mentions: [{ id: 555001 }], botUserId: '555001' })).toBe(true)
  })
})
