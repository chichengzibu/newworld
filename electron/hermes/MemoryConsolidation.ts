/**
 * New World — 记忆语义归并（长期记忆闭环 v2 · 语义归并）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * MemoryDistiller 的头注释自己承认:「无法归并 —— 同一件事说五遍就有
 * 五条记忆,互相稀释。」幂等键 chat-<sha256(conversationId|content)>
 * 只能挡「同一会话里的同一字面文本」;不同会话里换个说法表达同一偏好
 * (「用户偏好中文回复」vs「用户喜欢用中文交流」)会落成两条记忆,
 * 互相稀释召回质量。HermesAdapter.evolve() 既有的词面归并只抓
 * 「一条包含另一条」的碎片对,换措辞的语义重复完全漏过。
 *
 * 【本模块做什么】
 * 提供纯函数的「语义重复检测 + 归并方案」:
 *   · 对向量层已缓存的记忆向量两两算余弦相似度,≥ 阈值视为同主题语义重复;
 *   · 按相似度降序贪心出归并方案(每条记忆至多被消费一次),带单轮上限;
 *   · 归并口径:重要性高者保留(平手 → 时间新者 → 文本长者),保留者获得
 *     重复证据加分(+5,封顶 100 —— 与 distiller「说了多次」的重要性口径一致)
 *     与 tags 并集;被并者由调用方从文本层与向量层删除。
 * 本模块只做检测与规划、不碰任何存储 —— 落盘由 HermesAdapter.evolve() 执行。
 *
 * 【诚实边界 —— 为什么 stub 下不做语义归并】
 * stub-deterministic 是 SHA-256 伪随机向量:余弦相似度是噪声
 * (64 维均值≈0、标准差≈0.125),在噪声上归并等于随机删用户记忆。
 * 因此语义归并只在配置了真实 embedding provider 时运行;stub 下由调用方
 * (HermesAdapter.evolve)跳过本阶段并如实记日志。与 MemoryFeedback
 * 「反馈窗口全空时不冷却」是同一条红线:不用数据缺失惩罚内容。
 *
 * 【排除项(候选资格在调用方预筛,本函数再做一遍防御)】
 * · core 层(用户画像)不参与 —— 画像错误应由用户/画像链显式修正,
 *   与 applyFeedbackAdjustments 的 core 豁免同一边界;
 * · 带 correction 标签的记忆不参与 —— 纠正是高价值记忆,
 *   归并两条纠正容易丢掉「纠正了什么」的细节;
 * · 向量与当前文本不匹配(contentHash 变化后未重嵌)、嵌入模型与当前
 *   active 模型不一致的条目,由调用方(HermesAdapter)在组候选时排除 ——
 *   跨模型/过期向量的相似度结论没有语义含义;
 * · 零范数、含 NaN/Infinity 的向量直接失去资格(坏向量不得污染归并)。
 */

/** 语义重复的余弦相似度阈值。保守取 0.92:真实 embedding 下同主题换措辞
 *  通常 ≥0.92,不同主题通常 <0.85;阈值语义待真 embedding 接入后按模型重裁定
 *  (口径同 RECALL_DEFAULT_MIN_SCORE 的注释)。 */
export const SEMANTIC_MERGE_MIN_SIMILARITY = 0.92
/** 单轮 evolve 的归并上限 —— 有界工作量和爆炸半径(桌面应用,策展是后台旁路)。 */
export const MAX_SEMANTIC_MERGES_PER_PASS = 5
/** 候选窗口:最多取最近 N 条向量条目参与两两比较(O(n²) 有界)。 */
export const SEMANTIC_MERGE_CANDIDATE_WINDOW = 80
/** 内容太短的记忆不参与(短碎片交给词面归并,语义判断也不可靠)。 */
export const SEMANTIC_MERGE_MIN_CONTENT_LEN = 8
/** 归并对保留者的重要性加分 —— 重复出现本身就是证据(边际口径同词面归并)。 */
export const SEMANTIC_MERGE_IMPORTANCE_BOOST = 5

/** 参与语义归并的候选(由 HermesAdapter 从向量层快照 × 文本层现状组装)。 */
export interface SemanticMergeCandidate {
  id: string
  content: string
  importance: number
  timestamp: number
  tags?: string[]
  type: 'core' | 'experience' | 'conversation'
  vector: number[]
  norm: number
  model?: string
  contentHash?: string
}

/** 一条归并方案(纯决策,不落盘)。 */
export interface SemanticMergePlan {
  keepId: string
  dropId: string
  /** 触发归并的余弦相似度(≥ minSimilarity,日志/审计用) */
  similarity: number
  /** 保留者归并后的重要性(含重复证据加分,封顶 100) */
  keepImportance: number
  /** 保留者归并后的标签(并集去重) */
  keepTags: string[]
}

function l2Norm(v: number[]): number {
  let s = 0
  for (const x of v) s += x * x
  return Math.sqrt(s)
}

/** 余弦相似度。任一向量非法(空/含非有限数/零范数)返回 0 —— 宁可漏归并不误归并。 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0
  if (a.some((v) => !Number.isFinite(v)) || b.some((v) => !Number.isFinite(v))) return 0
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  const na = l2Norm(a as number[])
  const nb = l2Norm(b as number[])
  if (na === 0 || nb === 0) return 0
  return dot / (na * nb)
}

/** 候选资格防御:core/correction/短文本/坏向量失去资格(新鲜度由调用方预筛)。 */
export function isSemanticMergeEligible(c: SemanticMergeCandidate): boolean {
  if (!c || typeof c.id !== 'string' || !c.id) return false
  if (c.type === 'core') return false
  if ((c.tags ?? []).includes('correction')) return false
  if ((c.content ?? '').trim().length < SEMANTIC_MERGE_MIN_CONTENT_LEN) return false
  if (!Array.isArray(c.vector) || c.vector.length === 0) return false
  if (c.vector.some((v) => !Number.isFinite(v))) return false
  if (!(c.norm > 0)) return false
  return true
}

/** 平手裁决:重要性高者胜;平手取时间新者;再平手取文本长者(信息量更大)。 */
function pickKeeper(a: SemanticMergeCandidate, b: SemanticMergeCandidate): SemanticMergeCandidate {
  const ia = a.importance ?? 0
  const ib = b.importance ?? 0
  if (ia !== ib) return ia > ib ? a : b
  if (a.timestamp !== b.timestamp) return a.timestamp > b.timestamp ? a : b
  return (a.content ?? '').length >= (b.content ?? '').length ? a : b
}

/**
 * 语义重复检测 + 归并方案(纯函数,零存储零网络)。
 *
 * 贪心:相似度高的对先归并;每条记忆至多被消费一次;单轮上限 maxMerges。
 * 确定性:相同输入(含顺序)必得相同输出 —— sort 稳定,等分对按候选序。
 */
export function planSemanticMerges(
  candidates: readonly SemanticMergeCandidate[],
  opts: { minSimilarity?: number; maxMerges?: number } = {},
): SemanticMergePlan[] {
  const minSimilarity = opts.minSimilarity ?? SEMANTIC_MERGE_MIN_SIMILARITY
  const maxMerges = opts.maxMerges ?? MAX_SEMANTIC_MERGES_PER_PASS
  if (maxMerges <= 0 || !Array.isArray(candidates)) return []

  const eligible = candidates.filter(isSemanticMergeEligible)
  const pairs: Array<{ a: SemanticMergeCandidate; b: SemanticMergeCandidate; similarity: number }> = []
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const similarity = cosineSimilarity(eligible[i].vector, eligible[j].vector)
      if (similarity >= minSimilarity) pairs.push({ a: eligible[i], b: eligible[j], similarity })
    }
  }
  if (pairs.length === 0) return []
  // 降序;sort 稳定 → 等分对保持候选序,输出确定
  pairs.sort((x, y) => y.similarity - x.similarity)

  const used = new Set<string>()
  const plans: SemanticMergePlan[] = []
  for (const p of pairs) {
    if (plans.length >= maxMerges) break
    if (used.has(p.a.id) || used.has(p.b.id)) continue
    used.add(p.a.id)
    used.add(p.b.id)
    const keep = pickKeeper(p.a, p.b)
    const drop = keep === p.a ? p.b : p.a
    plans.push({
      keepId: keep.id,
      dropId: drop.id,
      similarity: p.similarity,
      keepImportance: Math.min(100, Math.max(keep.importance ?? 0, drop.importance ?? 0) + SEMANTIC_MERGE_IMPORTANCE_BOOST),
      keepTags: [...new Set([...(keep.tags ?? []), ...(drop.tags ?? [])])],
    })
  }
  return plans
}
