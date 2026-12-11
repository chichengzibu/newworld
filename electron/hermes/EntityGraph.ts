/**
 * 实体关系图谱纯函数内核(inc-209) —— Graphiti/Zep 完整形态的核心层。
 *
 * 【为什么需要这一层】
 * inc-208 的双时间轴事实层解决了"事实何时成立/何时失效", 但事实仍以整条记忆为粒度。
 * Graphiti(getzep/graphiti, 2026-12 实测 33473 star)的上下文图谱是:
 *   「entities + relationships + facts 的时序图」—— 边是三元组(实体→关系→实体)
 *     带时间有效窗口, 且每个实体/关系都能溯源到产生它的原始数据(episodes/provenance),
 *     检索是语义 + 关键词 + 图遍历的混合(Graphiti README 原文口径)。
 * 本层把该机制融进自有记忆栈: 实体/关系从 inc-208 的时序事实派生,
 * 关系自带有效窗口(双时间轴语义复用), 溯源指针指向来源事实 id。
 *
 * 【抽取路径 —— 诚实边界】
 * Graphiti 的实体抽取是 LLM NER+RE 流水线(其 graphiti_core/ingestion)。本迭代:
 *   · LLM 抽取通道: MemoryDistiller.extractGraphFacts(严格 JSON 模式 + 解析防御),
 *     由 MemoryCuratorScheduler 空闲窗口驱动 —— 不进写入热路径, 零写入延迟影响;
 *   · 实体消歧: 归一化名精确匹配合并(本轮不做模糊消歧, Graphiti 亦依赖 LLM 裁决);
 *   · 无 LLM → 无实体(静默降级), 事实层/inc-208 全部能力不受影响。
 * 社区检测(GraphRAG arXiv:2404.16130 的聚类摘要)与图遍历工具面列入后续迭代。
 *
 * 【设计红线】
 *   · 纯函数零 IO; 持久化在 EntityGraphStore
 *   · 实体 id 确定性(归一化名哈希) —— 重启后关系引用不断链
 *   · 关系层是派生索引: 完整历史在时序事实层(inc-208), 本层有界可演进
 */

// ── 类型 ──────────────────────────────────────────────────────────────

export type EntityKind = 'person' | 'tool' | 'project' | 'place' | 'org' | 'concept' | 'other'

/** 实体类别白名单(解析防御用); 白名单外一律归 other。 */
export const ENTITY_KINDS: readonly EntityKind[] = ['person', 'tool', 'project', 'place', 'org', 'concept', 'other']

export interface GraphEntity {
  /** 确定性 id: 'ent_' + FNV-1a(归一化名) —— 重启稳定, 关系引用不断链 */
  id: string
  /** 归一化名(小写/去首尾空白/折叠内部空白) —— 消歧与匹配的唯一键 */
  name: string
  /** 首次出现的原文形态(展示用; 归一化名不可读时保留原貌) */
  displayName: string
  kind: EntityKind
  firstSeenAt: number
  lastSeenAt: number
  mentionCount: number
  /** 提及该实体的记忆 id(溯源; 容量封顶 GRAPH_ENTITY_SOURCE_CAP) */
  sourceIds: string[]
}

export interface GraphRelation {
  id: string
  fromId: string
  toId: string
  /** 归一化关系标签(短动词短语, 如 使用/位于/负责) */
  label: string
  /** 溯源: 产生该关系的时序事实 id(inc-208 层); 不可溯时为 null */
  factId: string | null
  /** 知识时间轴: 关系成立起点 */
  validFrom: number
  /** 知识时间轴: null = 仍成立(双时间轴语义复用 inc-208) */
  validUntil: number | null
  /** 失效溯源(inc-218): 触发失效的事实 id; null/缺省 = 未失效或旧版数据 */
  invalidatedBy?: string | null
  /** LLM 抽取置信度, 钳制在 [0,1] */
  confidence: number
}

/** LLM 抽取产物(解析防御后的合法形态)。 */
export interface GraphExtraction {
  entities: Array<{ name: string; kind: EntityKind }>
  relations: Array<{
    from: string
    to: string
    label: string
    confidence: number
    /** 来源事实在批次内的下标(溯源映射由调用方完成); 越界为 null */
    factIndex: number | null
  }>
}

// ── 常量 ──────────────────────────────────────────────────────────────

/** 实体溯源 sourceIds 容量(每实体); 超限保留最早(Graphiti provenance 有界化) */
export const GRAPH_ENTITY_SOURCE_CAP = 10
/** 实体名最大长度(超出视为抽取噪声, 解析期丢弃) */
export const GRAPH_NAME_MAX_LEN = 50
/** 关系标签最大长度 */
export const GRAPH_LABEL_MAX_LEN = 24
/** 查询实体命中记忆的召回乘性加成(与 inc-208 时效调整同族: 乘性, 量纲安全) */
export const GRAPH_QUERY_BOOST = 1.2
/** 查询词命中实体名的最小长度(防 1 字符误命中) */
export const GRAPH_MIN_QUERY_ENTITY_LEN = 2
/** 实体库容量(淘汰: mentionCount 升序 → lastSeenAt 升序) */
export const GRAPH_MAX_ENTITIES = 300
/** 关系库容量(淘汰: validFrom 升序) */
export const GRAPH_MAX_RELATIONS = 1000
/** 已处理事实 id 记录容量(防止重复审; 淘汰最旧) */
export const GRAPH_PROCESSED_CAP = 2000
/** 单轮图谱构建的事实批次上限(LLM 单次调用预算) */
export const GRAPH_BATCH_CAP = 20
/** 触发图谱构建的最少新事实数 */
export const GRAPH_MIN_NEW_FACTS = 3

// ── 归一化 ────────────────────────────────────────────────────────────

/**
 * 实体名归一化: 去首尾空白、折叠内部连续空白为单空格、转小写。
 * 中文无形态变化, 英文大小写差异在此抹平 —— 消歧键只认归一化结果。
 */
export function normalizeEntityName(name: string): string {
  return (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** 关系标签归一化: 去首尾空白、折叠内部空白、转小写、截断到 GRAPH_LABEL_MAX_LEN。 */
export function normalizeRelationLabel(label: string): string {
  const s = (label ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  return s.length > GRAPH_LABEL_MAX_LEN ? s.slice(0, GRAPH_LABEL_MAX_LEN) : s
}

// ── 确定性 id ─────────────────────────────────────────────────────────

/**
 * FNV-1a 32 位哈希 —— 实体 id 的确定性来源。
 * 同一归一化名跨进程恒定 → 关系引用重启不断链。冲突概率对 ≤300 实体可忽略;
 * 真冲突时 mergeEntities 按归一化名匹配, id 碰撞不改变语义(名是唯一键)。
 */
export function entityIdFromName(normalizedName: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < normalizedName.length; i++) {
    h ^= normalizedName.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return 'ent_' + h.toString(36)
}

// ── 解析防御(Graphiti 式 LLM 输出的 JSON 契约) ────────────────────────

/**
 * 解析 LLM 图谱抽取输出。防御纪律与 parseConflictVerdict 同源:
 *   · 容忍 markdown 围栏与前后杂字;
 *   · entities 非数组 → 整体 null(调用方静默降级);
 *   · 单条实体非法(无名/超长)→ 丢弃该条不拖垮整批(抽取是增量材料, 部分容错合理);
 *   · 单条关系非法(from/to/label 空)→ 丢弃该条; confidence 钳制 [0,1] 缺省 0.5;
 *   · factIndex 非整数或为负 → null(调用方置 factId=null, 溯源缺失不拒绝关系);
 *   · 实体与关系全空 → 返回合法空产物(不是错误)。
 */
export function parseGraphExtraction(raw: string): GraphExtraction | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  const o = (parsed ?? {}) as Record<string, unknown>
  if (!Array.isArray(o.entities)) return null

  const entities: GraphExtraction['entities'] = []
  const seen = new Set<string>()
  for (const e of o.entities) {
    if (!e || typeof e !== 'object') continue
    const rec = e as Record<string, unknown>
    const name = normalizeEntityName(typeof rec.name === 'string' ? rec.name : '')
    if (!name || name.length > GRAPH_NAME_MAX_LEN) continue
    if (seen.has(name)) continue
    seen.add(name)
    entities.push({ name, kind: coerceEntityKind(rec.kind) })
  }

  const relations: GraphExtraction['relations'] = []
  if (Array.isArray(o.relations)) {
    for (const r of o.relations) {
      if (!r || typeof r !== 'object') continue
      const rec = r as Record<string, unknown>
      const from = normalizeEntityName(typeof rec.from === 'string' ? rec.from : '')
      const to = normalizeEntityName(typeof rec.to === 'string' ? rec.to : '')
      const label = normalizeRelationLabel(typeof rec.label === 'string' ? rec.label : '')
      if (!from || !to || !label || from === to) continue
      let confidence = 0.5
      if (typeof rec.confidence === 'number' && Number.isFinite(rec.confidence)) {
        confidence = Math.min(1, Math.max(0, rec.confidence))
      }
      let factIndex: number | null = null
      if (typeof rec.factIndex === 'number' && Number.isInteger(rec.factIndex) && rec.factIndex >= 0) {
        factIndex = rec.factIndex
      }
      relations.push({ from, to, label, confidence, factIndex })
    }
  }
  return { entities, relations }
}

/** 类别白名单外一律归 other(防御性收敛, 不拒绝)。 */
export function coerceEntityKind(v: unknown): EntityKind {
  return typeof v === 'string' && (ENTITY_KINDS as readonly string[]).includes(v) ? (v as EntityKind) : 'other'
}

// ── 实体合并与关系治理 ────────────────────────────────────────────────

/** 合并结果。 */
export interface EntityMergeResult {
  entities: GraphEntity[]
  /** 本轮新增实体数 */
  added: number
  /** 本轮命中既有实体(计数/溯源更新)数 */
  merged: number
}

/**
 * 把抽取产物合并进既有实体库 —— 归一化名精确匹配合并(本轮不做模糊消歧)。
 * 命中: mentionCount+1, lastSeenAt 取较新, sourceIds 并集(封顶 GRAPH_ENTITY_SOURCE_CAP, 保最早)。
 * 新增: 确定性 id, firstSeenAt = lastSeenAt = now, mentionCount = 1。
 */
export function mergeEntities(
  existing: readonly GraphEntity[],
  incoming: readonly { name: string; kind: EntityKind }[],
  now: number,
): EntityMergeResult {
  const byName = new Map<string, GraphEntity>()
  for (const e of existing) byName.set(e.name, e)
  let added = 0
  let merged = 0
  for (const inc of incoming) {
    const name = normalizeEntityName(inc.name)
    if (!name || name.length > GRAPH_NAME_MAX_LEN) continue
    const hit = byName.get(name)
    if (hit) {
      merged++
      hit.mentionCount += 1
      hit.lastSeenAt = Math.max(hit.lastSeenAt, now)
    } else {
      const ent: GraphEntity = {
        id: entityIdFromName(name),
        name,
        displayName: (inc.name ?? '').trim(),
        kind: coerceEntityKind(inc.kind),
        firstSeenAt: now,
        lastSeenAt: now,
        mentionCount: 1,
        sourceIds: [],
      }
      byName.set(name, ent)
      added++
    }
  }
  return { entities: Array.from(byName.values()), added, merged }
}

/**
 * 实体溯源回填: 把批次事实的来源记忆 id 记入相关实体的 sourceIds(并集 + 封顶)。
 * 事实 → 实体 的归属由调用方按抽取批次提供(fact.sourceId)。
 */
export function attachSources(
  entities: readonly GraphEntity[],
  factEntityNames: ReadonlyArray<{ entityName: string; memoryId: string }>,
): void {
  const byName = new Map(entities.map((e) => [e.name, e]))
  for (const link of factEntityNames) {
    const ent = byName.get(normalizeEntityName(link.entityName))
    if (!ent) continue
    if (!ent.sourceIds.includes(link.memoryId)) {
      ent.sourceIds.push(link.memoryId)
      // 封顶即饱和: 保留最早 CAP 条(溯源指向来源记忆, 首见优先), 后来的链接被丢弃 ——
      // 与 GRAPH_ENTITY_SOURCE_CAP 注释的「超限保留最早」同口径
      if (ent.sourceIds.length > GRAPH_ENTITY_SOURCE_CAP) {
        ent.sourceIds.length = GRAPH_ENTITY_SOURCE_CAP
      }
    }
  }
}

/** 关系去重合并: 键 = from|to|label。
 *  既有仍有效 → 更新溯源 factId 与 confidence(取较高), validFrom 不动;
 *  既有已失效 → 重新激活(关系可再立; 完整历史在事实层, 本层为有界派生索引)。 */
export function dedupeRelations(
  existing: readonly GraphRelation[],
  incoming: readonly Omit<GraphRelation, 'id'>[],
): { relations: GraphRelation[]; added: number; updated: number } {
  const byKey = new Map<string, GraphRelation>()
  for (const r of existing) byKey.set(r.fromId + '|' + r.toId + '|' + r.label, r)
  let added = 0
  let updated = 0
  for (const inc of incoming) {
    const key = inc.fromId + '|' + inc.toId + '|' + inc.label
    const hit = byKey.get(key)
    if (hit) {
      if (hit.validUntil === null) {
        // 仍有效: 溯源更新到最新事实, 置信度取高
        if (inc.factId) hit.factId = inc.factId
        hit.confidence = Math.max(hit.confidence, inc.confidence)
        updated++
      } else {
        // 已失效: 重新激活(再立)
        hit.validFrom = inc.validFrom
        hit.validUntil = null
        hit.invalidatedBy = null
        hit.factId = inc.factId
        hit.confidence = Math.max(hit.confidence, inc.confidence)
        updated++
      }
    } else {
      const rel: GraphRelation = {
        id: 'rel_' + existing.length + '_' + byKey.size + '_' + Math.random().toString(36).slice(2, 8),
        ...inc,
      }
      byKey.set(key, rel)
      added++
    }
  }
  return { relations: Array.from(byKey.values()), added, updated }
}

/** 剪枝: 丢弃引用不存在实体的关系(合并后一致性保障)。 */
export function pruneRelations(
  relations: readonly GraphRelation[],
  entityIds: ReadonlySet<string>,
): GraphRelation[] {
  return relations.filter((r) => entityIds.has(r.fromId) && entityIds.has(r.toId))
}

// ── 边失效内核(inc-218) ─────────────────────────────────────────────────────────

/**
 * 否定前缀表 —— 关系标签以其中任一开头即为否定断言(如「不再使用」)。
 * 契约 v2 要求否定不抽正向关系; 模型违反而抽出时, 内核将其降级为失效信号(不入图)。
 */
export const GRAPH_NEGATION_PREFIXES: readonly string[] = ['不再', '从不', '没有']

/** 否定标签 → 正向标签(「不再使用」→「使用」); 非否定标签或空尾 → null。 */
export function parseNegationLabel(label: string): string | null {
  const s = (label ?? '').trim()
  for (const p of GRAPH_NEGATION_PREFIXES) {
    if (s.startsWith(p)) {
      const rest = s.slice(p.length).trim()
      return rest.length > 0 ? rest : null
    }
  }
  return null
}

/** 失效计划输入 —— 存储层将抽取关系 + 来源事实状态标记映射后传入。 */
export interface IncomingEdgeSignal {
  fromId: string
  toId: string
  label: string
  factId: string | null
  /** 来源事实状态标记(matchStateMarker): change = 变更声明; current/null 不触发取代 */
  stateMarker: 'change' | 'current' | null
}

/** 单条失效动作: 哪条边被失效、为何失效、由哪条事实触发。 */
export interface EdgeInvalidation {
  relation: GraphRelation
  reason: 'superseded' | 'negated'
  triggerFactId: string | null
}

export interface EdgeInvalidationPlan {
  invalidations: EdgeInvalidation[]
  /** incoming 中否定信号关系的下标 —— 调用方将其从入库中剔除(否定是信号不是关系) */
  negationSignalIndices: number[]
}

/**
 * 确定性边失效计划(inc-218; graphiti「invalidated — not deleted」+ System One 优先 2612.09244):
 *   1) 否定信号: incoming 否定标签(否定 X) → 失效同 fromId + 同 toId 的既有有效 X 边;
 *      否定关系本身不入库(否定事实仍在时序事实层, 图是派生索引)。
 *   2) 变更取代: incoming 关系的来源事实命中 change 标记 → 失效同 fromId + 同 label 但不同 toId 的既有有效边。
 * 纪律:
 *   · 只触既有(批前)边 —— 同批内新旧断言不互相失效(golden v2 同句并存口径);
 *   · 多值谓词(使用/成员/依赖/技术栈)无 change 标记永不取代;
 *   · 计划器纯函数: 不变更入参, 返回动作清单, 由调用方应用;
 *   · 无 LLM(Mem0 2026-04 ADD-only 转向佐证: 破坏性 LLM 更新决策已被业界放弃)。
 */
export function planEdgeInvalidations(
  existing: readonly GraphRelation[],
  incoming: ReadonlyArray<IncomingEdgeSignal>,
): EdgeInvalidationPlan {
  const invalidations: EdgeInvalidation[] = []
  const negationSignalIndices: number[] = []
  const planned = new Set<GraphRelation>()
  for (let i = 0; i < (incoming ?? []).length; i++) {
    const inc = incoming[i]
    const negPos = parseNegationLabel(inc.label)
    if (negPos !== null) {
      negationSignalIndices.push(i)
      for (const r of existing) {
        if (planned.has(r)) continue
        if (r.validUntil !== null) continue
        if (r.fromId === inc.fromId && r.toId === inc.toId && r.label === negPos) {
          planned.add(r)
          invalidations.push({ relation: r, reason: 'negated', triggerFactId: inc.factId })
        }
      }
      continue
    }
    if (inc.stateMarker !== 'change') continue
    for (const r of existing) {
      if (planned.has(r)) continue
      if (r.validUntil !== null) continue
      if (r.fromId === inc.fromId && r.label === inc.label && r.toId !== inc.toId) {
        planned.add(r)
        invalidations.push({ relation: r, reason: 'superseded', triggerFactId: inc.factId })
      }
    }
  }
  return { invalidations, negationSignalIndices }
}

// ── as-of 时序查询(inc-219) ────────────────────────────────────────────────────

/**
 * 边在某时刻 at 是否成立(左闭右开 [validFrom, validUntil), null = ±∞)。
 * 区间代数与事实层 isFactValidAt(inc-208) 同形 —— 图谱层是派生索引:
 * dedupeRelations 按 (from|to|label) 合并行, 被取代再断言的边会折叠为一行,
 * 故 as-of 查询是「当前行 + 有效窗口」的近似; 完整版本历史在时序事实层。
 */
export function relationValidAt(rel: GraphRelation, at: number): boolean {
  return rel.validFrom <= at && (rel.validUntil === null || rel.validUntil > at)
}

/** 过滤出在给定时刻仍成立的关系子集(纯函数; 空图谱零成本)。 */
export function relationsValidAt(relations: readonly GraphRelation[], at: number): GraphRelation[] {
  return relations.filter((r) => relationValidAt(r, at))
}

// ── 图遍历与查询 ──────────────────────────────────────────────────────

/**
 * n 跳邻域(BFS, 无向遍历)。validOnly 时只走仍有效的关系。
 * 返回含起点的实体 id 集合 —— 图遍历检索(工具面)的纯函数底座。
 */
export function neighborhood(
  relations: readonly GraphRelation[],
  startEntityId: string,
  maxHops: number = 2,
  validOnly: boolean = true,
): Set<string> {
  const adj = new Map<string, string[]>()
  for (const r of relations) {
    if (validOnly && r.validUntil !== null) continue
    const a = adj.get(r.fromId)
    if (a) a.push(r.toId)
    else adj.set(r.fromId, [r.toId])
    const b = adj.get(r.toId)
    if (b) b.push(r.fromId)
    else adj.set(r.toId, [r.fromId])
  }
  const visited = new Set<string>([startEntityId])
  let frontier = [startEntityId]
  for (let hop = 0; hop < maxHops; hop++) {
    const next: string[] = []
    for (const cur of frontier) {
      for (const nb of adj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb)
          next.push(nb)
        }
      }
    }
    frontier = next
    if (frontier.length === 0) break
  }
  return visited
}

/**
 * 查询词 → 命中的实体 id 列表。
 * 匹配纪律: ASCII 名走词边界正则(防 said 命中 ai 类子串误报), 含 CJK 名走包含匹配。
 * 名长度 < GRAPH_MIN_QUERY_ENTITY_LEN 的实体不参与命中。
 */
export function detectQueryEntities(
  query: string,
  entities: readonly GraphEntity[],
): string[] {
  const q = normalizeEntityName(query)
  if (!q) return []
  const out: string[] = []
  for (const e of entities) {
    if (e.name.length < GRAPH_MIN_QUERY_ENTITY_LEN) continue
    if (/^[\x20-\x7e]+$/.test(e.name)) {
      const re = new RegExp('(^|[^a-z0-9])' + e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])')
      if (re.test(q)) out.push(e.id)
    } else if (q.includes(e.name)) {
      out.push(e.id)
    }
  }
  return out
}

/** 记忆 → 实体索引(召回加成的唯一输入): 由实体 sourceIds 反向构建。 */
export function memoryEntityIndex(entities: readonly GraphEntity[]): Map<string, Set<string>> {
  const idx = new Map<string, Set<string>>()
  for (const e of entities) {
    for (const sid of e.sourceIds) {
      const set = idx.get(sid)
      if (set) set.add(e.id)
      else idx.set(sid, new Set([e.id]))
    }
  }
  return idx
}
