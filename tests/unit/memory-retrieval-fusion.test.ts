/**
 * 融合检索评分测试(inc-207 · 记忆与自进化 v2)
 *
 * 【守的是什么】
 *   ① 指数半衰期的曲线口径(锚点值 + 长尾对比双曲型);
 *   ② 确定性 tie-break: 等分记忆排序可复现, 不随存储序漂移;
 *   ③ 基准对比: 换措辞可见性场景下新评分(语义因子)优于旧三因子,
 *      且精确命中场景不回退 —— 全场景 new recall@k >= legacy。
 */
import { describe, it, expect } from 'vitest'
import {
  tokenizeForScore,
  lexicalRelatedness,
  exponentialRecency,
  legacyHyperbolicRecency,
  fuseRetrievalScore,
  rankMemories,
  DEFAULT_RETRIEVAL_WEIGHTS,
  RECENCY_HALF_LIFE_DAYS,
  type RankableMemory,
} from '../../electron/hermes/MemoryRetrieval'

const DAY = 86400000
const NOW = 1_800_000_000_000
const daysAgo = (d: number) => NOW - d * DAY

function mem(id: string, content: string, importance: number, ageDays: number): RankableMemory {
  return { id, content, importance, timestamp: daysAgo(ageDays) }
}

/** 旧评分复现(inc-207 之前的文本层口径, 仅基准对照用)。 */
function legacyRank(items: RankableMemory[], query: string, now: number) {
  const terms = tokenizeForScore(query)
  const scored = items.map((m) => {
    let lexical = 0.5
    if (terms.length > 0) {
      const text = m.content.toLowerCase()
      let hit = 0
      for (const t of terms) if (text.includes(t)) hit += 1
      lexical = hit / terms.length
    }
    const importance = Math.max(0, Math.min(100, m.importance ?? 30)) / 100
    const ageDays = Math.max(0, (now - m.timestamp) / DAY)
    const recency = legacyHyperbolicRecency(ageDays)
    return { item: m, score: lexical * 0.5 + importance * 0.3 + recency * 0.2 }
  })
  scored.sort((a, b) => b.score - a.score)
  return scored
}

describe('exponentialRecency 半衰期口径', () => {
  it('半衰期锚点: 0 天 1, 30 天 0.5, 60 天 0.25, 90 天 0.125', () => {
    expect(exponentialRecency(0)).toBe(1)
    expect(exponentialRecency(30)).toBeCloseTo(0.5, 10)
    expect(exponentialRecency(60)).toBeCloseTo(0.25, 10)
    expect(exponentialRecency(90)).toBeCloseTo(0.125, 10)
  })

  it('半衰期常量是 30 天', () => {
    expect(RECENCY_HALF_LIFE_DAYS).toBe(30)
  })

  it('未来时间戳与坏数据不惩罚(返回 1)', () => {
    expect(exponentialRecency(-5)).toBe(1)
    expect(exponentialRecency(NaN)).toBe(1)
    expect(exponentialRecency(Infinity)).toBe(1)
    expect(exponentialRecency(30, 0)).toBe(1)
    expect(exponentialRecency(30, NaN)).toBe(1)
  })

  it('长尾果断沉底: 365 天指数型 < 0.01, 双曲型仍 > 0.05', () => {
    expect(exponentialRecency(365)).toBeLessThan(0.01)
    expect(legacyHyperbolicRecency(365)).toBeGreaterThan(0.05)
    expect(exponentialRecency(365)).toBeLessThan(legacyHyperbolicRecency(365) / 4)
  })

  it('单调递减', () => {
    let prev = 1.1
    for (const d of [0, 7, 30, 90, 365, 1000]) {
      const v = exponentialRecency(d)
      expect(v).toBeLessThanOrEqual(prev)
      prev = v
    }
  })
})

describe('lexicalRelatedness 词面关联度', () => {
  it('矛盾对(同主题换措辞)高关联', () => {
    const r = lexicalRelatedness('用户偏好深色主题', '用户不再偏好深色主题')
    expect(r).toBeGreaterThanOrEqual(0.5)
  })

  it('无关对低关联', () => {
    const r = lexicalRelatedness('用户偏好深色主题', '文件归档到D盘目录')
    expect(r).toBeLessThan(0.3)
  })

  it('短碎片不参与(token 不足)', () => {
    expect(lexicalRelatedness('好的', '用户偏好深色主题')).toBe(0)
    expect(lexicalRelatedness('', '用户偏好深色主题')).toBe(0)
  })

  it('相同文本为 1', () => {
    expect(lexicalRelatedness('用户偏好中文回复', '用户偏好中文回复')).toBe(1)
  })
})

describe('fuseRetrievalScore 融合', () => {
  it('坏因子钳制: NaN/负数按 0, 越上界按 1', () => {
    const base = { lexical: 0.5, importance: 0.5, recency: 0.5 }
    const sane = fuseRetrievalScore(base)
    expect(fuseRetrievalScore({ lexical: NaN, importance: 0.5, recency: 0.5 })).toBeCloseTo(0.5 * 0.25 + 0.5 * 0.15, 10)
    expect(fuseRetrievalScore({ lexical: -1, importance: 0.5, recency: 0.5 })).toBeCloseTo(0.5 * 0.25 + 0.5 * 0.15, 10)
    expect(fuseRetrievalScore({ ...base, lexical: 5 })).toBeCloseTo(1 * 0.45 + 0.5 * 0.25 + 0.5 * 0.15, 10)
    void sane
  })

  it('语义因子缺省不参与; 传入后加分且封顶', () => {
    const base = { lexical: 0.5, importance: 0.5, recency: 0.5 }
    const without = fuseRetrievalScore(base)
    const withZero = fuseRetrievalScore({ ...base, semantic: 0 })
    expect(withZero).toBeCloseTo(without, 10)
    const withOne = fuseRetrievalScore({ ...base, semantic: 1 })
    expect(withOne).toBeCloseTo(without + DEFAULT_RETRIEVAL_WEIGHTS.semantic, 10)
    const capped = fuseRetrievalScore({ ...base, semantic: 9 })
    expect(capped).toBeCloseTo(withOne, 10)
  })
})

describe('rankMemories 排序与确定性', () => {
  it('词面命中主导排序', () => {
    const items = [
      mem('a', '前端构建产物缓存优化', 70, 2),
      mem('b', '项目主存储使用 PostgreSQL 数据库', 60, 5),
      mem('c', '邮件汇报格式说明', 90, 1),
    ]
    const ranked = rankMemories(items, 'PostgreSQL 主存储', { now: NOW })
    expect(ranked[0].item.id).toBe('b')
  })

  it('等lexical等重要性时新者在前', () => {
    const items = [
      mem('old', '相同的记忆内容甲', 60, 100),
      mem('new', '相同的记忆内容乙', 60, 1),
    ]
    const ranked = rankMemories(items, 'zzz不存在词', { now: NOW })
    expect(ranked[0].item.id).toBe('new')
  })

  it('tie-break 确定性: 输入序不影响输出序', () => {
    const items = [
      mem('m1', '完全一样的内容', 50, 10),
      mem('m2', '完全一样的内容', 50, 10),
      mem('m3', '完全一样的内容', 50, 10),
    ]
    const forward = rankMemories(items, 'q', { now: NOW }).map((r) => r.item.id)
    const backward = rankMemories([...items].reverse(), 'q', { now: NOW }).map((r) => r.item.id)
    expect(forward).toEqual(backward)
    // 完全等分 → id 字典序
    expect(forward).toEqual(['m1', 'm2', 'm3'])
  })

  it('tie-break: 同分同时刻取文本长者', () => {
    const items = [
      mem('short', '短内容', 50, 10),
      mem('long', '短内容加长一些', 50, 10),
    ]
    const ranked = rankMemories(items, 'q', { now: NOW })
    expect(ranked[0].item.id).toBe('long')
  })

  it('semanticById 提升换措辞记忆', () => {
    const items = [
      mem('paraphrase', 'postgres 主库每周日全量 dump 到异地', 55, 20),
      mem('noise1', '前端构建产物缓存优化', 75, 3),
      mem('noise2', '部署流程回滚步骤', 70, 5),
    ]
    const semantic = new Map([['paraphrase', 0.92], ['noise1', 0], ['noise2', 0]])
    const ranked = rankMemories(items, '数据库备份策略', { now: NOW, semanticById: semantic })
    expect(ranked[0].item.id).toBe('paraphrase')
  })

  it('limit 截断与权重覆盖', () => {
    const items = [mem('a', '内容一', 50, 1), mem('b', '内容二', 50, 2), mem('c', '内容三', 50, 3)]
    const ranked = rankMemories(items, 'q', { now: NOW, limit: 2 })
    expect(ranked).toHaveLength(2)
    const flat = rankMemories(items, 'q', { now: NOW, weights: { lexical: 0, importance: 1, recency: 0, semantic: 0 } })
    expect(flat[0].item.id).toBe('a') // 重要性全 50 → 等分 → tie-break 取新者
  })
})

describe('检索基准: 新评分 vs 旧三因子(inc-207)', () => {
  interface Scenario {
    name: string
    query: string
    items: RankableMemory[]
    semanticById?: Map<string, number>
    expectedTop1: string
    legacyFails?: boolean
  }

  // F1 换措辞可见性: 语义近旁但无共同字面词 —— 旧评分(纯词面)不可见,
  // 新评分经语义因子进入 top-1。设计为旧评分必败。
  const f1: Scenario = {
    name: 'F1 换措辞可见性',
    query: '数据库备份策略',
    items: [
      mem('p', 'postgres 主库每周日全量 dump 到异地', 55, 20),
      mem('d1', '前端构建产物缓存优化', 75, 3),
      mem('d2', '部署流程回滚步骤', 70, 5),
      mem('d3', '邮件汇报格式说明', 65, 2),
      mem('d4', '会议室预定规则', 60, 8),
    ],
    semanticById: new Map([['p', 0.92], ['d1', 0], ['d2', 0], ['d3', 0], ['d4', 0]]),
    expectedTop1: 'p',
    legacyFails: true,
  }

  // F2 精确命中不回退: 词面命中主导, 新旧一致。
  const f2a: Scenario = {
    name: 'F2a 精确命中',
    query: 'PostgreSQL 主存储',
    items: [
      mem('m', '项目主存储使用 PostgreSQL 数据库', 70, 10),
      mem('d1', '前端构建产物缓存优化', 75, 3),
      mem('d2', '部署流程回滚步骤', 70, 5),
      mem('d3', '邮件汇报格式说明', 90, 1),
    ],
    expectedTop1: 'm',
  }
  const f2b: Scenario = {
    name: 'F2b 新旧并存取新',
    query: '会议安排',
    items: [
      mem('stale', '上季度会议安排记录在案', 85, 180),
      mem('fresh', '最近会议安排改到线上进行', 60, 2),
      mem('d1', '前端构建产物缓存优化', 70, 4),
    ],
    expectedTop1: 'fresh',
  }

  // F3 中性查询: 无字面命中时 recency 参与排序(新旧同向)。
  const f3: Scenario = {
    name: 'F3 中性查询新者优先',
    query: 'zzz不存在词',
    items: [
      mem('old', '用户习惯使用中文回复', 60, 200),
      mem('fresh', '用户习惯简短回复', 60, 3),
    ],
    expectedTop1: 'fresh',
  }

  const scenarios = [f1, f2a, f2b, f3]

  it('全场景 new recall@1 >= legacy, 且 F1 场景 legacy 必败 new 必胜', () => {
    let legacyWins = 0
    let newWins = 0
    let legacyFailCaught = 0
    for (const s of scenarios) {
      const legacyTop = legacyRank(s.items, s.query, NOW)[0].item.id
      const newTop = rankMemories(s.items, s.query, { now: NOW, ...(s.semanticById ? { semanticById: s.semanticById } : {}) })[0].item.id
      const legacyOk = legacyTop === s.expectedTop1
      const newOk = newTop === s.expectedTop1
      // 不回退红线: legacy 对的场景 new 必须也对
      expect(newOk, s.name + ': new 回退了 legacy 的正确结果').toBe(true)
      if (legacyOk) legacyWins += 1
      if (newOk) newWins += 1
      if (s.legacyFails) {
        expect(legacyOk, s.name + ': 设计为 legacy 必败').toBe(false)
        legacyFailCaught += 1
      }
    }
    expect(newWins).toBe(scenarios.length)
    expect(legacyWins).toBeLessThan(scenarios.length)
    expect(legacyFailCaught).toBe(1)
  })

  it('recall@3 总口径: new >= legacy(F1 语义可见性带来净增)', () => {
    const recall = (ids: string[], expected: string[]) => expected.filter((e) => ids.includes(e)).length / expected.length
    let legacySum = 0
    let newSum = 0
    for (const s of scenarios) {
      const expected = [s.expectedTop1]
      const legacyIds = legacyRank(s.items, s.query, NOW).slice(0, 3).map((r) => r.item.id)
      const newIds = rankMemories(s.items, s.query, { now: NOW, limit: 3, ...(s.semanticById ? { semanticById: s.semanticById } : {}) }).map((r) => r.item.id)
      legacySum += recall(legacyIds, expected)
      newSum += recall(newIds, expected)
      expect(recall(newIds, expected)).toBeGreaterThanOrEqual(recall(legacyIds, expected))
    }
    expect(newSum).toBeGreaterThan(legacySum)
  })
})
