import { HermesMemory } from './HermesMemory'
import { MemoryVectorStore, memoryContentFingerprint } from './MemoryVectorStore'
import { EmbeddingService } from './EmbeddingService'
import { KeywordRetriever } from './KeywordRetriever'
import { MemoryFeedback } from './MemoryFeedback'
import { planSemanticMerges, SEMANTIC_MERGE_CANDIDATE_WINDOW } from './MemoryConsolidation'
import type { SemanticMergeCandidate } from './MemoryConsolidation'
import { MemoryDistiller } from './MemoryDistiller'
import { findConflictCandidates, applyConflictPlan, CONFLICT_MAX_CANDIDATES, CONFLICT_VECTOR_MIN_SIMILARITY, CONFLICT_MIN_CONTENT_LEN } from './MemoryConflict'
import type { ConflictExistingInput } from './MemoryConflict'
import { planReflection } from './MemoryReflection'
import { TemporalFactStore } from './TemporalFactStore'
import { createFact, detectTemporalIntent, isStateFact, matchStateMarker, parseReferenceTime, parseTemporalAnchor, temporalAdjustmentForIntent, TEMPORAL_FACT_ID_PREFIX } from './TemporalGraph'
import { RECALL_MMR_LAMBDA, applyMMRToScored, importanceMultiplier, jaccardTokenSimilarity, recencyDecayFactor } from './RecallRanking'
import { EntityGraphStore } from './EntityGraphStore'
import { GRAPH_MIN_NEW_FACTS, GRAPH_BATCH_CAP, GRAPH_QUERY_BOOST } from './EntityGraph'
import type { GraphEntity } from './EntityGraph'
import { CommunityStore } from './CommunityStore'
import {
  detectCommunities,
  internalRelations,
  COMMUNITY_MIN_ENTITIES,
  COMMUNITY_MIN_SIZE,
  COMMUNITY_SUMMARY_MEMBER_CAP,
  COMMUNITY_BATCH_CAP,
  COMMUNITY_QUERY_BOOST,
  communityCoMemberBoosts,
} from './GraphCommunity'
import { LogManager } from '../core/LogManager'
import { ConfigStore } from '../core/ConfigStore'
import type { HermesMemory as HermesMemoryInterface, Memory, RecallOptions, CuratorReport, EvolutionReport } from '../contracts/types'
import type { EmbeddingModel } from './EmbeddingService'

export interface AdapterRecallOptions extends RecallOptions {
  useVector?: boolean
  useKeyword?: boolean
  /** inc-222: 显式参考时刻 —— 毫秒时间戳或 ISO-8601 字符串(Mem0 reference_date 的 OSS 等价语义:
   *  "treat it as the current time for that search")。给定后时效状态索引锚定到该时刻,
   *  优先于查询文本派生锚(specificity 链: 显式参数 > 文本锚 > 意图条件化)。
   *  无法解析 → 防御式按缺位处理(召回主链不因参数错误失败)。 */
  referenceDate?: number | string
  /** inc-224: 结构性时间窗过滤(候选层) —— openclaw memory_search filters 的 created_at gte/lte 与
   *  mem0 get_all 的 start_date/end_date 等价语义("查询处理语义相关, 过滤处理结构约束")。
   *  毫秒时间戳, 闭区间 [timeFrom, timeTo]; 给定后候选池在检索前按 createdAt 收口,
   *  关键词/向量两路同约束(向量路搜全库, 结果再按候选 id 集收口)。
   *  防御口径: 非有限数按缺位; 倒挂窗(timeFrom > timeTo)按约束不可满足 → 空结果
   *  (工具层已对倒挂显式报错, 此处为第二道防线 —— 召回主链不因参数错误失败)。 */
  timeFrom?: number
  timeTo?: number
}

/** 反思合成报告(inc-207) —— 策展调度器的增量阶段产物。 */
export interface ReflectionReport {
  ran: boolean
  reason: string
  /** 本轮合成话题数 */
  topics: number
  /** 合成写入的记忆条数 */
  synthesized: number
}

/** 图谱构建报告(inc-209) —— MemoryCuratorScheduler 的增量阶段产物。 */
export interface GraphBuildReport {
  ran: boolean
  reason: string
  /** 本轮新增实体数 */
  entities: number
  /** 本轮命中既有实体(计数/溯源更新)数 */
  mergedEntities: number
  /** 本轮新增关系数 */
  relations: number
  /** 本轮更新既有关系(溯源/置信度)数 */
  updatedRelations: number
  /** 本轮审过的事实条数(已审事实不重复审) */
  factsProcessed: number
  /** 本轮被失效的关系数(inc-218 边失效内核: 否定信号 + 变更取代; 边保留在库) */
  invalidatedRelations: number
  /** 本轮否定信号关系数(违反契约 v2 抽出, 降级为失效信号不入库) */
  negationSignals: number
}

/** 社区摘要报告(inc-210) —— MemoryCuratorScheduler 的增量阶段产物。 */
export interface CommunityBuildReport {
  ran: boolean
  reason: string
  /** 本轮新摘要的社区数 */
  summarized: number
  /** 成员未变跳过的社区数 */
  skipped: number
  /** 摘要失败的社区数(LLM 不可用/解析失败/信息不足) */
  failed: number
}

/**
 * #006.5 阈值常量 (顶层 const, 非模块态 let — 红线沿用 #005 模块态零新增)
 * 口径: minScore 是【向量路的相似度门】,只在真 embedding 下生效;
 *       stub 伪向量模式下 recall() 已跳过向量路、改走关键词召回(零配置可用),
 *       该常量不参与过滤。真 embedding 接入后阈值语义按实际模型重新裁定。
 * 禁"语义检索"措辞: 全单统一用 "相关度过滤 / 召回"。
 */
export const RECALL_DEFAULT_TOPK = 5

/**
 * 【M3-B】RRF 的 k 常数 —— 行业标准值 60。
 * k 越大,头部名次之间的差距被压得越平(更看重"进没进前列");
 * k 越小,第一名优势越明显。
 */
const RRF_K = 60

/**
 * 【M3-B】RRF 融合 —— 只看排名,不看分数。
 *
 * @param lists 各路检索结果(已按相关性降序)
 * @param k     平滑常数(越大越平)
 */
export function rrfFuse(
  lists: Array<Array<{ id: string; memory: Memory; score: number }>>,
  k: number,
): ScoredMemory[] {
  const fused = new Map<string, ScoredMemory>()
  for (const list of lists) {
    list.forEach((item, index) => {
      const contribution = 1 / (k + index + 1)
      const existing = fused.get(item.id)
      if (existing) {
        existing._score += contribution
      } else {
        fused.set(item.id, { ...item.memory, _score: contribution })
      }
    })
  }
  return Array.from(fused.values()).sort((a, b) => b._score - a._score)
}
export const RECALL_DEFAULT_MIN_SCORE = 0.1
/**
 * #006.5 R-1 (休眠 brain 链) 阈值常量 — 宽召回 — 备选上下文宁多勿漏
 *
 * ═══ 消费点钉 (#006.5·A 案 b 项) ═══════════════════════════════════════
 * 当前生产消费面: **零** (grep 实查: 仅本定义处, 未在任何调用点出现)
 *   原因: #006.5 R-1 现行实现 = brain 内走 opts.memoryContext **显式参数**透传
 *   (ChatManager/会话层派生时调 recall() 渲染成字符串传 brain, #003-fix 同模式
 *    最严格读法 — brain 零 adapter import, 零 embedText 调用, 无状态红线)。
 *   → 本常量当前未消费。
 *
 * 未来消费点 (W5 接线批):
 *   会话层 (ChatManager / dispatchToAgent 入口) 派生 memoryContext 字符串时, 调用
 *   `HermesAdapter.getInstance().recall(query, { minScore: RECALL_BRAIN_MIN_SCORE })`
 *   → 把 0.5 作为 brain 链的宽召回阈值 (比 R-2 活跃链 0.7 宽, 备选上下文宁多勿漏)。
 *
 * 禁删除: 语义召回阈值面保留 (W5 接线 + DEV-027 真 embedding 接入后激活)。
 * 禁"已在生产生效"措辞: 当前零消费, 是**预留常量**, 非**生产闸**。
 * ═══════════════════════════════════════════════════════════════════
 */
export const RECALL_BRAIN_MIN_SCORE = 0.5
/** #006.5 R-2 (活跃链, 立即生效): 严召回 — 注入 prompt 的条目质量阈值更高 */
export const RECALL_CHAT_MIN_SCORE = 0.7

interface ScoredMemory extends Memory {
  _score: number
}

/**
 * HermesAdapter: 桥接 1.0.0 HermesMemory(10 个方法 facade)到 contracts HermesMemory 4 方法接口。
 * W6 阶段:在 0 改动 HermesMemory.ts 前提下,通过本类实现 recall/store/curate/evolve。
 * W7 阶段:支持 sqlite-vss + 真实 LLM embedding。
 */
export class HermesAdapter implements HermesMemoryInterface {
  private static instance: HermesAdapter
  private log = LogManager.getInstance()
  private legacy = HermesMemory.getInstance()
  private vectorStore = MemoryVectorStore.getInstance()
  private embedder = EmbeddingService.getInstance()
  private keywordRetriever = KeywordRetriever.getInstance()
  private configStore = ConfigStore.getInstance()
  /** 记忆使用反馈（长期记忆闭环 v1）：recall/expand 证据 → 策展时修正 importance */
  private feedback = MemoryFeedback.getInstance()
  /** 写入冲突裁决与反思合成的 LLM 通道(inc-207) */
  private distiller = MemoryDistiller.getInstance()
  /** 双时间轴事实库(inc-208): supersede 失效 + 召回时效调整 */
  private temporalStore = TemporalFactStore.getInstance()
  /** 实体关系图谱存储(inc-209): LLM 抽取 + 查询实体命中加成 */
  private entityGraphStore = EntityGraphStore.getInstance()
  /** 社区摘要存储(inc-210): GraphRAG 式社区层, 指纹驱动增量摘要 */
  private communityStore = CommunityStore.getInstance()

  private constructor() {}

  public static getInstance(): HermesAdapter {
    if (!HermesAdapter.instance) HermesAdapter.instance = new HermesAdapter()
    return HermesAdapter.instance
  }

  /**
   * 【M3-A 修类型】签名改为 `AdapterRecallOptions`。
   *
   * 此前签名是 `RecallOptions`(契约里只有 topK/minScore),但实现内部读
   * `useVector`/`useKeyword` —— 于是调用方传这两个字段时,
   * TS 的多余属性检查直接报错(存量 30 条 typecheck 错误里的一条),
   * 而运行时靠 `as AdapterRecallOptions` 强转又能读到。
   *
   * 即:【类型说没有,运行时说有】。AdapterRecallOptions 继承 RecallOptions,
   * 放宽参数类型对既有调用方完全兼容(所有老调用方只传 topK/minScore)。
   */
  async recall(query: string, opts: AdapterRecallOptions = {}): Promise<Memory[]> {
    const adapterOpts = opts
    const topK = opts.topK ?? RECALL_DEFAULT_TOPK
    const minScore = opts.minScore ?? RECALL_DEFAULT_MIN_SCORE

    /**
     * 【零配置记忆修复】没配 embedding 时记忆必须照样能用。
     *
     * stub-deterministic 是 SHA-256 伪随机向量:64 维随机余弦均值≈0、标准差≈0.125,
     * 过不了活跃链的 0.7 阈值 → "没配 embedding = 召回恒空",用户完全感知不到记忆。
     * 而项目本来就有零依赖的中文 bigram 关键词召回(KeywordRetriever),只是
     * ChatManager 活跃链传了 useKeyword:false 把它关掉了。
     *
     * 决策集中在这里(调用方无需各自改参数):
     *   stub 伪向量 → 跳过向量路(噪声)、强制开关键词路(真实字面命中)
     *   真 embedding → 按调用方开关,双路 RRF 融合
     */
    const isStubEmbedding = this.embeddingModel() === 'stub-deterministic'
    const useVector = !isStubEmbedding && adapterOpts.useVector !== false
    const useKeyword = isStubEmbedding || adapterOpts.useKeyword !== false

    const legacyMemories = this.legacy.getAllMemories()

    /**
     * 【inc-224】结构性时间窗过滤(候选层) —— openclaw memory_search filters 的 created_at gte/lte
     * 与 mem0 get_all 的 start_date/end_date 等价语义("查询处理语义相关, 过滤处理结构约束",
     * openclaw recall-protocol 实取)。闭区间 [timeFrom, timeTo]; 候选池在检索前收口 ——
     * 关键词路只搜池内候选, 向量路(搜全库)结果再按池 id 集收口(见 vecResults 处),
     * 结构性约束作用于检索时而非输出后修剪(topK 窗口不被窗外命中占用)。
     * 防御口径: 非有限数按缺位; 倒挂窗(timeFrom > timeTo)按约束不可满足 → 空结果
     * (工具层已对倒挂显式报错, 此处为第二道防线 —— 召回主链不因参数错误失败)。
     */
    const tfRaw = opts.timeFrom
    const ttRaw = opts.timeTo
    const tf = typeof tfRaw === 'number' && Number.isFinite(tfRaw) ? tfRaw : null
    const tt = typeof ttRaw === 'number' && Number.isFinite(ttRaw) ? ttRaw : null
    const hasWindow = tf !== null || tt !== null
    const windowInverted = tf !== null && tt !== null && tf > tt
    const pool = hasWindow
      ? legacyMemories.filter(m => !(windowInverted || (tf !== null && m.timestamp < tf) || (tt !== null && m.timestamp > tt)))
      : legacyMemories
    const allowedIds = hasWindow ? new Set(pool.map(m => m.id)) : null

    const candidates: Memory[] = pool.map(m => ({
      id: m.id,
      content: m.content,
      score: m.importance,
      createdAt: m.timestamp,
    }))

    if (candidates.length === 0) return []

    let kwResults: Array<{ memory: Memory; score: number }> = []
    if (useKeyword) {
      kwResults = this.keywordRetriever.search(query, candidates, topK * 2).map(r => ({ memory: r.memory, score: r.score }))
    }

    let vecResults: Array<{ memory: Memory; score: number }> = []
    if (useVector) {
      const model = this.embeddingModel()
      /**
       * 【M3-A 修 bug】模型变了 → 全部重新嵌入。
       *
       * 旧逻辑:`if (!inStoreIds.has(m.id))` 才重嵌。
       * 但换后端时,记忆 id 还在库里(id 没变),于是**一条都不会重嵌** ——
       * 库里留的是旧模型的向量,拿新模型的查询向量去和它们算余弦,
       * 结果不是"噪声"而是"错的"。而 MemoryVectorStore 里那套
       * 「维度/模型变化 → 清空重建」的逻辑因此**永远不会触发**
       * (它只在 upsert 时检查,而 upsert 被跳过了)。
       */
      const indexModel = this.vectorStore.getActiveModel()
      const modelChanged = !!indexModel && indexModel !== model
      if (modelChanged) {
        this.log.warn(`[HermesAdapter] 嵌入模型变化(${indexModel} → ${model}),记忆向量全部重新嵌入`)
        await this.vectorStore.reset()
      }
      const indexed = new Map(this.vectorStore.list().map((entry) => [entry.id, entry]))
      for (const m of candidates) {
        const cached = indexed.get(m.id)
        /**
         * 记忆 id 稳定，但正文可能被 memory_write 或回滚替换。只判断 id
         * 是否存在会把旧正文的向量继续当成新正文的向量：结果不是老化，
         * 而是“撤销后的内容仍被召回”。contentHash 让缓存自校验，旧版本
         * 缓存没有指纹时也按失效处理，一次重嵌入即可完成迁移。
         */
        const contentChanged =
          !cached?.contentHash || cached.contentHash !== memoryContentFingerprint(m.content)
        if (modelChanged || !cached || contentChanged) {
          const v = await this.embedder.embedMemory(m, { model })
          await this.vectorStore.upsert(m, v, model)
        }
      }
      const qVec = await this.embedder.embedText(query, { model })
      const raw = await this.vectorStore.search(qVec, topK * 2, minScore)
      /**
       * 【M4.9 修严重 bug：重启后纯向量召回返回空 content】
       *
       * 现象：MemoryVectorStore 持久化只存 id/vector/norm（不存 content），
       * 进程重启 loadFromDisk 后 entry.memory.content 是 `''`。
       * 真 embedding 模式下向量路是唯一语义来源时，重启后每一轮 memoryPrompt
       * 都会注入 `- ` 这种空条目。
       *
       * 修法：从文本真源（legacy）按 id 回填 content；回填不到的（孤儿向量）直接丢弃，
       * 不把空条目喂给模型。
       */
      const hitIds = raw.map((r) => r.entry.id)
      const backfill = this.legacy.getByIds(hitIds)
      const collected: Array<{ memory: Memory; score: number }> = []
      for (const r of raw) {
        const source = backfill.get(r.entry.id)
        const content = (r.entry.memory.content || source?.content || '').trim()
        if (!content) continue
        collected.push({
          memory: { id: r.entry.id, content, score: r.score, createdAt: r.entry.ts },
          score: r.score,
        })
      }
      // 【inc-224】向量路搜全库(不受候选池约束) —— 按候选层 id 集收口, 结构性约束作用于检索时。
      vecResults = allowedIds ? collected.filter(r => allowedIds.has(r.memory.id)) : collected
    }

    /**
     * 【M3-B】融合方式改为 RRF(Reciprocal Rank Fusion)。
     *
     * 【旧实现的问题 —— 拿两把不同的尺子比大小】
     * 旧代码对两路结果**取分数的最大值**:
     *   关键词路的分数 = 命中词数 / 查询词数(覆盖率,∈[0,1])
     *   向量路的分数   = 余弦相似度(∈[-1,1])
     * 两者量纲完全不同,却直接比大小。后果:
     *   - 命中 1 个字面词的弱匹配(覆盖率 1.0)能盖过语义高度相关的结果(余弦 0.9)
     *   - 只在一路出现的结果,得分完全由那一路决定,另一路的证据被丢弃
     *   - 两路都命中的结果(最该排前面的)**得不到任何加分**
     *
     * 【RRF 怎么解决】
     * RRF 只看**排名**,不看分数:
     *     score(d) = Σ over lists 1 / (k + rank_list(d))     k=60(标准常数)
     *   - 量纲问题消失(名次是序数,不是实数)
     *   - 两路都命中的结果得分接近翻倍 → 「双路一致」成为强信号
     *   - 不需要给两路分数做归一化(那一步最容易引入手工调参的偏差)
     * 这是混合检索的标准做法(Elasticsearch / Weaviate / Cohere 都在用)。
     *
     * 【口径】minScore 仍是**向量路的语义门**(低于此相似度直接不进候选),
     * 融合只决定候选之间的排序。关键词路没有分数门 —— 覆盖率不适合设门。
     */
    const merged = rrfFuse(
      [
        vecResults.map(r => ({ id: r.memory.id, memory: r.memory, score: r.score })),
        kwResults.map(r => ({ id: r.memory.id, memory: r.memory, score: r.score })),
      ],
      RRF_K,
    )

    /**
     * 【inc-208/inc-220/inc-221/inc-222】时效调整(乘性, 量纲安全) —— Zep/Graphiti 式时序融合,
     * 并按查询时序意图条件化(Mem0 temporal reasoning 的 OSS 等价口径):
     * current 意图如旧(仍有效 ×1.15 / 仅剩失效 ×0.9); past 意图把「仅剩失效」来源
     * 视为过去的 right dated instance 抬升 ×1.15(current 来源中性); future 意图全中性
     * (写侧暂无未来生效计划, 无信号可用)。
     * 【inc-221/inc-222】specificity 链(强 → 弱): 显式 referenceDate 参数 > 查询文本
     * 时序锚(「3天前」/「yesterday」) > 模糊意图(past/future/current)。显式锚或参考时刻 →
     * 时效状态重定义为「在该时刻成立」, 意图退化为 current 口径(Mem0 Observation Date
     * grounding / reference_date 的 OSS 等价: "treat it as the current time for that search";
     * referenceDate 无法解析 → 按缺位处理)。无锚 → 如旧 inc-220 意图条件化。
     * 无事实来源恒不动。
     * 乘性因子对 RRF 融合分(顶格约 0.033)不构成碾压; 异常回退原排序, 召回主链不受影响。
     */
    try {
      // inc-221/222: 锚点解析纯函数零 LLM; 异常整块回退原排序(见 catch)。
      // specificity 链: 显式 referenceDate > 文本派生锚 > 意图条件化(无法解析 → 按缺位)。
      const explicitRef = opts.referenceDate !== undefined ? parseReferenceTime(opts.referenceDate) : null
      const explicitAnchor = explicitRef !== null && explicitRef.ok ? explicitRef.value : null
      const anchor = explicitAnchor !== null ? explicitAnchor : parseTemporalAnchor(query, Date.now())
      const validity = anchor === null
        ? this.temporalStore.validityBySource()
        : this.temporalStore.validityBySourceAt(anchor)
      if (validity.size > 0) {
        const intent = anchor === null ? detectTemporalIntent(query) : 'current'
        for (const m of merged) {
          const state = validity.get(m.id)
          if (state) m._score *= temporalAdjustmentForIntent(state, intent)
        }
        merged.sort((a, b) => b._score - a._score)
      }
    } catch {
      /* 时效调整异常 → 回退融合原排序 */
    }

    /**
     * 【inc-209】图谱调整(乘性) —— Graphiti 混合检索(语义+关键词+图遍历)的召回侧融合。
     *
     * 查询词命中实体名 → 记忆溯源(sourceIds)含该实体 → ×1.2。
     * 空图谱/无命中 → 零成本穿速; 异常回退前一步排序。
     */
    try {
      const queryEntities = this.entityGraphStore.queryEntityIds(query)
      if (queryEntities.length > 0) {
        const memIdx = this.entityGraphStore.memoryIndex()
        let anyHit = false
        for (const m of merged) {
          const ents = memIdx.get(m.id)
          if (!ents) continue
          for (const q of queryEntities) {
            if (ents.has(q)) {
              m._score *= GRAPH_QUERY_BOOST
              anyHit = true
              break
            }
          }
        }
        if (anyHit) merged.sort((a, b) => b._score - a._score)
      }
    } catch {
      /* 图谱调整异常 → 回退前一步排序 */
    }

    /**
     * 【inc-214】社区层调整(乘性) —— GraphRAG 社区感知的召回侧融合。
     *
     * 查询命中实体 → 其所在社区 → 同社区其他来源实体的记忆 ×1.1(阻尼: 直接实体命中 ×1.2 > 社区邻接 ×1.1)。
     * 正交信号: 直接命中的记忆不重复计分(内核口径), 社区邻接只补直接证据未覆盖的部分。
     * 空社区/无命中 → 零成本穿速; 异常回退前一步排序。
     */
    try {
      const communityRecords = this.communityStore.snapshot()
      if (communityRecords.length > 0) {
        const queryEntities = this.entityGraphStore.queryEntityIds(query)
        if (queryEntities.length > 0) {
          const boosted = communityCoMemberBoosts(
            communityRecords,
            queryEntities,
            this.entityGraphStore.memoryIndex(),
          )
          if (boosted.size > 0) {
            for (const m of merged) {
              if (boosted.has(m.id)) m._score *= COMMUNITY_QUERY_BOOST
            }
            merged.sort((a, b) => b._score - a._score)
          }
        }
      }
    } catch {
      /* 社区调整异常 → 回退前一步排序 */
    }
    /**
     * 【inc-225】排序侧对标(openclaw hybrid 管线等价) —— importance 乘数 × recency decay。
     *
     * openclaw 管线: 合并 → importance×project(eligibility, 不老化) → recency decay → MMR → topN
     * (hybrid.ts / temporal-decay.ts / project-ranking.ts 源码实取)。本 pass 补齐此前缺失的两个
     * 乘性能力(源码等价口径见 RecallRanking.ts):
     *   · importance 乘数: 0.75 + clamp(importance,0,100)/100 × 0.5 ∈ [0.75,1.25], 默认 50 恰中性 1.0,
     *     缺位/非法值中性 —— openclaw "nullable importance is neutral" 纪律等价;
     *   · recency decay: exp(-(ln2/30) × ageDays) —— 30 天半衰期, 旧记忆渐失排序权重
     *     (Generative Agents arXiv:2304.03442 recency 三元组, openclaw 引用口径等价);
     *     type core(策展记忆)不衰减 —— openclaw MEMORY.md/USER.md evergreen 等价。
     * decay 只改排序不改资格 —— minScore 是向量路语义门, 作用于融合之前
     * (openclaw "recency changes the ordering of eligible hits, not whether they qualify" 同语义)。
     * 异常回退前一步排序, 召回主链不受影响。
     */
    try {
      const nowMs = Date.now()
      const legacyById = new Map(legacyMemories.map(m => [m.id, m] as const))
      for (const m of merged) {
        const item = legacyById.get(m.id)
        const multiplier = importanceMultiplier(item?.importance)
        // 年龄口径取文本层 timestamp(创建时刻); 孤儿向量回落向量库 ts。
        const decay = recencyDecayFactor(item?.timestamp ?? m.createdAt, nowMs, { evergreen: item?.type === 'core' })
        m._score *= multiplier * decay
      }
      merged.sort((a, b) => b._score - a._score)
    } catch {
      /* importance/decay 异常 → 回退前一步排序 */
    }

    /**
     * 【inc-225】MMR 多样性重排(openclaw λ=0.7 等价, Carbonell & Goldstein 1998)。
     *
     * 消除近重复结果: 多条记忆说几乎相同的事时, 偏向同样相关但内容不同的命中
     * (openclaw memory-search.md 的 router-config 示例)。相似度复用 KeywordRetriever
     * 的分词口径(CJK bigram + 词 → Jaccard), 与关键词路一致。
     * 偏差说明: openclaw 仅在 hybrid 路跑 MMR(FTS-only/vector-only 回退路不跑);
     * 本项目零配置路(stub 伪向量)按设计即 keyword-only, 且是未配置 embedding 用户的
     * 主体验面 —— 门控会让多数用户没有多样性, 故无条件运行(超越 openclaw 同口径, 偏差记录)。
     * 异常保持分数序(merged 不被修改)。
     */
    try {
      if (merged.length > 1) {
        const retriever = this.keywordRetriever
        const ranked = applyMMRToScored(
          merged,
          RECALL_MMR_LAMBDA,
          m => m._score,
          (a, b) => {
            const tokensA = retriever.tokenize(a.content ?? '')
            const tokensB = retriever.tokenize(b.content ?? '')
            if (tokensA.length === 0 && tokensB.length === 0) {
              // openclaw preparedTextSimilarity 空 token 口径: 双方无 token 时按字面相等比较。
              return (a.content ?? '').trim() === (b.content ?? '').trim() ? 1 : 0
            }
            return jaccardTokenSimilarity(tokensA, tokensB)
          },
        )
        merged.length = 0
        merged.push(...ranked)
      }
    } catch {
      /* MMR 异常 → 保持分数序 */
    }    const results = merged
      .slice(0, topK)
      .map(m => ({ id: m.id, content: m.content, score: m.score, createdAt: m.createdAt }))

    // 记忆使用反馈（弱信号）：进入召回候选集即留痕，策展时参与 importance 修正。
    // 反馈是补充证据 —— 记录异常只吞掉，绝不阻塞召回主链。
    if (results.length > 0) {
      try {
        this.feedback.recordRecall(results.map(r => r.id))
      } catch {
        /* 反馈是补充证据，异常不影响召回 */
      }
    }

    return results
  }

  /**
   * 存一条记忆(文本记忆层 + 向量层)。
   *
   * 【M4-I 修 id 不一致】
   * 旧实现:记忆库的 id 是 `addExperienceMemory` **内部**生成的
   * (`mem_<ts>_<rand>`),调用方给的 id 被无视 → 两边 id 对不上:
   *   ① 召回时候选来自记忆库(真实 id)→ 在向量库里查不到 → **每次召回
   *      都重新嵌入一遍**,向量检索完全没起到缓存作用
   *   ② 调用方那个 id 的条目成了永远匹配不上的**孤儿**,白占索引容量
   *
   * 现:把调用方的 id 传下去当**记录 id**(它是 #006.5 W1 定的幂等键:
   * `chat-<sha256(conversationId|content)>`),两边用同一个 id →
   * 幂等(同 id 覆盖)与召回命中(同 id 查得到)同时成立。
   */
    async store(memory: Memory): Promise<void> {
    // 【inc-207】写入冲突闸(对齐 mem0 的 ADD/UPDATE/DELETE/NOOP):
    // 存前检查与既有记忆的矛盾/重复并执行裁决; 闸内异常回退正常存入,
    // 绝不阻塞写入主链。非 stub 下冲突闸顺带完成新记忆嵌入,
    // 下方 upsert 复用该向量, 不重复嵌入。
    const model = this.embeddingModel()
    let incomingVec: number[] | undefined
    let proceed = true
    try {
      const gate = await this.conflictGate(memory, model)
      proceed = gate.proceed
      incomingVec = gate.incomingVec
    } catch (e) {
      this.log.warn('[HermesAdapter] 冲突闸异常(回退正常存入)', e)
    }
    if (!proceed) {
      this.log.info('[HermesAdapter] 冲突闸: 新记忆不写入', { id: memory.id })
      return
    }
    // 【M4-I】把调用方的 id 传下去 —— 它是幂等键, 不是随手给的
    // 【inc-226】写侧透传 —— 调用方 createdAt/score 进文本层(openclaw 写侧评分 / mem0
    // add(timestamp) 等价语义); canonical 由 saved 构造, 向量层天然同值。
    const saved = this.legacy.addExperienceMemory(memory.content, [], memory.id, {
      timestamp: memory.createdAt,
      importance: memory.score,
    })
    const canonical: Memory = {
      id: saved.id,
      content: saved.content,
      score: saved.importance,
      createdAt: saved.timestamp,
    }
    const vec = incomingVec ?? await this.embedder.embedText(canonical.content, { model })
    await this.vectorStore.upsert(canonical, vec, model)
    // 【inc-208】时序事实派生: 强标记的状态记忆登记为当前有效事实。
    // 事实层是记忆的增强索引: 派生异常只记日志, 绝不阻塞写入主链。
    this.deriveTemporalFact(canonical, memory)
  }

  /**
   * 时序事实派生(inc-208, Zep arXiv:2501.13956 / Graphiti 双时间轴)。
   *
   * 只有命中强状态标记(改为/换用/不再/currently…)的记忆才登记 ——
   * 高精度守门, 宁漏不误: 普通对话记忆不进事实库, 避免时序层污染。
   * 知识时间轴起点取记忆创建时间(而非录入时刻) —— 补录旧记忆时 as-of 仍按事实时间回放。
   */
  private deriveTemporalFact(canonical: Memory, original: Memory): void {
    try {
      if (!isStateFact(original.content)) return
      // 事实 id 确定性 = tf_<来源记忆 id>: 同一记忆重复存入/改写后重新派生时覆盖而不重复累积
      this.temporalStore.record(createFact({
        id: TEMPORAL_FACT_ID_PREFIX + canonical.id,
        value: (canonical.content ?? '').trim(),
        sourceId: canonical.id,
        // 知识时间轴起点 = 调用方声明的事实成立时刻(世界时间);
        // 文本层 timestamp 是插入时刻(系统时间), 已由 observedAt 承担。
        validFrom: original.createdAt ?? Date.now(),
        observedAt: Date.now(),
      }))
    } catch (e) {
      this.log.warn('[HermesAdapter] 时序事实派生异常(不影响写入主链)', e)
    }
  }
  /**
   * 实体关系图谱构建(inc-209, Graphiti 式空闲窗抽取)。
   *
   * 材料 = 时序事实层(inc-208)中尚未审过的当前有效事实; 批量上限受 GRAPH_BATCH_CAP 约束,
   * 已审事实在存储层不重复审(有界防重)。实体溯源采用提及式回填:
   * 抽取出的实体名出现在哪条事实文本里, 就溯源到那条事实的来源记忆 ——
   * 与 Graphiti 的 episodes/provenance 同精神(每个实体可回溯到原始数据)。
   * 失败只记日志不抛(红线同 reflect)。
   */
  async buildEntityGraph(): Promise<GraphBuildReport> {
    const noRun = (reason: string): GraphBuildReport => ({
      ran: false,
      reason,
      entities: 0,
      mergedEntities: 0,
      relations: 0,
      updatedRelations: 0,
      factsProcessed: 0,
      invalidatedRelations: 0,
      negationSignals: 0,
    })
    try {
      const all = this.temporalStore.snapshot()
      const pending = all.filter(
        (f) => f.validUntil === null && f.invalidatedAt === null && !this.entityGraphStore.isFactProcessed(f.id),
      )
      if (pending.length < GRAPH_MIN_NEW_FACTS) return noRun(`新事实不足(${pending.length}/${GRAPH_MIN_NEW_FACTS})`)
      const batch = pending.slice(0, GRAPH_BATCH_CAP)
      const extraction = await this.distiller.extractGraphFacts(batch.map((f) => ({ id: f.id, value: f.value })))
      if (!extraction) return noRun('无 LLM 或抽取失败')
      // 溯源回填: 实体名出现在批次事实文本中 → 链接该事实的来源记忆(首个命中即止, 溯源有界)
      const sourceLinks: Array<{ entityName: string; memoryId: string }> = []
      for (const e of extraction.entities) {
        for (const f of batch) {
          if ((f.value ?? '').includes(e.name)) {
            sourceLinks.push({ entityName: e.name, memoryId: f.sourceId })
            break
          }
        }
      }
      const now = Date.now()
      const report = this.entityGraphStore.applyExtraction(extraction, {
        now,
        factIdForIndex: (idx) => (idx !== null && idx >= 0 && idx < batch.length ? batch[idx].id : null),
        factValidFromForIndex: (idx) => (idx !== null && idx >= 0 && idx < batch.length ? batch[idx].validFrom ?? now : now),
        factStateMarkerForIndex: (idx) => (idx !== null && idx >= 0 && idx < batch.length ? matchStateMarker(batch[idx].value) : null),
        sourceLinks,
      })
      this.entityGraphStore.markFactsProcessed(batch.map((f) => f.id))
      this.log.info('[HermesAdapter] 图谱构建', {
        entities: report.addedEntities,
        mergedEntities: report.mergedEntities,
        relations: report.addedRelations,
        updatedRelations: report.updatedRelations,
        factsProcessed: batch.length,
        invalidatedRelations: report.invalidatedRelations,
        negationSignals: report.negationSignals,
      })
      return {
        ran: true,
        reason: 'ok',
        entities: report.addedEntities,
        mergedEntities: report.mergedEntities,
        relations: report.addedRelations,
        updatedRelations: report.updatedRelations,
        factsProcessed: batch.length,
        invalidatedRelations: report.invalidatedRelations,
        negationSignals: report.negationSignals,
      }
    } catch (e) {
      this.log.warn('[HermesAdapter] 图谱构建异常(不影响本轮策展)', e)
      return noRun('异常: ' + String(e))
    }
  }
  /**
   * 社区摘要构建(inc-210, GraphRAG 式 community reports)。
   *
   * 材料 = inc-209 实体图谱的社区划分(确定性标签传播, 见 GraphCommunity);
   * 增量纪律: 指纹(成员集)未变 → 不调 LLM; 变更 → 重新摘要覆盖。
   * 批量: 单轮 ≤ COMMUNITY_BATCH_CAP 个社区; 成员取材 ≤ COMMUNITY_SUMMARY_MEMBER_CAP(重要度序)。
   * 失败按社区 fail-open: 单社区 LLM 失败只计 failed, 不影响本轮其他社区;
   * 任何异常整体捕获记日志(红线同 buildEntityGraph)。
   * 本轮不接召回 —— 社区摘要是全局视图记忆底座, 查询面走工具面批次(§五)。
   */
  async buildCommunitySummaries(): Promise<CommunityBuildReport> {
    const noRun = (reason: string): CommunityBuildReport => ({ ran: false, reason, summarized: 0, skipped: 0, failed: 0 })
    try {
      const entities = this.entityGraphStore.entitiesSnapshot()
      if (entities.length < COMMUNITY_MIN_ENTITIES) return noRun(`实体不足(${entities.length}/${COMMUNITY_MIN_ENTITIES})`)
      const relations = this.entityGraphStore.relationsSnapshot()
      const communities = detectCommunities(entities, relations)
      const eligible = communities.filter((c) => c.size >= COMMUNITY_MIN_SIZE)
      if (eligible.length === 0) return noRun('无达标社区')
      const entityById = new Map(entities.map((e) => [e.id, e]))
      const now = Date.now()
      let summarized = 0
      let skipped = 0
      let failed = 0
      let batched = 0
      for (const com of eligible) {
        if (batched >= COMMUNITY_BATCH_CAP) break
        const existing = this.communityStore.get(com.id)
        if (existing && existing.fingerprint === com.fingerprint) {
          skipped += 1
          continue
        }
        batched += 1
        const members = com.memberIds.slice(0, COMMUNITY_SUMMARY_MEMBER_CAP)
        const memberSet = new Set(members)
        const ents = members
          .map((id) => entityById.get(id))
          .filter((e): e is GraphEntity => e !== undefined)
        const rels = internalRelations(relations, memberSet)
        const summary = await this.distiller.summarizeCommunity(
          ents.map((e) => ({ name: e.displayName || e.name, kind: e.kind })),
          rels.map((r) => {
            const a = entityById.get(r.fromId)
            const b = entityById.get(r.toId)
            return {
              from: a?.displayName || a?.name || r.fromId,
              to: b?.displayName || b?.name || r.toId,
              label: r.label,
            }
          }),
        )
        if (!summary) {
          failed += 1
          continue
        }
        this.communityStore.put({
          id: com.id,
          fingerprint: com.fingerprint,
          memberIds: com.memberIds,
          title: summary.title,
          summary: summary.summary,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        })
        summarized += 1
      }
      // 同步剪枝: 存储中指纹与当前任何检测社区都不匹配的记录 = 陈旧摘要
      // (成员变更但批量上限未及重摘要 / 社区跌破门槛) —— 宁缺毋错, 下轮重摘要补回。
      const currentIds = new Set(communities.map((c) => c.id))
      for (const rec of this.communityStore.snapshot()) {
        if (!currentIds.has(rec.id)) this.communityStore.remove(rec.id)
      }
      if (summarized === 0 && failed === 0) return noRun('无可摘要社区(成员未变或达批量上限)')
      this.log.info('[HermesAdapter] 社区摘要', { summarized, skipped, failed, eligible: eligible.length })
      return { ran: true, reason: 'ok', summarized, skipped, failed }
    } catch (e) {
      this.log.warn('[HermesAdapter] 社区摘要异常(不影响本轮策展)', e)
      return noRun('异常: ' + String(e))
    }
  }

  /**
   * 读取当前启用的嵌入模型(stub / ollama / openai / zhipu),默认 stub。
   *
   * 【M3-A】provider→model 的映射此前在本文件**另抄了一份**,
   * 与 EmbeddingService.getActiveModel() 各维护各的 ——
   * 两处分叉的后果是"配置说是真向量、实际走的是 stub",
   * 而且用户完全看不出问题(召回只是变差,不会报错)。
   * 现单一真源在 EmbeddingService。
   */
  private embeddingModel(): EmbeddingModel {
    return this.embedder.getActiveModelName()
  }

    /**
   * 写入冲突闸(inc-207) —— store 的前置裁决, 返回是否照常存入。
   *
   * 流程: 既有记忆词面/向量候选检测 → LLM 四值裁决 → 执行方案
   * (删旧/加分/跳过/照存)。安全默认全链一致: 无候选照存, 无 LLM 照存,
   * 解析失败照存, 执行异常由 store 捕获回退照存 —— 宁多记不误删。
   *
   * 向量候选的预筛纪律与 evolve 语义归并同源: 条目嵌入模型 === 当前
   * active 模型, 且 contentHash === 正文指纹; stub 伪向量不参与。
   * incomingVec 供 store 复用(非 stub 时嵌入一次, 两处共享)。
   */
  private async conflictGate(
    memory: Memory,
    model: EmbeddingModel,
  ): Promise<{ proceed: boolean; incomingVec?: number[] }> {
    let incomingVec: number[] | undefined
    const withVec = (proceed: boolean): { proceed: boolean; incomingVec?: number[] } =>
      incomingVec ? { proceed, incomingVec } : { proceed }

    const all = this.legacy.getAllMemories()
    if (all.length === 0) return { proceed: true }
    const content = (memory.content ?? '').trim()
    if (content.length < CONFLICT_MIN_CONTENT_LEN) return { proceed: true }

    const isStub = model === 'stub-deterministic'
    if (!isStub) {
      try {
        incomingVec = await this.embedder.embedText(content, { model })
      } catch {
        incomingVec = undefined // 嵌入失败不拦写入, 词面路照常
      }
    }

    const byId = new Map(this.vectorStore.entriesSnapshot().map((s) => [s.id, s]))
    const inputs: ConflictExistingInput[] = all
      .filter((m) => m.id !== memory.id && (m.content ?? '').trim().length >= CONFLICT_MIN_CONTENT_LEN)
      .map((m) => {
        const snap = byId.get(m.id)
        const vectorOk =
          !!snap && !!snap.model && snap.model === model && !isStub &&
          !!snap.contentHash && snap.contentHash === memoryContentFingerprint(m.content)
        return vectorOk
          ? { id: m.id, content: m.content, importance: m.importance, vector: snap!.vector }
          : { id: m.id, content: m.content, importance: m.importance }
      })

    const candidates = findConflictCandidates(
      { content, ...(incomingVec ? { vector: incomingVec } : {}) },
      inputs,
      { vectorMinSimilarity: CONFLICT_VECTOR_MIN_SIMILARITY, maxCandidates: CONFLICT_MAX_CANDIDATES },
    )
    if (candidates.length === 0) return withVec(true)

    const judgeInput = candidates.map((c) => ({
      id: c.id,
      content: c.content,
      importance: c.importance,
      relation: 'lexical=' + c.lexical.toFixed(2) + ' semantic=' + c.semantic.toFixed(2),
    }))
    const plan = await this.distiller.adjudicateConflict({ content }, judgeInput)
    if (!plan) return withVec(true) // LLM 不可用/不可信 → 回退正常存入

    const exec = applyConflictPlan(plan)
    this.log.info('[HermesAdapter] 冲突闸裁决', {
      verdict: plan.verdict,
      targetId: plan.targetId,
      reason: plan.reason,
      candidates: candidates.length,
    })
    for (const id of exec.deleteIds) {
      this.legacy.removeByIds([id])
      try {
        await this.vectorStore.delete(id)
      } catch {
        /* 向量删除失败不影响文本层 */
      }
    }
    // 【inc-208】supersede 的时序侧: 被取代记忆的事实区间关闭(失效而非删除) ——
    // 历史可按 as-of 回放; 失败只记日志, 不影响裁决主链(deleteIds 仅 supersede 非空)。
    for (const id of exec.deleteIds) {
      try {
        this.temporalStore.closeFactsForSource(id)
      } catch {
        /* 事实失效异常不影响冲突裁决 */
      }
    }
    if (exec.boostTargetId) {
      const target = all.find((m) => m.id === exec.boostTargetId)
      this.legacy.updateMemory(exec.boostTargetId, {
        importance: Math.min(100, (target?.importance ?? 50) + exec.boostAmount),
      })
    }
    return withVec(exec.storeIncoming)
  }

  /**
   * 反思合成(inc-207, Generative Agents arXiv:2304.03442)。
   *
   * 新增记忆累积足够时, 把同主题记忆簇合成为更高阶洞察写回记忆流。
   * 由 MemoryCuratorScheduler 空闲窗口驱动; 失败只记日志不抛
   * (策展增量阶段纪律)。红线: 只增不删 —— 来源记忆的删除是
   * curate/evolve 的职责; 合成产物带 reflection 标签不再作材料。
   */
  async reflect(): Promise<ReflectionReport> {
    const fail = (reason: string): ReflectionReport => ({ ran: false, reason, topics: 0, synthesized: 0 })
    try {
      const all = this.legacy.getAllMemories()
      const raw = this.configStore.get('hermes.lastReflectionAt')
      const lastReflectionAt = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
      const plan = planReflection(all, { now: Date.now(), lastReflectionAt })
      if (!plan.shouldReflect) return fail(plan.reason)
      if (plan.topics.length === 0) return fail('无达标反思话题')

      let synthesized = 0
      for (const topic of plan.topics) {
        const insights = await this.distiller.synthesizeReflection({ contents: topic.contents })
        for (const ins of insights) {
          const id = 'reflect_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11)
          await this.store({ id, content: ins.content, score: ins.importance, createdAt: Date.now() })
          // 反思产物打标签: 不再作为后续反思材料(防自吸收递归)
          this.legacy.updateMemory(id, { tags: ['reflection', 'synthesized'] })
          synthesized += 1
        }
        // 有合成才标记来源, 防同题反复合成; 失败的话题留给下一轮
        if (insights.length > 0) {
          for (const sid of topic.ids) {
            const m = this.legacy.getById(sid)
            if (m && !(m.tags ?? []).includes('reflected')) {
              this.legacy.updateMemory(sid, { tags: [...new Set([...(m.tags ?? []), 'reflected'])] })
            }
          }
        }
      }

      this.configStore.set('hermes.lastReflectionAt', Date.now())
      this.log.info('[HermesAdapter] 反思合成完成', { topics: plan.topics.length, synthesized })
      return { ran: true, reason: 'ok', topics: plan.topics.length, synthesized }
    } catch (e) {
      this.log.warn('[HermesAdapter] 反思合成失败(不影响策展)', e)
      return fail(String(e))
    }
  }
/**
   * 记忆整理：真删除低价值条目 + 真晋升层级 + 压缩快照。
   *
   * 【M4.9 修空转】旧实现只 `removed += 1` 计数，一条都不删，
   * `promoted` 恒为 0 —— 名为 curate 实为统计。
   * 现在按四条规则真执行：
   *   ⓪ 使用反馈修正（v1）：被 memory_read 展开过的上调、陈旧且窗口内零证据的缓降
   *   ① importance < 10 且超过 30 天 → 遗忘（删）
   *   ② conversation 层 importance ≥ 70 → 晋升 experience
   *   ③ 重写 MEMORY.md 快照（去重 + 截断）
   */
  async curate(): Promise<CuratorReport> {
    const all = this.legacy.getAllMemories()
    const now = Date.now()
    const THIRTY_DAYS = 30 * 86400000

    // ⓪ 使用反馈修正：先调分再遗忘 —— 被展开过的记忆即使暂时低分也不该被误删
    const { boosted, cooled } = this.applyFeedbackAdjustments(all, now, THIRTY_DAYS)

    // ① 遗忘：低重要性 + 陈旧
    const toForget = all
      .filter((m) => (m.importance ?? 0) < 10 && now - m.timestamp > THIRTY_DAYS)
      .map((m) => m.id)
    const removed = this.legacy.removeByIds(toForget)
    for (const id of toForget) {
      try {
        await this.vectorStore.delete(id)
      } catch {
        /* 向量删除失败不影响文本层 */
      }
    }

    // ② 层级晋升
    const { promoted } = this.legacy.promoteMemories()

    // ③ 压缩快照
    this.legacy.compactExperience()

    this.log.info('[HermesAdapter] curate 完成', { removed, promoted, boosted, cooled })
    return { removed, promoted, boosted, cooled }
  }

  /**
   * ⓪ 使用反馈修正（长期记忆闭环 v1）—— 只调分，不删数据。
   *
   * 【信号分级】
   *   expand（模型主动 memory_read 读全文）= 强信号 → importance 上调：
   *   边际递减（每次 +5，累计封顶 +15），且不超过 100。
   *   冷却：30 天以上、当前 <30 分、且反馈窗口内**零证据**的记忆缓降 10 分。
   *
   * 【诚实边界 —— 为什么冷却要带 totalEvents > 0 门槛】
   * 反馈存储是有界窗口（默认最近 500 事件），窗口内无证据 ≠ 从未用过。
   * 全新安装、备份恢复、刚清过反馈文件时窗口是空的，此时给所有陈旧低分
   * 记忆判死刑等于用数据缺失惩罚内容。只有窗口确实有证据（说明反馈机制
   * 在正常工作）时，才敢把窗口内零证据当作真实的冷却信号。
   *
   * 【为什么在遗忘之前跑】被展开过的记忆即使当前低分，也应先拿到加分再
   * 接受遗忘判定 —— 否则一条刚被模型反复读取的记忆可能在策展中先被删掉。
   *
   * @returns boosted/cooled 计数（进 CuratorReport，供调度器日志/事件透出）
   */
  private applyFeedbackAdjustments(
    all: ReturnType<HermesMemory['getAllMemories']>,
    now: number,
    thirtyDays: number,
  ): { boosted: number; cooled: number } {
    let boosted = 0
    let cooled = 0
    try {
      const agg = this.feedback.aggregate()
      const totalEvents = this.feedback.stats().events
      for (const m of all) {
        // core（用户画像）不受自动调分影响 —— 画像错误应由用户/画像链显式修正
        if (m.type === 'core') continue
        const current = m.importance ?? 0
        const a = agg.get(m.id)
        if (a && a.expandCount > 0) {
          const bump = Math.min(15, 5 * a.expandCount)
          const next = Math.min(100, current + bump)
          if (next > current && this.legacy.updateMemory(m.id, { importance: next })) {
            boosted += 1
          }
        } else if (totalEvents > 0 && now - m.timestamp >= thirtyDays && current < 30) {
          const next = Math.max(0, current - 10)
          if (next < current && this.legacy.updateMemory(m.id, { importance: next })) {
            cooled += 1
          }
        }
      }
      if (boosted > 0 || cooled > 0) {
        this.log.info('[HermesAdapter] 反馈修正完成', { boosted, cooled, totalEvents })
      }
    } catch (e) {
      // 反馈是补充证据：修正失败不影响遗忘/晋升/压缩主链
      this.log.warn('[HermesAdapter] 反馈修正失败（跳过）', e)
    }
    return { boosted, cooled }
  }

  /**
   * 记忆演化：从「高价值 + 近期」的真实候选里做归并，而不是随机拼字符串。
   *
   * 【M4.9 修空转】旧实现是 `随机取一条 + 拼 "(变体 xxxx)"` —— 纯占位。
   * 现在做三件有语义的事：
   *   ① 合并同主题碎片：找出词面高度重叠的两条，合成一条更完整的记忆（保留更高重要性）
   *   ② 语义归并（长期记忆闭环 v2）：换措辞的语义重复经由向量余弦相似度检出并归并
   *      （stub 伪向量无语义判别力，该阶段跳过 —— 见 mergeSemanticDuplicates 的诚实边界）
   *   ③ 强化被反复召回的记忆：把近期高重要性条目的 importance 上调（边际递减）
   */
  async evolve(): Promise<EvolutionReport> {
    const all = this.legacy.getAllMemories()
    if (all.length === 0) return { newMemories: 0, mutated: 0 }

    const newMemories = 0
    let mutated = 0

    // ① 合并词面重叠的短碎片（两条都很短且互相包含时合并）
    const shortOnes = all
      .filter((m) => m.type !== 'core' && m.content.length >= 8 && m.content.length <= 120)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 40)

    const mergePairs: Array<{ keep: typeof all[number]; drop: typeof all[number] }> = []
    const used = new Set<string>()
    for (let i = 0; i < shortOnes.length; i++) {
      const a = shortOnes[i]
      if (used.has(a.id)) continue
      for (let j = i + 1; j < shortOnes.length; j++) {
        const b = shortOnes[j]
        if (used.has(b.id)) continue
        const ca = a.content.trim()
        const cb = b.content.trim()
        // 一条包含另一条且长度接近 → 视为同主题碎片
        if (ca.includes(cb) || cb.includes(ca)) {
          mergePairs.push({ keep: ca.length >= cb.length ? a : b, drop: ca.length >= cb.length ? b : a })
          used.add(a.id)
          used.add(b.id)
          break
        }
      }
      if (mergePairs.length >= 3) break
    }

    for (const { drop, keep } of mergePairs) {
      this.legacy.updateMemory(keep.id, {
        importance: Math.min(100, Math.max(keep.importance ?? 50, drop.importance ?? 50) + 5),
        tags: [...new Set([...(keep.tags ?? []), ...(drop.tags ?? [])])],
      })
      this.legacy.removeByIds([drop.id])
      try {
        await this.vectorStore.delete(drop.id)
      } catch {
        /* 忽略 */
      }
      mutated += 1
    }

    // ② 语义归并（长期记忆闭环 v2）：换措辞的重复经由向量余弦相似度检出并归并。
    //    诚实边界：stub 伪向量的相似度是噪声，在噪声上归并等于随机删记忆 ——
    //    stub 下 mergeSemanticDuplicates 内部跳过并如实记日志。失败只 warn，不影响词面归并/强化主链。
    let semanticMerged = 0
    try {
      semanticMerged = await this.mergeSemanticDuplicates()
      mutated += semanticMerged
    } catch (e) {
      this.log.warn('[HermesAdapter] 语义归并失败（跳过，不影响本轮演化）', e)
    }

    // ③ 强化近期高价值记忆（边际递减：每次 +2，上限 100）
    const recentCut = Date.now() - 7 * 86400000
    const toReinforce = all
      .filter((m) => m.timestamp >= recentCut && (m.importance ?? 0) >= 60 && (m.importance ?? 0) < 100)
      .slice(0, 10)
    for (const m of toReinforce) {
      this.legacy.updateMemory(m.id, { importance: Math.min(100, (m.importance ?? 60) + 2) })
      mutated += 1
    }

    if (mutated > 0 || newMemories > 0) {
      this.log.info('[HermesAdapter] evolve 完成', { newMemories, mutated, semanticMerged })
    }
    return { newMemories, mutated, semanticMerged }
  }

  /**
   * 语义归并（长期记忆闭环 v2）—— 用向量层余弦相似度检出换措辞的语义重复，按方案归并。
   *
   * 只在配置了真实 embedding 时运行（诚实边界：stub 伪向量的相似度是噪声，
   * 在噪声上归并等于随机删用户记忆）。候选新鲜度双锚定：
   *   · 条目嵌入模型 === 当前 active 模型（跨模型余弦没有语义含义）；
   *   · 条目 contentHash === 文本层当前正文指纹（正文改过未重嵌的旧向量，
   *     相似度结论不可信 —— 与召回侧 contentHash 失效重嵌同一纪律）。
   * 无向量缓存的记忆（LRU 淘汰/未嵌入）不参与 —— 窗口覆盖近期记忆，重复天然近期。
   */
  private async mergeSemanticDuplicates(): Promise<number> {
    const activeModel = this.embedder.getActiveModelName()
    if (activeModel === 'stub-deterministic') {
      this.log.info('[HermesAdapter] 语义归并跳过：stub 伪向量无语义判别力（需配置真实 embedding）')
      return 0
    }
    const snapshot = this.vectorStore.entriesSnapshot()
    if (snapshot.length === 0) return 0

    const fresh = this.legacy.getAllMemories()
    const memoriesById = new Map(fresh.map((m) => [m.id, m]))
    const candidates: SemanticMergeCandidate[] = []
    for (const entry of snapshot.sort((a, b) => b.ts - a.ts)) {
      if (candidates.length >= SEMANTIC_MERGE_CANDIDATE_WINDOW) break
      if (entry.model !== activeModel) continue
      const memory = memoriesById.get(entry.id)
      if (!memory) continue
      if (!entry.contentHash || entry.contentHash !== memoryContentFingerprint(memory.content)) continue
      candidates.push({
        id: memory.id,
        content: memory.content,
        importance: memory.importance ?? 50,
        timestamp: memory.timestamp,
        tags: memory.tags,
        type: memory.type,
        vector: entry.vector,
        norm: entry.norm,
        model: entry.model,
        contentHash: entry.contentHash,
      })
    }

    const plans = planSemanticMerges(candidates)
    let merged = 0
    for (const plan of plans) {
      this.legacy.updateMemory(plan.keepId, {
        importance: plan.keepImportance,
        tags: plan.keepTags,
      })
      this.legacy.removeByIds([plan.dropId])
      try {
        await this.vectorStore.delete(plan.dropId)
      } catch {
        /* 向量层删除失败不影响文本层（与词面归并同一纪律） */
      }
      merged += 1
    }
    if (merged > 0) {
      this.log.info('[HermesAdapter] 语义归并完成', { merged, candidates: candidates.length })
    }
    return merged
  }
}
