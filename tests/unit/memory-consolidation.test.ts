/**
 * MemoryConsolidation 纯函数测试（长期记忆闭环 v2 · 语义归并）
 *
 * 【守的是什么】
 * 语义归并直接删用户记忆 —— 误归并比不归并严重得多。本电池锁死：
 *   · 相似度口径（余弦、缩放不变、坏向量归零）
 *   · 阈值 ≥ 语义（边界含等号）与贪心降序、每条记忆至多消费一次
 *   · 排除项：core / correction / 短文本 / 零范数 / NaN
 *   · 平手裁决（重要性 → 时间新 → 文本长）与保留者加分封顶
 *   · 单轮上限与常量契约
 */
import { describe, it, expect } from 'vitest'
import {
  cosineSimilarity,
  isSemanticMergeEligible,
  planSemanticMerges,
  SEMANTIC_MERGE_MIN_SIMILARITY,
  MAX_SEMANTIC_MERGES_PER_PASS,
  SEMANTIC_MERGE_CANDIDATE_WINDOW,
  SEMANTIC_MERGE_MIN_CONTENT_LEN,
  SEMANTIC_MERGE_IMPORTANCE_BOOST,
  type SemanticMergeCandidate,
} from '../../electron/hermes/MemoryConsolidation'

function cand(id: string, vector: number[], overrides: Partial<SemanticMergeCandidate> = {}): SemanticMergeCandidate {
  const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0))
  return {
    id,
    content: `记忆内容 ${id} 号`,
    importance: 50,
    timestamp: 1000,
    type: 'conversation',
    vector,
    norm,
    ...overrides,
  }
}

describe('cosineSimilarity', () => {
  it('相同方向 = 1，正交 = 0，缩放不变', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 10)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10)
    expect(cosineSimilarity([1, 0], [7, 0])).toBeCloseTo(1, 10)
    expect(cosineSimilarity([-2, 0], [3, 0])).toBeCloseTo(-1, 10)
  })

  it('坏输入一律归零（宁可漏归并不误归并）', () => {
    expect(cosineSimilarity([], [1, 0])).toBe(0)
    expect(cosineSimilarity([1, 0], [1, 0, 1])).toBe(0)
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0)
    expect(cosineSimilarity([NaN, 1], [1, 0])).toBe(0)
    expect(cosineSimilarity([Infinity, 1], [1, 0])).toBe(0)
  })
})

describe('planSemanticMerges — 检测与阈值', () => {
  it('同向量对被判为语义重复，给出归并方案', () => {
    const plans = planSemanticMerges([
      cand('a', [1, 0], { importance: 60, tags: ['preference'] }),
      cand('b', [1, 0], { importance: 50, tags: ['distilled'] }),
    ])
    expect(plans).toHaveLength(1)
    expect(plans[0].keepId).toBe('a')
    expect(plans[0].dropId).toBe('b')
    expect(plans[0].similarity).toBeCloseTo(1, 10)
    expect(plans[0].keepImportance).toBe(65)
    expect(plans[0].keepTags).toEqual(['preference', 'distilled'])
  })

  it('正交向量不归并', () => {
    const plans = planSemanticMerges([cand('a', [1, 0]), cand('b', [0, 1])])
    expect(plans).toHaveLength(0)
  })

  it('阈值是 ≥ 语义（边界含等号）', () => {
    // cos = 0.8 的一对
    const a = cand('a', [1, 0])
    const b = cand('b', [0.8, 0.6])
    expect(cosineSimilarity(a.vector, b.vector)).toBeCloseTo(0.8, 10)
    expect(planSemanticMerges([a, b], { minSimilarity: 0.8 })).toHaveLength(1)
    expect(planSemanticMerges([a, b], { minSimilarity: 0.81 })).toHaveLength(0)
  })

  it('默认阈值常量钉死（0.92 / 5 / 80 / 8 / +5）', () => {
    expect(SEMANTIC_MERGE_MIN_SIMILARITY).toBe(0.92)
    expect(MAX_SEMANTIC_MERGES_PER_PASS).toBe(5)
    expect(SEMANTIC_MERGE_CANDIDATE_WINDOW).toBe(80)
    expect(SEMANTIC_MERGE_MIN_CONTENT_LEN).toBe(8)
    expect(SEMANTIC_MERGE_IMPORTANCE_BOOST).toBe(5)
  })
})

describe('planSemanticMerges — 排除项', () => {
  it('core 层不参与（画像错误应显式修正，不自动归并）', () => {
    const plans = planSemanticMerges([
      cand('a', [1, 0], { type: 'core' }),
      cand('b', [1, 0], { type: 'core' }),
    ])
    expect(plans).toHaveLength(0)
  })

  it('correction 标签不参与（纠正细节不因归并丢失）', () => {
    const plans = planSemanticMerges([
      cand('a', [1, 0], { tags: ['correction', 'distilled'] }),
      cand('b', [1, 0]),
    ])
    expect(plans).toHaveLength(0)
  })

  it('短文本不参与（交给词面归并）', () => {
    const plans = planSemanticMerges([
      cand('a', [1, 0], { content: '太短' }),
      cand('b', [1, 0], { content: '   ' }),
    ])
    expect(plans).toHaveLength(0)
  })

  it('零范数 / NaN 向量失去资格', () => {
    const plans = planSemanticMerges([
      cand('a', [0, 0], { norm: 0 }),
      cand('b', [0, 0], { norm: 0 }),
      cand('c', [NaN, 1]),
      cand('d', [NaN, 1]),
    ])
    expect(plans).toHaveLength(0)
  })

  it('isSemanticMergeEligible 对空 id / 非数组向量防御', () => {
    expect(isSemanticMergeEligible(cand('', [1, 0]))).toBe(false)
    expect(isSemanticMergeEligible(cand('a', []))).toBe(false)
    expect(isSemanticMergeEligible(cand('a', [1, 0]))).toBe(true)
  })
})

describe('planSemanticMerges — 贪心、上限与平手裁决', () => {
  it('相似度高的对先归并，每条记忆至多消费一次', () => {
    // a-b 相似度 1.0；a-c 相似度略低但 ≥ 阈值
    const a = cand('a', [1, 0])
    const b = cand('b', [1, 0])
    const c = cand('c', [0.99, 0.141])
    const plans = planSemanticMerges([a, b, c])
    expect(plans).toHaveLength(1) // a、b 归并后 a 已消费，c 无伴
    expect(plans[0].keepId).toBe('a')
    expect(plans[0].dropId).toBe('b')
  })

  it('单轮上限生效：4 条全同 → 最多 2 对（maxMerges=2）', () => {
    const cands = [cand('a', [1, 0]), cand('b', [1, 0]), cand('c', [1, 0]), cand('d', [1, 0])]
    const plans = planSemanticMerges(cands, { maxMerges: 2 })
    expect(plans).toHaveLength(2)
    const usedIds = plans.flatMap(p => [p.keepId, p.dropId])
    expect(new Set(usedIds).size).toBe(4) // 无重复消费
  })

  it('maxMerges=0 直接空方案', () => {
    const plans = planSemanticMerges([cand('a', [1, 0]), cand('b', [1, 0])], { maxMerges: 0 })
    expect(plans).toHaveLength(0)
  })

  it('平手裁决：重要性相同 → 时间新者保留', () => {
    const plans = planSemanticMerges([
      cand('old', [1, 0], { importance: 60, timestamp: 1000 }),
      cand('new', [1, 0], { importance: 60, timestamp: 2000 }),
    ])
    expect(plans[0].keepId).toBe('new')
    expect(plans[0].dropId).toBe('old')
  })

  it('平手裁决：时间也相同 → 文本长者保留', () => {
    const plans = planSemanticMerges([
      cand('short', [1, 0], { importance: 60, timestamp: 1000, content: 'aaaaaaaa' }),
      cand('long', [1, 0], { importance: 60, timestamp: 1000, content: 'aaaaaaaaaaaa' }),
    ])
    expect(plans[0].keepId).toBe('long')
  })

  it('保留者加分封顶 100', () => {
    const plans = planSemanticMerges([
      cand('a', [1, 0], { importance: 98 }),
      cand('b', [1, 0], { importance: 99 }),
    ])
    expect(plans[0].keepImportance).toBe(100)
  })

  it('确定性：相同输入顺序必得相同输出', () => {
    const mk = () => [cand('a', [1, 0]), cand('b', [1, 0]), cand('c', [0.99, 0.141])]
    expect(planSemanticMerges(mk())).toEqual(planSemanticMerges(mk()))
  })
})
