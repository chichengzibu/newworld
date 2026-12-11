/**
 * New World - 召回排序管线(inc-225)
 *
 * openclaw memory-core 排序管线对标融合(hybrid.ts / mmr.ts / temporal-decay.ts /
 * project-ranking.ts / tokenize.ts 源码实取, 存档 .tmp-build-logs/inc225-research-raw2/3.json):
 * openclaw 管线 = 合并 → importance×project(eligibility, 不老化) → recency decay → MMR → topN。
 * 本项目 recall 此前 = RRF 融合 → 时效有效性(inc-220/221/222) → 图谱(inc-209) → 社区(inc-214),
 * 本模块补齐排序侧三项对标能力: importance 乘数、recency decay、MMR 多样性。
 *
 * 【纪律】
 *   · 纯函数、零 LLM、零 IO —— 确定性与 openclaw 的 rule-based passes 同族(「不增加查询时模型调用」)。
 *   · 防御口径: 一切非法输入回落「中性」(乘数 1 / 衰减因子 1 / 原顺序), 召回主链不因排序异常失败。
 *   · recency 只改变合格命中的排序, 不改变资格(openclaw memory-search.md: "recency changes the
 *     ordering of eligible hits, not whether they qualify") —— 本项目 minScore 是向量路语义门,
 *     作用于融合之前, 天然满足「decay 前资格」语义, 无需额外资格分通道。
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** openclaw 默认 30 天半衰期(memory-search.md / memory-config.md 实取: 30-day recency half-life)。 */
export const RECALL_DECAY_HALF_LIFE_DAYS = 30

/** openclaw 固定 relevance-biased MMR 设置: lambda 0.7(memory-search.md: "fixed lambda of 0.7")。 */
export const RECALL_MMR_LAMBDA = 0.7

/**
 * importance 乘数 —— openclaw applyRetrievalRanking 的
 * `0.75 + max(1, min(10, floor(importance))) × 0.05` 等价适配。
 *
 * 本项目 importance 口径是 0-100(经验默认 50 / 对话默认 30), openclaw 是 1-10 整数,
 * 故归一化适配: multiplier = 0.75 + clamp(importance, 0, 100)/100 × 0.5 → [0.75, 1.25]。
 * 默认 50 恰映射中性 1.0 —— 继承 openclaw「nullable importance is neutral, no migration
 * or new tuning」纪律; 缺位/非法值同样中性(既有索引保持原有相关性信号)。
 */
export function importanceMultiplier(importance?: number): number {
  if (typeof importance !== 'number' || !Number.isFinite(importance)) return 1
  const clamped = Math.max(0, Math.min(100, importance))
  return 0.75 + (clamped / 100) * 0.5
}

/**
 * recency 衰减因子 —— openclaw applyTemporalDecayToScore 源码等价:
 *   factor = exp(-(ln2 / halfLifeDays) × ageInDays)
 * 30 天半衰期: 恰好 30 天前的记忆保留 50% 排序权重(Generative Agents arXiv:2304.03442 的
 * recency/importance/relevance 三元组, openclaw memory-search.md 明确引用且注明不增加查询时模型调用)。
 * 防御口径: evergreen(策展记忆; 本项目 = type core, openclaw = MEMORY.md/USER.md 常绿文件)不衰减;
 * 非有限 createdAt/nowMs/半衰期 → 1; 未来时间(负年龄)夹到 0 → 1。
 */
export function recencyDecayFactor(
  createdAt: number | undefined,
  nowMs: number,
  opts: { halfLifeDays?: number; evergreen?: boolean } = {},
): number {
  if (opts.evergreen) return 1
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return 1
  if (!Number.isFinite(nowMs)) return 1
  const halfLifeDays = opts.halfLifeDays ?? RECALL_DECAY_HALF_LIFE_DAYS
  if (!Number.isFinite(halfLifeDays) || halfLifeDays <= 0) return 1
  const ageDays = Math.max(0, (nowMs - createdAt) / DAY_MS)
  return Math.exp(-(Math.LN2 / halfLifeDays) * ageDays)
}

/**
 * Jaccard token 集相似度 —— openclaw tokenize.ts 的 jaccardSimilarity 等价
 * (交集/并集; 双空集 → 1)。token 由调用方注入 —— 本项目复用 KeywordRetriever.tokenize
 * 的 CJK bigram + 词口径, 与关键词路分词同源(内部一致, 不另立分词标准)。
 */
export function jaccardTokenSimilarity(aTokens: readonly string[], bTokens: readonly string[]): number {
  const setA = new Set(aTokens)
  const setB = new Set(bTokens)
  if (setA.size === 0 && setB.size === 0) return 1
  let intersectionSize = 0
  const smaller = setA.size <= setB.size ? setA : setB
  const larger = setA.size <= setB.size ? setB : setA
  for (const token of smaller) {
    if (larger.has(token)) intersectionSize += 1
  }
  const unionSize = setA.size + setB.size - intersectionSize
  return intersectionSize / unionSize
}

/**
 * MMR 多样性重排 —— openclaw mmr.ts 源码等价(Carbonell & Goldstein 1998:
 * maximize λ × relevance − (1−λ) × maxSimilarity)。
 *   · relevance 在候选集内 min-max 归一(openclaw 同口径; 分数全等 range=0 → 全 1);
 *   · 贪心选择: 每轮取 mmrScore 最大者, 平分 → 高分者优先, 再平 → 原序优先
 *     (严格 > 保留首个最大值, 与 openclaw 的 Set 迭代序一致);
 *   · 选中项对剩余候选的相似度增量更新(openclaw running-max 注释同精神, O(k²));
 *   · λ=1 → 纯分数降序(退化为原排序); 空/单项快速路径直接返回。
 */
export function applyMMRToScored<T>(
  items: readonly T[],
  lambda: number,
  scoreOf: (item: T) => number,
  similarity: (a: T, b: T) => number,
): T[] {
  if (items.length === 0) return []
  if (items.length === 1) return [...items]
  const effectiveLambda = Number.isFinite(lambda) ? Math.max(0, Math.min(1, lambda)) : RECALL_MMR_LAMBDA
  if (effectiveLambda === 1) {
    return [...items].sort((a, b) => scoreOf(b) - scoreOf(a))
  }
  const scores = items.map(scoreOf)
  const maxScore = Math.max(...scores)
  const minScore = Math.min(...scores)
  const scoreRange = maxScore - minScore
  type Prepared = { item: T; score: number; relevance: number; maxSimilarity: number }
  const prepared: Prepared[] = items.map((item, index) => ({
    item,
    score: scores[index],
    relevance: scoreRange === 0 ? 1 : (scores[index] - minScore) / scoreRange,
    maxSimilarity: 0,
  }))
  const selected: T[] = []
  const remaining = new Set(prepared)
  while (remaining.size > 0) {
    let bestItem: Prepared | null = null
    let bestMMRScore = -Infinity
    for (const candidate of remaining) {
      const mmrScore = effectiveLambda * candidate.relevance - (1 - effectiveLambda) * candidate.maxSimilarity
      if (
        mmrScore > bestMMRScore ||
        (mmrScore === bestMMRScore && candidate.score > (bestItem?.score ?? -Infinity))
      ) {
        bestMMRScore = mmrScore
        bestItem = candidate
      }
    }
    if (!bestItem) break
    selected.push(bestItem.item)
    remaining.delete(bestItem)
    // 选中项的相似度贡献不变, 只对剩余候选增量更新运行最大值(openclaw 同款优化)。
    for (const candidate of remaining) {
      const sim = similarity(candidate.item, bestItem.item)
      if (sim > candidate.maxSimilarity) candidate.maxSimilarity = sim
    }
  }
  return selected
}
