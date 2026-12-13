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
  hasSlackBotMention,
  implicitMentionKindWhen,
  allowedImplicitMentionKindsFromConfig,
  resolveImplicitMentionDecision,
  isTelegramForumServiceMessage,
  normalizeImplicitMentionsConfig,
  resolveBotThreadMentionPolicy,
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

describe('inc-246: hasSlackBotMention(openclaw prepare.ts 等价)', () => {
  it('app_mention 事件类型 → true(Slack 已把应用寻址给 bot, 无需身份)', () => {
    expect(hasSlackBotMention({ text: '随便说', eventType: 'app_mention' })).toBe(true)
    expect(hasSlackBotMention({ text: '随便说', eventType: 'app_mention', botUserId: null })).toBe(true)
  })

  it('文本 <@botUserId> / <@botUserId|label> → true', () => {
    expect(hasSlackBotMention({ text: 'hey <@U123> look', botUserId: 'U123' })).toBe(true)
    expect(hasSlackBotMention({ text: 'hey <@U123|New World> look', botUserId: 'U123' })).toBe(true)
    expect(hasSlackBotMention({ text: '<@U123>', botUserId: 'U123' })).toBe(true)
  })

  it('边界: 前缀相同的他人 id 不算(<@U1234 对 U123)', () => {
    expect(hasSlackBotMention({ text: 'hey <@U1234> look', botUserId: 'U123' })).toBe(false)
    expect(hasSlackBotMention({ text: 'hey <@U1234> look', botUserId: 'U1234' })).toBe(true)
  })

  it('无身份(botUserId 缺位)→ 显式检测不启用', () => {
    expect(hasSlackBotMention({ text: 'hey <@U123> look' })).toBe(false)
    expect(hasSlackBotMention({ text: 'hey <@U123> look', botUserId: null })).toBe(false)
  })

  it('<!channel>/<!everyone> 不计(Slack 无 everyone 路径, 与 Discord 平台不对称如实)', () => {
    expect(hasSlackBotMention({ text: '<!channel> 大家看看', botUserId: 'U123' })).toBe(false)
    expect(hasSlackBotMention({ text: '<!everyone>', botUserId: 'U123' })).toBe(false)
  })

  it('普通文本 → false', () => {
    expect(hasSlackBotMention({ text: '随便聊聊', botUserId: 'U123' })).toBe(false)
    expect(hasSlackBotMention({ text: '', botUserId: 'U123' })).toBe(false)
  })
})

describe('inc-247: 隐式 mention 策略层(openclaw mention-gating 等价)', () => {
  it('implicitMentionKindWhen: enabled → [kind], disabled → []', () => {
    expect(implicitMentionKindWhen('reply_to_bot', true)).toEqual(['reply_to_bot'])
    expect(implicitMentionKindWhen('reply_to_bot', false)).toEqual([])
  })

  it('allowedImplicitMentionKindsFromConfig: 缺位 = 允许(!== false 语义) + native 恒允许', () => {
    expect(allowedImplicitMentionKindsFromConfig({})).toEqual(['reply_to_bot', 'quoted_bot', 'bot_thread_participant', 'native'])
    expect(allowedImplicitMentionKindsFromConfig({ replyToBot: false })).toEqual(['quoted_bot', 'bot_thread_participant', 'native'])
    expect(allowedImplicitMentionKindsFromConfig({ threadParticipation: false })).toEqual(['reply_to_bot', 'quoted_bot', 'native'])
  })

  it('resolveImplicitMentionDecision: 隐式种类 → implicitMention + effective true', () => {
    const d = resolveImplicitMentionDecision({ facts: { wasMentioned: false, implicitMentionKinds: ['reply_to_bot'] } })
    expect(d.implicitMention).toBe(true)
    expect(d.matchedImplicitMentionKinds).toEqual(['reply_to_bot'])
    expect(d.effectiveWasMentioned).toBe(true)
  })

  it('resolveImplicitMentionDecision: 去重 + 显式优先(显式 true 无隐式 → implicit false effective true)', () => {
    const d = resolveImplicitMentionDecision({ facts: { wasMentioned: true, implicitMentionKinds: ['reply_to_bot', 'reply_to_bot'] } })
    expect(d.matchedImplicitMentionKinds).toEqual(['reply_to_bot'])
    expect(d.effectiveWasMentioned).toBe(true)
    const e = resolveImplicitMentionDecision({ facts: { wasMentioned: true } })
    expect(e.implicitMention).toBe(false)
    expect(e.effectiveWasMentioned).toBe(true)
  })

  it('resolveImplicitMentionDecision: allowlist 过滤(policy 配置) —— 不在列的种类不计入', () => {
    const d = resolveImplicitMentionDecision({
      facts: { wasMentioned: false, implicitMentionKinds: ['reply_to_bot'] },
      policy: { implicitMentions: { replyToBot: false } },
    })
    expect(d.implicitMention).toBe(false)
    expect(d.matchedImplicitMentionKinds).toEqual([])
    expect(d.effectiveWasMentioned).toBe(false)
  })

  it('resolveImplicitMentionDecision: 无事实/空列表 → 无隐式(保守如实)', () => {
    expect(resolveImplicitMentionDecision({ facts: { wasMentioned: false } }).implicitMention).toBe(false)
    expect(resolveImplicitMentionDecision({ facts: { wasMentioned: false, implicitMentionKinds: [] } }).effectiveWasMentioned).toBe(false)
  })

  it('isTelegramForumServiceMessage: 论坛服务字段存在且非 null → true', () => {
    expect(isTelegramForumServiceMessage({ forum_topic_created: { name: 't' } })).toBe(true)
    expect(isTelegramForumServiceMessage({ forum_topic_edited: {} })).toBe(true)
    expect(isTelegramForumServiceMessage({ general_forum_topic_unhidden: 1 })).toBe(true)
  })

  it('isTelegramForumServiceMessage: 字段 null/缺位/非对象 → false', () => {
    expect(isTelegramForumServiceMessage({ forum_topic_created: null })).toBe(false)
    expect(isTelegramForumServiceMessage({ message_id: 1 })).toBe(false)
    expect(isTelegramForumServiceMessage(null)).toBe(false)
    expect(isTelegramForumServiceMessage('str')).toBe(false)
  })
})

describe('inc-248: normalizeImplicitMentionsConfig(openclaw zod strictObject 等价)', () => {
  it('非对象 → 空对象', () => {
    expect(normalizeImplicitMentionsConfig(undefined)).toEqual({})
    expect(normalizeImplicitMentionsConfig(null)).toEqual({})
    expect(normalizeImplicitMentionsConfig('yes')).toEqual({})
    expect(normalizeImplicitMentionsConfig(42)).toEqual({})
  })

  it('显式布尔保留; 缺位键保持缺位(缺位 = 允许语义由 !== false 承载)', () => {
    expect(normalizeImplicitMentionsConfig({ replyToBot: false })).toEqual({ replyToBot: false })
    expect(normalizeImplicitMentionsConfig({ replyToBot: true, quotedBot: false, threadParticipation: true })).toEqual({ replyToBot: true, quotedBot: false, threadParticipation: true })
    expect(normalizeImplicitMentionsConfig({})).toEqual({})
  })

  it('非布尔值丢弃(按缺位处理)', () => {
    expect(normalizeImplicitMentionsConfig({ replyToBot: 'yes', quotedBot: 0, threadParticipation: null })).toEqual({})
  })

  it('未知键丢弃', () => {
    expect(normalizeImplicitMentionsConfig({ replyToBot: false, evil: true })).toEqual({ replyToBot: false })
  })
})

describe('inc-274: resolveBotThreadMentionPolicy(openclaw mention-gating.ts 原语义等价)', () => {
  it('非所有权线程 → 原样透传(配置存在也不覆盖)', () => {
    const out = resolveBotThreadMentionPolicy({ isBotOwnedThread: false, requireMentionInBotThreads: true, requireMention: true, implicitMentionKinds: ['reply_to_bot'] })
    expect(out).toEqual({ requireMention: true, implicitMentionKinds: ['reply_to_bot'] })
  })

  it('所有权线程 + 配置缺位(undefined) → 原样透传', () => {
    const out = resolveBotThreadMentionPolicy({ isBotOwnedThread: true, requireMention: false, implicitMentionKinds: ['reply_to_bot'] })
    expect(out).toEqual({ requireMention: false, implicitMentionKinds: ['reply_to_bot'] })
  })

  it('所有权线程 + true → requireMention 提升且隐式提及过滤为仅 native', () => {
    const out = resolveBotThreadMentionPolicy({ isBotOwnedThread: true, requireMentionInBotThreads: true, requireMention: false, implicitMentionKinds: ['reply_to_bot', 'native', 'quoted_bot'] })
    expect(out.requireMention).toBe(true)
    expect(out.implicitMentionKinds).toEqual(['native'])
  })

  it('所有权线程 + true + 仅隐式种类 → 过滤为空数组; 种类缺位 → 缺位', () => {
    const out = resolveBotThreadMentionPolicy({ isBotOwnedThread: true, requireMentionInBotThreads: true, requireMention: true, implicitMentionKinds: ['reply_to_bot'] })
    expect(out.implicitMentionKinds).toEqual([])
    const out2 = resolveBotThreadMentionPolicy({ isBotOwnedThread: true, requireMentionInBotThreads: true, requireMention: true })
    expect(out2.implicitMentionKinds).toBeUndefined()
  })

  it('所有权线程 + false → requireMention 降为 false(免提及), 隐式种类不变', () => {
    const out = resolveBotThreadMentionPolicy({ isBotOwnedThread: true, requireMentionInBotThreads: false, requireMention: true, implicitMentionKinds: ['bot_thread_participant'] })
    expect(out).toEqual({ requireMention: false, implicitMentionKinds: ['bot_thread_participant'] })
  })
})
