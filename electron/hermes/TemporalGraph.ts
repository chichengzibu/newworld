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
