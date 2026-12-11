/**
 * 实体关系图谱存储(inc-209) —— EntityGraph 纯逻辑的持久化外壳。
 *
 * 【持久化纪律 —— 全量沿用 #006 N1-N3, 与 MemoryVectorStore/TemporalFactStore 同款】
 *   N1 写队列串行落盘; N2 debounce 500ms + .tmp 原子 rename; N3 构造先载后写。
 * 路径 userData/hermes-memory/entity-graph.json —— 与 vector-cache/temporal-facts
 * 同目录, 语义记忆簇三件套齐备。
 *
 * 【容量与淘汰】
 *   实体 300(GRAPH_MAX_ENTITIES): mentionCount 升序 → lastSeenAt 升序淘汰;
 *     被淘汰实体的关系引用由下次 applyExtraction 的 pruneRelations 收尾(不断链承诺见下);
 *   关系 1000(GRAPH_MAX_RELATIONS): validFrom 升序淘汰(最老先走);
 *   processedFactIds 2000: 最旧先走(防重复审是有界的, 超宽窗口的旧事实可能被重审 —— 可接受)。
 *
 * 【不断链承诺的诚实口径】
 * 实体 id 确定性(FNV-1a 归一化名)保证**重启**不断链; 容量淘汰是**有界性**行为,
 * 被淘汰实体若仍被关系引用, 关系在下次合并时被剪枝 —— 图谱是派生索引,
 * 完整事实历史在时序事实层(inc-208), 本层允许有损收敛。
 */
import * as fs from 'fs'
import * as path from 'path'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'
import {
  mergeEntities,
  attachSources,
  dedupeRelations,
  pruneRelations,
  planEdgeInvalidations,
  relationsValidAt,
  detectQueryEntities,
  memoryEntityIndex,
  normalizeEntityName,
  GRAPH_MAX_ENTITIES,
  GRAPH_MAX_RELATIONS,
  GRAPH_PROCESSED_CAP,
} from './EntityGraph'
import type { GraphEntity, GraphRelation, GraphExtraction } from './EntityGraph'

const PERSIST_DEBOUNCE_MS = 500
const SCHEMA_VERSION = 1

interface PersistedSchema {
  version: number
  entities: GraphEntity[]
  relations: GraphRelation[]
  processedFactIds: string[]
}

/** applyExtraction 的上下文(由调用方 —— HermesAdapter.buildEntityGraph —— 提供)。 */
export interface ExtractionContext {
  now: number
  /** 关系溯源: factIndex → 事实 id(批次内下标越界或非法时 null) */
  factIdForIndex: (factIndex: number | null) => string | null
  /** 关系成立起点: factIndex → 事实 validFrom(缺省 now) */
  factValidFromForIndex: (factIndex: number | null) => number
  /** 实体溯源回填: 抽取批次涉及的 实体名→记忆id 链接 */
  sourceLinks: Array<{ entityName: string; memoryId: string }>
  /** 来源事实状态标记(inc-218 边失效内核): factIndex → change/current/null; 缺省视为 null(内核退化为仅否定信号) */
  factStateMarkerForIndex?: (factIndex: number | null) => 'change' | 'current' | null
}

export interface ExtractionApplyReport {
  addedEntities: number
  mergedEntities: number
  addedRelations: number
  updatedRelations: number
  /** 因 from/to 无法解析到实体而丢弃的关系数(悬空引用防御) */
  droppedDangling: number
  /** 本轮被失效的关系数(inc-218: 否定信号 + 变更取代; 边保留在库, 查询面按 validUntil 过滤) */
  invalidatedRelations: number
  /** 本轮否定信号关系数(违反契约 v2 抽出, 降级为失效信号不入库) */
  negationSignals: number
}

export class EntityGraphStore {
  private static instance: EntityGraphStore
  private log = LogManager.getInstance()
  private entities: GraphEntity[] = []
  private relations: GraphRelation[] = []
  private processed: Set<string> = new Set()
  private processedOrder: string[] = []

  private writeChain: Promise<void> = Promise.resolve()
  private persistTimer: NodeJS.Timeout | null = null
  private persistPath: string | null = null
  private hasLoaded: boolean = false

  // ── 测试辅助 ───────────────────────────────────────────────────────
  __setPersistencePathForTest(p: string | null): void {
    this.persistPath = p
    this.hasLoaded = false
  }
  __loadFromDiskForTest(): void {
    this.hasLoaded = false
    this.loadFromDisk()
  }
  static __forTest(): EntityGraphStore {
    const s = Object.create(EntityGraphStore.prototype) as EntityGraphStore
    s.log = LogManager.getInstance()
    s.entities = []
    s.relations = []
    s.processed = new Set()
    s.processedOrder = []
    s.writeChain = Promise.resolve()
    s.persistTimer = null
    s.persistPath = null
    s.hasLoaded = false
    return s
  }
  __flushNow(): Promise<void> { return this.persistNow() }

  private constructor() {
    this.loadFromDisk()
  }

  public static getInstance(): EntityGraphStore {
    if (!EntityGraphStore.instance) EntityGraphStore.instance = new EntityGraphStore()
    return EntityGraphStore.instance
  }

  private cachePath(): string {
    if (this.persistPath) return this.persistPath
    return path.join(getHost().getPath('userData'), 'hermes-memory', 'entity-graph.json')
  }

  // ── 读路径 ─────────────────────────────────────────────────────────

  entitiesSnapshot(): GraphEntity[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return this.entities
  }

  relationsSnapshot(): GraphRelation[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return this.relations
  }

  /** as-of 时点查询(inc-219): 给定时刻仍成立的关系(左闭右开 [validFrom, validUntil))。 */
  relationsValidAt(at: number): GraphRelation[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return relationsValidAt(this.relations, at)
  }

  isFactProcessed(factId: string): boolean {
    if (!this.hasLoaded) this.loadFromDisk()
    return this.processed.has(factId)
  }

  /** 查询词 → 命中实体 id(纯函数委托; 空图谱零成本)。 */
  queryEntityIds(query: string): string[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return detectQueryEntities(query, this.entities)
  }

  /** 记忆 → 实体索引(召回加成输入)。 */
  memoryIndex(): Map<string, Set<string>> {
    if (!this.hasLoaded) this.loadFromDisk()
    return memoryEntityIndex(this.entities)
  }

  // ── 写路径 ─────────────────────────────────────────────────────────

  /**
   * 应用一轮 LLM 抽取产物 —— 合并/溯源/剪枝/去重/容量治理一步完成。
   * 不可变风格: 全部经纯函数产出新数组后整体替换。
   */
  applyExtraction(extraction: GraphExtraction, ctx: ExtractionContext): ExtractionApplyReport {
    if (!this.hasLoaded) this.loadFromDisk()

    // 1) 实体合并(归一化名精确匹配)
    const merge = mergeEntities(this.entities, extraction.entities, ctx.now)
    let entities = merge.entities
    // 2) 溯源回填
    attachSources(entities, ctx.sourceLinks)

    // 3) 关系落地: 名字 → 实体 id 解析, 悬空引用丢弃
    const byName = new Map(entities.map((e) => [e.name, e]))
    const incoming: Array<Omit<GraphRelation, 'id'> & { stateMarker: 'change' | 'current' | null }> = []
    let droppedDangling = 0
    for (const r of extraction.relations) {
      const fromEnt = byName.get(normalizeEntityName(r.from))
      const toEnt = byName.get(normalizeEntityName(r.to))
      if (!fromEnt || !toEnt || fromEnt.id === toEnt.id) {
        droppedDangling++
        continue
      }
      incoming.push({
        fromId: fromEnt.id,
        toId: toEnt.id,
        label: r.label,
        factId: ctx.factIdForIndex(r.factIndex),
        validFrom: ctx.factValidFromForIndex(r.factIndex),
        validUntil: null,
        confidence: r.confidence,
        stateMarker: ctx.factStateMarkerForIndex ? ctx.factStateMarkerForIndex(r.factIndex) : null,
      })
    }

    // 3.5) 边失效内核(inc-218): 否定信号降级不入库 + change 标记取代旧边(invalidated-not-deleted)
    const plan = planEdgeInvalidations(this.relations, incoming)
    let invalidatedRelations = 0
    if (plan.negationSignalIndices.length > 0) {
      const drop = new Set(plan.negationSignalIndices)
      for (let i = incoming.length - 1; i >= 0; i--) {
        if (drop.has(i)) incoming.splice(i, 1)
      }
    }
    for (const inv of plan.invalidations) {
      inv.relation.validUntil = ctx.now
      inv.relation.invalidatedBy = inv.triggerFactId
      invalidatedRelations += 1
    }

    // 4) 去重合并 + 剪枝(一致性收尾)
    const dedup = dedupeRelations(this.relations, incoming)
    let relations = dedup.relations
    const entityIds = new Set(entities.map((e) => e.id))
    relations = pruneRelations(relations, entityIds)

    // 5) 容量治理
    entities = this.enforceEntityCapacity(entities)
    relations = this.enforceRelationCapacity(relations)

    this.entities = entities
    this.relations = relations
    this.schedulePersist()
    return {
      addedEntities: merge.added,
      mergedEntities: merge.merged,
      addedRelations: dedup.added,
      updatedRelations: dedup.updated,
      droppedDangling,
      invalidatedRelations,
      negationSignals: plan.negationSignalIndices.length,
    }
  }

  /** 标记事实已审(幂等; 保序 + 容量封顶)。 */
  markFactsProcessed(factIds: readonly string[]): void {
    if (!this.hasLoaded) this.loadFromDisk()
    for (const id of factIds) {
      if (!id || this.processed.has(id)) continue
      this.processed.add(id)
      this.processedOrder.push(id)
    }
    while (this.processedOrder.length > GRAPH_PROCESSED_CAP) {
      const oldest = this.processedOrder.shift()
      if (oldest !== undefined) this.processed.delete(oldest)
    }
    this.schedulePersist()
  }

  clear(): void {
    this.entities = []
    this.relations = []
    this.processed = new Set()
    this.processedOrder = []
    this.schedulePersist()
  }

  // ── 容量治理 ───────────────────────────────────────────────────────

  private enforceEntityCapacity(entities: GraphEntity[]): GraphEntity[] {
    if (entities.length <= GRAPH_MAX_ENTITIES) return entities
    // 淘汰序 = mentionCount 升序 → lastSeenAt 升序(提及最少者先走, 平手走更旧) → 保留按降序取前 MAX
    const sorted = [...entities].sort((a, b) =>
      a.mentionCount !== b.mentionCount ? b.mentionCount - a.mentionCount : b.lastSeenAt - a.lastSeenAt,
    )
    return sorted.slice(0, GRAPH_MAX_ENTITIES)
  }

  private enforceRelationCapacity(relations: GraphRelation[]): GraphRelation[] {
    if (relations.length <= GRAPH_MAX_RELATIONS) return relations
    // 淘汰序 = validFrom 升序(最老先走) → 保留按成立起点降序取前 MAX
    const sorted = [...relations].sort((a, b) => b.validFrom - a.validFrom)
    return sorted.slice(0, GRAPH_MAX_RELATIONS)
  }

  // ── 落盘(N1 + N2 + 原子 rename) ───────────────────────────────────

  private schedulePersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = this.schedulePersistDebounce()
      return
    }
    this.persistTimer = this.schedulePersistDebounce()
  }

  private schedulePersistDebounce(): NodeJS.Timeout {
    return setTimeout(() => {
      this.persistTimer = null
      const p = this.writeChain.then(() => this.persistNow())
      this.writeChain = p.catch(() => {})
    }, PERSIST_DEBOUNCE_MS)
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    const p = this.writeChain.then(() => this.persistNow())
    this.writeChain = p.catch(() => {})
    return p
  }

  private async persistNow(): Promise<void> {
    const file = this.cachePath()
    try {
      const dir = path.dirname(file)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const payload: PersistedSchema = {
        version: SCHEMA_VERSION,
        entities: this.entities,
        relations: this.relations,
        processedFactIds: this.processedOrder,
      }
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (e) {
      this.log.warn('[EntityGraphStore] 落盘失败(内存态不受影响)', e)
    }
  }

  private loadFromDisk(): void {
    if (this.hasLoaded) return
    this.hasLoaded = true
    try {
      const file = this.cachePath()
      if (!fs.existsSync(file)) return
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedSchema
      if (!raw || raw.version !== SCHEMA_VERSION) return
      if (Array.isArray(raw.entities)) {
        this.entities = raw.entities.filter(
          (e) => e && typeof e.id === 'string' && typeof e.name === 'string' && Array.isArray(e.sourceIds),
        )
      }
      if (Array.isArray(raw.relations)) {
        this.relations = raw.relations.filter(
          (r) => r && typeof r.id === 'string' && typeof r.fromId === 'string' && typeof r.toId === 'string' && typeof r.label === 'string',
        )
      }
      if (Array.isArray(raw.processedFactIds)) {
        this.processedOrder = raw.processedFactIds.filter((id) => typeof id === 'string' && id)
        this.processed = new Set(this.processedOrder)
      }
    } catch (e) {
      this.log.warn('[EntityGraphStore] 加载失败(按空图谱继续)', e)
    }
  }
}
