/**
 * New World - electron/channel/MentionDetection (inc-245)
 *
 * mention 检测 —— ack group-mentions 门控的平台原语(openclaw 取证等价, 纯函数无 IO)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc245-research-raw1.json 活体实取)】
 *  - extensions/telegram/src/bot/body-helpers.ts hasBotMention: 形态 ——
 *    独立文本 @username(词界: 相邻字符不得为 [a-z0-9_] 大小写不敏感);
 *    mention entity 切片等于 @username(大小写不敏感); bot_command 寻址本 bot(/cmd@username, @ 位 > 1);
 *    text_mention user.id 等于 bot id(Telegram 以 id 识别无用户名 bot)。
 *    contact 消息不参与(本项目入站仅收文本消息, 该守卫天然满足)。
 *  - extensions/discord/src/monitor/message-handler.preflight-helpers.ts resolveDiscordMentionState:
 *    wasMentioned = everyoneMentioned || 显式提及(mentions 数组含本 bot);
 *    everyone 的 authorIsBot 守卫由接收端 bot 消息过滤保证(DiscordGatewayReceiver 丢弃全部 author.bot 消息)。
 *  - src/channels/mention-gating.ts: canDetectMention —— 平台侧缺检测所需身份(Telegram getMe / Discord READY botUserId)
 *    时不启用 mention 检测, 群消息不 ack(保守如实, 不猜)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - mentionPatterns 正则与 implicit mention(reply_to_bot / quoted_bot / thread participant)不移植 ——
 *    本项目 v1 只做原生显式 mention 检测, implicit mention 策略留 backlog(单轮 IM 路径暂不需要)。
 *  - Discord 不做 raw 文本扫描兜底(openclaw hasRawDiscordUserMention 是 hydration 缺位兜底) ——
 *    gateway mentions 数组是一等公民, 无需兜底。
 */

/** Telegram MessageEntity 子集(Bot API entity type/offset/length + text_mention user) */
export interface TelegramMessageEntity {
  type: string
  offset: number
  length: number
  user?: { id?: number }
}

/** Telegram 词字符(openclaw isTelegramMentionWordChar 等价: [a-z0-9_] 大小写不敏感) */
function isTelegramMentionWordChar(char: string | undefined): boolean {
  return char != null && /[a-z0-9_]/i.test(char)
}

/** openclaw hasStandaloneTelegramMention 等价: @mention 词界扫描(相邻字符非词字符 → 独立提及) */
export function hasStandaloneTelegramMention(text: string, mention: string): boolean {
  let startIndex = 0
  while (startIndex < text.length) {
    const idx = text.indexOf(mention, startIndex)
    if (idx === -1) return false
    const prev = idx > 0 ? text[idx - 1] : undefined
    const next = text[idx + mention.length]
    if (!isTelegramMentionWordChar(prev) && !isTelegramMentionWordChar(next)) return true
    startIndex = idx + 1
  }
  return false
}

/** openclaw isBotCommandAddressedToMention 等价: /command@mention 形态(以 / 开头且以 mention 结尾, @ 位 > 1) */
export function isBotCommandAddressedToMention(command: string, mention: string): boolean {
  const normalized = command.toLowerCase()
  if (!normalized.startsWith('/') || !normalized.endsWith(mention)) return false
  const atIndex = normalized.lastIndexOf(mention)
  return atIndex > 1
}

/**
 * openclaw hasBotMention 等价(Telegram 原生显式 mention 检测):
 * 独立文本 @username / mention entity / bot_command 寻址本 bot / text_mention user.id。
 * 身份缺位(无 username 且无 botId)时除 text_mention(需 botId)外一律如实 false。
 */
export function hasTelegramBotMention(params: {
  text: string
  entities?: readonly TelegramMessageEntity[]
  botUsername?: string
  botId?: number
}): boolean {
  const username = (params.botUsername ?? '').trim().replace(/^@/, '').toLowerCase()
  const mention = username ? '@' + username : ''
  if (mention && hasStandaloneTelegramMention(params.text.toLowerCase(), mention)) return true
  const entities = Array.isArray(params.entities) ? params.entities : []
  for (const ent of entities) {
    if (!ent || typeof ent.offset !== 'number' || typeof ent.length !== 'number') continue
    const slice = params.text.slice(ent.offset, ent.offset + ent.length)
    if (ent.type === 'mention' && mention && slice.toLowerCase() === mention) return true
    if (ent.type === 'bot_command' && mention && isBotCommandAddressedToMention(slice.toLowerCase(), mention)) return true
    // text_mention 以 ID 而非用户名识别 bot(Telegram Bot API MessageEntity)
    if (ent.type === 'text_mention' && params.botId !== undefined && ent.user?.id === params.botId) return true
  }
  return false
}

/**
 * Discord 原生显式 mention 检测(openclaw resolveDiscordMentionState 等价):
 * mentions 数组含本 bot(显式提及)或 mention_everyone(@everyone —— authorIsBot 守卫由接收端 bot 消息过滤保证)。
 * canDetectMention 由调用方按 Boolean(botUserId) 另判 —— 无身份则显式检测不启用(不猜)。
 */
export function hasDiscordBotMention(params: {
  mentions?: ReadonlyArray<{ id?: unknown }>
  mentionEveryone?: unknown
  botUserId?: string | null
}): boolean {
  const botId = params.botUserId != null && params.botUserId !== '' ? String(params.botUserId) : ''
  const mentionsUser =
    Boolean(botId) &&
    Array.isArray(params.mentions) &&
    params.mentions.some((m) => m != null && String(m.id ?? '') === botId)
  const everyone = params.mentionEveryone === true
  return mentionsUser || everyone
}

/**
 * Slack 原生显式 mention 检测(openclaw prepare.ts 取证等价):
 *  - app_mention 事件类型 —— Slack 已把应用寻址给 bot(显式, openclaw explicitlyMentioned 同含 source === app_mention);
 *  - 文本 <@botUserId> / <@botUserId|label> 用户提及形态(边界: id 后必须 > 或 |,<@idX 不算);
 *  - <!channel>/<!everyone> 不计 —— openclaw Slack 无 everyone 计入路径(matchesMentionWithExplicit = 显式 || mentionRegexes,
 *    v1 无 mentionRegexes), 与 Discord mention_everyone 语义不对称, 忠实平台差异;
 *  - subteam mention(<!subteam^...>)需 usergroups.list 查询 —— 留 backlog。
 */
export function hasSlackBotMention(params: {
  text: string
  botUserId?: string | null
  eventType?: string
}): boolean {
  if (params.eventType === 'app_mention') return true
  const botId = params.botUserId != null && params.botUserId !== '' ? String(params.botUserId) : ''
  if (!botId) return false
  const token = '<@' + botId
  let idx = params.text.indexOf(token)
  while (idx !== -1) {
    const next = params.text[idx + token.length]
    if (next === '>' || next === '|') return true
    idx = params.text.indexOf(token, idx + 1)
  }
  return false
}
