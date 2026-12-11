/**
 * New World — LongCycleAcceptance 纯规则单测(P0-4)
 *
 * 只测判定规则本身(electron/learning/LongCycleAcceptance.ts,零依赖纯函数):
 * 四维各自 pass / fail / insufficient_evidence 三值路径、门槛边界(>= 判过)、
 * 证据缺失与判不了的区别、汇总四维合取(任一 fail → 总体 fail;无 fail 有不足 → 总体不足)
 * 与 caveats 口径诚实。真实原语产证据的管线见 tests/unit/learning-long-cycle.test.ts。
 */
import { describe, it, expect } from 'vitest'

import {
  evaluateVectorRecall,
  evaluateFailureFeedback,
  evaluateSkillImprovement,
  evaluateCrossModel,
  aggregateLongCycleAcceptance,
  type VectorRecallEvidence,
  type FailureFeedbackEvidence,
  type SkillImprovementEvidence,
  type CrossModelEvidence,
  type DimensionResult,
  type LongCycleDimension,
  type DimensionVerdict,
} from '../../electron/learning/LongCycleAcceptance'

function vectorEvidence(overrides: Partial<VectorRecallEvidence> = {}): VectorRecallEvidence {
  const queries = [
    { queryId: 'Q1', targetId: 'T1', vectorIds: ['T1', 'X', 'Y'], lexicalIds: ['X', 'Y', 'Z'] },
    { queryId: 'Q2', targetId: 'T2', vectorIds: ['A', 'T2', 'B'], lexicalIds: ['C', 'D', 'T2'] },
  ]
  return {
    probe: { reachable: true, realVectors: true, meaningful: true, model: 'bge-m3', dimension: 1024 },
    queries,
    thresholds: { k: 3, recallAtK: 0.8, lexicalGap: 0.3 },
    ...overrides,
  }
}

describe('evaluateVectorRecall', () => {
  it('证据齐全且达标 → pass', () => {
    const r = evaluateVectorRecall(vectorEvidence())
    expect(r.verdict).toBe('pass')
    expect(r.reasons).toEqual([])
    expect(r.checks).toHaveLength(6)
    expect(r.checks.every(c => c.passed === true)).toBe(true)
  })

  it('缺 probe → insufficient_evidence(不算失败也不判过)', () => {
    const r = evaluateVectorRecall(vectorEvidence({ probe: null }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'probe.backend')?.passed).toBeNull()
    expect(r.checks.find(c => c.rule === 'probe.real_vectors')).toBeUndefined()
    expect(r.checks.find(c => c.rule === 'probe.semantic_check')).toBeUndefined()
  })

  it('后端不可达 → fail', () => {
    const r = evaluateVectorRecall(vectorEvidence({
      probe: { reachable: false, realVectors: false, meaningful: null },
    }))
    expect(r.verdict).toBe('fail')
    expect(r.reasons[0]).toContain('probe.backend')
  })

  it('stub 伪向量 → fail(检索无语义,不满足真向量口径)', () => {
    const r = evaluateVectorRecall(vectorEvidence({
      probe: { reachable: true, realVectors: false, meaningful: null },
    }))
    expect(r.verdict).toBe('fail')
    const rv = r.checks.find(c => c.rule === 'probe.real_vectors')
    expect(rv?.passed).toBe(false)
    expect(rv?.detail).toContain('stub')
  })

  it('语义自检不成立 → fail', () => {
    const r = evaluateVectorRecall(vectorEvidence({
      probe: { reachable: true, realVectors: true, meaningful: false },
    }))
    expect(r.verdict).toBe('fail')
  })

  it('语义自检未做 → insufficient_evidence', () => {
    const r = evaluateVectorRecall(vectorEvidence({
      probe: { reachable: true, realVectors: true, meaningful: null },
    }))
    expect(r.verdict).toBe('insufficient_evidence')
  })

  it('查询集为空 → insufficient_evidence(样本/召回/对照三条都判不了)', () => {
    const r = evaluateVectorRecall(vectorEvidence({ queries: [] }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.filter(c => c.passed === null)).toHaveLength(3)
  })

  it('recall 低于门槛 → fail 且带 metric', () => {
    const queries = [
      { queryId: 'Q1', targetId: 'T1', vectorIds: ['T1', 'X', 'Y'], lexicalIds: ['X', 'Y', 'T1'] },
      { queryId: 'Q2', targetId: 'T2', vectorIds: ['A', 'B', 'C'], lexicalIds: ['T2', 'A', 'B'] },
      { queryId: 'Q3', targetId: 'T3', vectorIds: ['D', 'E', 'F'], lexicalIds: ['G', 'T3', 'H'] },
      { queryId: 'Q4', targetId: 'T4', vectorIds: ['I', 'J', 'K'], lexicalIds: ['L', 'M', 'T4'] },
    ]
    const r = evaluateVectorRecall(vectorEvidence({ queries }))
    expect(r.verdict).toBe('fail')
    const atK = r.checks.find(c => c.rule === 'recall.at_k')
    expect(atK?.passed).toBe(false)
    expect(atK?.metric).toBe(0.25)
  })

  it('向量全中但词面基线同高 → fail(增益未证明来自向量路)', () => {
    const queries = [
      { queryId: 'Q1', targetId: 'T1', vectorIds: ['T1', 'X', 'Y'], lexicalIds: ['T1', 'X', 'Y'] },
      { queryId: 'Q2', targetId: 'T2', vectorIds: ['T2', 'A', 'B'], lexicalIds: ['T2', 'A', 'B'] },
    ]
    const r = evaluateVectorRecall(vectorEvidence({ queries }))
    expect(r.verdict).toBe('fail')
    const gap = r.checks.find(c => c.rule === 'recall.lexical_gap')
    expect(gap?.passed).toBe(false)
    expect(gap?.metric).toBe(0)
  })

  it('词面基线未全量测量 → 对照规则判不了 → insufficient_evidence', () => {
    const queries = [
      { queryId: 'Q1', targetId: 'T1', vectorIds: ['T1', 'X', 'Y'], lexicalIds: ['X', 'Y', 'Z'] },
      { queryId: 'Q2', targetId: 'T2', vectorIds: ['A', 'T2', 'B'] },
    ]
    const r = evaluateVectorRecall(vectorEvidence({ queries }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'recall.lexical_gap')?.passed).toBeNull()
  })

  it('成功率与差值恰在门槛 → pass(>= 边界)', () => {
    const queries = [
      { queryId: 'Q1', targetId: 'T1', vectorIds: ['T1', 'X', 'Y'], lexicalIds: ['X', 'Y', 'Z'] },
      { queryId: 'Q2', targetId: 'T2', vectorIds: ['A', 'B', 'C'], lexicalIds: ['T2', 'A', 'B'] },
    ]
    const r = evaluateVectorRecall(vectorEvidence({
      queries,
      thresholds: { k: 3, recallAtK: 0.5, lexicalGap: 0 },
    }))
    expect(r.verdict).toBe('pass')
  })
})

function failureEvidence(overrides: Partial<FailureFeedbackEvidence> = {}): FailureFeedbackEvidence {
  return {
    classification: [
      { caseId: 'FC-1', expectedType: 'timeout', actualType: 'timeout' },
      { caseId: 'FC-2', expectedType: 'not_found', actualType: 'not_found' },
    ],
    signals: [
      { caseId: 'SIG-1', expectedVerdict: 'rejected', recordedVerdict: 'rejected', reasonPresent: true },
      { caseId: 'SIG-2', expectedVerdict: 'accepted', recordedVerdict: 'accepted', reasonPresent: true },
    ],
    consumptionObserved: true,
    thresholds: { minClassificationRate: 1, minSignalRecordedRate: 1 },
    ...overrides,
  }
}

describe('evaluateFailureFeedback', () => {
  it('分类全对 + 信号完整 + 消费已观测 → pass', () => {
    expect(evaluateFailureFeedback(failureEvidence()).verdict).toBe('pass')
  })

  it('分类错误 → fail 且带正确率 metric', () => {
    const r = evaluateFailureFeedback(failureEvidence({
      classification: [
        { caseId: 'FC-1', expectedType: 'timeout', actualType: 'timeout' },
        { caseId: 'FC-2', expectedType: 'not_found', actualType: 'tool_error' },
      ],
    }))
    expect(r.verdict).toBe('fail')
    expect(r.checks.find(c => c.rule === 'classification.rate')?.metric).toBe(0.5)
  })

  it('信号未记录 → fail', () => {
    const r = evaluateFailureFeedback(failureEvidence({
      signals: [
        { caseId: 'SIG-1', expectedVerdict: 'rejected', recordedVerdict: 'rejected', reasonPresent: true },
        { caseId: 'SIG-2', expectedVerdict: 'accepted', recordedVerdict: null, reasonPresent: false },
      ],
    }))
    expect(r.verdict).toBe('fail')
    expect(r.checks.find(c => c.rule === 'signals.recorded')?.metric).toBe(0.5)
  })

  it('verdict 对但缺判定依据 → fail', () => {
    const r = evaluateFailureFeedback(failureEvidence({
      signals: [
        { caseId: 'SIG-1', expectedVerdict: 'rejected', recordedVerdict: 'rejected', reasonPresent: false },
      ],
    }))
    expect(r.verdict).toBe('fail')
  })

  it('消费链未接线(null)→ insufficient_evidence(诚实口径)', () => {
    const r = evaluateFailureFeedback(failureEvidence({ consumptionObserved: null }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'consumption.chain')?.passed).toBeNull()
  })

  it('消费链存在但未消费(false)→ fail', () => {
    expect(evaluateFailureFeedback(failureEvidence({ consumptionObserved: false })).verdict).toBe('fail')
  })

  it('无分类用例 → insufficient_evidence', () => {
    const r = evaluateFailureFeedback(failureEvidence({ classification: [] }))
    expect(r.verdict).toBe('insufficient_evidence')
  })
})

function improvementEvidence(overrides: Partial<SkillImprovementEvidence> = {}): SkillImprovementEvidence {
  const pairs = Array.from({ length: 6 }, (_, i) => ({
    taskId: `T${i + 1}`,
    baselinePassed: i % 2 === 0,
    improvedPassed: i !== 5,
  }))
  return {
    pairs,
    versionIncremented: true,
    notePresent: true,
    noteCitesFailureCase: true,
    thresholds: { minPairedTasks: 6, minPostPassRate: 0.8, requireNoteCitation: true },
    ...overrides,
  }
}

describe('evaluateSkillImprovement', () => {
  it('配对充足 + 改进后达标 + 版本递增 + 引用失败证据 → pass', () => {
    expect(evaluateSkillImprovement(improvementEvidence()).verdict).toBe('pass')
  })

  it('配对低于最小样本 → insufficient_evidence', () => {
    const r = evaluateSkillImprovement(improvementEvidence({
      pairs: improvementEvidence().pairs.slice(0, 3),
      versionIncremented: null,
      noteCitesFailureCase: null,
    }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'pairs.sample')?.passed).toBeNull()
  })

  it('改进后通过率低于门槛 → fail 且带 metric', () => {
    const pairs = Array.from({ length: 6 }, (_, i) => ({
      taskId: `T${i}`,
      baselinePassed: false,
      improvedPassed: i < 3,
    }))
    const r = evaluateSkillImprovement(improvementEvidence({ pairs }))
    expect(r.verdict).toBe('fail')
    expect(r.checks.find(c => c.rule === 'improvement.post_pass_rate')?.metric).toBeCloseTo(0.5)
  })

  it('版本未递增 → fail', () => {
    expect(evaluateSkillImprovement(improvementEvidence({ versionIncremented: false })).verdict).toBe('fail')
  })

  it('版本递增证据缺失 → insufficient_evidence', () => {
    expect(evaluateSkillImprovement(improvementEvidence({ versionIncremented: null })).verdict).toBe('insufficient_evidence')
  })

  it('改进说明未引用失败证据 → fail', () => {
    expect(evaluateSkillImprovement(improvementEvidence({ noteCitesFailureCase: false })).verdict).toBe('fail')
  })

  it('改进说明缺失 → fail', () => {
    expect(evaluateSkillImprovement(improvementEvidence({ notePresent: false })).verdict).toBe('fail')
  })

  it('requireNoteCitation=false 时不判说明规则', () => {
    const r = evaluateSkillImprovement(improvementEvidence({
      noteCitesFailureCase: null,
      thresholds: { minPairedTasks: 6, minPostPassRate: 0.8, requireNoteCitation: false },
    }))
    expect(r.verdict).toBe('pass')
    expect(r.checks.find(c => c.rule === 'note.citation')).toBeUndefined()
  })
})

function crossModelEvidence(overrides: Partial<CrossModelEvidence> = {}): CrossModelEvidence {
  return {
    models: [
      {
        model: 'qwen3.5:9b',
        results: [
          { taskId: 'T1', passed: true },
          { taskId: 'T2', passed: true },
          { taskId: 'T3', passed: false },
          { taskId: 'T4', passed: true },
        ],
      },
      {
        model: 'qwen3.8',
        results: [
          { taskId: 'T1', passed: true },
          { taskId: 'T2', passed: true },
          { taskId: 'T3', passed: false },
          { taskId: 'T4', passed: true },
        ],
      },
    ],
    thresholds: { minModels: 2, maxRateDelta: 0.15 },
    ...overrides,
  }
}

describe('evaluateCrossModel', () => {
  it('两模型通过率差在容忍内 → pass', () => {
    const r = evaluateCrossModel(crossModelEvidence())
    expect(r.verdict).toBe('pass')
    expect(r.checks.find(c => c.rule === 'rate.consistency')?.metric).toBe(0)
  })

  it('差值超容忍 → fail 且带 delta metric', () => {
    const r = evaluateCrossModel(crossModelEvidence({
      models: [
        { model: 'a', results: [{ taskId: 'T1', passed: true }, { taskId: 'T2', passed: true }] },
        { model: 'b', results: [{ taskId: 'T1', passed: false }, { taskId: 'T2', passed: true }] },
      ],
    }))
    expect(r.verdict).toBe('fail')
    expect(r.checks.find(c => c.rule === 'rate.consistency')?.metric).toBe(0.5)
  })

  it('仅一个有效模型 → insufficient_evidence', () => {
    const r = evaluateCrossModel(crossModelEvidence({
      models: [{ model: 'a', results: [{ taskId: 'T1', passed: true }] }],
    }))
    expect(r.verdict).toBe('insufficient_evidence')
  })

  it('无模型 → insufficient_evidence', () => {
    expect(evaluateCrossModel(crossModelEvidence({ models: [] })).verdict).toBe('insufficient_evidence')
  })

  it('第二模型无有效结果 → insufficient_evidence', () => {
    const r = evaluateCrossModel(crossModelEvidence({
      models: [
        { model: 'a', results: [{ taskId: 'T1', passed: true }] },
        { model: 'b', results: [] },
      ],
    }))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'rate.consistency')?.passed).toBeNull()
  })
})

function dimResult(dimension: LongCycleDimension, verdict: DimensionVerdict, reasons: string[] = []): DimensionResult {
  return { dimension, verdict, checks: [], reasons }
}

describe('aggregateLongCycleAcceptance', () => {
  it('四维全过 → 总体 pass,恒带基础口径', () => {
    const r = aggregateLongCycleAcceptance({
      benchmarkId: 'b1',
      dimensions: ['vector_recall', 'failure_feedback', 'skill_improvement', 'cross_model'].map(d => dimResult(d, 'pass')),
    })
    expect(r.overall).toBe('pass')
    expect(r.caveats.length).toBeGreaterThanOrEqual(2)
    expect(typeof r.generatedAt).toBe('number')
  })

  it('任一维 fail → 总体 fail,维度理由进 caveats', () => {
    const r = aggregateLongCycleAcceptance({
      benchmarkId: 'b1',
      dimensions: [
        dimResult('vector_recall', 'pass'),
        dimResult('failure_feedback', 'fail', ['classification.rate: 低于门槛']),
      ],
    })
    expect(r.overall).toBe('fail')
    expect(r.caveats.some(c => c.startsWith('failure_feedback:'))).toBe(true)
  })

  it('无 fail 但有不足 → 总体 insufficient_evidence', () => {
    const r = aggregateLongCycleAcceptance({
      benchmarkId: 'b1',
      dimensions: [
        dimResult('vector_recall', 'pass'),
        dimResult('skill_improvement', 'insufficient_evidence', ['pairs.sample: 样本不足']),
      ],
    })
    expect(r.overall).toBe('insufficient_evidence')
  })

  it('无维度证据 → insufficient_evidence', () => {
    expect(aggregateLongCycleAcceptance({ benchmarkId: 'b1', dimensions: [] }).overall).toBe('insufficient_evidence')
  })

  it('caveats 合并:基础口径 + 维度理由 + 自定义说明', () => {
    const r = aggregateLongCycleAcceptance({
      benchmarkId: 'b1',
      dimensions: [dimResult('cross_model', 'fail', ['rate.consistency: 不稳定'])],
      caveats: ['证据来源:合成夹具'],
    })
    expect(r.caveats[0]).toContain('四维合取')
    expect(r.caveats).toContain('cross_model: rate.consistency: 不稳定')
    expect(r.caveats).toContain('证据来源:合成夹具')
  })
})