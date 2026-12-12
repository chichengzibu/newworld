/**
 * New World - Core / TemporalAnchor(inc-229, 时间锚点注入)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个模块】
 * inc-229 之前系统提示词没有任何当前时间信息(实查: LlmAgentBrain SYSTEM_PROMPT 与
 * ChatManager 聊天系统提示均无时间注入) —— 模型不知道「今天」是哪天:
 *   · 相对时间表述(今天/昨天/上周/最近)无法换算成具体日期;
 *   · memory_search 的 timeFrom/timeTo 时间窗(inc-224)、referenceDate(inc-222)、
 *     memory_timeline 的 at、memory_graph 的 asOf 在模型侧实质断链 —— 模型只能
 *     传毫秒时间戳, 但它没有任何换算基准;
 *   · 记忆索引里的日期(如「2025年3月5日」)无法做新近性比较。
 *
 * 【对标融合(openclaw date-time 体系源码实取)】
 * openclaw src/agents/date-time.ts + docs/date-time.md 实取:
 *   · 每轮运行时上下文注入 `## Temporal Context` 段: Current date(用户时区 YYYY-MM-DD)
 *     + Time zone(IANA), 不含活时钟 —— 精确时钟委托 session_status 工具;
 *   · 注入位置在当轮运行时上下文而非系统提示词本体 —— date rollover 不破坏系统
 *     提示词与会话历史前缀的缓存(docs/date-time.md 实取);
 *   · 时区解析: 配置值 → 宿主 Intl → UTC 逐级回落;
 *   · 消息信封另带 星期 + 秒级时间戳, 群聊场景用发送方到达时区(docs/date-time.md)。
 *
 * 【本项目适配与偏差记录】
 *   · 我方系统提示词每次 run/每轮消息重建(ChatManager 每条消息重建, brain 每 run
 *     重建), 不存在 openclaw 要保护的跨轮缓存前缀 —— 直接注入系统提示词与其每轮
 *     注入等价, 且锚点恒为构建时刻值, 无启动期陈旧问题; openclaw 的「不含活时钟」
 *     是因为其上下文段可跨轮复用, 我方每轮重建故给到秒级时钟 + epoch ms;
 *   · 发送方时区/消息信封不在本轮范围(我方消息层无 openclaw 式信封体系), backlog;
 *   · 24 小时制固定(openclaw 有 12/24 宿主探测; 模型消费场景 24 小时制无歧义);
 *   · epoch ms 直给: timeFrom/timeTo 与 referenceDate 接受毫秒时间戳, 直给 epoch
 *     让模型零换算成本(超越 openclaw 的一步 —— 其上下文只给日期与时区)。
 *
 * 【设计】
 *   · 纯函数, 零 IO, 注入 now 可测; 非有限/越界时刻回落 Date.now()(防御式口径一致);
 *   · 星期用本地日历(getDay)而非查表 UTC —— 相对时间换算以用户本地日历为准
 *     (用户说「上周五」指本地日历);
 *   · IANA 时区名经 Intl 解析, 环境无数据时回落 UTC(诚实标注, 不猜)。
 */

export interface TemporalAnchor {
  /** 锚点时刻(ms epoch) */
  epochMs: number
  /** 本地日历日期 YYYY-MM-DD */
  date: string
  /** 本地时间 HH:mm:ss(24 小时制) */
  time: string
  /** 本地日历星期(周日/周一/…/周六) */
  weekday: string
  /** UTC 偏移标签(UTC / UTC+8 / UTC-5:30) */
  utcOffsetLabel: string
  /** IANA 时区名(环境无数据时 UTC) */
  ianaTimeZone: string
}

const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六']

/** epoch 可表示范围护栏(与 parseReferenceTime 的 ±1e8 天口径同源量级) —— 越界回落当前时刻。 */
const MAX_EPOCH_MS = 8.64e15

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/**
 * UTC 偏移标签(UTC / UTC+8 / UTC-5:30) —— 宿主锚点与发送者时区渲染共享单一真源(inc-238)。
 */
export function formatUtcOffsetLabel(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'UTC'
  const sign = offsetMinutes > 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return `UTC${sign}${h}${m > 0 ? `:${pad2(m)}` : ''}`
}

/**
 * 发送者时区墙钟视图(inc-238, readSenderArrival 等价的时间面): 同一时刻按固定 UTC 偏移换算
 * 日期/时间/星期/偏移标签。数字偏移无 DST 歧义 —— 仅用于单时刻渲染; 相对日期解读仍以宿主
 * IANA 锚点为准(时间上下文块不变)。越界(偏移后超 Date 可表示范围)→ null, 调用方回落宿主渲染。
 */
export function resolveAnchorFieldsAtOffset(
  epochMs: number,
  offsetMinutes: number,
): { weekday: string; date: string; time: string; utcOffsetLabel: string } | null {
  const shifted = new Date(epochMs + offsetMinutes * 60_000)
  if (Number.isNaN(shifted.getTime())) return null
  const date = `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const time = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  const weekday = `周${WEEKDAY_CN[shifted.getUTCDay()]}`
  return { weekday, date, time, utcOffsetLabel: formatUtcOffsetLabel(offsetMinutes) }
}
/**
 * 解析时间锚点。nowMs 缺位/非有限/越界回落 Date.now() —— 锚点恒为合法时刻
 * (诚实不依赖输入合法, 与本仓库防御式口径一致)。
 */
export function resolveTemporalAnchor(nowMs?: number): TemporalAnchor {
  let epochMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
  let d = new Date(epochMs)
  if (Number.isNaN(d.getTime()) || Math.abs(epochMs) > MAX_EPOCH_MS) {
    epochMs = Date.now()
    d = new Date(epochMs)
  }
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  const weekday = `周${WEEKDAY_CN[d.getDay()]}`
  const utcOffsetLabel = formatUtcOffsetLabel(-d.getTimezoneOffset())
  let ianaTimeZone = 'UTC'
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof resolved === 'string' && resolved.trim()) ianaTimeZone = resolved.trim()
  } catch {
    /* 环境无 Intl 时区数据 → UTC 兜底(诚实标注) */
  }
  return { epochMs, date, time, weekday, utcOffsetLabel, ianaTimeZone }
}

/**
 * 渲染时间锚点提示段(openclaw ## Temporal Context 的等价语义 + epoch 直给的超越)。
 * 三行: 标题 / 当前时刻(日期+时间+星期+偏移+IANA+epoch ms) / 换算基准声明。
 */
export function formatTemporalAnchorBlock(nowMs?: number): string {
  const a = resolveTemporalAnchor(nowMs)
  return [
    '## 时间上下文',
    `当前时间: ${a.date} ${a.time} (${a.weekday}, ${a.utcOffsetLabel}, ${a.ianaTimeZone}, epoch ms ${a.epochMs})`,
    '相对时间表述(今天/昨天/上周/最近等)以此时刻为基准换算; 本段随每次请求更新。',
  ].join('\n')
}
