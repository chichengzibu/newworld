/**
 * 关系语义裁决内核测试(inc-215) —— 两件事:
 *   ① parse 防御: 围栏/杂字/非法 JSON/非数组/越界/非整数/重复分配 —— 与 parseGraphExtraction 同款纪律;
 *   ② 语义评分数学: 与 MemoryQuality matchMetrics 同口径(双空 1/1/1), 一对一去重, 防御再校验;
 *   ③ 裁决提示词契约标记: 一对一分配 + 不许猜测 + 编号语义(0 起)。
 * 全程无 LLM —— 验证的是裁决的「尺子防御」, 真实裁决质量属门禁评测(NW_MEMORY_QUALITY=1)。
 */
// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { parseRelationJudge, scoreRelationExtractionSemantic } from '../../electron/hermes/MemoryJudge'
import { RELATION_JUDGE_SYSTEM_PROMPT, buildRelationJudgeUserPrompt } from '../../electron/hermes/MemoryPrompts'

describe('parseRelationJudge 防御(与 parseGraphExtraction 同款纪律)', () => {
  it('合法输入: 一对一匹配全保留', () => {
    const r = parseRelationJudge('{"matches":[{"extracted":0,"golden":1},{"extracted":1,"golden":0}]}', 2, 2)
    expect(r).not.toBeNull()
    expect(r!.matches).toEqual([{ extracted: 0, golden: 1 }, { extracted: 1, golden: 0 }])
  })

  it('容忍围栏与前后杂字', () => {
    const r = parseRelationJudge('好的, 结果如下:\n```json\n{"matches":[{"extracted":0,"golden":0}]}\n```\n以上', 1, 1)
    expect(r!.matches).toEqual([{ extracted: 0, golden: 0 }])
  })

  it('非法 JSON / matches 非数组 / 空输入 → null(静默降级信号)', () => {
    expect(parseRelationJudge('not json at all', 1, 1)).toBeNull()
    expect(parseRelationJudge('{"matches":"none"}', 1, 1)).toBeNull()
    expect(parseRelationJudge('', 1, 1)).toBeNull()
    expect(parseRelationJudge('{"other":1}', 1, 1)).toBeNull()
  })

  it('越界/负数/非整数条目 → 丢弃该条不拖垮整批', () => {
    const raw = '{"matches":[{"extracted":5,"golden":0},{"extracted":0,"golden":-1},{"extracted":1.5,"golden":0},{"extracted":0,"golden":0}]}'
    const r = parseRelationJudge(raw, 2, 1)
    expect(r!.matches).toEqual([{ extracted: 0, golden: 0 }])
  })

  it('重复分配 → 先到先得(一对一契约)', () => {
    const raw = '{"matches":[{"extracted":0,"golden":0},{"extracted":0,"golden":0},{"extracted":1,"golden":0}]}'
    const r = parseRelationJudge(raw, 2, 1)
    expect(r!.matches).toEqual([{ extracted: 0, golden: 0 }])
  })

  it('非法条目混入 → 全部剔除后为合法空结果(不是错误)', () => {
    const r = parseRelationJudge('{"matches":[{"extracted":9,"golden":9},"oops",null]}', 2, 2)
    expect(r).not.toBeNull()
    expect(r!.matches).toEqual([])
  })
})

describe('scoreRelationExtractionSemantic 数学(与 matchMetrics 同口径)', () => {
  it('基础: 部分命中 → P/R/F1 与三分清单', () => {
    const s = scoreRelationExtractionSemantic([{ extracted: 0, golden: 1 }, { extracted: 1, golden: 0 }], 3, 3)
    expect(s.precision).toBeCloseTo(2 / 3)
    expect(s.recall).toBeCloseTo(2 / 3)
    expect(s.f1).toBeCloseTo(2 / 3)
    expect(s.missedGolden).toEqual([2])
    expect(s.spuriousExtracted).toEqual([2])
    expect(s.matched).toHaveLength(2)
  })

  it('双空 → 1/1/1(空真完美, 与实体口径一致)', () => {
    const s = scoreRelationExtractionSemantic([], 0, 0)
    expect(s.precision).toBe(1)
    expect(s.recall).toBe(1)
    expect(s.f1).toBe(1)
  })

  it('golden 空 + 抽取非空 → P=0 / R=1 / F1=0(不奖励乱抽)', () => {
    const s = scoreRelationExtractionSemantic([], 2, 0)
    expect(s.precision).toBe(0)
    expect(s.recall).toBe(1)
    expect(s.f1).toBe(0)
  })

  it('抽取空 + golden 非空 → 0/0/0(不奖励什么都不抽)', () => {
    const s = scoreRelationExtractionSemantic([], 0, 2)
    expect(s.precision).toBe(0)
    expect(s.recall).toBe(0)
    expect(s.f1).toBe(0)
  })

  it('防御再校验: 越界/重复/非法条目再剔一次(评分器对输入完整性负责)', () => {
    const s = scoreRelationExtractionSemantic(
      [{ extracted: 0, golden: 0 }, { extracted: 0, golden: 0 }, { extracted: 9, golden: 0 }, { extracted: 1.5, golden: 0 }],
      1, 1)
    expect(s.matched).toEqual([{ extracted: 0, golden: 0 }])
    expect(s.f1).toBe(1)
  })
})

describe('裁决提示词契约标记', () => {
  it('user 载荷: 两组各自 0 起编号 + 箭头记法 + (无) 兜底', () => {
    const extracted = [{ from: '我', to: 'Electron', label: '使用' }]
    const golden = [{ from: 'New World', to: 'Electron', label: '技术栈' }]
    const expected = [
      '## 集合 A: 抽取的关系',
      '0. 我 --使用--> Electron',
      '## 集合 B: golden 关系',
      '0. New World --技术栈--> Electron',
    ].join('\n')
    expect(buildRelationJudgeUserPrompt(extracted, golden)).toBe(expected)
    expect(buildRelationJudgeUserPrompt([], [])).toBe(['## 集合 A: 抽取的关系', '(无)', '## 集合 B: golden 关系', '(无)'].join('\n'))
  })

  it('system 契约: JSON 形状 + 一对一分配 + 不许猜测 + 标签措辞可不同', () => {
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('"matches"')
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('一对一分配')
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('不要猜测')
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('标签措辞可以不同')
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('各自从 0 开始')
    expect(RELATION_JUDGE_SYSTEM_PROMPT).toContain('{"matches":[]}')
  })
})
