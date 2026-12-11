/**
 * New World - memory_graph 工具(inc-211; inc-219 增 as-of 时序查询)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 * inc-209 落地了实体关系图谱(LLM 抽取 + 提及式溯源), inc-210 落地了社区层 ——
 * 但图谱只有召回侧的隐式消费(×1.2 加成), 模型无法**显式**回答
 * 「谁和什么有什么关系」「这个实体还牵连什么」类问题。
 * MemGPT(arXiv:2310.08560)的核心洞见: 记忆能力要成为模型可主动调用的工具面,
 * 而不是只靠检索碰运气; Letta 的 core memory tools 是同一路线的实现形态。
 *
 * 【为什么只读、为什么 auto 放行】
 * 图谱查询没有任何副作用(纯读派生索引), 与 memory_read 同一威胁模型 ——
 * 读自己的记忆结构不需要确认; 弹确认等于把查询面废掉(headless 直接被拒)。
 *
 * 【上限设计(渐进披露同源)】
 * 实体命中 ≤5 / 关系行 ≤40 / 邻居名 ≤20 —— 不限的话一次查询灌满上下文,
 * 与「全塞进 prompt」没有区别。
 *
 * 【as-of 时序查询(inc-219)】
 * graphiti 的查询契约是「what's true now, or what was true at any point in time」 ——
 * asOf 参数按知识时间轴查某历史时刻仍成立的关系(左闭右开 [validFrom, validUntil));
 * 边层是派生索引(dedupe 按 from|to|label 折叠), 完整版本历史在时序事实层。
 * inc-222: asOf 入参解析收口内核 parseReferenceTime(与 memory_timeline.at / recall.referenceDate 统一口径)。
 *
 * 【不可信内容纪律】
 * 实体名/关系标签来自 LLM 对用户内容的抽取 —— 攻击者可写面同 memory 内容
 * (inc-190 同精神): 回显前一律 neutralizeUntrustedDelimiters 中和定界符。
 */
import { LogManager } from '../../core/LogManager'
import { EntityGraphStore } from '../../hermes/EntityGraphStore'
import { detectQueryEntities, neighborhood, relationValidAt, relationsValidAt } from '../../hermes/EntityGraph'
import { parseReferenceTime } from '../../hermes/TemporalGraph'
import { buildMemoryToolFailureError } from '../../hermes/MemorySearchHealth'
import type { GraphEntity } from '../../hermes/EntityGraph'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'
import { neutralizeUntrustedDelimiters } from './untrustedContent'

export const MemoryGraphToolMetadata = {
  name: 'memory_graph',
  description:
    '查询记忆中的实体关系图谱 —— 谁和什么有什么关系。输入实体名或主题词, ' +
    '返回相关实体、关系(带时间有效状态/置信度/来源)与邻居节点。' +
    '支持 as-of 时序查询: 传 asOf 查看某历史时刻的图谱状态。' +
    '图谱由系统在空闲时从记忆中自动抽取; 未命中可能只是尚未构建。只读, 无副作用。',
  parametersJson: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '实体名或主题词(如人名/项目名/地点名), ≤50 字',
      },
      hops: {
        type: 'number',
        description: '邻居遍历跳数, 1 或 2(默认 1)',
      },
      includeInvalidated: {
        type: 'boolean',
        description: '是否包含已失效关系(默认 false, 只看当前仍有效的关系)',
      },
      asOf: {
        type: 'string',
        description:
          'as-of 时序查询: 只返回该时刻仍成立的关系 —— 传 ISO-8601 时间或毫秒时间戳(字符串); ' +
          '缺省查当前状态; 与 includeInvalidated 联用时展示全部关系及当时有效性',
      },
    },
    required: ['query'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'memory',
}

/** 查询词长度上限(防灌超长文本) */
const MAX_QUERY_LEN = 50
/** 单次最多展开的实体命中数 */
const MAX_ENTITY_HITS = 5
/** 单次最多输出的关系行数 */
const MAX_RELATION_LINES = 40
/** 单个实体最多列出的邻居名数 */
const MAX_NEIGHBOR_NAMES = 20
/** 溯源记忆 id 最多展示数(供模型转 memory_read) */
const MAX_SOURCE_IDS = 5

export class MemoryGraphTool implements PiPiTool {
  metadata = MemoryGraphToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) return { ok: false, result: '', error: '缺少参数 query(实体名或主题词)' }
    if (query.length > MAX_QUERY_LEN) {
      return { ok: false, result: '', error: `query 超过 ${MAX_QUERY_LEN} 字, 请缩短为实体名或主题词` }
    }
    const hops = args.hops === 2 ? 2 : 1
    const includeInvalidated = args.includeInvalidated === true

    // inc-219: as-of 时点查询 —— 防御式解析(工具入参无运行时类型保证)
    // inc-222: 解析语义收口内核 parseReferenceTime(memory_graph/memory_timeline/recall 三面统一口径)
    let asOf: number | null = null
    if (args.asOf !== undefined && args.asOf !== null) {
      const raw = args.asOf
      const parsed = parseReferenceTime(raw)
      if (!parsed.ok) {
        if (parsed.reason === 'type') {
          return { ok: false, result: '', error: 'asOf 参数类型不支持: 只接受 ISO-8601 时间字符串或毫秒时间戳' }
        }
        if (parsed.reason === 'range') {
          return { ok: false, result: '', error: 'asOf 超出可表示的时间范围(±1e8 天)' }
        }
        return { ok: false, result: '', error: `asOf 无法解析为时间: ${String(raw).slice(0, 60)} (支持 ISO-8601 时间或毫秒时间戳)` }
      }
      asOf = parsed.value
    }

    try {
      const egs = EntityGraphStore.getInstance()
      const entities = egs.entitiesSnapshot()
      if (entities.length === 0) {
        // 【如实报告】不能假装成功返回空 —— 模型需要知道「图谱未构建」而不是「没有关系」
        return {
          ok: false,
          result: '',
          error: '知识图谱还是空的 —— 系统尚未从记忆中抽取实体(图谱构建在空闲时运行, 需要可用的 LLM 配置)。',
        }
      }
      const byId = new Map(entities.map((e) => [e.id, e]))
      const hitIds = detectQueryEntities(query, entities)
      if (hitIds.length === 0) {
        return {
          ok: false,
          result: '',
          error: `没有命中「${query}」相关的实体。图谱只收录已抽取的实体; 可先用 memory_read 查看相关记忆全文。`,
        }
      }
      const hits = hitIds
        .slice(0, MAX_ENTITY_HITS)
        .map((id) => byId.get(id))
        .filter((e): e is GraphEntity => e !== undefined)

      const relations = egs.relationsSnapshot()
      const lines: string[] = []
      if (asOf !== null) {
        lines.push(`> as-of 查询时刻: ${new Date(asOf).toISOString()} —— ${includeInvalidated ? '显示全部关系及当时有效性' : '仅显示当时仍有效的关系'}`)
      }
      let relationLineCount = 0
      for (const ent of hits) {
        lines.push(`### 实体: ${neutralizeUntrustedDelimiters(ent.displayName || ent.name)}(${ent.kind}, 提及 ${ent.mentionCount} 次)`)
        const touched = relations.filter((r) => {
          if (r.fromId !== ent.id && r.toId !== ent.id) return false
          if (asOf !== null) return includeInvalidated ? true : relationValidAt(r, asOf)
          return includeInvalidated || r.validUntil === null
        })
        for (const r of touched) {
          if (relationLineCount >= MAX_RELATION_LINES) break
          relationLineCount += 1
          const outgoing = r.fromId === ent.id
          const otherId = outgoing ? r.toId : r.fromId
          const other = byId.get(otherId)
          let status: string
          if (asOf !== null) status = relationValidAt(r, asOf) ? '有效@当时' : '失效@当时'
          else status = r.validUntil === null ? '有效' : '已失效'
          // inc-219: 时间窗口段 —— as-of 模式或带失效窗口的边展示生效区间; invalidatedBy 标注失效触发溯源
          const windowSeg =
            asOf !== null || r.validUntil !== null
              ? ` | 生效 ${new Date(r.validFrom).toISOString()} → ${r.validUntil === null ? '至今' : new Date(r.validUntil).toISOString()}` +
                (r.invalidatedBy ? ` (失效由 ${neutralizeUntrustedDelimiters(r.invalidatedBy)})` : '')
              : ''
          lines.push(
            `- 关系「${neutralizeUntrustedDelimiters(r.label)}」: ${neutralizeUntrustedDelimiters(other?.displayName ?? otherId)}(${outgoing ? '指向对方' : '来自对方'}) | ${status} | 置信度 ${r.confidence}` +
              (r.factId ? ` | 溯源 ${r.factId}` : '') +
              windowSeg,
          )
        }
        if (touched.length > MAX_RELATION_LINES) {
          lines.push(`> 关系较多, 只展示了前 ${MAX_RELATION_LINES} 条。`)
        }
        if (ent.sourceIds.length > 0) {
          const shown = ent.sourceIds.slice(0, MAX_SOURCE_IDS)
          lines.push(`- 溯源记忆 id: ${shown.join(', ')}${ent.sourceIds.length > shown.length ? ' …' : ''}(可用 memory_read 取全文)`)
        }
        // as-of 模式: 先按当时有效性过滤(左闭右开)再遍历; includeInvalidated 时全图遍历
        const hoodRelations = asOf !== null && !includeInvalidated ? relationsValidAt(relations, asOf) : relations
        const hood = neighborhood(hoodRelations, ent.id, hops, asOf !== null ? false : !includeInvalidated)
        const neighNames = Array.from(hood)
          .filter((id) => id !== ent.id)
          .slice(0, MAX_NEIGHBOR_NAMES)
          .map((id) => byId.get(id)?.displayName ?? id)
        if (neighNames.length > 0) {
          lines.push(`- ${hops} 跳邻居(${hood.size - 1} 个): ${neighNames.map((n) => neutralizeUntrustedDelimiters(n)).join(', ')}`)
        }
        lines.push('')
      }
      if (hitIds.length > MAX_ENTITY_HITS) {
        lines.push(`> 命中 ${hitIds.length} 个实体, 只展开了前 ${MAX_ENTITY_HITS} 个。请换更具体的实体名再查。`)
      }
      return { ok: true, result: lines.join('\n').trim() }
    } catch (e) {
      this.log.error('[MemoryGraphTool] 图谱查询失败', e)
      // 【inc-228】三态诚实失败(家族统一渲染) —— 查询未完成 ≠ 没有关系
      return { ok: false, result: '', error: buildMemoryToolFailureError('graph', e) }
    }
  }
}
