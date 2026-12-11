/**
 * New World - memory_timeline 工具(inc-211, 时序事实回放的工具面暴露)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 * inc-208 落地了双时间轴事实层(失效而非删除, as-of 可回放) —— 但回放能力
 * 只有召回侧的隐式消费(时效乘性调整), 模型无法显式回答
 * 「这条记忆以前是什么」「某时刻哪些事实成立」。Zep(arXiv:2501.13956)的
 * as-of 检索与 MemGPT(arXiv:2310.08560)的可调用记忆面是同一方向:
 * 时间语义要能被模型主动查询, 而不是只影响排序。
 *
 * 【查询语义】
 *   · memoryId → 该来源记忆派生的全部时序事实(含已失效 —— as-of 回放的数据基础);
 *   · 可选 at(时间戳 ms) → 标记「该时刻哪些事实成立」(知识时间轴左闭右开,
 *     validFrom null 按 observedAt 处理 —— 与内核区间代数同一口径)。
 *
 * 【不可信内容纪律】
 * 事实正文来自用户记忆(强标记状态记忆) —— 攻击者可写面同 memory_read:
 * 回显前 neutralizeUntrustedDelimiters 中和。
 */
import { LogManager } from '../../core/LogManager'
import { TemporalFactStore } from '../../hermes/TemporalFactStore'
import { parseReferenceTime } from '../../hermes/TemporalGraph'
import { buildMemoryToolFailureError } from '../../hermes/MemorySearchHealth'
import type { TemporalFact } from '../../hermes/TemporalGraph'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'
import { neutralizeUntrustedDelimiters } from './untrustedContent'

export const MemoryTimelineToolMetadata = {
  name: 'memory_timeline',
  description:
    '查询一条记忆的时序事实 —— 它什么时候成立、什么时候被取代失效。' +
    '输入记忆 id(取自记忆索引), 返回派生的状态事实与时间状态; ' +
    '可指定时间戳回放「某时刻哪些事实成立」(毫秒时间戳或 ISO-8601 字符串, 与 memory_graph asOf 统一解析口径)。含已失效事实(as-of 回放)。只读, 无副作用。',
  parametersJson: {
    type: 'object',
    properties: {
      memoryId: {
        type: 'string',
        description: '记忆 id(取自记忆索引)',
      },
      at: {
        type: 'number',
        description: '可选: 回放时刻 —— 毫秒时间戳; 亦接受 ISO-8601 时间字符串(运行时); 给定后标记每条事实在该时刻是否成立',
      },
    },
    required: ['memoryId'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'memory',
}

/** 单次最多输出的事实条数 */
const MAX_FACTS = 20
const MAX_MEMORY_ID_LEN = 200

/** 知识时间轴成员判定(左闭右开; validFrom null 按 observedAt —— 与内核同口径) */
function factValidAt(fact: TemporalFact, at: number): boolean {
  const from = fact.validFrom ?? fact.observedAt
  if (from > at) return false
  return fact.validUntil === null || fact.validUntil > at
}

function fmt(ts: number | null): string {
  return ts === null ? '—' : new Date(ts).toLocaleString('zh-CN')
}

export class MemoryTimelineTool implements PiPiTool {
  metadata = MemoryTimelineToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const memoryId = typeof args.memoryId === 'string' ? args.memoryId.trim() : ''
    if (!memoryId) return { ok: false, result: '', error: '缺少参数 memoryId(记忆 id)' }
    if (memoryId.length > MAX_MEMORY_ID_LEN) {
      return { ok: false, result: '', error: `memoryId 超过 ${MAX_MEMORY_ID_LEN} 字` }
    }
    // inc-222: at 解析收口内核 parseReferenceTime(毫秒时间戳/数字字符串/ISO-8601, 与 memory_graph asOf 统一口径);
    // 非法值明确报错(显式失败优于静默忽略, 与 memory_graph 同纪律)。
    let at: number | null = null
    if (args.at !== undefined && args.at !== null) {
      const parsed = parseReferenceTime(args.at)
      if (!parsed.ok) {
        return { ok: false, result: '', error: 'at 无法解析为时间(支持毫秒时间戳或 ISO-8601 字符串)' }
      }
      at = parsed.value
    }

    try {
      const tf = TemporalFactStore.getInstance()
      const facts = tf.factsForSource(memoryId)
      if (facts.length === 0) {
        // 【如实报告】区分「没有时序事实」与「记忆不存在」—— 只有强状态标记记忆才登记事实
        return {
          ok: false,
          result: '',
          error: `记忆 ${memoryId} 没有时序事实 —— 只有命中强状态标记(改为/换用/不再/现在…/currently…)的记忆才登记为状态事实。`,
        }
      }
      const sorted = [...facts].sort((a, b) => (a.validFrom ?? a.observedAt) - (b.validFrom ?? b.observedAt))
      const shown = sorted.slice(0, MAX_FACTS)
      const lines: string[] = []
      for (const f of shown) {
        const status = f.invalidatedAt !== null ? '已废止' : f.validUntil !== null ? '已失效(被取代)' : '当前有效'
        const atMark = at !== null ? (factValidAt(f, at) ? ' [该时刻成立]' : ' [该时刻不成立]') : ''
        lines.push(
          `- ${status}${atMark}: ${neutralizeUntrustedDelimiters(f.value)} | 知识有效 ${fmt(f.validFrom)} → ${fmt(f.validUntil)} | 系统得知 ${fmt(f.observedAt)} | 废止 ${fmt(f.invalidatedAt)}`,
        )
      }
      if (sorted.length > shown.length) {
        lines.push(`> 共 ${sorted.length} 条事实, 只展示了前 ${MAX_FACTS} 条。`)
      }
      return { ok: true, result: lines.join('\n') }
    } catch (e) {
      this.log.error('[MemoryTimelineTool] 时序回放失败', e)
      // 【inc-228】三态诚实失败(家族统一渲染) —— 回放未完成 ≠ 没有时序事实
      return { ok: false, result: '', error: buildMemoryToolFailureError('timeline', e) }
    }
  }
}
