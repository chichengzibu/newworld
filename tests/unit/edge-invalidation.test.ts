/**
 * 边失效内核与时序查询单测(inc-218/219) —— planEdgeInvalidations 纯函数纪律 + relationValidAt 区间代数。
 *
 * 【守的是什么】
 *   ① 否定标签: 前缀剥离正确/空尾不成信号/对应正向边被失效且信号计数;
 *   ② change 取代: 只 change 标记触发, 只触既有同 from 同 label 不同 to 的有效边;
 *   ③ 多值谓词安全: 使用/成员/依赖/技术栈无标记永不取代;
 *   ④ 纪律: 计划器纯(不变更入参)/一边只失效一次/已失效边跳过/批内关系不互失效。
 *   ⑤ as-of 区间代数(inc-219): 左闭右开边界/null=±∞/未来 validFrom 尚未成立/死边只在失效前有效。
 */
import { describe, it, expect } from 'vitest'
import {
  parseNegationLabel,
  planEdgeInvalidations,
  relationValidAt,
  relationsValidAt,
  GRAPH_NEGATION_PREFIXES,
} from '../../electron/hermes/EntityGraph'
import type { GraphRelation, IncomingEdgeSignal } from '../../electron/hermes/EntityGraph'

const T0 = 1_800_000_000_000
const DAY = 86400000

function rel(fromId: string, toId: string, label: string, extra: Partial<GraphRelation> = {}): GraphRelation {
  return {
    id: 'rel_' + fromId + '_' + toId + '_' + label,
    fromId,
    toId,
    label,
    factId: null,
    validFrom: T0,
    validUntil: null,
    confidence: 0.8,
    ...extra,
  }
}

function sig(
  fromId: string,
  toId: string,
  label: string,
  opts: { factId?: string | null; stateMarker?: 'change' | 'current' | null } = {},
): IncomingEdgeSignal {
  return { fromId, toId, label, factId: opts.factId ?? null, stateMarker: opts.stateMarker ?? null }
}

describe('parseNegationLabel 否定标签解析', () => {
  it('前缀剥离: 不再使用→使用, 从不依赖→依赖, 没有使用→使用', () => {
    expect(parseNegationLabel('不再使用')).toBe('使用')
    expect(parseNegationLabel('从不依赖')).toBe('依赖')
    expect(parseNegationLabel('没有使用')).toBe('使用')
  })

  it('非否定标签返回 null', () => {
    expect(parseNegationLabel('使用')).toBeNull()
    expect(parseNegationLabel('构建')).toBeNull()
    expect(parseNegationLabel('')).toBeNull()
  })

  it('空尾不成信号: 裸否定前缀 → null', () => {
    expect(parseNegationLabel('不再')).toBeNull()
    expect(parseNegationLabel('从不')).toBeNull()
    expect(parseNegationLabel('没有')).toBeNull()
  })

  it('前缀表纪律: 仅三个明确前缀(跨语言属 backlog)', () => {
    expect(GRAPH_NEGATION_PREFIXES).toEqual(['不再', '从不', '没有'])
  })
})

describe('planEdgeInvalidations 否定信号', () => {
  const a = 'ent_a'
  const b = 'ent_b'

  it('否定信号失效对应正向边 + 信号计数 + 触发溯源', () => {
    const existing = [rel(a, b, '使用')]
    const plan = planEdgeInvalidations(existing, [sig(a, b, '不再使用', { factId: 'f9' })])
    expect(plan.negationSignalIndices).toEqual([0])
    expect(plan.invalidations).toHaveLength(1)
    expect(plan.invalidations[0].relation).toBe(existing[0])
    expect(plan.invalidations[0].reason).toBe('negated')
    expect(plan.invalidations[0].triggerFactId).toBe('f9')
  })

  it('否定信号不越界: 不同 to 或不同正向标签都不动', () => {
    const e1 = rel(a, b, '使用')
    const e2 = rel(a, 'ent_c', '使用')
    const e3 = rel(a, b, '依赖')
    const plan = planEdgeInvalidations([e1, e2, e3], [sig(a, b, '不再使用')])
    expect(plan.invalidations).toHaveLength(1)
    expect(plan.invalidations[0].relation).toBe(e1)
  })

  it('无对应正向边: 信号仍计数但无失效动作', () => {
    const plan = planEdgeInvalidations([rel(a, 'ent_c', '使用')], [sig(a, b, '不再使用')])
    expect(plan.negationSignalIndices).toEqual([0])
    expect(plan.invalidations).toEqual([])
  })

  it('已失效的正向边跳过', () => {
    const dead = rel(a, b, '使用', { validUntil: T0 - 1 })
    const plan = planEdgeInvalidations([dead], [sig(a, b, '不再使用')])
    expect(plan.invalidations).toEqual([])
    expect(plan.negationSignalIndices).toEqual([0])
  })
})

describe('planEdgeInvalidations change 取代', () => {
  const a = 'ent_a'

  it('change 标记: 同 from 同 label 不同 to 的既有边被取代', () => {
    const old = rel(a, 'ent_old', '构建')
    const plan = planEdgeInvalidations([old], [sig(a, 'ent_new', '构建', { factId: 'f1', stateMarker: 'change' })])
    expect(plan.invalidations).toHaveLength(1)
    expect(plan.invalidations[0].relation).toBe(old)
    expect(plan.invalidations[0].reason).toBe('superseded')
    expect(plan.invalidations[0].triggerFactId).toBe('f1')
  })

  it('同 to 不取代(那是再断言, 交 dedupe 处理)', () => {
    const same = rel(a, 'ent_x', '构建')
    const plan = planEdgeInvalidations([same], [sig(a, 'ent_x', '构建', { stateMarker: 'change' })])
    expect(plan.invalidations).toEqual([])
  })

  it('current 标记与无标记都不触发取代', () => {
    const old = rel(a, 'ent_old', '构建')
    expect(planEdgeInvalidations([old], [sig(a, 'ent_new', '构建', { stateMarker: 'current' })]).invalidations).toEqual([])
    expect(planEdgeInvalidations([old], [sig(a, 'ent_new', '构建')]).invalidations).toEqual([])
  })

  it('多值谓词无标记永不取代(使用并存)', () => {
    const e1 = rel(a, 'ent_electron', '使用')
    const e2 = rel(a, 'ent_vue3', '使用')
    const plan = planEdgeInvalidations([e1, e2], [sig(a, 'ent_vue3', '使用')])
    expect(plan.invalidations).toEqual([])
  })

  it('多值谓词带 change 标记则取代(技术栈改为 React)', () => {
    const old1 = rel(a, 'ent_electron', '技术栈')
    const old2 = rel(a, 'ent_vue3', '技术栈')
    const plan = planEdgeInvalidations([old1, old2], [sig(a, 'ent_react', '技术栈', { stateMarker: 'change' })])
    expect(plan.invalidations).toHaveLength(2)
  })

  it('不同标签不互相取代(构建 incoming 不动使用边)', () => {
    const use = rel(a, 'ent_x', '使用')
    const plan = planEdgeInvalidations([use], [sig(a, 'ent_y', '构建', { stateMarker: 'change' })])
    expect(plan.invalidations).toEqual([])
  })
})

describe('planEdgeInvalidations 纪律', () => {
  const a = 'ent_a'

  it('计划器纯: 不变更入参(validUntil 保持 null)', () => {
    const old = rel(a, 'ent_old', '构建')
    planEdgeInvalidations([old], [sig(a, 'ent_new', '构建', { stateMarker: 'change' })])
    expect(old.validUntil).toBeNull()
    expect(old.invalidatedBy).toBeUndefined()
  })

  it('一边只失效一次(多触发去重)', () => {
    const old = rel(a, 'ent_old', '构建')
    const plan = planEdgeInvalidations([old], [
      sig(a, 'ent_new1', '构建', { stateMarker: 'change', factId: 'f1' }),
      sig(a, 'ent_new2', '构建', { stateMarker: 'change', factId: 'f2' }),
    ])
    expect(plan.invalidations).toHaveLength(1)
    expect(plan.invalidations[0].triggerFactId).toBe('f1')
  })

  it('批内关系不互相失效(只触既有批前边)', () => {
    const plan = planEdgeInvalidations([], [
      sig(a, 'ent_old', '构建', { stateMarker: 'change' }),
      sig(a, 'ent_new', '构建', { stateMarker: 'change' }),
    ])
    expect(plan.invalidations).toEqual([])
  })

  it('空输入: 空计划', () => {
    const plan = planEdgeInvalidations([], [])
    expect(plan.invalidations).toEqual([])
    expect(plan.negationSignalIndices).toEqual([])
  })
})

describe('relationValidAt 区间代数 (inc-219)', () => {
  it('左闭右开: validFrom 含端点, validUntil 不含端点', () => {
    const r = rel('ent_a', 'ent_b', '负责', { validFrom: T0, validUntil: T0 + 100 })
    expect(relationValidAt(r, T0)).toBe(true)
    expect(relationValidAt(r, T0 + 99)).toBe(true)
    expect(relationValidAt(r, T0 + 100)).toBe(false)
    expect(relationValidAt(r, T0 - 1)).toBe(false)
  })

  it('validUntil null = +∞; 未来 validFrom 尚未成立', () => {
    const open = rel('ent_a', 'ent_b', '负责')
    expect(relationValidAt(open, T0 + 10 * 365 * DAY)).toBe(true)
    const future = rel('ent_a', 'ent_b', '负责', { validFrom: T0 + DAY })
    expect(relationValidAt(future, T0)).toBe(false)
    expect(relationValidAt(future, T0 + DAY)).toBe(true)
  })

  it('死边: 只在失效前有效(失效时刻即 false)', () => {
    const dead = rel('ent_b', 'ent_c', '曾供职于', {
      validFrom: T0 - DAY,
      validUntil: T0 - DAY / 2,
      invalidatedBy: 'fact_x',
    })
    expect(relationValidAt(dead, T0 - DAY)).toBe(true)
    expect(relationValidAt(dead, T0 - DAY / 2)).toBe(false)
    expect(relationValidAt(dead, T0)).toBe(false)
  })

  it('relationsValidAt 过滤有效子集(保持原序)', () => {
    const alive = rel('ent_a', 'ent_b', '负责')
    const dead = rel('ent_b', 'ent_c', '曾供职于', { validUntil: T0 - 1 })
    const future = rel('ent_c', 'ent_d', '计划', { validFrom: T0 + DAY })
    expect(relationsValidAt([dead, alive, future], T0)).toEqual([alive])
  })
})
