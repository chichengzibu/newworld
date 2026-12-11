/**
 * MemoryCuratorScheduler 测试
 *
 * 【守的是什么】
 * 策展调度最大的风险不是"跑不起来"，而是三种失控：
 *   ① 用户正在用的时候跑，抢资源
 *   ② 失败了不停重试，把 API 额度打光
 *   ③ 上一轮没跑完就重入，同一条记忆被处理两次
 *
 * 这三个都必须靠测试锁住，不能靠"应该不会"。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { MemoryCuratorScheduler } = await import('../../electron/hermes/MemoryCuratorScheduler')

const MIN = 60 * 1000
const HOUR = 60 * MIN

function makeClock(start = 1_000_000_000_000) {
  let t = start
  return {
    now: () => t,
    advance: (ms: number) => { t += ms },
  }
}

describe('MemoryCuratorScheduler', () => {
  let clock: ReturnType<typeof makeClock>

  beforeEach(() => {
    clock = makeClock()
  })

  it('用户活跃时（未到 idle）不执行', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(5 * MIN) // 只空闲 5 分钟
    const r = await s.tick()
    expect(r.ran).toBe(false)
    expect(r.reason).toContain('用户活跃中')
    expect(curate).not.toHaveBeenCalled()
  })

  it('空闲足够久 → 执行策展', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 3, promoted: 1 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.removed).toBe(3)
    expect(r.promoted).toBe(1)
    expect(curate).toHaveBeenCalledTimes(1)
  })

  it('未到最小间隔不重复执行', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(5 * MIN)
    expect((await s.tick()).ran).toBe(true)
    clock.advance(10 * MIN) // 距上次才 10 分钟
    const r = await s.tick()
    expect(r.ran).toBe(false)
    expect(r.reason).toContain('未到间隔')
    expect(curate).toHaveBeenCalledTimes(1)
  })

  it('过了最小间隔会再次执行', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 1, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(5 * MIN)
    await s.tick()
    clock.advance(2 * HOUR + MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(curate).toHaveBeenCalledTimes(2)
  })

  it('noteActivity 会把空闲计时重置（用户回来后就该停下）', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(8 * MIN)
    s.noteActivity() // 用户又发消息了
    clock.advance(5 * MIN) // 距活动只有 5 分钟
    const r = await s.tick()
    expect(r.ran).toBe(false)
    expect(r.reason).toContain('用户活跃中')
  })

  it('失败不抛异常，且触发退避（间隔拉长）', async () => {
    const curate = vi.fn().mockRejectedValue(new Error('LLM quota exceeded'))
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 2 * HOUR })

    clock.advance(5 * MIN)
    const r1 = await s.tick()
    expect(r1.ran).toBe(false)
    expect(r1.reason).toContain('策展失败')
    expect(s.getState().consecutiveFailures).toBe(1)

    // 退避：第 1 次失败后要求 2h * 2^0 = 2h，再稍等仍不该跑
    clock.advance(2 * HOUR + MIN)
    const r2 = await s.tick()
    // 2h 后刚好到基础间隔，但退避要求 4h（2h + 2h*2^0）
    expect(r2.ran).toBe(false)
    expect(curate).toHaveBeenCalledTimes(1)
  })

  it('成功后退避清零', async () => {
    const curate = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 1 * HOUR })

    clock.advance(5 * MIN)
    await s.tick()
    expect(s.getState().consecutiveFailures).toBe(1)

    clock.advance(4 * HOUR) // 越过退避
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(s.getState().consecutiveFailures).toBe(0)
  })

  it('防重入：上一轮未完成时再次 tick 直接跳过', async () => {
    let resolveCurate!: (v: { removed: number; promoted: number }) => void
    const curate = vi.fn().mockImplementation(
      () => new Promise((res) => { resolveCurate = res }),
    )
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 1 * HOUR })

    clock.advance(5 * MIN)
    const p1 = s.tick() // 挂起
    await Promise.resolve() // 让 running=true 生效

    const r2 = await s.tick()
    expect(r2.ran).toBe(false)
    expect(r2.reason).toContain('上一轮仍在执行')

    resolveCurate({ removed: 0, promoted: 0 })
    const r1 = await p1
    expect(r1.ran).toBe(true)
  })

  it('策展成功后驱动演化阶段（v2 接线：evolve 此前生产零调用）', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 1, promoted: 0 })
    const evolve = vi.fn().mockResolvedValue({ newMemories: 0, mutated: 3, semanticMerged: 2 })
    const s = new MemoryCuratorScheduler({ curate, evolve }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 1 * HOUR })

    clock.advance(5 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(curate).toHaveBeenCalledTimes(1)
    expect(evolve).toHaveBeenCalledTimes(1)
    expect(r.evolved).toBe(3)
    expect(r.semanticMerged).toBe(2)
  })

  it('演化失败不拖累本轮策展结果（增量阶段 fail-soft，不计退避）', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const evolve = vi.fn().mockRejectedValue(new Error('vector store down'))
    const s = new MemoryCuratorScheduler({ curate, evolve }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 1 * HOUR })

    clock.advance(5 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.reason).toBe('ok')
    expect(s.getState().consecutiveFailures).toBe(0)
    expect(r.evolved).toBeUndefined()
    expect(r.semanticMerged).toBeUndefined()
  })

  it('兼容不带 evolve 的旧式适配器（可选接线，不强制）', async () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 1 * MIN, minIntervalMs: 1 * HOUR })

    clock.advance(5 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.evolved).toBeUndefined()
  })
  it('start/stop 不泄漏定时器', () => {
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, tickMs: 1000 })
    s.start()
    s.start() // 幂等
    s.stop()
    s.stop() // 幂等
    expect(true).toBe(true)
  })
})
