/**
 * New World - Channel / InboundEnvelope (inc-230 · IM 入站时间信封)
 *
 * openclaw 消息信封纪律的等价适配: 入站消息包一层「通道 + 发送者 + 星期 + 日期 + 时间 +
 * UTC 偏移」的单行信封再交给模型, 消息时序对模型可见(相对时间表述有到达基准)。
 *   openclaw 原形: [WhatsApp +1555 Mon 2026-01-05 16:26:34 PST] message text
 *   本项目形态:    [Telegram user-555 周六 2026-12-12 06:20:31 UTC+8] message text
 *
 * 设计约束:
 *   - 纯函数, 无 IO; 时刻渲染复用 TemporalAnchor(inc-229 时间锚点单一真源) ——
 *     receivedAt 缺位/非法时回落当前时刻, 与到达时刻语义一致(路由收口必盖印, 回落是防御)。
 *   - 发送者字段经 sanitizeEnvelopeToken: 去控制字符与方括号(防信封结构伪造 ——
 *     方括号是信封的定界形态, 发送者可自设, 与 untrustedContent 模块的定界符中和
 *     同精神), 空白折叠单行, 截断 32 字符。
 *   - 通道显示名走固定映射表(11 个 ChannelKind), 未知 kind 净化后透传(不编造)。
 */

import { resolveTemporalAnchor } from '../core/TemporalAnchor'

/**
 * Provider 时间戳归一(inc-231, openclaw normalizeTimestamp 纪律等价 —— date-time.ts 实取:
 * Date / 数字秒毫秒启发 / 数字字符串启发 / Date.parse 四形态收口):
 *   - Date → getTime(); 有限数字 → < 1e12 视为秒 ×1000, 否则毫秒(Math.round);
 *   - 字符串 → trim 后纯数字串(含小数点或不足 13 位视为秒, 否则毫秒), 其余走 Date.parse;
 *   - 非安全整数或越界(±8.64e15, 与 TemporalAnchor 及 openclaw MAX_DATE_TIMESTAMP_MS 同界)→ undefined。
 * undefined 即 provider 时间不可用 —— ChannelRouter 收口点盖印到达时刻兜底(inc-230 纪律)。
 */
export function normalizeProviderTimestamp(raw: unknown): number | undefined {
  let ms: number | undefined
  if (raw instanceof Date) {
    ms = raw.getTime()
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    ms = raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw)
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed)
      if (Number.isFinite(num)) {
        ms = Math.round(num * (trimmed.includes('.') || trimmed.length < 13 ? 1000 : 1))
      }
    } else {
      const parsed = Date.parse(trimmed)
      if (!Number.isNaN(parsed)) ms = parsed
    }
  }
  if (ms === undefined || !Number.isSafeInteger(ms)) return undefined
  if (Math.abs(ms) > 8.64e15) return undefined
  return ms
}
/**
 * Snowflake id → 毫秒时间戳推导(inc-233 —— Discord 官方规范 + openclaw 等价实现)。
 *   官方规范(discord-api-docs reference 实取): snowflake 高 41 位 = 距 Discord Epoch
 *   (1420070400000, 2015 年头几秒)的毫秒数, 低 22 位 = worker/process/increment;
 *   推导式 timestamp_ms = (snowflake >> 22) + 1420070400000。
 *   openclaw 等价: team-reports/src/sources/discord/index.ts 的
 *   epochMs = 1420070400000n + Number((id >> 22n) + epochMs); 其 ingress 纪律要求
 *   MESSAGE_CREATE 必须带 snowflake —— id 是必带字段, 比可选的 timestamp 更可靠。
 * 用途: Discord MESSAGE_CREATE 的 timestamp 缺位/非法时的兜底(inc-233)。
 * 校验收口与 normalizeProviderTimestamp 同族: 仅收纯数字串(Discord id 在 payload 里
 * 是字符串; 数字类型有 > 2^53 精度丢失风险, 不收), 推导结果非安全整数或越界
 * (±8.64e15, 与 normalizeProviderTimestamp 同界)→ undefined, 由 ChannelRouter
 * 收口盖印到达时刻兜底(inc-230 纪律不变)。
 */
export function deriveSnowflakeTimestamp(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return undefined
  const ms = Number((BigInt(text) >> 22n) + 1420070400000n)
  if (!Number.isSafeInteger(ms)) return undefined
  if (Math.abs(ms) > 8.64e15) return undefined
  return ms
}

/** 通道显示名映射: ChannelKind → 信封通道名(openclaw 用 provider 原生名) */
const CHANNEL_DISPLAY: Record<string, string> = {
  'im-feishu': 'Feishu',
  'im-dingtalk': 'DingTalk',
  'im-wechat-work': 'WeCom',
  'im-wechat': 'WeChat',
  'im-qq': 'QQ',
  'im-telegram': 'Telegram',
  'im-slack': 'Slack',
  'im-discord': 'Discord',
  'im-whatsapp': 'WhatsApp',
  'im-lark': 'Lark',
  'im-rocket': 'Rocket',
}

/** 发送者 token 净化: 去控制字符与方括号(防信封伪造), 空白折叠单行, 截断 */
export function sanitizeEnvelopeToken(value: string, max = 32): string {
  const cleaned = String(value ?? '')
    // 换行/制表折叠为单空格(oneLineUntrustedField 等价), 再剥离其余控制字符 —— 顺序保证
    // 换行是词边界而非把词粘死, 垃圾控制字符(\u0000 等)则直接消失
    .replace(/[\r\n\t]+/g, ' ')
    // eslint-disable-next-line no-control-regex -- 控制字符区间剥离, 防信封单行形态被破坏
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned
}

/** 通道显示名: 固定映射表优先, 未知 kind 净化透传(不编造) */
export function displayChannelName(kind: string): string {
  return CHANNEL_DISPLAY[kind] ?? sanitizeEnvelopeToken(kind)
}

/**
 * 构建入站时间信封(不含消息正文; 生成器拼「信封 + 空格 + 正文」)。
 * receivedAt 为 ChannelRouter 单点收口盖印的到达时刻(毫秒 epoch);
 * 缺位/非法时 TemporalAnchor 回落当前时刻。
 */
export function formatInboundEnvelope(params: {
  channelKind: string
  sender?: string
  receivedAt?: number
}): string {
  const anchor = resolveTemporalAnchor(params.receivedAt)
  const channel = displayChannelName(params.channelKind)
  const sender = params.sender ? sanitizeEnvelopeToken(params.sender) : ''
  const senderPart = sender ? ` ${sender}` : ''
  return `[${channel}${senderPart} ${anchor.weekday} ${anchor.date} ${anchor.time} ${anchor.utcOffsetLabel}]`
}
