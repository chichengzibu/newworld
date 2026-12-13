/**
 * New World - electron/channel/DiscordReactionEmoji (inc-298)
 *
 * Discord 反应 emoji 归一(openclaw send.shared.ts normalizeReactionEmoji 融合等价)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc298-openclaw-discord-send-shared.ts, 13348B 活体实取, inc-298 轮抓取)】
 * openclaw normalizeReactionEmoji 纪律:
 *  1. trim; 空 → 抛错(emoji required);
 *  2. 自定义表情显示形态 <a?:name:id> → 解包 name:id 标识符(Discord reaction 端点接受 name:id 形态,
 *     显示形态带尖括号会被端点拒绝);
 *  3. 其余 → 剥离变体选择符(U+FE0E 文本呈现 / U+FE0F emoji 呈现) —— 与 Telegram inc-295 同族纪律;
 *  4. encodeURIComponent —— 编码在通道侧(DiscordChannel.reaction)完成, 本模块为纯函数(偏离声明)。
 */

/** Discord 自定义表情显示形态: <a?:name:id>(animated 前缀可选)—— openclaw customMatch 等价。 */
const DISCORD_CUSTOM_REACTION_PATTERN = /^<a?:([^:>]+):(\d+)>$/

/**
 * Discord 反应 emoji 归一(openclaw normalizeReactionEmoji 融合等价):
 * <a?:name:id> 显示形态 → name:id 标识符(裸 name:id 原样通过 —— 端点即接受此形态);
 * 其余 trim 后剥离变体选择符(U+FE0E/U+FE0F)。
 * 空/仅变体选择符/非字符串 → undefined(诚实拒绝, 调用方失败纪律声明); 平台拒绝如实透传。
 */
export function normalizeDiscordReactionEmoji(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const customMatch = trimmed.match(DISCORD_CUSTOM_REACTION_PATTERN)
  if (customMatch) return customMatch[1] + ':' + customMatch[2]
  const stripped = trimmed.replace(/[︎️]/gu, '')
  return stripped || undefined
}
