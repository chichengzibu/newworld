/**
 * New World — 记忆反思综合(记忆与自进化 v2 · reflection)
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * Generative Agents(arXiv:2304.03442)的核心机制之一: 当某个主题的
 * 累积证据足够多时,agent 应当定期问「这些记忆整体说明了什么」,并把
 * 答案作为更高阶的记忆写回记忆流 —— reflection。没有它,记忆只有
 * 「流水账 + 归并 + 遗忘」,永远不会向上综合成结论。
 * 本项目现状: curate 做遗忘与晋升,evolve 做归并与强化,但没有任何
 * 环节产出「比单条记忆更高一阶」的结论。
 *
 * 【本模块做什么】纯函数的反思规划:
 *   · 触发: 距上次反思新增记忆 ≥ 12 条(论文的重要性累积阈值是游戏
 *     小时尺度,桌面场景映射为条数;策展空闲窗口天然节流);
 *   · 材料窗口: 最近 30 天;
 *   · 话题聚类: 词面 containment ≥ 0.35 贪心聚合 —— 不依赖向量
 *     (stub 安全),确定性(时间降序种子 + 稳定排序);
 *   · 话题资格: 簇 ≥ 3 条;每轮至多 2 个话题。
 *
 * 【LLM 合成的位置】合成本体在 MemoryDistiller.synthesizeReflection,
 * 本模块只产出话题(记忆 id 与样本文本);落盘由 HermesAdapter.reflect
 * 执行 —— 与 MemoryConsolidation「只规划不落盘」同一分层纪律。
 *
 * 【红线】
 *   · 反思只增不删: 来源记忆不因反思被删除,删除是 curate/evolve 的职责;
 *   · 防自吸收: synthesis 产物带 reflection 标签,不作为后续反思材料;
 *     来源记忆合成后由调用方打 reflected 标签,防同题反复合成;
 *   · core 层(用户画像)不参与 —— 画像错误应由画像链显式修正;
 *   · stub 下无 LLM → 合成返回空,本规划照常(调用方据 synthesized=0 判断)。
 */

import { lexicalRelatedness } from './MemoryRetrieval'

/** 触发反思所需的新增记忆条数(距上次反思)。 */
export const REFLECTION_MIN_NEW_MEMORIES = 12
/** 话题成簇的最小条数。 */
export const REFLECTION_CLUSTER_MIN_SIZE = 3
/** 每轮反思最多合成的话题数(有界 LLM 工作量)。 */
export const REFLECTION_MAX_TOPICS = 2
/** 反思材料窗口(天)。 */
export const REFLECTION_WINDOW_DAYS = 30
/** 聚类用词面 containment 阈值。宽于冲突闸(0.5): 话题聚类允许更松散的主题关联。 */
export const REFLECTION_CLUSTER_CONTAINMENT = 0.35
/** 太短的内容不参与聚类(与冲突闸同口径)。 */
export const REFLECTION_MIN_CONTENT_LEN = 8

/** 可反思记忆的最小结构(MemoryItem 满足)。 */
export interface ReflectableMemory {
  id: string
  content: string
  timestamp: number
  type?: string
  tags?: string[]
}

/** 反思话题(聚类产物)。 */
export interface ReflectionTopic {
  /** 簇内全部记忆 id(调用方据此打 reflected 标签) */
  ids: string[]
  /** 样本文本(至多 5 条,供 LLM 合成参考;完整簇在 ids 里) */
  contents: string[]
  /** 簇大小 */
  size: number
}

export interface ReflectionPlan {
  shouldReflect: boolean
  /** 决策理由(日志/审计用) */
  reason: string
  topics: ReflectionTopic[]
  /** 参与决策的新增记忆条数 */
  newCount: number
}

export interface ReflectionPlanOptions {
  /** 注入时钟(测试用) */
  now?: number
  /** 上次反思时间戳;缺省 0(全部在窗记忆都算新增) */
  lastReflectionAt?: number
  minNewMemories?: number
  windowDays?: number
  maxTopics?: number
  clusterMinSize?: number
}

/**
 * 反思规划(纯函数,零存储零网络,确定性)。
 *
 * 聚类算法: 材料按时间降序;未被消费的作为种子起簇,与种子词面
 * containment ≥ 阈值的入簇(一跳聚合,有界 O(n²));成簇资格按最小
 * 条数;簇间按大小降序(稳定排序 → 等值保持种子序),取前 maxTopics。
 */
export function planReflection(
  memories: readonly ReflectableMemory[],
  opts: ReflectionPlanOptions = {},
): ReflectionPlan {
  const now = opts.now ?? Date.now()
  const lastAt = Number.isFinite(opts.lastReflectionAt) ? (opts.lastReflectionAt as number) : 0
  const windowMs = (opts.windowDays ?? REFLECTION_WINDOW_DAYS) * 86400000
  const minNew = opts.minNewMemories ?? REFLECTION_MIN_NEW_MEMORIES
  const maxTopics = opts.maxTopics ?? REFLECTION_MAX_TOPICS
  const clusterMin = opts.clusterMinSize ?? REFLECTION_CLUSTER_MIN_SIZE

  // 材料资格: 非 core、非合成产物、未合成过、长度达标、在窗内
  const pool = (memories ?? []).filter((m) => {
    if (!m || typeof m.id !== 'string' || !m.id) return false
    if ((m.type ?? 'experience') === 'core') return false
    const tags = m.tags ?? []
    if (tags.includes('reflection')) return false
    if (tags.includes('reflected')) return false
    if ((m.content ?? '').trim().length < REFLECTION_MIN_CONTENT_LEN) return false
    const ts = m.timestamp ?? 0
    if (!(ts > 0)) return false
    return now - ts <= windowMs
  })

  const newCount = pool.filter((m) => (m.timestamp ?? 0) > lastAt).length
  if (newCount < minNew) {
    return { shouldReflect: false, reason: `新增记忆 ${newCount} < ${minNew}`, topics: [], newCount }
  }

  const sorted = [...pool].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
  const used = new Set<string>()
  const clusters: ReflectableMemory[][] = []
  for (const seed of sorted) {
    if (used.has(seed.id)) continue
    const cluster = [seed]
    used.add(seed.id)
    for (const other of sorted) {
      if (used.has(other.id)) continue
      if (lexicalRelatedness(seed.content, other.content) >= REFLECTION_CLUSTER_CONTAINMENT) {
        cluster.push(other)
        used.add(other.id)
      }
    }
    if (cluster.length >= clusterMin) clusters.push(cluster)
  }

  clusters.sort((a, b) => b.length - a.length)
  const topics: ReflectionTopic[] = clusters.slice(0, maxTopics).map((c) => ({
    ids: c.map((m) => m.id),
    contents: c.slice(0, 5).map((m) => m.content),
    size: c.length,
  }))

  if (topics.length === 0) {
    return { shouldReflect: false, reason: `无达标话题(簇最小 ${clusterMin} 条)`, topics: [], newCount }
  }
  return { shouldReflect: true, reason: `ok(${topics.length} 话题)`, topics, newCount }
}
