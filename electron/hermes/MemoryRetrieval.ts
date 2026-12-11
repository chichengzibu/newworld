/**
 * New World — 记忆检索评分(记忆与自进化 v2 · 融合检索评分)
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * HermesMemory.retrieveRelevantMemories 的旧三因子评分有两个结构问题:
 *   ① 时间衰减是双曲型 1/(1+age/30),尾部过重 —— 365 天仍保留约 7.6%
 *      的衰减权重,在「查询无字面命中」的语料里,陈旧的高重要性记忆会长期
 *      挤占新近活跃记忆的位置。Generative Agents(arXiv:2304.03442)的
 *      recency 用指数衰减,时间越久衰减越果断。
 *   ② 权重硬编码在方法体内,等分记忆无确定性裁决 —— Array.sort 的稳定性
 *      只保证「保持输入序」,而输入序就是存储序,随记忆增长漂移,
 *      同一组等分记忆在不同运行间排序不可复现。
 *
 * 【本模块做什么】纯函数检索评分:
 *   · recency 改指数衰减半衰期(30 天: 30 天 0.5,60 天 0.25,365 天约 0.0002);
 *   · 词面覆盖 / 重要性归一 / (可选)语义余弦,四因子显式权重融合;
 *   · 确定性 tie-break: 分数 → 时间新者 → 文本长者 → id 字典序;
 *   · rankMemories 一次排序,HermesMemory 文本层与基准测试共用同一实现。
 *
 * 【与 HermesAdapter.recall 的分工】
 * recall 的向量/关键词双路 RRF 融合是排名制融合(量纲无关),保持不变;
 * 本模块管文本层兜底排序(buildMemoryPrompt/buildMemoryIndex 路径)。
 * 语义因子为文本层预留槽位(semanticById 入参),接线在调用方;
 * 无真向量时不传,排序退化为三因子,与旧口径秩等价性由基准测试钉住。
 *
 * 【诚实边界】stub 伪向量无语义判别力,语义因子只在调用方传入同模型
 * 真实向量时参与 —— 与 MemoryConsolidation「不在噪声上归并」同纪律。
 * 权重取值依据: 词面仍是第一信号(0.45),重要性次之(0.25),时间第三
 * (0.15),语义为增量信号(0.15);无向量时三者归一化口径约 0.5/0.28/0.17。
 */

/** 轻分词: 中文按 2-gram,拉丁按词,全小写(自 HermesMemory 迁入,行为不变)。 */
export function tokenizeForScore(text: string): string[] {
  const s = (text ?? '').toLowerCase().trim()
  if (!s) return []
  const out = new Set<string>()
  for (const w of s.match(/[a-z0-9_]{2,}/g) ?? []) out.add(w)
  for (const seg of s.match(/[\u4e00-\u9fa5]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2))
  }
  return [...out]
}

/** token 集(关联度计算用)。 */
export function tokenSet(text: string): Set<string> {
  return new Set(tokenizeForScore(text))
}

/**
 * 词面关联度(containment): |A∩B| / min(|A|,|B|)。
 *
 * 比 Jaccard 对「一长一短」更宽容 —— 冲突检测与反思聚类的常见形态是
 * 一条长的旧记忆对一条新的短记忆。任一方 token 数 < minTokens 返回 0:
 * 短碎片(「好的」「嗯嗯」)的 token 集没有可靠关联度。
 */
export function lexicalRelatedness(a: string, b: string, minTokens = 4): number {
  const sa = tokenSet(a)
  const sb = tokenSet(b)
  if (sa.size < minTokens || sb.size < minTokens) return 0
  let inter = 0
  const [small, large] = sa.size <= sb.size ? [sa, sb] : [sb, sa]
  for (const t of small) if (large.has(t)) inter += 1
  if (inter === 0) return 0
  return inter / Math.min(sa.size, sb.size)
}

/**
 * 指数衰减半衰期(天)。Generative Agents 的 recency 思想按桌面日尺度映射:
 * 每过 30 天权重减半。30 天 0.5,60 天 0.25,365 天约 0.0002 ——
 * 五个半衰期之后年龄不再携带信号,陈旧记忆自然沉底。
 */
export const RECENCY_HALF_LIFE_DAYS = 30

/** 指数衰减 recency。age≤0/非有限 → 1(未来时间戳与坏数据不惩罚);半衰期非法 → 1。 */
export function exponentialRecency(ageDays: number, halfLifeDays: number = RECENCY_HALF_LIFE_DAYS): number {
  if (!Number.isFinite(ageDays) || ageDays <= 0) return 1
  if (!Number.isFinite(halfLifeDays) || halfLifeDays <= 0) return 1
  return Math.pow(0.5, ageDays / halfLifeDays)
}

/**
 * 旧双曲衰减(仅基准测试对照用,生产不再使用)。
 * 1/(1+age/30): 365 天仍约 0.076,尾部远重于指数型。
 */
export function legacyHyperbolicRecency(ageDays: number): number {
  if (!Number.isFinite(ageDays) || ageDays <= 0) return 1
  return 1 / (1 + ageDays / 30)
}

/** 融合权重。无向量时 semantic 不参与(见文件头「分工」)。 */
export interface RetrievalWeights {
  lexical: number
  importance: number
  recency: number
  semantic: number
}

export const DEFAULT_RETRIEVAL_WEIGHTS: RetrievalWeights = {
  lexical: 0.45,
  importance: 0.25,
  recency: 0.15,
  semantic: 0.15,
}

/** 单因子钳制: 非有限 → 0,越界截到 [0,1]。坏因子不得污染融合。 */
function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(1, v))
}

/**
 * 四因子融合评分。semantic 未定义(无真向量)时不参与 ——
 * 少一个常数加项不改变其余因子的相对序。
 */
export function fuseRetrievalScore(
  factors: { lexical: number; importance: number; recency: number; semantic?: number },
  weights: RetrievalWeights = DEFAULT_RETRIEVAL_WEIGHTS,
): number {
  let score =
    clamp01(factors.lexical) * weights.lexical +
    clamp01(factors.importance) * weights.importance +
    clamp01(factors.recency) * weights.recency
  if (factors.semantic !== undefined) score += clamp01(factors.semantic) * weights.semantic
  return score
}

/** 可排序记忆的最小结构(文本层 MemoryItem 与 contracts Memory 都满足)。 */
export interface RankableMemory {
  id: string
  content: string
  timestamp: number
  importance?: number
}

export interface RankOptions {
  /** 注入时钟(测试用),默认 Date.now */
  now?: number
  /** 权重覆盖(测试/实验用) */
  weights?: Partial<RetrievalWeights>
  /** 截断条数,缺省全量 */
  limit?: number
  /** 语义因子: id → 同模型真实向量余弦 ∈ [0,1]。无真向量时不传。 */
  semanticById?: ReadonlyMap<string, number>
}

/**
 * 检索排序(纯函数,确定性)。
 *
 * 词面口径与旧实现一致: query 无 token 时给中性值 0.5(不干扰排序);
 * importance 缺省 30;年龄钳到 ≥0。差异只在: 指数衰减、显式权重、
 * 确定性 tie-break(分数 → 时间新 → 文本长 → id 字典序)。
 */
export function rankMemories<T extends RankableMemory>(
  items: readonly T[],
  query: string,
  opts: RankOptions = {},
): Array<{ item: T; score: number }> {
  const now = opts.now ?? Date.now()
  const weights: RetrievalWeights = { ...DEFAULT_RETRIEVAL_WEIGHTS, ...(opts.weights ?? {}) }
  const terms = tokenizeForScore((query ?? '').trim())

  const scored = (items ?? []).map((m) => {
    // 词面相关度: 命中 term 数 / term 总数(无 term 时中性 0.5)
    let lexical = 0.5
    if (terms.length > 0) {
      const text = (m.content ?? '').toLowerCase()
      let hit = 0
      for (const t of terms) if (text.includes(t)) hit += 1
      lexical = hit / terms.length
    }
    const importance = Math.max(0, Math.min(100, m.importance ?? 30)) / 100
    const ageDays = Math.max(0, (now - (m.timestamp ?? now)) / 86400000)
    const recency = exponentialRecency(ageDays)
    const semantic = opts.semanticById?.get(m.id)
    return {
      item: m,
      score: fuseRetrievalScore(
        { lexical, importance, recency, ...(semantic !== undefined ? { semantic } : {}) },
        weights,
      ),
    }
  })

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const ta = a.item.timestamp ?? 0
    const tb = b.item.timestamp ?? 0
    if (tb !== ta) return tb - ta
    const la = (a.item.content ?? '').length
    const lb = (b.item.content ?? '').length
    if (lb !== la) return lb - la
    return (a.item.id ?? '').localeCompare(b.item.id ?? '')
  })

  const limit = opts.limit
  if (limit !== undefined && Number.isFinite(limit) && limit >= 0) return scored.slice(0, limit)
  return scored
}
