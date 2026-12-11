/**
 * New World - memory_search 工具(inc-223, 模型主动记忆搜索工具面)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 * 记忆索引(renderMemoryIndex)只呈现活跃链选出的少量条目, memory_read 又只能
 * 按 id 取全文 —— 模型没有「按关键词主动搜索记忆库」的手段。用户说
 * 「你还记得那件事吗」、话题切到新领域、或更新前需要先找到既有记忆时,
 * 模型只能靠当前上下文里的记忆作答。openclaw recall-protocol 把 memory_search
 * 列为补充上下文的第一工具(引用未覆盖内容/话题转移/「do you remember」时
 * 主动搜索);MemGPT(arXiv:2310.08560)的可调用记忆面与 Mem0 search() 面同谱系:
 * 搜索能力要能被模型主动调用, 而不是只做召回侧的隐式排序调整。
 *
 * 【对标融合(openclaw recall-protocol + 学术取优)】
 *   · 查询纪律: description 引导模型写关键词查询 —— 提炼专有名词/信号词,
 *     桥接存储语言(记忆是第三人称事实陈述), 不传口语原句/疑问句/代词;
 *   · 摘要菜单: 只回片段定位 + id, 全文走 memory_read(渐进披露; token 经济
 *     同 arXiv:2603.13017 「可检索层保持精简」与 arXiv:2609.05553 EdgeMem
 *     「检索直接返回源证据」的方向 —— 工具面返回证据菜单而非全量正文);
 *   · 如实报告: 0 命中明确说没命中并给下一步建议(换关键词/写入新记忆),
 *     不编造结果; 0 命中是合法结果(搜索发生了, 没有匹配)而非系统错误。
 *
 * 【搜索语义】
 *   · 复用 HermesAdapter.recall(关键词/向量双路 + 时序条件化 inc-220/221/222),
 *     工具层只做参数校验、上限纪律、摘要渲染与不可信内容中和;
 *   · referenceDate 收口内核 parseReferenceTime(与 memory_graph asOf /
 *     memory_timeline at 统一口径, inc-222)。工具层严格报错, 适配层防御式
 *     按缺位处理 —— 两层语义: 工具入参错误必须被模型看见, 召回主链不因
 *     参数错误失败。
 *
 * 【结构性时间窗过滤(inc-224)】
 * openclaw 生态实取: 平台工具 schema(query/maxResults/minScore/corpus, additionalProperties:false)
 * 本身不含 filters —— filters DSL(created_at gte/lte + categories + 运算符)在 mem0 仓库随附的
 * openclaw memory-triage 技能协议里, 指向 mem0 search API; mem0 OSS get_all 另有 start_date/end_date。
 * 两个基准的公共交集 = created_at 时间窗, 本轮落地 timeFrom/timeTo(闭区间, 候选层收口 ——
 * 检索时约束而非输出后修剪); 完整运算符 DSL/minScore/categories 评估后不做(无用户面元数据字段
 * 可过滤, 关键词路无分数门, openclaw 平台自身也未暴露 —— 详见调研报告)。
 *
 * 【诚实失败分类(inc-227)】
 * openclaw tools.shared.ts 实取: buildMemorySearchUnavailableResult 返回三态结构化结果
 * (error + warning + action + unavailable 标志), 分类法按规范错误码/配额正则/deadline 归属/
 * 默认逐级回落; search-deadline.ts 归属纪律 —— 「是不是自己的超时」由对象归属判定而非消息文本。
 * 本项目运行时对失败工具只渲染 `Error: {error}` 单通道, 三态文本由 MemorySearchHealth 承载:
 * 类别/原因/建议动作/原始错误 + 「搜索未完成 ≠ 空结果」声明。另有超越 openclaw 的降级诚实:
 * 嵌入服务静默回落(EmbeddingService M3 决策)在时间窗内向模型披露「本次结果以字面匹配为主」。
 *
 * 【不可信内容纪律】
 * 记忆正文是模型可写向量(攻击者可写面, 与 memory_read/深度记忆查询同威胁
 * 模型): 摘要回显经 oneLineUntrustedField 语义(定界符中和 + 空白折叠单行) ——
 * 既防伪造块边界, 防换行破坏菜单行形态。只中和不套语义包装块(记忆是助手
 * 自身持久上下文, 与 memory_read 同口径)。
 */
import { LogManager } from '../../core/LogManager'
import { HermesAdapter } from '../../hermes/HermesAdapter'
import type { AdapterRecallOptions } from '../../hermes/HermesAdapter'
import { parseReferenceTime } from '../../hermes/TemporalGraph'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'
import { neutralizeUntrustedDelimiters } from './untrustedContent'
import { buildMemoryToolFailureError, getRecentEmbeddingDegradation } from '../../hermes/MemorySearchHealth'

export const MemorySearchToolMetadata = {
  name: 'memory_search',
  description:
    '按关键词主动搜索长期记忆库 —— 返回摘要菜单(id/时间/片段), 完整内容用 memory_read 按 id 取。' +
    '何时用: 用户引用记忆索引未覆盖的内容、话题切到新领域、用户问「你还记得/之前说过」、或更新记忆前需要先找到既有记忆。' +
    '查询写法: 提炼专有名词/技术术语/具体细节, 组合成 3-6 个关键词(记忆是第三人称事实陈述, 桥接存储语言, 如「周报 格式 偏好」); ' +
    '不要传口语原句、疑问句或代词。' +
    '时间窗: 用户消息含时间线索(上周/最近/一月份)或新近性偏好(最新/目前)时, 传 timeFrom/timeTo 收口' +
    '(闭区间, 毫秒时间戳或 ISO-8601 字符串; 当前时间见系统提示「时间上下文」段); 无时间信号不要传 —— 查询处理语义相关, 过滤处理结构约束。只读, 无副作用。',
  parametersJson: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '搜索关键词: 3-6 个专有名词/信号词/领域术语, 不用问号与代词(如「报告 格式 偏好 样式」)',
      },
      topK: {
        type: 'number',
        description: '可选: 返回条数(默认 5, 最多 10)',
      },
      referenceDate: {
        type: 'number',
        description: '可选: 参考时刻 —— 毫秒时间戳; 亦接受 ISO-8601 时间字符串(运行时)。给定后时效状态锚定到该时刻(如「当时是什么情况」)',
      },
      timeFrom: {
        type: 'number',
        description: '可选: 时间窗起点(含) —— 毫秒时间戳; 亦接受 ISO-8601 时间字符串或 YYYY-MM-DD 日期(运行时)。与 timeTo 组成闭区间, 只搜该范围内创建的记忆',
      },
      timeTo: {
        type: 'number',
        description: '可选: 时间窗终点(含) —— 毫秒时间戳; 亦接受 ISO-8601 时间字符串或 YYYY-MM-DD 日期(运行时)。单独给定 = 只搜该时刻之前创建的记忆',
      },
    },
    required: ['query'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'memory',
}

/** query 长度上限(关键词查询应精简; 图工具 50 字面向实体名, 搜索查询略宽) */
const MAX_QUERY_LEN = 200
/** 返回条数默认/上限(渐进披露: 摘要只用于定位, 上限防提示膨胀) */
const DEFAULT_TOPK = 5
const MAX_TOPK = 10
/** 摘要截断长度(菜单式输出, 全文走 memory_read) */
const SNIPPET_LEN = 120
/** 【inc-227】降级披露时间窗 —— 嵌入回落事件在此窗口内向模型披露(见 MemorySearchHealth) */
const DEGRADATION_NOTICE_WINDOW_MS = 10 * 60_000

export class MemorySearchTool implements PiPiTool {
  metadata = MemorySearchToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) return { ok: false, result: '', error: '缺少参数 query(搜索关键词)' }
    if (query.length > MAX_QUERY_LEN) {
      return { ok: false, result: '', error: `query 超过 ${MAX_QUERY_LEN} 字, 请提炼为 3-6 个关键词(专有名词/信号词, 去掉口语)` }
    }
    // topK 防御式收敛: 非数字/非法值回落默认, 有效值夹到 [1, MAX_TOPK](上限纪律同源渐进披露)
    let topK = DEFAULT_TOPK
    if (typeof args.topK === 'number' && Number.isFinite(args.topK)) {
      topK = Math.min(Math.max(Math.floor(args.topK), 1), MAX_TOPK)
    }
    // inc-222 统一口径: referenceDate 收口内核 parseReferenceTime(与 memory_graph asOf /
    // memory_timeline at 同解析器); 非法值工具层显式报错(显式失败优于静默忽略)。
    let referenceDate: number | undefined
    if (args.referenceDate !== undefined && args.referenceDate !== null) {
      const raw = args.referenceDate
      const parsed = parseReferenceTime(raw)
      if (!parsed.ok) {
        if (parsed.reason === 'type') {
          return { ok: false, result: '', error: 'referenceDate 参数类型不支持: 只接受毫秒时间戳或 ISO-8601 时间字符串' }
        }
        if (parsed.reason === 'range') {
          return { ok: false, result: '', error: 'referenceDate 超出可表示的时间范围(±1e8 天)' }
        }
        return { ok: false, result: '', error: `referenceDate 无法解析为时间: ${String(raw).slice(0, 60)} (支持毫秒时间戳或 ISO-8601 时间字符串)` }
      }
      referenceDate = parsed.value
    }
    // 【inc-224】时间窗(结构性过滤) —— openclaw filters created_at gte/lte / mem0 start_date/end_date 等价语义;
    // parseReferenceTime 同口径(inc-222 统一); 倒挂窗显式报错(调用方是模型, 参数错误必须被看见)。
    let timeFrom: number | undefined
    if (args.timeFrom !== undefined && args.timeFrom !== null) {
      const raw = args.timeFrom
      const parsed = parseReferenceTime(raw)
      if (!parsed.ok) {
        if (parsed.reason === 'type') {
          return { ok: false, result: '', error: 'timeFrom 参数类型不支持: 只接受毫秒时间戳或 ISO-8601 时间字符串' }
        }
        if (parsed.reason === 'range') {
          return { ok: false, result: '', error: 'timeFrom 超出可表示的时间范围(±1e8 天)' }
        }
        return { ok: false, result: '', error: `timeFrom 无法解析为时间: ${String(raw).slice(0, 60)} (支持毫秒时间戳或 ISO-8601 时间字符串)` }
      }
      timeFrom = parsed.value
    }
    let timeTo: number | undefined
    if (args.timeTo !== undefined && args.timeTo !== null) {
      const raw = args.timeTo
      const parsed = parseReferenceTime(raw)
      if (!parsed.ok) {
        if (parsed.reason === 'type') {
          return { ok: false, result: '', error: 'timeTo 参数类型不支持: 只接受毫秒时间戳或 ISO-8601 时间字符串' }
        }
        if (parsed.reason === 'range') {
          return { ok: false, result: '', error: 'timeTo 超出可表示的时间范围(±1e8 天)' }
        }
        return { ok: false, result: '', error: `timeTo 无法解析为时间: ${String(raw).slice(0, 60)} (支持毫秒时间戳或 ISO-8601 时间字符串)` }
      }
      timeTo = parsed.value
    }
    if (timeFrom !== undefined && timeTo !== undefined && timeFrom > timeTo) {
      return { ok: false, result: '', error: 'timeFrom 晚于 timeTo(时间窗倒挂)' }
    }

    try {
      const adapter = HermesAdapter.getInstance()
      // 【inc-224】时间窗经 AdapterRecallOptions 透传(候选层收口, 关键词/向量两路同约束)
      const recallOpts: AdapterRecallOptions = { topK }
      if (referenceDate !== undefined) recallOpts.referenceDate = referenceDate
      if (timeFrom !== undefined) recallOpts.timeFrom = timeFrom
      if (timeTo !== undefined) recallOpts.timeTo = timeTo
      const hits = await adapter.recall(query, recallOpts)
      // 【inc-227】降级诚实 —— 嵌入服务在时间窗内发生过静默回落时, 结果以字面匹配为主, 如实披露。
      const degraded = getRecentEmbeddingDegradation(DEGRADATION_NOTICE_WINDOW_MS)
      const degradedNote = degraded
        ? `\n注意: 语义搜索路当前降级 —— 嵌入服务近期调用失败(原因: ${degraded.reason}), 本次结果以字面匹配为主, 语义相关性可能受限。`
        : ''
      if (hits.length === 0) {
        // 【如实报告】0 命中是合法结果(搜索发生了, 没有匹配)而非系统错误 —— ok:true 但
        // 如实说明, 并给模型下一步建议(换关键词再查/写入新记忆), 不编造结果。
        return {
          ok: true,
          result:
            '未命中与该查询相关的记忆。下一步建议: ① 换一个角度再查(不同的实体/概念) —— 同一查询的改写版本大概率同样无结果; ' +
            '② 如给定过时间窗(timeFrom/timeTo), 可放宽或去掉后重试; ③ 如果这是新信息, 用 memory_write 写入长期记忆。' + degradedNote,
        }
      }
      const lines: string[] = [`命中 ${hits.length} 条相关记忆(按相关性排序):`]
      hits.forEach((m, i) => {
        const score = typeof m.score === 'number' && Number.isFinite(m.score) ? ` | 相关性 ${m.score.toFixed(2)}` : ''
        // 【不可信内容纪律】记忆正文是模型可写向量: 空白折叠单行 + 定界符中和
        // (inc-190 家族, 与 memory_read 回显同口径, 守卫见 untrustedContent.ts)
        const oneLine = m.content.replace(/\s+/g, ' ')
        const snippet = neutralizeUntrustedDelimiters(oneLine).slice(0, SNIPPET_LEN)
        const ellipsis = oneLine.length > SNIPPET_LEN ? '…' : ''
        lines.push(`- [${i + 1}] ${m.id} | ${new Date(m.createdAt).toLocaleString('zh-CN')}${score} | ${snippet}${ellipsis}`)
      })
      lines.push('> 摘要仅用于定位。需要某条完整内容时，用 `memory_read` 传对应 id。')
      return { ok: true, result: lines.join('\n') + degradedNote }
    } catch (e) {
      this.log.error('[MemorySearchTool] 记忆搜索失败', e)
      // 【inc-227】诚实失败分类(openclaw unavailable/warning/action 三态等价) —— 模型拿到
      // 类别/原因/动作/原始原因的结构化披露, 且明确「搜索未完成 ≠ 空结果」, 防止无据断言。
      return { ok: false, result: '', error: buildMemoryToolFailureError('search', e) }
    }
  }
}
