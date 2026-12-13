/**
 * New World - electron/channel/TelegramReactionEmoji (inc-295)
 *
 * Telegram 会话允许反应解析(openclaw status-reaction-variants.ts 融合等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc295-openclaw-extensions-telegram-src-status-reaction-variants.ts,
 * 5740B 活体实取, inc-295 轮抓取)】openclaw 三层纪律:
 *  1. TELEGRAM_SUPPORTED_REACTION_EMOJI_LIST 73 枚支持表(官方 available reactions 全集口径);
 *  2. resolveTelegramReactionEmoji: trim + 剥离变体选择符(U+FE0E/U+FE0F)后查表 —— 同一字形
 *     的文本/emoji 呈现形态归一;
 *  3. extractTelegramAllowedReactions: chat.available_reactions 逐项归一 —— emoji 类型查表
 *     (表外丢弃), custom_emoji 类型以 custom:<id> 键去重; 非数组 → [](诚实空集);
 *     resolveTelegramAllowedReactions: 消息上下文优先, getChat 回落, 均无 → null(未知)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - v1 仅归一 emoji 类型: custom_emoji(付费自定义表情)不消费 —— 自定义 id 无 UI 呈现形态,
 *    不编造; 消费面留 backlog。表外 emoji 丢弃(平台拒绝口径一致)。
 *  - 状态反应变体表(TELEGRAM_STATUS_REACTION_VARIANTS)不移植: 我方 ack 反应为单一 👀
 *    (inc-244 既定), 无状态机多 emoji 需求。
 *  - 我方返回归一后 emoji 字符串数组(消费面直用), 不保留 ReactionType 对象形态(v1 无 custom)。
 */

/**
 * Telegram 官方支持的反应 emoji 全集(openclaw TELEGRAM_SUPPORTED_REACTION_EMOJI_LIST 73 枚融合等价)。
 */
export const TELEGRAM_SUPPORTED_REACTION_EMOJIS: readonly string[] = [
  '❤',
  '👍',
  '👎',
  '🔥',
  '🥰',
  '👏',
  '😁',
  '🤔',
  '🤯',
  '😱',
  '🤬',
  '😢',
  '🎉',
  '🤩',
  '🤮',
  '💩',
  '🙏',
  '👌',
  '🕊',
  '🤡',
  '🥱',
  '🥴',
  '😍',
  '🐳',
  '❤‍🔥',
  '🌚',
  '🌭',
  '💯',
  '🤣',
  '⚡',
  '🍌',
  '🏆',
  '💔',
  '🤨',
  '😐',
  '🍓',
  '🍾',
  '💋',
  '🖕',
  '😈',
  '😴',
  '😭',
  '🤓',
  '👻',
  '👨‍💻',
  '👀',
  '🎃',
  '🙈',
  '😇',
  '😨',
  '🤝',
  '✍',
  '🤗',
  '🫡',
  '🎅',
  '🎄',
  '☃',
  '💅',
  '🤪',
  '🗿',
  '🆒',
  '💘',
  '🙉',
  '🦄',
  '😘',
  '💊',
  '🙊',
  '😎',
  '👾',
  '🤷‍♂',
  '🤷',
  '🤷‍♀',
  '😡',
]

const SUPPORTED_REACTION_EMOJI_SET = new Map<string, string>(
  TELEGRAM_SUPPORTED_REACTION_EMOJIS.map((emoji) => [emoji, emoji]),
)

/**
 * emoji 归一(openclaw resolveTelegramReactionEmoji 等价): trim + 剥离变体选择符(U+FE0E 文本呈现 /
 * U+FE0F emoji 呈现)后查支持表; 表外/非法输入 → undefined(诚实不猜, 平台拒绝口径一致)。
 */
export function normalizeTelegramReactionEmoji(emoji: unknown): string | undefined {
  if (typeof emoji !== 'string') return undefined
  const stripped = emoji.trim().replace(/[︎️]/gu, '')
  if (!stripped) return undefined
  return SUPPORTED_REACTION_EMOJI_SET.get(stripped)
}

/**
 * 会话允许反应提取(openclaw extractTelegramAllowedReactions emoji 类型等价):
 * chat.available_reactions 缺位 → undefined(未知, 不编造); 非数组 → [](诚实空集);
 * emoji 类型逐项归一查表(表外丢弃), custom_emoji 类型 v1 不消费(留 backlog); 去重保序。
 */
export function extractTelegramAllowedReactionEmoji(chat: unknown): string[] | undefined {
  if (chat === null || typeof chat !== 'object') return undefined
  const available = (chat as { available_reactions?: unknown }).available_reactions
  if (available === undefined || available === null) return undefined
  if (!Array.isArray(available)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const reaction of available) {
    if (reaction === null || typeof reaction !== 'object') continue
    const r = reaction as { type?: unknown; emoji?: unknown }
    if (r.type !== 'emoji') continue // custom_emoji v1 不消费(如实声明)
    const normalized = normalizeTelegramReactionEmoji(r.emoji)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}
