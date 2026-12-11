/**
 * 双时间轴事实层纯函数测试(inc-208 · 时序知识图谱)
 *
 * 【守的是什么】
 *   ① 双时间轴区间代数: 知识时间轴 [validFrom, validUntil) 的边界语义
 *      (左闭右开), null 端点的 -∞/+∞ 语义;
 *   ② 失效的只增不删不变量: supersede 关闭区间, 历史任何时刻 as-of 可回放;
 *   ③ 状态标记检测的高精度纪律: 普通句子零误报, 显式变更/当前声明必中;
 *   ④ 检索调整的乘性口径: 当前有效 ×1.15 / 仅剩失效 ×0.9 / 无事实不动;
 *   ⑤ 时序意图条件化(inc-220): detectTemporalIntent 确定性检测(词边界防误报) +
 *      temporalAdjustmentForIntent 意图条件因子(past 抬 stale / future 中性 / current 与旧口径一致);
 *   ⑥ 显式时序锚(inc-221): parseTemporalAnchor 确定性解析(最早位置胜/未来刻意不做锚/
 *      数值上限) + temporalStateAt 锚点时刻 as-of 状态(与 temporalStateOf 同构但口径不同);
 *   ⑦ 统一时刻解析(inc-222): parseReferenceTime 三面单一实现(type/unparseable/range 三分类,
 *      镜像既有 memory_graph asOf 报错行为)。
 */
import { describe, it, expect } from 'vitest'
import {
  createFact,
  newTemporalFactId,
  isFactValidAt,
  isFactKnownAt,
  matchStateMarker,
  isStateFact,
  planInvalidationForSource,
  currentFacts,
  factsValidAt,
  factsKnownAt,
  temporalStateOf,
  temporalAdjustmentOf,
  detectTemporalIntent,
  temporalAdjustmentForIntent,
  parseTemporalAnchor,
  parseReferenceTime,
  temporalStateAt,
  TEMPORAL_FACT_ID_PREFIX,
  TEMPORAL_VALID_BOOST,
  TEMPORAL_STALE_FACTOR,
  TEMPORAL_PAST_BOOST,
  TEMPORAL_MAX_FACTS,
} from '../../electron/hermes/TemporalGraph'
import type { TemporalFact } from '../../electron/hermes/TemporalGraph'

const DAY = 86400000
const T0 = 1_800_000_000_000 // 固定纪元, 全部测试用相对时间

function fact(partial: Partial<TemporalFact> & { value: string; sourceId: string }): TemporalFact {
  return createFact(
    {
      value: partial.value,
      sourceId: partial.sourceId,
      ...(partial.validFrom !== undefined ? { validFrom: partial.validFrom } : {}),
      ...(partial.validUntil !== undefined ? { validUntil: partial.validUntil } : {}),
      ...(partial.observedAt !== undefined ? { observedAt: partial.observedAt } : {}),
      ...(partial.invalidatedAt !== undefined ? { invalidatedAt: partial.invalidatedAt } : {}),
      ...(partial.id !== undefined ? { id: partial.id } : {}),
    },
    T0,
  )
}

describe('常量口径', () => {
  it('inc-208 常量冻结', () => {
    expect(TEMPORAL_FACT_ID_PREFIX).toBe('tf_')
    expect(TEMPORAL_VALID_BOOST).toBe(1.15)
    expect(TEMPORAL_STALE_FACTOR).toBe(0.9)
    expect(TEMPORAL_PAST_BOOST).toBe(1.15)
    expect(TEMPORAL_MAX_FACTS).toBe(500)
  })
})

describe('createFact 构造与默认值', () => {
  it('缺省字段: validFrom 回落到 observedAt, 双端失效字段为 null', () => {
    const f = createFact({ value: '我现在住在杭州', sourceId: 'm1' }, T0)
    expect(f.observedAt).toBe(T0)
    expect(f.validFrom).toBe(T0)
    expect(f.validUntil).toBeNull()
    expect(f.invalidatedAt).toBeNull()
    expect(f.id.startsWith(TEMPORAL_FACT_ID_PREFIX)).toBe(true)
  })

  it('显式字段全部生效(补录旧记忆场景)', () => {
    const f = createFact(
      { value: 'v', sourceId: 'm1', validFrom: T0 - 30 * DAY, validUntil: T0 - DAY, observedAt: T0 - 29 * DAY },
      T0,
    )
    expect(f.validFrom).toBe(T0 - 30 * DAY)
    expect(f.validUntil).toBe(T0 - DAY)
    expect(f.observedAt).toBe(T0 - 29 * DAY)
  })

  it('id 生成: 前缀正确且两次生成不重复', () => {
    const a = newTemporalFactId(T0)
    const b = newTemporalFactId(T0)
    expect(a.startsWith(TEMPORAL_FACT_ID_PREFIX + T0)).toBe(true)
    expect(a).not.toBe(b)
  })
})

describe('isFactValidAt 知识时间轴(左闭右开)', () => {
  it('at = validFrom 成立(左闭), at = validUntil 不成立(右开)', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: T0, validUntil: T0 + 10 * DAY })
    expect(isFactValidAt(f, T0)).toBe(true)
    expect(isFactValidAt(f, T0 + 10 * DAY)).toBe(false)
    expect(isFactValidAt(f, T0 + 10 * DAY - 1)).toBe(true)
  })

  it('validUntil = null → 此后任何时刻都有效', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: T0 })
    expect(isFactValidAt(f, T0 + 365 * DAY)).toBe(true)
  })

  it('validFrom = null → 视为 -∞(任意过去时刻都成立)', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: null, validUntil: T0 + DAY })
    expect(isFactValidAt(f, T0 - 100 * DAY)).toBe(true)
    expect(isFactValidAt(f, T0 + DAY)).toBe(false)
  })

  it('双 null → 恒成立', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: null, validUntil: null })
    expect(isFactValidAt(f, 0)).toBe(true)
    expect(isFactValidAt(f, T0 + 10 * DAY)).toBe(true)
  })
})

describe('isFactKnownAt 系统时间轴', () => {
  it('observedAt <= at 才可知(未来观测不可见)', () => {
    const f = fact({ value: 'v', sourceId: 'm1', observedAt: T0 })
    expect(isFactKnownAt(f, T0)).toBe(true)
    expect(isFactKnownAt(f, T0 - 1)).toBe(false)
  })
})

describe('matchStateMarker 状态标记(高精度纪律)', () => {
  it('中文变更标记 → change', () => {
    expect(matchStateMarker('我把默认编辑器改为 VS Code 了')).toBe('change')
    expect(matchStateMarker('数据库改用 PostgreSQL')).toBe('change')
    expect(matchStateMarker('不再使用 Vim 了')).toBe('change')
    expect(matchStateMarker('上个月搬到了上海')).toBe('change')
  })

  it('英文变更标记 → change', () => {
    expect(matchStateMarker('I no longer use vim')).toBe('change')
    expect(matchStateMarker('switched to Neovim last week')).toBe('change')
    expect(matchStateMarker('moved to Hangzhou')).toBe('change')
  })

  it('中文当前声明 → current', () => {
    expect(matchStateMarker('我现在住在杭州')).toBe('current')
    expect(matchStateMarker('目前使用 React 18')).toBe('current')
    expect(matchStateMarker('当前偏好深色主题')).toBe('current')
  })

  it('英文当前声明 → current', () => {
    expect(matchStateMarker('currently using Neovim')).toBe('current')
    expect(matchStateMarker('now uses pnpm as package manager')).toBe('current')
  })

  it('普通句子零误报(宁缺毋滥)', () => {
    expect(matchStateMarker('今天天气很好, 适合出门散步')).toBeNull()
    expect(matchStateMarker('他说现在就好了, 让我再等等')).toBeNull()
    expect(matchStateMarker('这段代码修复了一个空指针问题')).toBeNull()
    expect(matchStateMarker('')).toBeNull()
    expect(matchStateMarker('   ')).toBeNull()
  })

  it('change 优先于 current(同时含两类标记时按变更计)', () => {
    // "现在...改用..." 同时命中 current 模式与 change 模式 → change 优先
    expect(matchStateMarker('我现在改用 Emacs 了')).toBe('change')
  })

  it('isStateFact 与 matchStateMarker 口径一致', () => {
    expect(isStateFact('我现在住在杭州')).toBe(true)
    expect(isStateFact('今天天气很好')).toBe(false)
  })
})

describe('planInvalidationForSource 失效(只增不删)', () => {
  it('关闭来源的全部有效事实, 他源不动', () => {
    const facts = [
      fact({ id: 'f1', value: 'a', sourceId: 'm1', validFrom: T0 - DAY }),
      fact({ id: 'f2', value: 'b', sourceId: 'm2', validFrom: T0 - DAY }),
    ]
    const { updated, closed } = planInvalidationForSource(facts, 'm1', T0)
    expect(closed.map((f) => f.id)).toEqual(['f1'])
    expect(updated.find((f) => f.id === 'f1')!.validUntil).toBe(T0)
    expect(updated.find((f) => f.id === 'f1')!.invalidatedAt).toBe(T0)
    // 他源原样
    expect(updated.find((f) => f.id === 'f2')).toBe(facts[1])
  })

  it('幂等: 第二次调用返回空(已失效不再命中)', () => {
    const facts = [fact({ id: 'f1', value: 'a', sourceId: 'm1' })]
    const first = planInvalidationForSource(facts, 'm1', T0)
    const second = planInvalidationForSource(first.updated, 'm1', T0 + DAY)
    expect(second.closed).toHaveLength(0)
    expect(second.updated).toEqual(first.updated)
  })

  it('已失效事实的原有区间不被改写(历史保真)', () => {
    const dead = fact({ id: 'f1', value: 'a', sourceId: 'm1', validFrom: T0 - 2 * DAY, validUntil: T0 - DAY, invalidatedAt: T0 - DAY })
    const { updated, closed } = planInvalidationForSource([dead], 'm1', T0)
    expect(closed).toHaveLength(0)
    expect(updated[0]).toEqual(dead)
  })

  it('不可变: 原数组与原事实对象不被修改', () => {
    const f1 = fact({ id: 'f1', value: 'a', sourceId: 'm1' })
    const original = [f1]
    planInvalidationForSource(original, 'm1', T0)
    expect(f1.validUntil).toBeNull()
    expect(f1.invalidatedAt).toBeNull()
    expect(original).toHaveLength(1)
  })

  it('混合来源: 只关目标来源的有效事实', () => {
    const facts = [
      fact({ id: 'f1', value: 'a', sourceId: 'm1' }),
      fact({ id: 'f2', value: 'b', sourceId: 'm1', validUntil: T0 - DAY, invalidatedAt: T0 - DAY }),
      fact({ id: 'f3', value: 'c', sourceId: 'm2' }),
    ]
    const { updated, closed } = planInvalidationForSource(facts, 'm1', T0)
    expect(closed.map((f) => f.id)).toEqual(['f1'])
    expect(updated.find((f) => f.id === 'f2')!.validUntil).toBe(T0 - DAY)
  })
})

describe('as-of 查询(Zep 式历史回放)', () => {
  // Zep 核心场景: 用户住址变迁。旧事实失效而非删除, 任何时刻可回放。
  const old = fact({ id: 'f-old', value: '我以前住在北京', sourceId: 'm1', validFrom: T0 - 3 * DAY, validUntil: T0 - DAY, invalidatedAt: T0 - DAY, observedAt: T0 - 3 * DAY })
  const now = fact({ id: 'f-new', value: '我现在住在杭州', sourceId: 'm2', validFrom: T0 - DAY, observedAt: T0 - DAY })
  const all = [old, now]

  it('知识 as-of: 过去时刻回放旧事实, 当前时刻只见新事实', () => {
    const atPast = factsValidAt(all, T0 - 2 * DAY)
    expect(atPast.map((f) => f.id)).toEqual(['f-old'])
    const atNow = factsValidAt(all, T0)
    expect(atNow.map((f) => f.id)).toEqual(['f-new'])
  })

  it('系统 as-of: 尚未观测到的事实不可见', () => {
    const early = factsKnownAt(all, T0 - 2 * DAY)
    expect(early.map((f) => f.id)).toEqual(['f-old'])
  })

  it('currentFacts 只取双 null', () => {
    expect(currentFacts(all).map((f) => f.id)).toEqual(['f-new'])
  })

  it('失效后旧事实仍可按知识时间轴回放(只增不删的回报)', () => {
    const { updated } = planInvalidationForSource(all, 'm1', T0)
    // 失效发生在 T0, 但 T0-2D 时刻该事实仍然有效(as-of 不受事后失效影响)
    expect(factsValidAt(updated, T0 - 2 * DAY).map((f) => f.id)).toEqual(['f-old'])
  })
})

describe('temporalStateOf + temporalAdjustmentOf 检索调整', () => {
  it('无事实 → null → 因子 1.0(多数记忆走这里, 零侵入)', () => {
    expect(temporalStateOf([])).toBeNull()
    expect(temporalAdjustmentOf(null)).toBe(1)
  })

  it('有当前有效事实 → ×1.15', () => {
    const state = temporalStateOf([fact({ value: 'a', sourceId: 'm1' })])
    expect(state!.hasCurrent).toBe(true)
    expect(temporalAdjustmentOf(state)).toBe(TEMPORAL_VALID_BOOST)
  })

  it('仅剩已失效事实 → ×0.9', () => {
    const dead = fact({ value: 'a', sourceId: 'm1', validUntil: T0 - DAY, invalidatedAt: T0 - DAY })
    const state = temporalStateOf([dead])
    expect(state!.hasOnlyInvalidated).toBe(true)
    expect(temporalAdjustmentOf(state)).toBe(TEMPORAL_STALE_FACTOR)
  })

  it('混合(新+旧) → 按当前有效计(加成)', () => {
    const dead = fact({ id: 'f1', value: 'a', sourceId: 'm1', validUntil: T0 - DAY, invalidatedAt: T0 - DAY })
    const live = fact({ id: 'f2', value: 'b', sourceId: 'm1' })
    const state = temporalStateOf([dead, live])
    expect(state!.hasCurrent).toBe(true)
    expect(temporalAdjustmentOf(state)).toBe(TEMPORAL_VALID_BOOST)
  })
})

describe('detectTemporalIntent 查询时序意图 (inc-220)', () => {
  it('无线索 → current(缺省, 既有行为不变)', () => {
    expect(detectTemporalIntent('住在哪')).toBe('current')
    expect(detectTemporalIntent('Hello world')).toBe('current')
    expect(detectTemporalIntent('')).toBe('current')
  })

  it('中文过去线索 → past', () => {
    expect(detectTemporalIntent('以前住哪')).toBe('past')
    expect(detectTemporalIntent('过去的项目用了什么')).toBe('past')
    expect(detectTemporalIntent('他曾经供职于哪家公司')).toBe('past')
    expect(detectTemporalIntent('当时的情况是怎样的')).toBe('past')
  })

  it('中文未来线索 → future', () => {
    expect(detectTemporalIntent('未来计划是什么')).toBe('future')
    expect(detectTemporalIntent('打算搬去哪')).toBe('future')
    expect(detectTemporalIntent('系统将要升级吗')).toBe('future')
  })

  it('英文线索: 大小写不敏感 + 词边界(Chicago⊃ago 不误报)', () => {
    expect(detectTemporalIntent('used to live here')).toBe('past')
    expect(detectTemporalIntent('USED TO live here')).toBe('past')
    expect(detectTemporalIntent('what happened 3 days ago')).toBe('past')
    expect(detectTemporalIntent('plan to move next year')).toBe('future')
    expect(detectTemporalIntent('Chicago 住哪')).toBe('current')
  })

  it('过去与未来线索并存 → 最早位置胜(语篇顺序)', () => {
    expect(detectTemporalIntent('以前打算搬去哪')).toBe('past')
    expect(detectTemporalIntent('以后会怎样, 以前呢')).toBe('future')
  })

  it('「曾」兼姓氏的已记录取舍: 曾先生 → past(意图只影响乘性因子, 成本低)', () => {
    expect(detectTemporalIntent('曾先生住哪')).toBe('past')
  })
})


describe('temporalAdjustmentForIntent 意图条件因子 (inc-220)', () => {
  const current = { hasCurrent: true, hasOnlyInvalidated: false }
  const staleOnly = { hasCurrent: false, hasOnlyInvalidated: true }

  it('null(无事实) → 三种意图都 1.0(零侵入不变)', () => {
    expect(temporalAdjustmentForIntent(null, 'current')).toBe(1)
    expect(temporalAdjustmentForIntent(null, 'past')).toBe(1)
    expect(temporalAdjustmentForIntent(null, 'future')).toBe(1)
  })

  it('current 意图与 temporalAdjustmentOf 完全一致(防口径漂移)', () => {
    expect(temporalAdjustmentForIntent(current, 'current')).toBe(temporalAdjustmentOf(current))
    expect(temporalAdjustmentForIntent(staleOnly, 'current')).toBe(temporalAdjustmentOf(staleOnly))
    expect(temporalAdjustmentForIntent(current, 'current')).toBe(TEMPORAL_VALID_BOOST)
    expect(temporalAdjustmentForIntent(staleOnly, 'current')).toBe(TEMPORAL_STALE_FACTOR)
  })

  it('past 意图: staleOnly → TEMPORAL_PAST_BOOST, hasCurrent → 1(中性不降)', () => {
    expect(temporalAdjustmentForIntent(staleOnly, 'past')).toBe(TEMPORAL_PAST_BOOST)
    expect(temporalAdjustmentForIntent(current, 'past')).toBe(1)
  })

  it('future 意图: 全部中性 1.0(事实层暂无未来生效计划, 无信号可用)', () => {
    expect(temporalAdjustmentForIntent(staleOnly, 'future')).toBe(1)
    expect(temporalAdjustmentForIntent(current, 'future')).toBe(1)
  })
})

describe('parseTemporalAnchor 显式时序锚 (inc-221)', () => {
  it('无锚 → null(模糊意图是 detectTemporalIntent 的领域, 零互相干扰)', () => {
    expect(parseTemporalAnchor('住在哪', T0)).toBeNull()
    expect(parseTemporalAnchor('以前住哪', T0)).toBeNull()
    expect(parseTemporalAnchor('', T0)).toBeNull()
    expect(parseTemporalAnchor('Chicago', T0)).toBeNull()
  })

  it('未来表达刻意不做锚(写侧尚无未来生效事实, 锚定只会误导)', () => {
    expect(parseTemporalAnchor('明天搬去哪', T0)).toBeNull()
    expect(parseTemporalAnchor('下周的计划', T0)).toBeNull()
    expect(parseTemporalAnchor('明天呢', T0)).toBeNull()
  })

  it('中文 N-单位: 数字/中文数字 × 单位 × 前', () => {
    expect(parseTemporalAnchor('3天前住在哪', T0)).toBe(T0 - 3 * DAY)
    expect(parseTemporalAnchor('三天前住在哪', T0)).toBe(T0 - 3 * DAY)
    expect(parseTemporalAnchor('两周前住在哪', T0)).toBe(T0 - 14 * DAY)
    expect(parseTemporalAnchor('2小时前在哪', T0)).toBe(T0 - 2 * 3600000)
    expect(parseTemporalAnchor('3个月以前', T0)).toBe(T0 - 90 * DAY)
    expect(parseTemporalAnchor('三年前', T0)).toBe(T0 - 3 * 365 * DAY)
  })

  it('中文数字 ≤99: 十/十五/二十三/两', () => {
    expect(parseTemporalAnchor('十天前在哪', T0)).toBe(T0 - 10 * DAY)
    expect(parseTemporalAnchor('十五天前在哪', T0)).toBe(T0 - 15 * DAY)
    expect(parseTemporalAnchor('二十三天前在哪', T0)).toBe(T0 - 23 * DAY)
    expect(parseTemporalAnchor('两个月前', T0)).toBe(T0 - 60 * DAY)
  })

  it('中文词面锚: 昨天/前天/上周/上个月/去年', () => {
    expect(parseTemporalAnchor('昨天做了什么', T0)).toBe(T0 - DAY)
    expect(parseTemporalAnchor('前天呢', T0)).toBe(T0 - 2 * DAY)
    expect(parseTemporalAnchor('上周的会议', T0)).toBe(T0 - 7 * DAY)
    expect(parseTemporalAnchor('上个月', T0)).toBe(T0 - 30 * DAY)
    expect(parseTemporalAnchor('去年在哪工作', T0)).toBe(T0 - 365 * DAY)
  })

  it('英文锚: yesterday/last week/N days ago(词边界防子串误报)', () => {
    expect(parseTemporalAnchor('what did I do yesterday', T0)).toBe(T0 - DAY)
    expect(parseTemporalAnchor('last week project', T0)).toBe(T0 - 7 * DAY)
    expect(parseTemporalAnchor('where I lived 3 days ago', T0)).toBe(T0 - 3 * DAY)
    expect(parseTemporalAnchor('last weekend', T0)).toBeNull() // weekend ⊃ week, 词边界防误报
  })

  it('多锚 → 最早位置胜; 超限跳过的表达式不阻塞后续锚', () => {
    expect(parseTemporalAnchor('去年和前年比, 前年呢', T0)).toBe(T0 - 365 * DAY)
    expect(parseTemporalAnchor('昨天说过3天前的事', T0)).toBe(T0 - DAY)
    expect(parseTemporalAnchor('40000天前和昨天', T0)).toBe(T0 - DAY)
  })

  it('数值上限 36500: 超过即跳过 → null', () => {
    expect(parseTemporalAnchor('36500天前', T0)).toBe(T0 - 36500 * DAY)
    expect(parseTemporalAnchor('36501天前', T0)).toBeNull()
  })

  it('记录在案的取舍: 半/百中文数字不支持(数字形式可用)', () => {
    expect(parseTemporalAnchor('半年前', T0)).toBeNull()
    expect(parseTemporalAnchor('百天前', T0)).toBeNull()
    expect(parseTemporalAnchor('100天前', T0)).toBe(T0 - 100 * DAY)
  })
})

describe('temporalStateAt 锚点时刻状态 (inc-221)', () => {
  it('无事实 → null(零侵入不变)', () => {
    expect(temporalStateAt([], T0)).toBeNull()
  })

  it('锚点时刻成立 → hasCurrent; 区间关闭后 → hasOnlyInvalidated', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: T0 - 2 * DAY, validUntil: T0 - DAY, invalidatedAt: T0 - DAY })
    expect(temporalStateAt([f], T0 - 3 * DAY / 2)!.hasCurrent).toBe(true)
    const now = temporalStateAt([f], T0)!
    expect(now.hasCurrent).toBe(false)
    expect(now.hasOnlyInvalidated).toBe(true)
  })

  it('validFrom 未到达的事实 → 锚点时刻不算当前', () => {
    const f = fact({ value: 'v', sourceId: 'm1', validFrom: T0 + DAY })
    expect(temporalStateAt([f], T0)!.hasCurrent).toBe(false)
    expect(temporalStateAt([f], T0 + 2 * DAY)!.hasCurrent).toBe(true)
  })

  it('口径防漂移: 未被取代的事实在 at=T0 与 temporalStateOf 一致', () => {
    const live = fact({ value: 'b', sourceId: 'm1' })
    expect(temporalStateAt([live], T0)).toEqual(temporalStateOf([live]))
    const dead = fact({ value: 'a', sourceId: 'm1', validUntil: T0 - DAY, invalidatedAt: T0 - DAY })
    expect(temporalStateAt([dead], T0)).toEqual(temporalStateOf([dead]))
  })
})

describe('parseReferenceTime 统一时刻解析 (inc-222)', () => {
  it('毫秒时间戳 → ok(0/负值合法 —— 历史回放语义)', () => {
    expect(parseReferenceTime(T0)).toEqual({ ok: true, value: T0 })
    expect(parseReferenceTime(0)).toEqual({ ok: true, value: 0 })
    expect(parseReferenceTime(-DAY)).toEqual({ ok: true, value: -DAY })
  })

  it('数字字符串 / ISO-8601 字符串 → ok', () => {
    expect(parseReferenceTime(String(T0))).toEqual({ ok: true, value: T0 })
    expect(parseReferenceTime(new Date(T0).toISOString())).toEqual({ ok: true, value: T0 })
  })

  it('无法解析字符串 → unparseable(工具面明确报错)', () => {
    expect(parseReferenceTime('not-a-time')).toEqual({ ok: false, reason: 'unparseable' })
    expect(parseReferenceTime('')).toEqual({ ok: false, reason: 'unparseable' })
    expect(parseReferenceTime('   ')).toEqual({ ok: false, reason: 'unparseable' })
  })

  it('类型不符 → type(非有限数也归 type —— 镜像既有 asOf 行为)', () => {
    expect(parseReferenceTime(true)).toEqual({ ok: false, reason: 'type' })
    expect(parseReferenceTime(null)).toEqual({ ok: false, reason: 'type' })
    expect(parseReferenceTime({ weird: 1 })).toEqual({ ok: false, reason: 'type' })
    expect(parseReferenceTime(NaN)).toEqual({ ok: false, reason: 'type' })
    expect(parseReferenceTime(Infinity)).toEqual({ ok: false, reason: 'type' })
  })

  it('范围 ±8.64e15: 超限 → range(数字字符串溢出也归 range —— 镜像既有行为)', () => {
    expect(parseReferenceTime(8.64e15 + 1)).toEqual({ ok: false, reason: 'range' })
    expect(parseReferenceTime(-(8.64e15 + 1))).toEqual({ ok: false, reason: 'range' })
    expect(parseReferenceTime('99999999999999999999999')).toEqual({ ok: false, reason: 'range' })
    expect(parseReferenceTime(8.64e15)).toEqual({ ok: true, value: 8.64e15 })
  })
})
