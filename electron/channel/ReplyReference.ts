/**
 * New World - electron/channel/ReplyReference (inc-255)
 *
 * 回复参照归一 —— 出站 reply_to 参照的纯函数归一原语(无 IO)。
 *
 * 取证(openclaw main, 活体实取 .tmp-build-logs/inc255-*):
 *  - extensions/telegram/src/reply-parameters.ts buildTelegramThreadReplyParams:
 *    legacy 路径(无 quote 文本) → reply_to_message_id + allow_sending_without_reply=true
 *    (原生撤回回落, 与飞书族 230011/231003 撤回 → 直发回落纪律同构);
 *    quote 路径 → reply_parameters(原生引用, 本项目 v1 不接线, 如实声明);
 *    withTelegramNativeQuoteFallback: 原生 quote 被拒(quote not found) → 回落 legacy reply_to_message_id。
 *  - extensions/telegram/src/outbound-params.ts: normalizeTelegramReplyToMessageId = parseStrictInteger
 *    (严格整数解析; plugin-sdk 内部实现未取证, 本项目做等价纪律: 严格数字 + 正整数 + 安全整数)。
 *  - extensions/slack/src/thread-ts.ts: SLACK_THREAD_TS_PATTERN = /^\d+\.\d+$/;
 *    normalizeSlackThreadTsCandidate: trim + 模式匹配, 否则丢弃; resolveSlackThreadTsValue: replyToId 优先。
 *  - extensions/discord/src/reply-reference.ts + send.shared.ts sendDiscordChunks:
 *    DiscordReplyReference {messageId, scope: 'all' | 'first'}; 回复参照仅挂首块
 *    (resolveDiscordReplyMessageId(params.reply, isFirst)); 参照目标不可解析
 *    (目标即频道本身 / 线程 starter 消息) → 参照如实丢弃。
 *  - first-chunk-only 纪律推广至三平台(Discord sendDiscordChunks 为直接证据, 其余两平台同构推断, 如实声明)。
 *
 * 本项目映射(偏离如实声明):
 *  - v1 无 quote 文本 / scope / replyToMode 配置面(openclaw reply_parameters quote, replyToMode
 *    'off'|'first'|'thread' 两层配置) → 字段本身 opt-in(InboundBridge 仅同通道回复携带),
 *    归一只做诚实丢弃;
 *  - Discord fail_if_not_exists 显式 false(默认值未取证, 显式锁定优雅语义 ——
 *    等价 Telegram allow_sending_without_reply / 飞书撤回回落: 参照目标已删则正常发送不带参照);
 *  - Slack 父消息已删场景无回落(官方错误码未取证, developer.slack.com 404,
 *    猜码集违反取证纪律; 失败如实抛错, 留 backlog)。
 */

/** Slack thread_ts 模式(openclaw thread-ts.ts SLACK_THREAD_TS_PATTERN 等价): 数字.数字 */
const SLACK_THREAD_TS_RE = /^\d+\.\d+$/

/** Discord snowflake 模式: 严格纯数字(snowflake 为 64 位整数, 字符串为 wire 形态) */
const DISCORD_SNOWFLAKE_RE = /^\d+$/

/**
 * normalizeTelegramReplyToMessageId —— Telegram 消息 id 归一(parseStrictInteger 等价)。
 * 严格正整数: 数字字符串或整数 number; 非法/零/负数/安全整数溢出 → undefined(诚实丢弃, 正常发送)。
 */
export function normalizeTelegramReplyToMessageId(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw > 0 ? raw : undefined
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const n = Number(raw)
    return Number.isSafeInteger(n) && n > 0 ? n : undefined
  }
  return undefined
}

/**
 * normalizeSlackThreadTs —— Slack thread_ts 归一(normalizeSlackThreadTsCandidate 等价)。
 * trim + /^\d+\.\d+$/ 模式匹配保留(Slack 消息 id 即 ts 本身); 其余 → undefined(诚实丢弃)。
 * number 形态不收 —— 接收端一律 String(event.ts) 字符串化, number 非 wire 事实。
 */
export function normalizeSlackThreadTs(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return SLACK_THREAD_TS_RE.test(trimmed) ? trimmed : undefined
}

/**
 * normalizeDiscordReplyMessageId —— Discord snowflake 归一。
 * 严格纯数字字符串保留(snowflake 超 2^53, number 形态精度有损 → 如实拒); 其余 → undefined。
 */
export function normalizeDiscordReplyMessageId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  return DISCORD_SNOWFLAKE_RE.test(raw) ? raw : undefined
}
