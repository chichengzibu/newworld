/**
 * 反思综合测试(inc-207 · 记忆与自进化 v2)
 *
 * 【守的是什么】
 *   ① planReflection 的触发/聚类/资格口径(纯函数, 确定性);
 *   ② 防自吸收(reflection 产物不作材料)与防重复(reflected 来源跳过);
 *   ③ 调度器接线: reflect 是增量阶段 —— 失败只记日志, 不影响本轮 ran。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

import type { ReflectableMemory } from '../../electron/hermes/MemoryReflection'
const { planReflection, REFLECTION_MIN_NEW_MEMORIES, REFLECTION_CLUSTER_MIN_SIZE, REFLECTION_MAX_TOPICS } = await import(
  '../../electron/hermes/MemoryReflection'
)
const { MemoryCuratorScheduler } = await import('../../electron/hermes/MemoryCuratorScheduler')

const DAY = 86400000
const NOW = 1_800_000_000_000
const MIN = 60 * 1000
const HOUR = 60 * MIN

let seq = 0
function memo(partial: Partial<ReflectableMemory> & { content: string; ageDays?: number }): ReflectableMemory {
  seq += 1
  return {
    id: partial.id ?? `m${seq}`,
    content: partial.content,
    timestamp: partial.timestamp ?? NOW - (partial.ageDays ?? 1) * DAY,
    type: partial.type ?? 'experience',
    tags: partial.tags,
  }
}

/** 主题 A 变体(数据库备份): 两两词面 containment 高。 */
const themeA = () => [
  memo({ content: '数据库备份策略每周日全量执行', ageDays: 5 }),
  memo({ content: '数据库备份策略改为每周日凌晨执行', ageDays: 6 }),
  memo({ content: '数据库备份策略在每周日全量执行完毕', ageDays: 7 }),
  memo({ content: '数据库备份策略每周日执行全量备份任务', ageDays: 8 }),
]
/** 主题 B 变体(邮件汇报): 与 A 无词面交集。 */
const themeB = () => [
  memo({ content: '邮件汇报格式每月汇总发送', ageDays: 4 }),
  memo({ content: '邮件汇报格式改为每月汇总发送', ageDays: 9 }),
  memo({ content: '邮件汇报格式在每月汇总后发送', ageDays: 10 }),
  memo({ content: '邮件汇报格式每月汇总发送报告', ageDays: 11 }),
]
const noise = (n: number) =>
  Array.from({ length: n }, (_, i) => memo({ content: `无关记忆内容编号${i}关于前端构建缓存优化说明`, ageDays: 12 + i }))

describe('planReflection 触发口径', () => {
  it('常量', () => {
    expect(REFLECTION_MIN_NEW_MEMORIES).toBe(12)
    expect(REFLECTION_CLUSTER_MIN_SIZE).toBe(3)
    expect(REFLECTION_MAX_TOPICS).toBe(2)
  })

  it('新增不足 → 不反思', () => {
    const items = [...themeA(), ...themeB(), ...noise(2)] // 10 条 < 12
    const plan = planReflection(items, { now: NOW, lastReflectionAt: 0 })
    expect(plan.shouldReflect).toBe(false)
    expect(plan.reason).toContain('新增记忆')
  })

  it('达到阈值 → 触发并产出话题', () => {
    const items = [...themeA(), ...themeB(), ...noise(4)] // 12 条
    const plan = planReflection(items, { now: NOW, lastReflectionAt: 0 })
    expect(plan.shouldReflect).toBe(true)
    expect(plan.topics.length).toBeGreaterThanOrEqual(1)
    expect(plan.topics.length).toBeLessThanOrEqual(REFLECTION_MAX_TOPICS)
    for (const t of plan.topics) expect(t.size).toBeGreaterThanOrEqual(REFLECTION_CLUSTER_MIN_SIZE)
  })

  it('lastReflectionAt 之后的新增才算数', () => {
    const items = [...themeA(), ...themeB(), ...noise(4)]
    // 所有记忆都在 12 天前之前? 否 —— 设 lastReflectionAt 为最新记忆之后 → 新增 0
    const latest = Math.max(...items.map((m) => m.timestamp))
    const plan = planReflection(items, { now: NOW, lastReflectionAt: latest })
    expect(plan.shouldReflect).toBe(false)
    expect(plan.newCount).toBe(0)
  })

  it('缺省 lastReflectionAt → 在窗记忆全算新增', () => {
    const items = [...themeA(), ...themeB(), ...noise(4)]
    const plan = planReflection(items, { now: NOW })
    expect(plan.newCount).toBe(12)
  })
})

describe('planReflection 聚类与资格', () => {
  it('两个主题 → 各自成簇(至多 maxTopics)', () => {
    const items = [...themeA(), ...themeB(), ...noise(4)]
    const plan = planReflection(items, { now: NOW })
    expect(plan.topics).toHaveLength(2)
    const sizes = plan.topics.map((t) => t.size).sort((a, b) => b - a)
    expect(sizes[0]).toBeGreaterThanOrEqual(4)
  })

  it('maxTopics 封顶', () => {
    const themeC = Array.from({ length: 4 }, (_, i) => memo({ content: `技能固化流程第${i}步文档化归档要求`, ageDays: 13 + i }))
    const items = [...themeA(), ...themeB(), ...themeC, ...noise(4)]
    const plan = planReflection(items, { now: NOW })
    expect(plan.topics.length).toBeLessThanOrEqual(REFLECTION_MAX_TOPICS)
  })

  it('不足最小簇长的主题不成话题', () => {
    const small = [memo({ content: '数据库备份策略每周日全量执行', ageDays: 5 }), memo({ content: '数据库备份策略每周日凌晨执行', ageDays: 6 })]
    const b = themeB()
    const items = [...small, ...b, ...noise(8)] // A 主题只有 2 条; noise 自身可能成簇, 只断言 small 被排除
    const plan = planReflection(items, { now: NOW })
    const allIds = new Set(plan.topics.flatMap((t) => t.ids))
    for (const s of small) expect(allIds.has(s.id)).toBe(false)
    for (const m of b) expect(allIds.has(m.id)).toBe(true) // B 主题必须成话题
    expect(plan.topics.length).toBeGreaterThanOrEqual(1)
  })

  it('reflected/reflection 标签不参与; core 不参与; 窗外不参与', () => {
    const base = [...themeA(), ...themeB(), ...noise(8)] // 12 条触发
    const tagged = [
      memo({ content: '数据库备份策略每周日全量执行记录', ageDays: 3, tags: ['reflected'] }),
      memo({ content: '数据库备份策略每周日凌晨全量执行记录', ageDays: 3, tags: ['reflection', 'synthesized'] }),
      memo({ content: '用户核心画像内容一条', ageDays: 3, type: 'core' }),
      memo({ content: '数据库备份策略很久以前的执行记录', ageDays: 45 }),
    ]
    const plan = planReflection([...base, ...tagged], { now: NOW })
    const allIds = new Set(plan.topics.flatMap((t) => t.ids))
    for (const m of tagged) expect(allIds.has(m.id)).toBe(false)
  })

  it('contents 样例至多 5 条, ids 保全簇', () => {
    const bigTheme = Array.from({ length: 7 }, (_, i) => memo({ content: `数据库备份策略每周日全量执行任务${i}号批次记录`, ageDays: 5 }))
    const items = [...bigTheme, ...themeB(), ...noise(4)]
    const plan = planReflection(items, { now: NOW })
    const big = plan.topics.find((t) => t.size === 7)
    expect(big).toBeDefined()
    expect(big!.contents).toHaveLength(5)
    expect(big!.ids).toHaveLength(7)
  })

  it('确定性: 输入序不影响输出', () => {
    const items = [...themeA(), ...themeB(), ...noise(4)]
    const a = planReflection(items, { now: NOW })
    const b = planReflection([...items].reverse(), { now: NOW })
    expect(a.topics.map((t) => t.ids)).toEqual(b.topics.map((t) => t.ids))
  })
})

describe('MemoryCuratorScheduler 反思接线(inc-207)', () => {
  let t: number
  const clock = { now: () => t, advance: (ms: number) => { t += ms } }

  beforeEach(() => {
    t = 1_000_000_000_000
  })

  function makeScheduler(adapter: { curate: unknown; evolve?: unknown; reflect?: unknown }) {
    return new MemoryCuratorScheduler(adapter as never, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR, tickMs: 5 * MIN })
  }

  it('reflect 成功 → 报告带 reflection 字段', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const evolve = vi.fn().mockResolvedValue({ mutated: 0 })
    const reflect = vi.fn().mockResolvedValue({ ran: true, reason: 'ok', topics: 2, synthesized: 3 })
    const s = makeScheduler({ curate, evolve, reflect })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.reflection).toEqual({ topics: 2, synthesized: 3 })
  })

  it('reflect 未触发(ran false) → 报告不带 reflection', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const reflect = vi.fn().mockResolvedValue({ ran: false, reason: '新增记忆不足', topics: 0, synthesized: 0 })
    const s = makeScheduler({ curate, reflect })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.reflection).toBeUndefined()
  })

  it('reflect 抛错 → 不影响本轮 ran, 只记日志', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 1, promoted: 0 })
    const reflect = vi.fn().mockRejectedValue(new Error('LLM 超时'))
    const s = makeScheduler({ curate, reflect })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.removed).toBe(1)
    expect(r.reflection).toBeUndefined()
  })

  it('adapter 无 reflect → 正常策展(向后兼容)', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = makeScheduler({ curate })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.reflection).toBeUndefined()
  })
})
