/**
 * 双时间轴知识图谱事实层(inc-208) —— Zep/Graphiti 式时序记忆的纯函数内核。
 *
 * 【为什么需要这一层】
 * inc-207 的冲突闸解决了"新旧记忆矛盾时听谁的"(mem0 式 ADD/UPDATE/DELETE/NOOP),
 * 但 supersede 的执行方式是**删除旧记忆** —— 历史被抹掉了:
 *   · "用户以前住哪来着?" 无法回答(旧记忆已删)
 *   · 检索无法区分"仍然成立的事实"与"已被取代的旧事实",
 *     只靠 30 天半衰期的新鲜度衰减,一条上周被取代的事实依然强势参与排序。
 *
 * Zep(arXiv:2501.13956)与其图引擎 Graphiti(getzep/graphiti, 2026-12 实测 33473 star)
 * 的核心机制是**双时间轴(bi-temporal)**:
 *   · 知识时间轴: 事实在**世界里**何时成立 —— [validFrom, validUntil)
 *   · 系统时间轴: 系统**何时得知/何时废止**该事实 —— observedAt / invalidatedAt
 * 新事实推翻旧事实时,旧边**失效(invalidate)而非删除**,
 * 历史随时可按"截至某时刻(as-of)"回放。2026 年的双时间轴记忆引擎论文
 * (arXiv:2606.09900, Less Context, More Accuracy)同样把双时间轴作为准确率来源。
 *
 * 【本模块的融合取舍 —— 诚实边界】
 * Graphiti 的实体/关系图谱靠 LLM 做 NER+RE 抽取;本迭代**不做实体抽取**,
 * 事实以"整条状态记忆"为粒度,由两条确定性路径派生:
 *   ① 写入时: 命中强状态标记(见 matchStateMarker)的记忆登记为当前有效事实;
 *   ② 冲突闸 supersede 执行时: 被取代记忆的事实按来源关闭有效区间 —— 复用
 *      inc-207 已有的 LLM 裁决,不引入新的抽取不确定性。
 * 实体图谱与 LLM 事实抽取留待下一迭代(见调研报告"本轮不做")。
 *
 * 【设计红线】
 *   · 只增不删: 失效永远写 validUntil/invalidatedAt,绝不从存储移除 —— as-of 回放的前提
 *   · 纯函数: 本文件零 IO 零单例,全部可单测;持久化在 TemporalFactStore
 *   · 失效是加法的: 误失效可由后续事实"重新当前化"修正,不造成不可逆损失
 */

// ── 类型 ──────────────────────────────────────────────────────────────

/** 一条双时间轴事实。时间均为 epoch 毫秒。 */
export interface TemporalFact {
  id: string
  /** 事实正文(来源记忆全文, trim 后) */
  value: string
  /** 来源记忆 id —— supersede 失效与召回调整都按来源反查 */
  sourceId: string
  /** 知识时间轴起点; null = 未知(语义上按 observedAt 处理) */
  validFrom: number | null
  /** 知识时间轴终点; null = 仍然成立 */
  validUntil: number | null
  /** 系统时间轴: 系统得知该事实的时刻 */
  observedAt: number
  /** 系统时间轴: 该事实被废止的时刻; null = 未被废止 */
  invalidatedAt: number | null
}

/** 来源维度的时效状态(检索调整用)。 */
export interface SourceTemporalState {
  /** 至少一条事实当前有效 */
  hasCurrent: boolean
  /** 所有事实都已失效(无当前有效) */
  hasOnlyInvalidated: boolean
}

// ── 常量 ──────────────────────────────────────────────────────────────

/** 事实 id 前缀(与 reflect_/mem_ 等既有命名族并列) */
export const TEMPORAL_FACT_ID_PREFIX = 'tf_'

/** 当前有效事实的召回乘性加成(1.15 = +15%)。
 *  乘性而非加性: RRF 融合分数量纲极小(顶格约 2/61≈0.033),
 *  加性常数会直接碾压排序;乘性因子对任何融合量纲都安全。 */
export const TEMPORAL_VALID_BOOST = 1.15

/** 仅存已失效事实的召回乘性折减(0.9 = -10%)。
 *  折减而非剔除: 历史事实仍可能相关("我以前用什么"),只是不该压过当前事实。 */
export const TEMPORAL_STALE_FACTOR = 0.9

/** 过去意图乘性加成(inc-220): 仅剩已失效事实的来源是过去的「right dated instance」
 *  (Mem0 temporal reasoning 口径的 OSS 等价实现)。量级纪律同 TEMPORAL_VALID_BOOST。 */
export const TEMPORAL_PAST_BOOST = 1.15

/** 事实存储容量上限(超限淘汰: 先失效后新鲜, 见 TemporalFactStore) */
export const TEMPORAL_MAX_FACTS = 500

// ── 状态标记检测(高精度, 宁缺毋滥) ────────────────────────────────────

/**
 * 强状态标记 —— 两类:
 *   change : 显式状态变更(改为/换成/不再/搬到/no longer/switched to…)
 *   current: 显式当前状态声明(现在我是在用/目前使用/currently/now uses…)
 *
 * 【为什么正则而非 LLM】本函数在**每次写入**的热路径上,必须零延迟零成本;
 * 且只做"这条记忆值不值得登记为状态事实"的高精度判断,不做语义理解。
 * 模式集刻意保守: 只认显式标记词 + 最短尾随长度,宁可漏登记(退化为无时序增强),
 * 不可误登记(污染事实库与召回调整)。LLM 抽取式派生(Graphiti 式)见调研规划。
 */
const STATE_CHANGE_PATTERNS: RegExp[] = [
  /(改为|改成|换成|改用|转用|不再(使用|用|是|住|做|喜欢|去))/,
  /(搬(到|去)|升级(到|成)|降级(到|成))/,
  /\b(no\s+longer|switched\s+to|moved\s+to|changed\s+.*\s+to|from\s+now\s+on)\b/i,
]

const STATE_CURRENT_PATTERNS: RegExp[] = [
  /(现在|目前|当前|如今|现已)(我|他|她|它|用户|我们|我们)?(是|在|住|用|使用|叫|做|搬|喜欢|习惯|偏好)/,
  /我(现在|目前|当前)(的)?(工作|住址|城市|工具|环境|配置|偏好)/,
  /\b(currently|now\s+uses?|my\s+current)\b/i,
]

/** 标记后最短尾随长度 —— 防止"现在好了"这类孤词误触发。 */
export const STATE_MARKER_MIN_TAIL = 2

/**
 * 判定内容命中的状态标记类别; 无命中返回 null。
 * change 优先于 current(变更声明同时含"现在"时按变更语义计)。
 */
export function matchStateMarker(content: string): 'change' | 'current' | null {
  const text = (content ?? '').trim()
  if (text.length < STATE_MARKER_MIN_TAIL) return null
  for (const re of STATE_CHANGE_PATTERNS) {
    if (re.test(text)) return 'change'
  }
  for (const re of STATE_CURRENT_PATTERNS) {
    if (re.test(text)) return 'current'
  }
  return null
}

/** 是否应登记为状态事实(写入热路径的唯一判据)。 */
export function isStateFact(content: string): boolean {
  return matchStateMarker(content) !== null
}

// ── 事实构造与区间代数 ────────────────────────────────────────────────

/** 生成事实 id(与代码库既有 '前缀_时间_随机' 命名族一致)。 */
export function newTemporalFactId(now: number = Date.now()): string {
  return TEMPORAL_FACT_ID_PREFIX + now + '_' + Math.random().toString(36).slice(2, 11)
}

/** 构造事实输入(省略字段取默认: validFrom=observedAt, validUntil/invalidatedAt=null)。 */
export interface FactInput {
  id?: string
  value: string
  sourceId: string
  validFrom?: number | null
  validUntil?: number | null
  observedAt?: number
  invalidatedAt?: number | null
}

export function createFact(input: FactInput, now: number = Date.now()): TemporalFact {
  const observedAt = input.observedAt ?? now
  return {
    id: input.id ?? newTemporalFactId(now),
    value: input.value,
    sourceId: input.sourceId,
    validFrom: input.validFrom !== undefined ? input.validFrom : observedAt,
    validUntil: input.validUntil !== undefined ? input.validUntil : null,
    observedAt,
    invalidatedAt: input.invalidatedAt !== undefined ? input.invalidatedAt : null,
  }
}

/** 知识时间轴成员判定: [validFrom, validUntil), 两端 null 分别视为 -∞/+∞。 */
export function isFactValidAt(fact: TemporalFact, at: number): boolean {
  const from = fact.validFrom ?? -Infinity
  const until = fact.validUntil ?? Infinity
  return at >= from && at < until
}

/** 系统时间轴成员判定: 截至 at 系统是否已得知该事实。 */
export function isFactKnownAt(fact: TemporalFact, at: number): boolean {
  return fact.observedAt <= at
}

// ── 失效(只增不删) ────────────────────────────────────────────────────

/**
 * 按来源关闭事实区间 —— supersede 执行的时序侧动作。
 *
 * 语义: 来源 sourceId 的所有"仍有效"事实(validUntil=null 且 invalidatedAt=null)
 * 在 at 时刻失效。返回**新列表**(不可变)与被失效的事实;
 * 已失效事实原样保留 —— 任何时刻的 as-of 回放都不失真。
 *
 * 幂等: 重复调用同一 sourceId 不会二次失效(已失效的不再命中)。
 */
export function planInvalidationForSource(
  facts: readonly TemporalFact[],
  sourceId: string,
  at: number,
): { updated: TemporalFact[]; closed: TemporalFact[] } {
  const closed: TemporalFact[] = []
  const updated = facts.map((f) => {
    if (f.sourceId !== sourceId) return f
    if (f.validUntil !== null || f.invalidatedAt !== null) return f
    const dead: TemporalFact = { ...f, validUntil: at, invalidatedAt: at }
    closed.push(dead)
    return dead
  })
  return { updated, closed }
}

// ── as-of 查询 ────────────────────────────────────────────────────────

/** 当前有效的事实(知识时间轴未关闭且未被废止)。 */
export function currentFacts(facts: readonly TemporalFact[]): TemporalFact[] {
  return facts.filter((f) => f.validUntil === null && f.invalidatedAt === null)
}

/** 知识 as-of: 截至 at 在世界里成立的事实(不关心系统何时得知)。 */
export function factsValidAt(facts: readonly TemporalFact[], at: number): TemporalFact[] {
  return facts.filter((f) => isFactValidAt(f, at))
}

/** 系统 as-of: 截至 at 系统已经得知的全部事实(含已失效, 回放用)。 */
export function factsKnownAt(facts: readonly TemporalFact[], at: number): TemporalFact[] {
  return facts.filter((f) => isFactKnownAt(f, at))
}

// ── 检索调整(乘性, 量纲安全) ──────────────────────────────────────────

/**
 * 汇总某来源的时效状态; 该来源无任何事实时返回 null(调用方按"无调整"处理)。
 */
export function temporalStateOf(
  facts: readonly TemporalFact[],
): SourceTemporalState | null {
  if (facts.length === 0) return null
  const hasCurrent = facts.some((f) => f.validUntil === null && f.invalidatedAt === null)
  return { hasCurrent, hasOnlyInvalidated: !hasCurrent }
}

/**
 * 时效 → 召回乘性因子。
 *   有当前有效事实 → TEMPORAL_VALID_BOOST
 *   仅剩已失效事实 → TEMPORAL_STALE_FACTOR
 *   无事实(null)   → 1.0(绝大多数记忆走这里, 时序层零侵入)
 */
export function temporalAdjustmentOf(state: SourceTemporalState | null): number {
  if (!state) return 1
  return state.hasCurrent ? TEMPORAL_VALID_BOOST : TEMPORAL_STALE_FACTOR
}

// ── 查询时序意图(inc-220) ─────────────────────────────────────────────────────────

/** 查询时序意图: current(缺省, 无线索) / past(过去事件) / future(未来计划)。 */
export type TemporalQueryIntent = 'current' | 'past' | 'future'

/**
 * 过去时线索(中文) —— 子串匹配(CJK 无词边界)。已记录取舍: 「曾」兼姓氏(曾先生)、
 * 「原来」兼语篇标记 —— 意图只影响召回乘性因子, 误判成本低(见调研报告)。
 */
const PAST_CUES_ZH: readonly string[] = ['以前', '过去', '曾经', '未曾', '何曾', '曾', '当时', '原来', '之前', '历史', '从前', '以往', '起初', '最早', '旧时']

/** 未来时线索(中文) —— 裸「会」刻意排除(能力/将来两可)。 */
const FUTURE_CUES_ZH: readonly string[] = ['未来', '将来', '计划', '打算', '准备', '将要', '即将', '将会', '以后', '下一步', '后续', '规划']

/** 过去时线索(英文) —— 词边界匹配, 大小写不敏感。 */
const PAST_CUES_EN: readonly string[] = ['used to', 'previously', 'originally', 'in the past', 'at the time', 'back then', 'earlier', 'ago']

/** 未来时线索(英文) —— 与 graphiti temporal_edge_utils._FUTURE_ASSERTION_RE 口径对齐(will|going to|plans to|intends to|...)。 */
const FUTURE_CUES_EN: readonly string[] = ['will', 'shall', 'going to', 'plan to', 'plans to', 'planned to', 'planning to', 'intend to', 'intends to', 'intended to', 'expect to', 'expects to', 'expected to', 'promise to', 'promises to', 'promised to', 'scheduled to', 'aim to', 'aims to', 'from now on', 'upcoming', 'in the future']

function escapeIntentCue(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 线索表最早命中位置(无命中 → -1); 英文走词边界正则(防 Chicago⊃ago 类子串误报)。 */
function earliestIntentCue(query: string, zhCues: readonly string[], enCues: readonly string[]): number {
  let best = -1
  for (const cue of zhCues) {
    const i = query.indexOf(cue)
    if (i !== -1 && (best === -1 || i < best)) best = i
  }
  const lower = query.toLowerCase()
  for (const cue of enCues) {
    const m = new RegExp('\\b' + escapeIntentCue(cue) + '\\b', 'i').exec(lower)
    if (m && (best === -1 || m.index < best)) best = m.index
  }
  return best
}

/**
 * 查询时序意图检测(确定性零 LLM, 与 2612.09244 System One 优先同精神):
 *   · 无线索 → current(缺省, 既有行为不变);
 *   · 过去与未来线索并存 → 查询中最早位置者胜(语篇顺序);
 *   · 同位冲突 → current(理论上不可达, 确定性兜底)。
 * 中文子串 + 英文词边界大小写不敏感(与 detectQueryEntities 同纪律)。
 */
export function detectTemporalIntent(query: string): TemporalQueryIntent {
  const q = (query ?? '').trim()
  if (!q) return 'current'
  const pastAt = earliestIntentCue(q, PAST_CUES_ZH, PAST_CUES_EN)
  const futureAt = earliestIntentCue(q, FUTURE_CUES_ZH, FUTURE_CUES_EN)
  if (pastAt === -1 && futureAt === -1) return 'current'
  if (pastAt === -1) return 'future'
  if (futureAt === -1) return 'past'
  if (pastAt !== futureAt) return pastAt < futureAt ? 'past' : 'future'
  return 'current'
}

/**
 * 意图条件化的 时效 → 召回乘性因子(inc-220):
 *   current: 如旧 —— hasCurrent → TEMPORAL_VALID_BOOST / staleOnly → TEMPORAL_STALE_FACTOR
 *   past:    staleOnly → TEMPORAL_PAST_BOOST(过去的 right dated instance); hasCurrent → 1(中性不降)
 *   future:  全部 → 1(事实层暂不记录未来生效计划, 无信号可用; 写侧对齐 graphiti
 *            future-assertion 归一: valid_at = 断言参考时刻, 未来日期留在文本)
 *   null(无事实) → 1(零侵入不变)
 */
export function temporalAdjustmentForIntent(
  state: SourceTemporalState | null,
  intent: TemporalQueryIntent,
): number {
  if (!state) return 1
  if (intent === 'past') return state.hasCurrent ? 1 : TEMPORAL_PAST_BOOST
  if (intent === 'future') return 1
  return temporalAdjustmentOf(state)
}

// ── 显式时序锚解析 (inc-221) ─────────────────────────────────────────────

/** 锚点时间换算(毫秒)。月/年采用固定近似(30/365 天), 非日历运算 —— 记录在案的取舍。 */
const ANCHOR_DAY_MS = 86400000
const ANCHOR_HOUR_MS = 3600000

/** 中文数字映射(仅支持 ≤99; 「百」/「半」不支持, 见 parseTemporalAnchor 取舍记录) */
const CN_DIGIT: Readonly<Record<string, number>> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 中文 N-单位 unit → 天数(「小时」在调用处特判为 1/24 天, 避免浮点) */
const ANCHOR_UNIT_DAYS: Readonly<Record<string, number>> = { 星期: 7, 个月: 30, 日: 1, 天: 1, 周: 7, 月: 30, 年: 365 }

/** 英文 N-ago unit → 天数(「hour」在调用处特判) */
const ANCHOR_UNIT_DAYS_EN: Readonly<Record<string, number>> = { day: 1, week: 7, month: 30, year: 365 }

/** 锚点数值上限: 超过即跳过该表达式(百年以上的锚点对召回无意义) */
const ANCHOR_MAX_NUMERAL = 36500

function cnDigitOf(ch: string): number {
  return Object.prototype.hasOwnProperty.call(CN_DIGIT, ch) ? CN_DIGIT[ch] : 0
}

/**
 * 中文数字(≤99): 十=10, 十一=11, 二十=20, 二十三=23, 两=2。
 * 「半」/「百」不支持(该表达式不产生锚点; 数字形式「100天前」可用) —— 记录在案的取舍。
 */
function parseChineseNumeral(s: string): number | null {
  if (s === '十') return 10
  if (s === '两') return 2
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s)
  if (m) {
    const tens = m[1] ? cnDigitOf(m[1]) : 1
    const ones = m[2] ? cnDigitOf(m[2]) : 0
    return tens * 10 + ones
  }
  return /^[一二三四五六七八九]$/.test(s) ? cnDigitOf(s) : null
}

/**
 * 显式时序锚解析(inc-221) —— Mem0「Observation Date」grounding 的确定性 OSS 等价。
 *
 * 【为什么】inc-220 的意图条件化只区分 past/future/current 的模糊方向;
 * 带显式锚的查询(「3天前住在哪」) deserves 更精确的处理: 把时效状态锚定到锚点时刻
 * (在锚点时刻成立的来源 → 视为「当时当前」), 而非靠过去意图模糊抬升。这是 Mem0
 * 「Convert relative → absolute using Observation Date (NOT Current Date)」与
 * openclaw memory-triage recall-protocol 的日期匹配纪律; arXiv:2507.06450
 * (时间表达式归一化)与 2608.16224(STAIR 离散时序决策)均支持「确定性解析优先,
 * LLM 兜底」的路线。
 *
 * 【口径】
 *   · 只解析过去锚: 中文 N-单位(3天前/两周前/2小时前)、中文词面(昨天/前天/上周/上个月/去年)、
 *     英文 yesterday/last week/last month/last year/N days ago;
 *   · 未来表达(明天/下周/tomorrow)刻意不做锚 —— 写侧尚无未来生效事实,
 *     锚定只会制造「时间精确」的错觉;
 *   · 多锚 → 查询中最早位置胜(语篇顺序, 与 inc-220 意图检测同纪律);
 *   · 月/年 = 30/365 天固定近似(非日历运算); 中文数字 ≤99;
 *     「半」/「百」不支持(数字形式「100天前」可用);
 *   · 数值上限 36500: 超过即跳过(该表达式不参与锚定, 不阻塞后续锚);
 *   · 无锚 → null(模糊过去/未来是 detectTemporalIntent 的领域, 零互相干扰)。
 */
export function parseTemporalAnchor(query: string, now: number): number | null {
  const q = (query ?? '').trim()
  if (!q || !Number.isFinite(now)) return null
  const candidates: Array<{ at: number; offset: number }> = []
  const forEachMatch = (re: RegExp, fn: (mm: RegExpExecArray) => void): void => {
    let mm = re.exec(q)
    while (mm !== null) {
      fn(mm)
      mm = re.exec(q)
    }
  }

  // ① 中文 N-单位: (数词)(单位)(之前|以前|前) —— 单位交替顺序保证「个月」先于「月」
  const zhUnitRe = /([0-9]+|[一二三四五六七八九十两]{1,3})(小时|星期|个月|日|天|周|月|年)(之前|以前|前)/g
  forEachMatch(zhUnitRe, (mm) => {
    const n = /^[0-9]+$/.test(mm[1]) ? parseInt(mm[1], 10) : parseChineseNumeral(mm[1])
    if (n === null || n > ANCHOR_MAX_NUMERAL) return
    const offset = mm[2] === '小时' ? n * ANCHOR_HOUR_MS : n * ANCHOR_UNIT_DAYS[mm[2]] * ANCHOR_DAY_MS
    candidates.push({ at: mm.index, offset })
  })

  // ② 中文词面锚(固定偏移; 各词取首次出现位置)
  const zhLexical: ReadonlyArray<readonly [string, number]> = [
    ['昨天', ANCHOR_DAY_MS], ['昨日', ANCHOR_DAY_MS], ['前天', 2 * ANCHOR_DAY_MS],
    ['上周', 7 * ANCHOR_DAY_MS], ['上星期', 7 * ANCHOR_DAY_MS], ['上个星期', 7 * ANCHOR_DAY_MS],
    ['上个月', 30 * ANCHOR_DAY_MS], ['上月', 30 * ANCHOR_DAY_MS], ['去年', 365 * ANCHOR_DAY_MS],
  ]
  for (const [word, offset] of zhLexical) {
    const i = q.indexOf(word)
    if (i !== -1) candidates.push({ at: i, offset })
  }

  // ③ 英文词面 + N-ago(词边界, 大小写不敏感; Chicago⊃ago 类子串误报天然免疫)
  const lower = q.toLowerCase()
  const enLexical: ReadonlyArray<readonly [RegExp, number]> = [
    [/\byesterday\b/, ANCHOR_DAY_MS],
    [/\blast\s+week\b/, 7 * ANCHOR_DAY_MS],
    [/\blast\s+month\b/, 30 * ANCHOR_DAY_MS],
    [/\blast\s+year\b/, 365 * ANCHOR_DAY_MS],
  ]
  for (const [re, offset] of enLexical) {
    const mm = re.exec(lower)
    if (mm) candidates.push({ at: mm.index, offset })
  }
  const enAgoRe = /\b([0-9]+)\s+(hour|day|week|month|year)s?\s+ago\b/gi
  forEachMatch(enAgoRe, (mm) => {
    const n = parseInt(mm[1], 10)
    if (n > ANCHOR_MAX_NUMERAL) return
    const unit = mm[2].toLowerCase()
    const offset = unit === 'hour' ? n * ANCHOR_HOUR_MS : n * ANCHOR_UNIT_DAYS_EN[unit] * ANCHOR_DAY_MS
    candidates.push({ at: mm.index, offset })
  })

  // 最早位置胜(与 detectTemporalIntent 同纪律)
  let bestAt = -1
  let bestOffset = 0
  for (const c of candidates) {
    if (bestAt === -1 || c.at < bestAt) {
      bestAt = c.at
      bestOffset = c.offset
    }
  }
  return bestAt === -1 ? null : now - bestOffset
}

/**
 * 来源维度时效状态 **截至时刻 at**(inc-221) —— 与 temporalStateOf 同构, 但「当前」
 * 重定义为「知识时间轴在 at 时刻成立」(isFactValidAt 口径, [validFrom, validUntil))。
 * 被 supersede 关闭区间的事实在锚点早于关闭时刻时仍 hasCurrent;
 * validFrom 未到达的事实不算当前。无事实 → null(零侵入不变)。
 */
export function temporalStateAt(
  facts: readonly TemporalFact[],
  at: number,
): SourceTemporalState | null {
  if (facts.length === 0) return null
  const hasCurrent = facts.some((f) => isFactValidAt(f, at))
  return { hasCurrent, hasOnlyInvalidated: !hasCurrent }
}


// ── 统一时刻解析 (inc-222) ─────────────────────────────────────────────

/** 可表示时间范围上限(±1e8 天; 与 memory_graph asOf 既有范围守卫同口径) */
export const REFERENCE_TIME_MAX_ABS = 8.64e15

/**
 * 时刻解析结果(工具/召回三面共用: memory_graph.asOf / memory_timeline.at /
 * recall.referenceDate —— 「截至时刻」语义收口为单一实现)。
 * reason: type = 类型不符(含非有限数); unparseable = 字符串无法解析为时间; range = 超 ±8.64e15。
 */
export type ReferenceTimeParseResult =
  | { ok: true; value: number }
  | { ok: false; reason: 'type' | 'unparseable' | 'range' }

/**
 * 时刻入参的防御式解析(工具入参无运行时类型保证):
 *   · number: 有限 → 采用; 非有限 → type(镜像既有 asOf 行为: NaN/Infinity 报类型错);
 *   · string: 纯数字 → 毫秒时间戳(超范围 → range, 镜像既有行为); 否则 Date.parse(ISO-8601);
 *   · 其他类型 → type。
 * 召回侧(AdapterRecallOptions.referenceDate)解析失败按「参数缺位」回退 —— 召回主链
 * 不因参数错误失败; 工具面(memory_graph/memory_timeline)明确报错 —— 调用方(模型)需要知道参数错误。
 */
export function parseReferenceTime(raw: unknown): ReferenceTimeParseResult {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, reason: 'type' }
    return Math.abs(raw) > REFERENCE_TIME_MAX_ABS ? { ok: false, reason: 'range' } : { ok: true, value: raw }
  }
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (/^[0-9]+$/.test(t)) {
      const n = Number(t)
      return Math.abs(n) > REFERENCE_TIME_MAX_ABS ? { ok: false, reason: 'range' } : { ok: true, value: n }
    }
    const parsed = Date.parse(t)
    if (Number.isNaN(parsed)) return { ok: false, reason: 'unparseable' }
    return Math.abs(parsed) > REFERENCE_TIME_MAX_ABS ? { ok: false, reason: 'range' } : { ok: true, value: parsed }
  }
  return { ok: false, reason: 'type' }
}
