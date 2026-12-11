/**
 * New World — 学习闭环长周期验收规则化(P0-4)
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * P0-4 的验收口径:"继续用固定长周期任务集证明真向量检索、失败反馈、技能自改进
 * 和跨模型稳定性,不能把当前窄任务证据外推到全部学习能力。"
 * 此前学习闭环的验收靠人工阅读基准 JSON(learning-benefit-benchmark.json),
 * 没有机器可评估的判定规则 —— 过与不过、证据够不够全凭口径,漂移不可避免。
 *
 * 【本模块定位 —— 纯判定规则,零依赖】
 *   - 无 fs、无网络、无 Electron、无 LLM:只做「证据进 → 判定出」。
 *   - 证据由 runner / 测试采集(真实 Ollama 检索、真实 AcceptanceLog、夹具注入),
 *     本模块只做规则化判定。
 *   - 完全可离线单测(见 tests/unit/long-cycle-acceptance.test.ts)。
 *
 * 【四个维度(对应 P0-4 的四项证据要求)】
 *   1. vector_recall    —— 真向量检索:真嵌入后端 + 改写查询召回 + 词面基线对照
 *   2. failure_feedback —— 失败反馈:失败分类正确性 + 接受度信号记录 + 证据链消费
 *   3. skill_improvement —— 技能自改进:改进前后配对任务 + 版本递增 + 改进说明引用失败证据
 *   4. cross_model      —— 跨模型稳定性:多模型通过率差在容忍内
 *
 * 【口径诚实(继承 SkillEffectivenessTracker / TaskGrader 的纪律)】
 *   - 判定三值:pass / fail / insufficient_evidence。证据不足不算失败,但也绝不算通过。
 *   - overall 取四维合取:任一 fail → 总体 fail;无 fail 但任一 insufficient →
 *     总体 insufficient_evidence。即:四个维度没有全部被证明,就不给「通过」结论 ——
 *     这正是「不能把窄任务证据外推」的规则化落实。
 *   - 报告恒带 caveats(口径限制),机器可读,不靠人解读。
 */

/** P0-4 的四个证据维度 */
export type LongCycleDimension =
  | 'vector_recall'
  | 'failure_feedback'
  | 'skill_improvement'
  | 'cross_model'

/** 三值判定:通过 / 失败 / 证据不足 */
export type DimensionVerdict = 'pass' | 'fail' | 'insufficient_evidence'

/** 单条规则的判定结果。passed=null 表示证据不足以判定(≠ 失败) */
export interface RuleCheck {
  /** 规则 id(机器可读,如 recall.at_k) */
  rule: string
  /** true/false = 判定;null = 证据不足以判定 */
  passed: boolean | null
  /** 人类可读说明(判了什么、为什么判不了) */
  detail: string
  /** 规则关联的指标值(如成功率 / 差值) */
  metric?: number
}

export interface DimensionResult {
  dimension: LongCycleDimension
  verdict: DimensionVerdict
  checks: RuleCheck[]
  /** 判定理由(先列失败规则,再列证据不足项) */
  reasons: string[]
}

/** 汇总单维判定:有失败即 fail;无失败但有判不了即 insufficient_evidence */
function finalizeDimension(dimension: LongCycleDimension, checks: RuleCheck[]): DimensionResult {
  const failed = checks.filter(c => c.passed === false)
  const undecidable = checks.filter(c => c.passed === null)
  let verdict: DimensionVerdict
  if (failed.length > 0) verdict = 'fail'
  else if (undecidable.length > 0) verdict = 'insufficient_evidence'
  else verdict = 'pass'
  const reasons = [
    ...failed.map(c => `${c.rule}: ${c.detail}`),
    ...undecidable.map(c => `${c.rule}: ${c.detail}`),
  ]
  return { dimension, verdict, checks, reasons }
}

// ══════════════════════════════════════════════
// D1 vector_recall —— 真向量检索
// ══════════════════════════════════════════════

export interface VectorProbeEvidence {
  /** 嵌入后端是否可达 */
  reachable: boolean
  /** 是否真向量(stub-deterministic 伪向量为 false) */
  realVectors: boolean
  /** 语义自检(相近文本是否比无关文本更相似);null = 未做自检 */
  meaningful: boolean | null
  model?: string
  dimension?: number
}

export interface RecallQueryEvidence {
  queryId: string
  targetId: string
  /** 向量路返回的 id(按名次序) */
  vectorIds: string[]
  /** 词面基线路返回的 id(按名次序);缺失 = 该查询未测基线 */
  lexicalIds?: string[]
}

export interface VectorRecallThresholds {
  /** top-k 取前几名 */
  k: number
  /** top-k 内命中目标的最低成功率 */
  recallAtK: number
  /** 「向量成功率 − 词面成功率」的最小差值(证明增益来自向量路而非查询集本身简单) */
  lexicalGap: number
}

export interface VectorRecallEvidence {
  probe: VectorProbeEvidence | null
  queries: RecallQueryEvidence[]
  thresholds: VectorRecallThresholds
}

export function evaluateVectorRecall(evidence: VectorRecallEvidence): DimensionResult {
  const checks: RuleCheck[] = []
  const { probe, queries, thresholds } = evidence

  // R1 后端可达
  if (!probe) {
    checks.push({ rule: 'probe.backend', passed: null, detail: '缺探测证据,无法判定后端可达性' })
  } else if (!probe.reachable) {
    checks.push({ rule: 'probe.backend', passed: false, detail: '嵌入后端不可达' })
  } else {
    checks.push({ rule: 'probe.backend', passed: true, detail: '嵌入后端可达' })
  }

  if (probe) {
    // R2 真向量(stub 伪向量的召回是噪声,直接不满足「真向量检索」口径)
    checks.push(probe.realVectors
      ? { rule: 'probe.real_vectors', passed: true, detail: `真嵌入后端生效${probe.model ? '(' + probe.model + ')' : ''}` }
      : { rule: 'probe.real_vectors', passed: false, detail: '当前为 stub 伪向量 —— 检索无语义,不满足「真向量」口径' })
    // R3 语义自检
    if (probe.meaningful === null) {
      checks.push({ rule: 'probe.semantic_check', passed: null, detail: '未做语义自检,无法判定语义是否成立' })
    } else if (!probe.meaningful) {
      checks.push({ rule: 'probe.semantic_check', passed: false, detail: '语义自检不成立:相近文本并不比无关文本更相似' })
    } else {
      checks.push({ rule: 'probe.semantic_check', passed: true, detail: '语义自检成立:相近文本显著比无关文本更相似' })
    }
  }

  // R4 查询集样本
  if (queries.length === 0) {
    checks.push({ rule: 'queries.sample', passed: null, detail: '查询集为空,无召回证据' })
  } else {
    checks.push({ rule: 'queries.sample', passed: true, detail: `查询集 ${queries.length} 条`, metric: queries.length })
  }

  // R5 recall@k:top-k 内命中目标的比例
  const k = thresholds.k
  const vectorRate = queries.length === 0
    ? null
    : queries.filter(q => q.vectorIds.slice(0, k).includes(q.targetId)).length / queries.length
  if (vectorRate === null) {
    checks.push({ rule: 'recall.at_k', passed: null, detail: `recall@${k} 无查询证据` })
  } else {
    checks.push(vectorRate >= thresholds.recallAtK
      ? { rule: 'recall.at_k', passed: true, detail: `向量 top-${k} 目标命中率 ${(vectorRate * 100).toFixed(1)}% ≥ 门槛 ${(thresholds.recallAtK * 100).toFixed(1)}%`, metric: vectorRate }
      : { rule: 'recall.at_k', passed: false, detail: `向量 top-${k} 目标命中率 ${(vectorRate * 100).toFixed(1)}% < 门槛 ${(thresholds.recallAtK * 100).toFixed(1)}%`, metric: vectorRate })
  }

  // R6 词面基线对照:增益必须来自向量路(词面 2-gram 检索对改写查询应当显著更差)
  if (queries.length === 0) {
    checks.push({ rule: 'recall.lexical_gap', passed: null, detail: '无查询证据,无法做词面基线对照' })
  } else if (!queries.every(q => Array.isArray(q.lexicalIds))) {
    checks.push({ rule: 'recall.lexical_gap', passed: null, detail: '词面基线未全量测量,无法证明增益来自向量路' })
  } else {
    const lexicalRate = queries.filter(q => (q.lexicalIds as string[]).slice(0, k).includes(q.targetId)).length / queries.length
    const gap = (vectorRate as number) - lexicalRate
    checks.push(gap >= thresholds.lexicalGap
      ? { rule: 'recall.lexical_gap', passed: true, detail: `向量成功率比词面基线高 ${gap.toFixed(2)}(门槛 ≥ ${thresholds.lexicalGap})`, metric: gap }
      : { rule: 'recall.lexical_gap', passed: false, detail: `向量成功率仅比词面基线高 ${gap.toFixed(2)}(门槛 ≥ ${thresholds.lexicalGap}),无法证明语义增益`, metric: gap })
  }

  return finalizeDimension('vector_recall', checks)
}

// ══════════════════════════════════════════════
// D2 failure_feedback —— 失败反馈
// ══════════════════════════════════════════════

export interface FailureClassificationEvidence {
  caseId: string
  expectedType: string
  actualType: string
}

export interface AcceptanceSignalEvidence {
  caseId: string
  expectedVerdict: string
  recordedVerdict: string | null
  reasonPresent: boolean
}

export interface FailureFeedbackThresholds {
  /** 失败分类正确率门槛 */
  minClassificationRate: number
  /** 接受度信号记录完整率门槛 */
  minSignalRecordedRate: number
}

export interface FailureFeedbackEvidence {
  classification: FailureClassificationEvidence[]
  signals: AcceptanceSignalEvidence[]
  /** 消费链验证(失败信号是否经生产原语进入学习证据链:v1 口径 = 轨迹观察账本 + 效果统计);null = 未验证 */
  consumptionObserved: boolean | null
  consumptionDetail?: string
  thresholds: FailureFeedbackThresholds
}

export function evaluateFailureFeedback(evidence: FailureFeedbackEvidence): DimensionResult {
  const checks: RuleCheck[] = []
  const { classification, signals, consumptionObserved, thresholds } = evidence

  if (classification.length === 0) {
    checks.push({ rule: 'classification.sample', passed: null, detail: '无失败注入用例' })
  } else {
    const rate = classification.filter(c => c.expectedType === c.actualType).length / classification.length
    checks.push(rate >= thresholds.minClassificationRate
      ? { rule: 'classification.rate', passed: true, detail: `失败分类正确率 ${(rate * 100).toFixed(1)}% ≥ 门槛 ${(thresholds.minClassificationRate * 100).toFixed(1)}%`, metric: rate }
      : { rule: 'classification.rate', passed: false, detail: `失败分类正确率 ${(rate * 100).toFixed(1)}% < 门槛 ${(thresholds.minClassificationRate * 100).toFixed(1)}%`, metric: rate })
  }

  if (signals.length === 0) {
    checks.push({ rule: 'signals.sample', passed: null, detail: '无接受度信号注入用例' })
  } else {
    const recorded = signals.filter(s => s.recordedVerdict !== null && s.recordedVerdict === s.expectedVerdict && s.reasonPresent).length
    const rate = recorded / signals.length
    checks.push(rate >= thresholds.minSignalRecordedRate
      ? { rule: 'signals.recorded', passed: true, detail: `接受度信号记录完整率 ${(rate * 100).toFixed(1)}% ≥ 门槛 ${(thresholds.minSignalRecordedRate * 100).toFixed(1)}%`, metric: rate }
      : { rule: 'signals.recorded', passed: false, detail: `接受度信号记录完整率 ${(rate * 100).toFixed(1)}% < 门槛 ${(thresholds.minSignalRecordedRate * 100).toFixed(1)}%`, metric: rate })
  }

  if (consumptionObserved === null) {
    checks.push({ rule: 'consumption.chain', passed: null, detail: '消费链未验证 —— 失败信号尚未确认进入学习证据链(轨迹观察账本 + 效果统计)' })
  } else if (consumptionObserved === false) {
    checks.push({ rule: 'consumption.chain', passed: false, detail: '消费链验证失败:失败信号未进入学习证据链(轨迹观察账本 + 效果统计)' })
  } else {
    checks.push({ rule: 'consumption.chain', passed: true, detail: '消费链已观测:失败信号进入学习证据链(轨迹观察账本 + 效果统计)' })
  }

  return finalizeDimension('failure_feedback', checks)
}

// ══════════════════════════════════════════════
// D3 skill_improvement —— 技能自改进
// ══════════════════════════════════════════════

export interface SkillImprovementPair {
  taskId: string
  baselinePassed: boolean
  improvedPassed: boolean
}

export interface SkillImprovementThresholds {
  /** 最少配对任务数(低于此不下改进结论) */
  minPairedTasks: number
  /** 改进后任务通过率门槛 */
  minPostPassRate: number
  /** 是否要求改进说明引用失败证据 */
  requireNoteCitation: boolean
}

export interface SkillImprovementEvidence {
  pairs: SkillImprovementPair[]
  /** 改进是否产生了版本递增;null = 无证据 */
  versionIncremented: boolean | null
  /** 改进说明是否存在 */
  notePresent: boolean | null
  /** 改进说明是否引用失败证据(失败用例 id) */
  noteCitesFailureCase: boolean | null
  thresholds: SkillImprovementThresholds
}

export function evaluateSkillImprovement(evidence: SkillImprovementEvidence): DimensionResult {
  const checks: RuleCheck[] = []
  const { pairs, versionIncremented, notePresent, noteCitesFailureCase, thresholds } = evidence

  if (pairs.length < thresholds.minPairedTasks) {
    checks.push({ rule: 'pairs.sample', passed: null, detail: `配对任务 ${pairs.length} 个 < 最小样本 ${thresholds.minPairedTasks} 个,不足以下改进结论` })
  } else {
    checks.push({ rule: 'pairs.sample', passed: true, detail: `配对任务 ${pairs.length} 个 ≥ 最小样本 ${thresholds.minPairedTasks} 个`, metric: pairs.length })
  }

  if (pairs.length === 0) {
    checks.push({ rule: 'improvement.post_pass_rate', passed: null, detail: '无配对任务证据' })
  } else {
    const rate = pairs.filter(p => p.improvedPassed).length / pairs.length
    checks.push(rate >= thresholds.minPostPassRate
      ? { rule: 'improvement.post_pass_rate', passed: true, detail: `改进后通过率 ${(rate * 100).toFixed(1)}% ≥ 门槛 ${(thresholds.minPostPassRate * 100).toFixed(1)}%`, metric: rate }
      : { rule: 'improvement.post_pass_rate', passed: false, detail: `改进后通过率 ${(rate * 100).toFixed(1)}% < 门槛 ${(thresholds.minPostPassRate * 100).toFixed(1)}%`, metric: rate })
  }

  if (versionIncremented === null) {
    checks.push({ rule: 'version.incremented', passed: null, detail: '版本递增证据缺失' })
  } else if (!versionIncremented) {
    checks.push({ rule: 'version.incremented', passed: false, detail: '改进未产生版本递增' })
  } else {
    checks.push({ rule: 'version.incremented', passed: true, detail: '改进版本已递增' })
  }

  if (thresholds.requireNoteCitation) {
    if (notePresent === false) {
      checks.push({ rule: 'note.citation', passed: false, detail: '改进说明缺失' })
    } else if (noteCitesFailureCase === null) {
      checks.push({ rule: 'note.citation', passed: null, detail: '改进说明是否引用失败证据未接线' })
    } else if (!noteCitesFailureCase) {
      checks.push({ rule: 'note.citation', passed: false, detail: '改进说明未引用失败证据 —— 无法证明改进由反馈驱动' })
    } else {
      checks.push({ rule: 'note.citation', passed: true, detail: '改进说明已引用失败证据' })
    }
  }

  return finalizeDimension('skill_improvement', checks)
}

// ══════════════════════════════════════════════
// D4 cross_model —— 跨模型稳定性
// ══════════════════════════════════════════════

export interface CrossModelTaskResult {
  taskId: string
  passed: boolean
}

export interface CrossModelEvidence {
  models: Array<{ model: string; results: CrossModelTaskResult[] }>
  thresholds: { minModels: number; maxRateDelta: number }
}

export function evaluateCrossModel(evidence: CrossModelEvidence): DimensionResult {
  const checks: RuleCheck[] = []
  const sampled = evidence.models.filter(m => m.results.length > 0)
  const rates = sampled.map(m => m.results.filter(r => r.passed).length / m.results.length)

  if (sampled.length < evidence.thresholds.minModels) {
    checks.push({ rule: 'models.sample', passed: null, detail: `有有效结果的模型 ${sampled.length} 个 < 最少 ${evidence.thresholds.minModels} 个` })
  } else {
    checks.push({ rule: 'models.sample', passed: true, detail: `有有效结果的模型 ${sampled.length} 个`, metric: sampled.length })
  }

  if (rates.length < 2) {
    checks.push({ rule: 'rate.consistency', passed: null, detail: '有效模型不足 2 个,无法判定跨模型稳定性' })
  } else {
    const delta = Math.max(...rates) - Math.min(...rates)
    checks.push(delta <= evidence.thresholds.maxRateDelta
      ? { rule: 'rate.consistency', passed: true, detail: `跨模型通过率差 ${delta.toFixed(2)} ≤ 容忍 ${evidence.thresholds.maxRateDelta}`, metric: delta }
      : { rule: 'rate.consistency', passed: false, detail: `跨模型通过率差 ${delta.toFixed(2)} > 容忍 ${evidence.thresholds.maxRateDelta},结论跨模型不稳定`, metric: delta })
  }

  return finalizeDimension('cross_model', checks)
}

// ══════════════════════════════════════════════
// 汇总 —— 四维合取,口径诚实
// ══════════════════════════════════════════════

export interface LongCycleAcceptanceInput {
  benchmarkId: string
  dimensions: DimensionResult[]
  /** 附加口径说明(证据来源、环境、运行方式等) */
  caveats?: string[]
  generatedAt?: number
}

export interface LongCycleAcceptanceReport {
  benchmarkId: string
  generatedAt: number
  dimensions: DimensionResult[]
  overall: DimensionVerdict
  caveats: string[]
}

const BASE_CAVEATS = [
  '四维合取口径:真向量检索、失败反馈、技能自改进、跨模型稳定性未全部被证明前,不给总体通过结论。',
  '证据在窄任务集与当前机器上采集,结论不外推到全部学习能力、其他任务域或其他硬件。',
]

export function aggregateLongCycleAcceptance(input: LongCycleAcceptanceInput): LongCycleAcceptanceReport {
  const { benchmarkId, dimensions } = input
  let overall: DimensionVerdict
  if (dimensions.length === 0) overall = 'insufficient_evidence'
  else if (dimensions.some(d => d.verdict === 'fail')) overall = 'fail'
  else if (dimensions.some(d => d.verdict === 'insufficient_evidence')) overall = 'insufficient_evidence'
  else overall = 'pass'

  const caveats = [...BASE_CAVEATS]
  for (const d of dimensions) {
    if (d.verdict !== 'pass' && d.reasons.length > 0) {
      caveats.push(`${d.dimension}: ${d.reasons.join(';')}`)
    }
  }
  if (input.caveats) caveats.push(...input.caveats)

  return {
    benchmarkId,
    generatedAt: input.generatedAt ?? Date.now(),
    dimensions,
    overall,
    caveats,
  }
}

/** 默认验收门槛(夹具可覆盖;改动门槛须同步评审 P0-4 口径) */
export const DEFAULT_LONG_CYCLE_THRESHOLDS = {
  vectorRecall: { k: 3, recallAtK: 0.8, lexicalGap: 0.3 },
  failureFeedback: { minClassificationRate: 1, minSignalRecordedRate: 1 },
  skillImprovement: { minPairedTasks: 6, minPostPassRate: 0.8, requireNoteCitation: true },
  crossModel: { minModels: 2, maxRateDelta: 0.15 },
} as const