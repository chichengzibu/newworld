/**
 * 关系语义裁决内核测试(inc-215) —— 两件事:
 *   ① parse 防御: 围栏/杂字/非法 JSON/非数组/越界/非整数/重复分配 —— 与 parseGraphExtraction 同款纪律;
 *   ② 语义评分数学: 与 MemoryQuality matchMetrics 同口径(双空 1/1/1), 一对一去重, 防御再校验;
 *   ③ 裁决提示词契约标记: 一对一分配 + 不许猜测 + 编号语义(0 起)。
 * 全程无 LLM —— 验证的是裁决的「尺子防御」, 真实裁决质量属门禁评测(NW_MEMORY_QUALITY=1)。
 */
// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  parseRelationJudge,
  scoreRelationExtractionSemantic,
  autoMatchRelations,
  parseRelationVerify,
  combineHybridMatches,
  RELATION_VERIFY_SYSTEM_PROMPT,
  buildRelationVerifyUserPrompt,
} from '../../electron/hermes/MemoryJudge'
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

describe('MemoryJudge: 混合裁决 —— 确定性自动匹配(inc-217)', () => {
  it('精确匹配一对一: matches 正确 + 两侧未匹配索引完整', () => {
    const extracted = [
      { from: 'Alice', to: '计费服务', label: '拥有' },
      { from: '我', to: '平台团队', label: '属于' },
      { from: '计费服务', to: '账本服务', label: '依赖' },
    ]
    const golden = [
      { from: 'Alice', to: '计费服务', label: '拥有' },
      { from: '计费服务', to: '账本服务', label: '依赖' },
      { from: '用户', to: '平台团队', label: '成员' },
    ]
    const r = autoMatchRelations(extracted, golden)
    expect(r.matches).toEqual([{ extracted: 0, golden: 0 }, { extracted: 2, golden: 1 }])
    expect(r.unmatchedExtracted).toEqual([1])
    expect(r.unmatchedGolden).toEqual([2])
  })

  it('归一化口径与 MemoryQuality 一致: 空白/大小写差异仍判精确', () => {
    const extracted = [{ from: ' Alice ', to: 'New  World', label: '负责' }]
    const golden = [{ from: 'alice', to: 'new world', label: ' 负责 ' }]
    const r = autoMatchRelations(extracted, golden)
    expect(r.matches).toEqual([{ extracted: 0, golden: 0 }])
  })

  it('标签截断口径: 归一化截断到 GRAPH_LABEL_MAX_LEN, 截断点后差异不影响精确判定(与 MemoryQuality 同口径)', () => {
    const prefix = '这是一个超过二十四个字的非常长的关系标签用于测试'
    expect(prefix.length).toBe(24)
    const long1 = prefix + '甲'
    const long2 = prefix + '乙'
    expect(long1.length).toBeGreaterThan(24)
    const r1 = autoMatchRelations(
      [{ from: 'X', to: 'Y', label: long1 }],
      [{ from: 'X', to: 'Y', label: long2 }],
    )
    expect(r1.matches).toEqual([{ extracted: 0, golden: 0 }]) // 归一化截断后同键
    const r2 = autoMatchRelations(
      [{ from: 'X', to: 'Y', label: long1 }],
      [{ from: 'X', to: 'Y', label: long1 + '后缀不同' }],
    )
    expect(r2.matches).toEqual([{ extracted: 0, golden: 0 }]) // 截断点后不同仍同键 —— 截断口径的固有宽容
  })

  it('方向与标签敏感: from/to 互换或标签不同判不精确', () => {
    const extracted = [{ from: 'A', to: 'B', label: '依赖' }]
    expect(autoMatchRelations(extracted, [{ from: 'B', to: 'A', label: '依赖' }]).matches).toEqual([])
    expect(autoMatchRelations(extracted, [{ from: 'A', to: 'B', label: '使用' }]).matches).toEqual([])
  })

  it('抽取侧重复键: 只匹配首个, 其余入未匹配', () => {
    const extracted = [
      { from: 'A', to: 'B', label: '依赖' },
      { from: 'A', to: 'B', label: '依赖' },
    ]
    const golden = [{ from: 'A', to: 'B', label: '依赖' }]
    const r = autoMatchRelations(extracted, golden)
    expect(r.matches).toEqual([{ extracted: 0, golden: 0 }])
    expect(r.unmatchedExtracted).toEqual([1])
  })

  it('golden 侧重复键: 只有首个可被匹配, 第二个抽取不得复用(一对一不破)', () => {
    const extracted = [{ from: 'A', to: 'B', label: '依赖' }, { from: 'A', to: 'B', label: '依赖' }]
    const golden = [
      { from: 'A', to: 'B', label: '依赖' },
      { from: 'A', to: 'B', label: '依赖' },
    ]
    const r = autoMatchRelations(extracted, golden)
    expect(r.matches).toEqual([{ extracted: 0, golden: 0 }])
    expect(r.unmatchedExtracted).toEqual([1])
    expect(r.unmatchedGolden).toEqual([1])
  })

  it('空输入: 无匹配 + 未匹配索引完整列出', () => {
    expect(autoMatchRelations([], [])).toEqual({ matches: [], unmatchedExtracted: [], unmatchedGolden: [] })
    const r = autoMatchRelations([{ from: 'A', to: 'B', label: 'x' }], [])
    expect(r.matches).toEqual([])
    expect(r.unmatchedExtracted).toEqual([0])
  })
})

describe('MemoryJudge: 混合裁决 —— 校验解析防御(inc-217)', () => {
  it('正常解析: verdicts 全有效', () => {
    const r = parseRelationVerify('{"verdicts":[{"pair":0,"equivalent":true},{"pair":1,"equivalent":false}]}', 2)
    expect(r).toEqual({ verdicts: [{ pair: 0, equivalent: true }, { pair: 1, equivalent: false }] })
  })

  it('fence 包裹与前后杂质剥离', () => {
    const raw = '好的, 结果如下:\n```json\n{"verdicts":[{"pair":0,"equivalent":true}]}\n```\n以上。'
    const r = parseRelationVerify(raw, 1)
    expect(r).toEqual({ verdicts: [{ pair: 0, equivalent: true }] })
  })

  it('verdicts 非数组 / 无 JSON → null(契约违反)', () => {
    expect(parseRelationVerify('{"verdicts":"yes"}', 1)).toBeNull()
    expect(parseRelationVerify('完全不是 JSON', 1)).toBeNull()
    expect(parseRelationVerify('', 1)).toBeNull()
    expect(parseRelationVerify(null as unknown as string, 1)).toBeNull()
  })

  it('非法条目逐条丢弃: pair 非整数/负数/越界; 重复 pair 保留首次', () => {
    const raw = JSON.stringify({
      verdicts: [
        { pair: 0, equivalent: true },
        { pair: 1.5, equivalent: true },
        { pair: -1, equivalent: true },
        { pair: 5, equivalent: true },
        { pair: 0, equivalent: false },
        { pair: '2', equivalent: true },
        null,
        'x',
      ],
    })
    const r = parseRelationVerify(raw, 3)
    expect(r).toEqual({ verdicts: [{ pair: 0, equivalent: true }] })
  })

  it('全部无效 → 合法空结果(契约保持, 非 null)', () => {
    const r = parseRelationVerify('{"verdicts":[{"pair":99,"equivalent":true}]}', 2)
    expect(r).toEqual({ verdicts: [] })
  })

  it('equivalent 只认布尔 true: 字符串 "true"/1 按 false(保守纪律)', () => {
    const raw = JSON.stringify({ verdicts: [{ pair: 0, equivalent: 'true' }, { pair: 1, equivalent: 1 }] })
    const r = parseRelationVerify(raw, 2)
    expect(r).toEqual({ verdicts: [{ pair: 0, equivalent: false }, { pair: 1, equivalent: false }] })
  })
})

describe('MemoryJudge: 混合裁决 —— 合并与计分(inc-217)', () => {
  const cand = (ei: number, gi: number) => ({ extractedIndex: ei, goldenIndex: gi })

  it('auto + 校验 yes 合并; 校验 false 排除', () => {
    const auto = { matches: [{ extracted: 0, golden: 0 }], unmatchedExtracted: [1], unmatchedGolden: [1] }
    const verified = { verdicts: [{ pair: 0, equivalent: true }, { pair: 1, equivalent: false }] }
    const candidates = [cand(1, 1), cand(2, 0)]
    const m = combineHybridMatches(auto, verified, candidates)
    expect(m).toEqual([{ extracted: 0, golden: 0 }, { extracted: 1, golden: 1 }])
  })

  it('校验对与 auto 冲突 → 丢弃(一对一再校验)', () => {
    const auto = { matches: [{ extracted: 0, golden: 0 }], unmatchedExtracted: [], unmatchedGolden: [1] }
    const verified = { verdicts: [{ pair: 0, equivalent: true }] }
    const candidates = [cand(0, 1), cand(1, 0)]
    const m = combineHybridMatches(auto, verified, candidates)
    expect(m).toEqual([{ extracted: 0, golden: 0 }]) // pair0 = (0,1) 与 auto 同 extracted 0 → 丢弃
  })

  it('verified null / 空 verdicts → 只保留 auto; 越界 pair 丢弃', () => {
    const auto = { matches: [{ extracted: 0, golden: 0 }], unmatchedExtracted: [], unmatchedGolden: [] }
    expect(combineHybridMatches(auto, null, [])).toEqual([{ extracted: 0, golden: 0 }])
    expect(combineHybridMatches(auto, { verdicts: [] }, [])).toEqual([{ extracted: 0, golden: 0 }])
    expect(combineHybridMatches(auto, { verdicts: [{ pair: 9, equivalent: true }] }, [])).toEqual([{ extracted: 0, golden: 0 }])
  })

  it('混合计分走 scoreRelationExtractionSemantic 同口径: 全中 → 1/1/1', () => {
    const extracted = [
      { from: 'A', to: 'B', label: '依赖' },
      { from: 'C', to: 'D', label: '使用' },
    ]
    const golden = [
      { from: 'A', to: 'B', label: '依赖' },
      { from: 'D', to: 'C', label: '技术栈' },
    ]
    const auto = autoMatchRelations(extracted, golden)
    expect(auto.matches).toEqual([{ extracted: 0, golden: 0 }])
    // 候选对: unmatchedExtracted=[1] × unmatchedGolden=[1] → (1,1): C--使用-->D vs D--技术栈-->C
    const candidates = [{ extractedIndex: 1, goldenIndex: 1, extracted: extracted[1], golden: golden[1] }]
    const verified = { verdicts: [{ pair: 0, equivalent: true }] }
    const score = scoreRelationExtractionSemantic(combineHybridMatches(auto, verified, candidates), 2, 2)
    expect(score.f1).toBe(1)
    expect(score.matched).toEqual([{ extracted: 0, golden: 0 }, { extracted: 1, golden: 1 }])
  })
})

describe('MemoryJudge: 混合裁决 —— 提示词契约(inc-217)', () => {
  it('校验 system 提示词: JSON 形状 + 主客体纪律 + 我/用户同实体 + pair 整数纪律', () => {
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('{"verdicts":[{"pair":0,"equivalent":true}]}')
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('每对必须给出恰好一次裁决')
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('不允许 null 或越界')
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('「我/本人/me」与「用户」视为同一实体')
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('不等价')
    expect(RELATION_VERIFY_SYSTEM_PROMPT).toContain('不要猜测')
  })

  it('校验 user 载荷: A#/B# 索引行式渲染; 空候选 → (无)', () => {
    const prompt = buildRelationVerifyUserPrompt([
      { extractedIndex: 2, goldenIndex: 1, extracted: { from: 'Alice', to: '计费服务', label: '拥有' }, golden: { from: 'Alice', to: '计费服务', label: '负责' } },
    ])
    expect(prompt).toContain('0. A#2 Alice --拥有--> 计费服务  <=>  B#1 Alice --负责--> 计费服务')
    expect(buildRelationVerifyUserPrompt([])).toContain('(无)')
  })
})
