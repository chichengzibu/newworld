/**
 * 社区检测纯函数内核(inc-210) —— GraphRAG 式社区层。
 *
 * 【为什么需要这个文件】
 * inc-209 落地了实体/关系图谱(Graphiti 完整形态的地基), 但图谱仍是「点+边」的局部视图 ——
 * 全局性问题(「这批记忆整体在讲什么」「这些实体分属哪些主题簇」)无法回答。
 * Microsoft GraphRAG(arXiv:2404.16130)的答案是: 对图做社区检测, 再对每个社区做 LLM 摘要
 * (community reports); RAPTOR(arXiv:2401.18059)则证明递归摘要树能显著改善全局检索。
 * Graphiti 的知识结构同样含「entity clusters & communities」(官方 README 对照表)。
 *
 * 【算法取舍 —— 确定性标签传播而非 Leiden】
 * GraphRAG 原版用 Leiden 层次聚类(需要 modularity 优化 + 层次合并, 实现复杂且迭代顺序敏感)。
 * 本项目选「确定性标签传播」: 每个节点采纳邻居中最多的标签, 平手取小标签, 原地更新按固定顺序扫描 ——
 *   · 完全确定性: 相同输入(含输入顺序)→ 相同输出, 可测试可复现;
 *   · O(边数 × 轮数) 近线性, 300 实体/1000 关系规模下毫秒级;
 *   · 代价: 平坦单层社区, 无 modularity 保证(致密图可能并成一个大连通块)。
 * 层次嵌套与模块度切分列入后续迭代(诚实记录, 见调研报告 §五)。
 *
 * 【不变量】
 *   · 社区 id 确定性: 'com_' + FNV-1a(成员 id 排序后 join) —— 成员不变则 id 不变, 重启不断链;
 *   · 指纹与展示解耦: memberIds 按重要度排序(摘要用), fingerprint 按成员 id 排序(变更检测用);
 *   · 只消费仍有效的关系(validUntil === null); 悬空端点/自环一律忽略;
 *   · 纯函数: 不变更入参, 全部不可变风格产出。
 */
import type { GraphEntity, GraphRelation } from './EntityGraph'

// ── 类型 ──────────────────────────────────────────────────────────────

export interface Community {
  /** 确定性 id: 'com_' + 成员指纹 —— 成员不变则跨重启稳定(摘要可续用) */
  id: string
  /** 成员实体 id(重要度降序: mentionCount → lastSeenAt → id; 摘要取材顺序) */
  memberIds: string[]
  /** 成员指纹: FNV-1a(成员 id 字典序 join ',') —— 成员变更检测的唯一依据 */
  fingerprint: string
  size: number
}

export interface CommunitySummary {
  /** 社区名(短名词短语) */
  title: string
  /** 一段式摘要 */
  summary: string
}

// ── 常量 ──────────────────────────────────────────────────────────────

/** 全局闸: 实体总数低于此值不做社区摘要(小图无社区可言, 省 LLM 调用) */
export const COMMUNITY_MIN_ENTITIES = 6
/** 社区成员数低于此值不参与摘要(孤立对/三元组以下不值得一次 LLM 调用; 调用方过滤) */
export const COMMUNITY_MIN_SIZE = 3
/** 单个社区参与摘要的成员上限(按重要度取前 N; LLM 提示词有界化) */
export const COMMUNITY_SUMMARY_MEMBER_CAP = 20
/** 单轮摘要的社区数上限(LLM 成本有界; 其余社区下轮再摘) */
export const COMMUNITY_BATCH_CAP = 3
/** 标签传播最大轮数(收敛即提前停; 防御极端图上的长尾收敛) */
export const COMMUNITY_LP_MAX_PASSES = 10
/** 社区名长度上限(解析钳制) */
export const COMMUNITY_TITLE_MAX_LEN = 24
/** 社区摘要长度上限(解析钳制) */
export const COMMUNITY_SUMMARY_MAX_LEN = 300

// ── 确定性哈希 ────────────────────────────────────────────────────────

/**
 * FNV-1a 32 位哈希的 8 位十六进制形态 —— 社区指纹的确定性来源。
 * 与 EntityGraph 的实体 id 哈希同源同精神; 成员集合 ≤300 规模下碰撞概率可忽略,
 * 真碰撞时旧摘要被新指纹覆盖, 语义不毒化。
 */
export function fnv1aHex(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

// ── 社区检测(确定性标签传播) ──────────────────────────────────────────

/**
 * 实体图谱 → 社区划分。
 *
 * 材料纪律: 只连仍有效的关系(validUntil === null); 端点不在实体表的悬空引用忽略; 自环忽略;
 * 平行边去重(无向图语义)。孤立实体各自成团(单成员社区) —— 是否参与摘要由调用方按
 * COMMUNITY_MIN_SIZE 过滤, 内核不做有损裁剪(保留完整视图供未来查询面使用)。
 *
 * 确定性保证: 扫描顺序 = 实体表顺序; 标签平手取小值; 邻接计数 Map 按确定序构建 ——
 * 相同输入任意两次调用产出逐字节一致。
 */
export function detectCommunities(
  entities: readonly GraphEntity[],
  relations: readonly GraphRelation[],
): Community[] {
  if (!Array.isArray(entities) || entities.length === 0) return []
  const n = entities.length
  const index = new Map<string, number>()
  for (let i = 0; i < n; i++) index.set(entities[i].id, i)

  // 无向邻接表(平行边去重)
  const adj: number[][] = Array.from({ length: n }, () => [])
  const seenEdge = new Set<string>()
  for (const r of relations ?? []) {
    if (!r || r.validUntil !== null) continue
    const a = index.get(r.fromId)
    const b = index.get(r.toId)
    if (a === undefined || b === undefined || a === b) continue
    const key = a < b ? a + '|' + b : b + '|' + a
    if (seenEdge.has(key)) continue
    seenEdge.add(key)
    adj[a].push(b)
    adj[b].push(a)
  }

  // 标签传播: 初始标签 = 自身下标; 每轮按固定顺序就地采纳邻居众数标签(平手取小)
  const label = new Int32Array(n)
  for (let i = 0; i < n; i++) label[i] = i
  for (let pass = 0; pass < COMMUNITY_LP_MAX_PASSES; pass++) {
    let changed = false
    for (let i = 0; i < n; i++) {
      const neighbors = adj[i]
      if (neighbors.length === 0) continue
      const counts = new Map<number, number>()
      for (const j of neighbors) {
        const l = label[j]
        counts.set(l, (counts.get(l) ?? 0) + 1)
      }
      let best = -1
      let bestCount = -1
      for (const [l, cnt] of counts) {
        if (cnt > bestCount || (cnt === bestCount && l < best)) {
          best = l
          bestCount = cnt
        }
      }
      if (best >= 0 && best !== label[i]) {
        label[i] = best
        changed = true
      }
    }
    if (!changed) break
  }

  // 分组 → 社区对象(成员重要度降序; 社区按规模降序 → 最小成员 id 升序)
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const l = label[i]
    const arr = groups.get(l)
    if (arr) arr.push(i)
    else groups.set(l, [i])
  }
  const communities: Community[] = []
  for (const members of groups.values()) {
    const ents = members.map((i) => entities[i])
    ents.sort((a, b) =>
      a.mentionCount !== b.mentionCount ? b.mentionCount - a.mentionCount
        : a.lastSeenAt !== b.lastSeenAt ? b.lastSeenAt - a.lastSeenAt
          : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    const memberIds = ents.map((e) => e.id)
    const fingerprint = fnv1aHex([...memberIds].sort().join(','))
    communities.push({ id: 'com_' + fingerprint, memberIds, fingerprint, size: memberIds.length })
  }
  communities.sort((a, b) =>
    a.size !== b.size ? b.size - a.size
      : (a.memberIds[0] < b.memberIds[0] ? -1 : a.memberIds[0] > b.memberIds[0] ? 1 : 0),
  )
  return communities
}

/** 社区内部关系(仍有效 + 双端都在成员集内) —— LLM 摘要的关系材料。 */
export function internalRelations(
  relations: readonly GraphRelation[],
  memberIds: ReadonlySet<string>,
): GraphRelation[] {
  return (relations ?? []).filter(
    (r) => r && r.validUntil === null && memberIds.has(r.fromId) && memberIds.has(r.toId),
  )
}

// ── 摘要解析(防御) ────────────────────────────────────────────────────

/**
 * LLM 社区摘要产物解析 —— 与 parseGraphExtraction 同款防御纪律:
 * 代码围栏剥离 → 首尾大括号定位 → JSON.parse → 字段强转 + 长度钳制。
 * 非法输入一律 null(调用方静默降级); 字段缺失按空串(显式「无法摘要」语义由调用方判断)。
 */
export function parseCommunitySummary(raw: string): CommunitySummary | null {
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
  const title = (typeof o.title === 'string' ? o.title : '').trim().slice(0, COMMUNITY_TITLE_MAX_LEN)
  const summary = (typeof o.summary === 'string' ? o.summary : '').trim().slice(0, COMMUNITY_SUMMARY_MAX_LEN)
  return { title, summary }
}

// ── 社区层召回调整(inc-214, GraphRAG 社区感知的召回侧融合) ─────────────────────

/** 社区邻接召回加成因子(乘性, 阻尼: 直接实体命中 GRAPH_QUERY_BOOST 1.2 > 社区邻接 1.1)。 */
export const COMMUNITY_QUERY_BOOST = 1.1

/**
 * 社区层召回内核(inc-214, 纯函数, 确定性): 计算具有「社区邻接证据」的记忆集合。
 *
 * 口径(正交信号, 不重复计分):
 *   · 记忆进入集合, 当且仅当「其来源实体之一与某查询命中实体同属一个社区,
 *     且自身来源实体均不是查询直接命中实体」;
 *   · 直接命中的记忆已由调用方以 GRAPH_QUERY_BOOST(×1.2) 加成, 社区邻接(×1.1)
 *     只补直接证据未覆盖的部分 —— 同一信号不叠加两次;
 *   · 多社区/多实体命中去重; 空输入返回空集(零成本穿速)。
 *
 * 调用方(HermesAdapter.recall)负责乘性加成与重排序; 本内核只产证据集合。
 */
export function communityCoMemberBoosts(
  communities: ReadonlyArray<{ memberIds: ReadonlyArray<string> }>,
  queryEntityIds: ReadonlyArray<string>,
  memoryIndex: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const out = new Set<string>()
  if (communities.length === 0 || queryEntityIds.length === 0 || memoryIndex.size === 0) return out
  const querySet = new Set(queryEntityIds)
  // 属于「含查询命中成员的社区」的实体 id(命中实体本身也在内 —— 直接命中排除在记忆侧做)
  const hitCommunityEntities = new Set<string>()
  for (const c of communities) {
    let hasQueryMember = false
    for (const m of c.memberIds) {
      if (querySet.has(m)) {
        hasQueryMember = true
        break
      }
    }
    if (!hasQueryMember) continue
    for (const m of c.memberIds) hitCommunityEntities.add(m)
  }
  if (hitCommunityEntities.size === 0) return out
  for (const [memoryId, entities] of memoryIndex) {
    let direct = false
    let adjacent = false
    for (const e of entities) {
      if (querySet.has(e)) {
        direct = true
        break
      }
      if (hitCommunityEntities.has(e)) adjacent = true
    }
    if (!direct && adjacent) out.add(memoryId)
  }
  return out
}
