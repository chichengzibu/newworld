import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createAttachAutoRetry,
  ATTACH_RETRY_MAX_ATTEMPTS,
  normalizeAttachRetryWindowMinutes,
  normalizeAttachRetryInitialSeconds,
  normalizeAttachRetryAttemptCap,
} from '../../electron/channel/AttachAutoRetry'
import type { AttachDeliveryLedgerEntry } from '../../electron/channel/AttachDeliveryLedger'
import type { AttachResubmitResult } from '../../electron/channel/AttachDelivery'

/**
 * inc-330: 附件自动重试窗单元测试 —— 指数退避(2s 起, ×2, 5 分钟封顶, ±20% 抖动) + kind 终态即停
 * + in-flight 互斥 + 已被取代感知 + stop 清理(openclaw publication-retry 纪律等价)。
 * 随机注入 0.5 → 抖动因子 0.9: attempt n 延迟 = round(min(max, 2000*2^(n-1)) * 0.9)。
 */
const R = () => 0.5

function mkEntry(id: string, outs: Array<{ path: string; ok: boolean; error?: string }>, sourceId?: string): AttachDeliveryLedgerEntry {
  return {
    id,
    atMs: 1,
    channelKind: 'im-telegram',
    channelId: 'im-telegram',
    targetUserId: 'u',
    requestedCount: outs.length,
    outcomes: outs,
    ...(sourceId ? { sourceId } : {}),
  }
}

function mkHarness(result: AttachResubmitResult, ledger: AttachDeliveryLedgerEntry[] = [mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])]) {
  const calls: string[] = []
  const retry = createAttachAutoRetry({
    resubmit: async (id) => { calls.push(id); return result },
    getEntry: (id) => ledger.find((e) => e.id === id),
    listEntries: () => ledger,
    random: R,
  })
  return { retry, calls }
}

describe('inc-330: AttachAutoRetry 自动重试窗', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('失败条目 → 首延迟 1800ms 触发一次; 成功即停', async () => {
    const { retry, calls } = mkHarness({ kind: 'resubmitted', id: 'att-1' })
    retry.consider('att-1')
    expect(retry.pending()).toBe(1)
    await vi.advanceTimersByTimeAsync(1799)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['att-1'])
    await vi.advanceTimersByTimeAsync(60000)
    expect(calls).toHaveLength(1)
    expect(retry.pending()).toBe(0)
  })

  it('连续失败 → 指数退避加倍 + 尝试上限收口', async () => {
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'att-1' })
    retry.consider('att-1')
    // attempt1@1800 attempt2@3600 attempt3@7200 attempt4@14400 attempt5@28800
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3599)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(7200)
    expect(calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(14400)
    expect(calls).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(28800)
    expect(calls).toHaveLength(5)
    // 达上限(ATTACH_RETRY_MAX_ATTEMPTS)诚实收口, 不再排期
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(ATTACH_RETRY_MAX_ATTEMPTS)
    expect(retry.pending()).toBe(0)
  })

  it('终态 kind(no-upload-surface) → 一次即停不再排期', async () => {
    const { retry, calls } = mkHarness({ kind: 'no-upload-surface', id: 'att-1' })
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(1)
    expect(retry.pending()).toBe(0)
  })

  it('已被血缘成功的重投取代 → 不再自动重试(手动重投让位)', async () => {
    const ledger = [
      mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }]),
      mkEntry('att-2', [{ path: '/a', ok: true, messageId: 'm-1' }], 'att-1'),
    ]
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'att-1' }, ledger)
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(0)
    expect(retry.pending()).toBe(0)
  })

  it('in-flight 互斥: 重复 consider 不重复排期(入账事件回环纪律)', async () => {
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'att-1' })
    retry.consider('att-1')
    retry.consider('att-1')
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toHaveLength(1)
    // 失败续排后占位保留, 回环 consider 仍互斥
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(3600)
    expect(calls).toHaveLength(2)
    retry.stop()
  })

  it('stop 清空排期 → 不再触发', async () => {
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'att-1' })
    retry.consider('att-1')
    retry.stop()
    expect(retry.pending()).toBe(0)
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(0)
  })

  it('全成功条目/缺位条目/空 id → 不排期', async () => {
    const ledger = [mkEntry('att-ok', [{ path: '/a', ok: true, messageId: 'm-1' }])]
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'x' }, ledger)
    retry.consider('att-ok')
    retry.consider('att-nope')
    retry.consider('')
    retry.consider('   ')
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(0)
    expect(retry.pending()).toBe(0)
  })
})


describe('inc-331: resume 持久化恢复', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('窗内持久化失败条目重新入窗; 超窗诚实跳过', async () => {
    const now = 600000
    const fresh = mkEntry('att-fresh', [{ path: '/a', ok: false, error: 'boom' }])
    fresh.atMs = now - 1000
    const stale = mkEntry('att-stale', [{ path: '/b', ok: false, error: 'boom' }])
    stale.atMs = now - 10 * 60000
    const { retry, calls } = mkHarness({ kind: 'resubmitted', id: 'att-fresh' }, [fresh, stale])
    const scheduled = retry.resume([fresh, stale], now)
    expect(scheduled).toBe(1)
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toEqual(['att-fresh'])
    expect(retry.pending()).toBe(0)
  })

  it('已被血缘成功的条目 → resume 不让重试(与 consider 同纪律)', async () => {
    const now = 600000
    const orig = mkEntry('att-o', [{ path: '/a', ok: false, error: 'boom' }])
    orig.atMs = now - 1000
    const succ = mkEntry('att-s', [{ path: '/a', ok: true, messageId: 'm-1' }], 'att-o')
    const { retry, calls } = mkHarness({ kind: 'upload-failed', id: 'att-o' }, [orig, succ])
    const scheduled = retry.resume([orig], now)
    expect(scheduled).toBe(0)
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(0)
  })
})

describe('inc-332: status 调度快照', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('排期后快照含 id/attempt/nextRetryAt; stop 后为空', () => {
    const { retry } = mkHarness({ kind: 'resubmitted', id: 'att-1' })
    expect(retry.status()).toEqual([])
    retry.consider('att-1')
    const snap = retry.status()
    expect(snap).toHaveLength(1)
    expect(snap[0]).toMatchObject({ id: 'att-1', attempt: 1, running: false })
    expect(typeof snap[0].nextRetryAt).toBe('number')
    retry.stop()
    expect(retry.status()).toEqual([])
  })

  it('退避续排后 attempt 递增且快照同步', async () => {
    const { retry } = mkHarness({ kind: 'upload-failed', id: 'att-1' })
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(1800)
    expect(retry.status()).toHaveLength(1)
    expect(retry.status()[0]).toMatchObject({ id: 'att-1', attempt: 2 })
    expect(typeof retry.status()[0].nextRetryAt).toBe('number')
    retry.stop()
  })
})

describe('inc-333: 窗长可配置', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('normalizeAttachRetryWindowMinutes 诚实归一', () => {
    expect(normalizeAttachRetryWindowMinutes(undefined)).toBe(5)
    expect(normalizeAttachRetryWindowMinutes(3)).toBe(3)
    expect(normalizeAttachRetryWindowMinutes(1440)).toBe(1440)
    expect(normalizeAttachRetryWindowMinutes(0)).toBe(5)
    expect(normalizeAttachRetryWindowMinutes(-2)).toBe(5)
    expect(normalizeAttachRetryWindowMinutes(1.5)).toBe(5)
    expect(normalizeAttachRetryWindowMinutes('10')).toBe(5)
  })

  it('resolveMaxDelayMs 注入: 延迟封顶与 resume 窗取动态值', async () => {
    const now = 600000
    const fresh = mkEntry('att-fresh', [{ path: '/a', ok: false, error: 'boom' }])
    fresh.atMs = now - 1000
    const beyond = mkEntry('att-beyond', [{ path: '/b', ok: false, error: 'boom' }])
    beyond.atMs = now - 4000
    const ledger = [fresh, beyond]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'resubmitted', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveMaxDelayMs: () => 3600,
    })
    // resume 窗按动态 3600ms: fresh(1s 前)入窗, beyond(4s 前)超窗跳过
    expect(retry.resume([fresh, beyond], now)).toBe(1)
    // attempt1 延迟 = min(3600, 2000) * 0.9 = 1800
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toEqual(['att-fresh'])
    expect(retry.pending()).toBe(0)
  })

  it('resolveMaxDelayMs 非法值 → 回落默认常量', async () => {
    const ledger = [mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])]
    const calls2: string[] = []
    const dyn = createAttachAutoRetry({
      resubmit: async (id) => { calls2.push(id); return { kind: 'resubmitted', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveMaxDelayMs: () => -5,
    })
    dyn.consider('att-1')
    // 非法窗回落 ATTACH_RETRY_MAX_MS → attempt1 延迟仍 1800
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls2).toEqual(['att-1'])
    dyn.stop()
  })
})

describe('inc-334: 参数族可配置', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('normalizeAttachRetryInitialSeconds 诚实归一', () => {
    expect(normalizeAttachRetryInitialSeconds(undefined)).toBe(2)
    expect(normalizeAttachRetryInitialSeconds(10)).toBe(10)
    expect(normalizeAttachRetryInitialSeconds(300)).toBe(300)
    expect(normalizeAttachRetryInitialSeconds(0)).toBe(2)
    expect(normalizeAttachRetryInitialSeconds(301)).toBe(2)
    expect(normalizeAttachRetryInitialSeconds(2.5)).toBe(2)
    expect(normalizeAttachRetryInitialSeconds('5')).toBe(2)
  })

  it('normalizeAttachRetryAttemptCap 诚实归一', () => {
    expect(normalizeAttachRetryAttemptCap(undefined)).toBe(5)
    expect(normalizeAttachRetryAttemptCap(10)).toBe(10)
    expect(normalizeAttachRetryAttemptCap(50)).toBe(50)
    expect(normalizeAttachRetryAttemptCap(0)).toBe(5)
    expect(normalizeAttachRetryAttemptCap(51)).toBe(5)
    expect(normalizeAttachRetryAttemptCap(3.5)).toBe(5)
  })

  it('resolveInitialDelayMs/resolveMaxAttempts 注入: 延迟与收口取动态值', async () => {
    const ledger = [mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveInitialDelayMs: () => 500,
      resolveMaxAttempts: () => 2,
    })
    retry.consider('att-1')
    // attempt1 延迟 = min(5min, 500) * 0.9 = 450
    await vi.advanceTimersByTimeAsync(450)
    expect(calls).toHaveLength(1)
    // attempt2 延迟 = min(5min, 1000) * 0.9 = 900
    await vi.advanceTimersByTimeAsync(900)
    expect(calls).toHaveLength(2)
    // 达动态上限(2)诚实收口
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(2)
    expect(retry.pending()).toBe(0)
  })

  it('resolveMaxAttempts 非法值 → 回落默认 5', async () => {
    const ledger = [mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveMaxAttempts: () => -1,
    })
    retry.consider('att-1')
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(60000)
    }
    expect(calls).toHaveLength(5)
    expect(retry.pending()).toBe(0)
    retry.stop()
  })
})

describe('inc-335: resolveEnabled 通道级开关', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('通道被禁用 → 不排期不重试(诚实让位)', async () => {
    const ledger = [mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])]
    const calls: string[] = []
    const seenKinds: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveEnabled: (kind) => { seenKinds.push(kind); return kind !== 'im-telegram' },
    })
    retry.consider('att-1')
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(0)
    expect(retry.pending()).toBe(0)
    expect(seenKinds).toEqual(['im-telegram'])
  })

  it('解析器缺位 → 全启用(向后兼容); resume 同纪律逐条目判定', async () => {
    const now = 600000
    const e1 = mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }])
    e1.atMs = now - 1000
    const e2 = mkEntry('att-2', [{ path: '/b', ok: false, error: 'boom' }])
    e2.atMs = now - 1000
    const ledger = [e1, e2]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'resubmitted', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
      resolveEnabled: (kind) => kind !== 'im-discord',
    })
    // 两条目同通道(im-telegram)均启用; resume 排期 2
    expect(retry.resume([e1, e2], now)).toBe(2)
    await vi.advanceTimersByTimeAsync(1800)
    expect(calls).toHaveLength(2)
    retry.stop()
  })
})

describe('inc-336: attempt 血缘累计', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('已消耗尝试从血缘计数: 起点退避档位随 prior 后移', async () => {
    const ledger = [
      mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }]),
      mkEntry('att-p1', [{ path: '/a', ok: false, error: 'boom' }], 'att-1'),
      mkEntry('att-p2', [{ path: '/a', ok: false, error: 'boom' }], 'att-1'),
    ]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
    })
    retry.consider('att-1')
    // prior=2 → attempt3 延迟 = min(5min, 2000*4) * 0.9 = 7200
    await vi.advanceTimersByTimeAsync(7199)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['att-1'])
    retry.stop()
  })

  it('尝试预算已耗尽(prior ≥ 上限) → 诚实不再排期', () => {
    const ledger = [
      mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }]),
      ...Array.from({ length: 5 }, (_, i) => mkEntry('att-p' + i, [{ path: '/a', ok: false, error: 'boom' }], 'att-1')),
    ]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
    })
    retry.consider('att-1')
    expect(retry.pending()).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it('末次尝试(prior = 上限-1) → 排期一次失败后收口', async () => {
    const ledger = [
      mkEntry('att-1', [{ path: '/a', ok: false, error: 'boom' }]),
      ...Array.from({ length: 4 }, (_, i) => mkEntry('att-p' + i, [{ path: '/a', ok: false, error: 'boom' }], 'att-1')),
    ]
    const calls: string[] = []
    const retry = createAttachAutoRetry({
      resubmit: async (id) => { calls.push(id); return { kind: 'upload-failed', id } },
      getEntry: (id) => ledger.find((e) => e.id === id),
      listEntries: () => ledger,
      random: R,
    })
    retry.consider('att-1')
    // prior=4 → attempt5 延迟 = min(5min, 2000*16) * 0.9 = 28800
    await vi.advanceTimersByTimeAsync(28800)
    expect(calls).toEqual(['att-1'])
    // attempt5 ≥ 上限 5 → 不再续排
    await vi.advanceTimersByTimeAsync(120000)
    expect(calls).toHaveLength(1)
    expect(retry.pending()).toBe(0)
  })
})