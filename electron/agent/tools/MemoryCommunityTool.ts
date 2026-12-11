/**
 * New World - memory_community 工具(inc-211, 社区摘要的工具面暴露)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 * inc-210 落地了 GraphRAG 式社区层(确定性社区检测 + LLM 社区摘要) ——
 * 但摘要只有存储没有消费面。全局性问题(「这些实体分属哪些主题」「这一簇在讲什么」)
 * 是 GraphRAG 论文(arXiv:2404.16130)定义的社区层价值所在: 模型应能主动调阅,
 * 而不是等召回碰运气。MemGPT(arXiv:2310.08560): 记忆能力必须成为可调用工具面。
 *
 * 【查询语义】
 *   · 给实体名 → 该实体参与的社区摘要(成员反查, 按最近更新排序);
 *   · 不给实体名 → 列出最近更新的社区摘要(探索模式)。
 * 单次上限 5 条(渐进披露同源: 防灌满上下文)。
 *
 * 【不可信内容纪律】
 * 标题/摘要由 LLM 从用户内容归纳 —— 攻击者可写面同 memory 内容:
 * 回显前一律 neutralizeUntrustedDelimiters 中和。
 */
import { LogManager } from '../../core/LogManager'
import { CommunityStore } from '../../hermes/CommunityStore'
import { EntityGraphStore } from '../../hermes/EntityGraphStore'
import { detectQueryEntities } from '../../hermes/EntityGraph'
import { buildMemoryToolFailureError } from '../../hermes/MemorySearchHealth'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'
import { neutralizeUntrustedDelimiters } from './untrustedContent'

export const MemoryCommunityToolMetadata = {
  name: 'memory_community',
  description:
    '查询记忆中的社区摘要 —— 这些实体分属哪些主题簇, 每一簇在讲什么。' +
    '给实体名查它参与的社区摘要; 不给实体名则列出最近更新的社区摘要。' +
    '社区摘要由系统从实体图谱在空闲时生成。只读, 无副作用。',
  parametersJson: {
    type: 'object',
    properties: {
      entity: {
        type: 'string',
        description: '实体名(可选; 不给则列出最近更新的社区摘要)',
      },
      limit: {
        type: 'number',
        description: '最多返回的摘要条数(默认 3, 最多 5)',
      },
    },
    required: [],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'memory',
}

/** 单次最多返回的摘要条数(防灌满上下文) */
const MAX_SUMMARIES = 5
/** 每条摘要最多展示的示例成员名数 */
const MAX_MEMBER_NAMES = 10

export class MemoryCommunityTool implements PiPiTool {
  metadata = MemoryCommunityToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const entity = typeof args.entity === 'string' ? args.entity.trim() : ''
    const limitRaw = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 3
    const limit = Math.min(MAX_SUMMARIES, Math.max(1, limitRaw))

    try {
      const cs = CommunityStore.getInstance()
      const records = cs.snapshot()
      if (records.length === 0) {
        return {
          ok: false,
          result: '',
          error: '还没有社区摘要 —— 社区摘要由系统在空闲时从实体图谱生成(需要图谱已有实体 + 可用的 LLM 配置)。',
        }
      }
      let matched = records
      let note = ''
      if (entity) {
        const egs = EntityGraphStore.getInstance()
        const entities = egs.entitiesSnapshot()
        const hitIds = detectQueryEntities(entity, entities)
        if (hitIds.length === 0) {
          return {
            ok: false,
            result: '',
            error: `没有命中「${entity}」相关的实体, 无法反查社区。可先用 memory_graph 查看图谱里有哪些实体。`,
          }
        }
        const seen = new Set<string>()
        const byId = new Map<string, (typeof records)[number]>()
        for (const hid of hitIds) {
          for (const rec of cs.findByEntityId(hid)) {
            if (!seen.has(rec.id)) {
              seen.add(rec.id)
              byId.set(rec.id, rec)
            }
          }
        }
        matched = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt)
        if (matched.length === 0) {
          return {
            ok: false,
            result: '',
            error: `实体「${entity}」还没有被任何社区摘要收录(图谱或社区构建尚未覆盖到它)。可先用 memory_graph 查看该实体的关系。`,
          }
        }
      } else {
        matched = [...records].sort((a, b) => b.updatedAt - a.updatedAt)
      }

      const egs = EntityGraphStore.getInstance()
      const entById = new Map(egs.entitiesSnapshot().map((e) => [e.id, e]))
      const shown = matched.slice(0, limit)
      const lines: string[] = []
      for (const rec of shown) {
        lines.push(`### 社区: ${neutralizeUntrustedDelimiters(rec.title)}(${rec.memberIds.length} 个成员, 更新于 ${new Date(rec.updatedAt).toLocaleString('zh-CN')})`)
        lines.push(neutralizeUntrustedDelimiters(rec.summary))
        const memberNames = rec.memberIds
          .slice(0, MAX_MEMBER_NAMES)
          .map((id) => entById.get(id)?.displayName ?? id)
        if (memberNames.length > 0) {
          lines.push(`成员(至多 ${MAX_MEMBER_NAMES} 个示例): ${memberNames.map((n) => neutralizeUntrustedDelimiters(n)).join(', ')}`)
        }
        lines.push('')
      }
      if (matched.length > shown.length) {
        note = `> 共 ${matched.length} 条匹配, 只展示了前 ${shown.length} 条。`
        lines.push(note)
      }
      return { ok: true, result: lines.join('\n').trim() }
    } catch (e) {
      this.log.error('[MemoryCommunityTool] 社区摘要查询失败', e)
      // 【inc-228】三态诚实失败(家族统一渲染) —— 查询未完成 ≠ 没有社区摘要
      return { ok: false, result: '', error: buildMemoryToolFailureError('community', e) }
    }
  }
}
