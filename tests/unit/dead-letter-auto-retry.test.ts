import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-dlar-test') },
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

/**
 * inc-242: 死信有界自动重投调度(DeadLetterAutoRetry)
 *
 * 对标 openclaw(活体取证存档 .tmp-build-logs/inc242-research-raw1.json):
 *  - ingress-queue.ts resubmit(id): 把一条保留的失败原子归还队列, 运行时在有界窗口内重试
 *    (dead-letters.ts 注记: resubmitted 后 5 分钟内 runtime 重试);
 *  - ingress-retry-policy.ts: 重试预算有界(maxAttempts 8 族) + 死信 24h 保留龄。
 *
 * 锁住红线:
 *  ① 只自动重投「确定未投递且有保留载荷」的条目 —— inc-241 DeliveryCertainty 协同,
 *    possibly-delivered / unknown / 旧记录缺位一律留人工裁决, 分级确认纪律不被绕过;
 *  ② 有界: 每条目至多自动重投 3 次, 计满转人工; 冷却门拒绝不消耗尝试计数
 *    (ChannelRouter.resendFailed rejectedByCooldown 协同);
 *  ③ 重入防护: 上轮未完成跳过新一轮扫描; 单轮失败只 warn 非致命(存储故障不拖垮发送路径)。
 */
import {
  DeadLetterAutoRetry,
  isAutoRetryEligible,
  DEAD_LETTER_AUTO_RETRY_MAX_ATTEMPTS,
  DEAD_LETTER_AUTO_RETRY_INTERVAL_MS,
} from '../../electron/channel/DeadLetterAutoRetry'
import type { SendFailureRecord } from '../../electron/channel/ChannelSendGuard'
import type { ChannelRouter } from '../../electron/channel/ChannelRouter'

const NOW = Date.parse('2026-12-12T09:00:00Z')

let seq = 0

/** 台账条目工厂: 默认即合格条目(确定未投递 + 载荷 + attempts=1 + 恰好距上次留痕一个间隔) */
function rec(overrides: Partial<SendFailureRecord> = {}): SendFailureRecord {
  seq += 1
  return {
    id: 'dlr-' + seq,
    channelId: 'im-feishu',
    ts: NOW - DEAD_LETTER_AUTO_RETRY_INTERVAL_MS,
    error: 'HTTP 401: unauthorized',
    partial: false,
    cooldownArmed: false,
    rejectedByCooldown: false,
    cooldownRemainingMs: 0,
    attempts: 1,
    payload: { to: 'u1', text: 'hello' },
    certainty: 'definitely-not-delivered',
    ...overrides,
  }
}

/** 假 router: 台账 + 冷却态 + resendFailed spy(类型转 ChannelRouter, 只验证用到的接口面) */
function makeFakeRouter(
  entries: SendFailureRecord[],
  opts: { inCooldown?: boolean } = {},
) {
  const resendFailed = vi.fn(async (id: string) => ({ ok: false, kind: 'failed' as const, error: 'boom' }))
  const router = {
    sendGuard: {
      ledger: () => entries,
      getCooldownState: () => ({
        inCooldown: opts.inCooldown === true,
        remainingMs: 0,
        consecutiveFailures: 0,
      }),
    },
    resendFailed,
  }
  return { router: router as unknown as ChannelRouter, resendFailed }
}

describe('inc-242: DeadLetterAutoRetry 死信有界自动重投调度', () => {
  it('常量纪律: 每条目至多 3 次自动重投 + 60 秒扫描一轮(openclaw maxAttempts 8 族的保守口径)', () => {
    expect(DEAD_LETTER_AUTO_RETRY_MAX_ATTEMPTS).toBe(3)
    expect(DEAD_LETTER_AUTO_RETRY_INTERVAL_MS).toBe(60000)
  })

  describe('isAutoRetryEligible 纯谓词', () => {
    it('确定未投递 + 有载荷 + 尝试未计满 + 间隔已过 → 合格', () => {
      expect(isAutoRetryEligible(rec(), NOW)).toBe(true)
    })

    it('无载荷(冷却拒绝记录) → 不合格(无物可投)', () => {
      expect(isAutoRetryEligible(rec({ payload: undefined }), NOW)).toBe(false)
    })

    it('possibly-delivered / unknown / 旧记录缺位 certainty → 不合格(留人工裁决, inc-241 纪律不被绕过)', () => {
      expect(isAutoRetryEligible(rec({ certainty: 'possibly-delivered' }), NOW)).toBe(false)
      expect(isAutoRetryEligible(rec({ certainty: 'unknown' }), NOW)).toBe(false)
      expect(isAutoRetryEligible(rec({ certainty: undefined }), NOW)).toBe(false)
    })

    it('尝试计满(>= 上限) → 不合格转人工; 上限-1 → 仍合格', () => {
      expect(isAutoRetryEligible(rec({ attempts: 3 }), NOW)).toBe(false)
      expect(isAutoRetryEligible(rec({ attempts: 4 }), NOW)).toBe(false)
      expect(isAutoRetryEligible(rec({ attempts: 2 }), NOW)).toBe(true)
    })

    it('间隔边界: now-ts == interval → 合格(>= 口径); 差 1ms → 不合格', () => {
      expect(isAutoRetryEligible(rec({ ts: NOW - DEAD_LETTER_AUTO_RETRY_INTERVAL_MS }), NOW)).toBe(true)
      expect(isAutoRetryEligible(rec({ ts: NOW - DEAD_LETTER_AUTO_RETRY_INTERVAL_MS + 1 }), NOW)).toBe(false)
    })

    it('自定义 maxAttempts / intervalMs 覆盖默认', () => {
      expect(isAutoRetryEligible(rec({ attempts: 1 }), NOW, { maxAttempts: 1 })).toBe(false)
      expect(isAutoRetryEligible(rec({ ts: NOW }), NOW, { intervalMs: 0 })).toBe(true)
    })
  })

  describe('sweep 扫描纪律', () => {
    it('只重投合格条目; 无载荷/可能已投递/计满/缺位判定一律留人工', async () => {
      const e1 = rec()
      const entries = [e1, rec({ payload: undefined }), rec({ certainty: 'possibly-delivered' }), rec({ attempts: 3 }), rec({ certainty: undefined })]
      const { router, resendFailed } = makeFakeRouter(entries)
      const dl = new DeadLetterAutoRetry({ now: () => NOW })
      await dl.sweep(router)
      expect(resendFailed).toHaveBeenCalledTimes(1)
      expect(resendFailed).toHaveBeenCalledWith(e1.id)
    })

    it('冷却预检: 冷却中的通道跳过且不消耗尝试(不制造拒绝刷屏台账)', async () => {
      const { router, resendFailed } = makeFakeRouter([rec()], { inCooldown: true })
      const dl = new DeadLetterAutoRetry({ now: () => NOW })
      await dl.sweep(router)
      expect(resendFailed).not.toHaveBeenCalled()
    })

    it('重入防护: 上轮未完成时新一轮扫描直接跳过(不叠加重复重投)', async () => {
      let release: (() => void) | null = null
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const resendFailed = vi.fn(async () => {
        await gate
        return { ok: false, kind: 'failed' as const }
      })
      const entries = [rec()]
      const router = {
        sendGuard: {
          ledger: () => entries,
          getCooldownState: () => ({ inCooldown: false, remainingMs: 0, consecutiveFailures: 0 }),
        },
        resendFailed,
      } as unknown as ChannelRouter
      const dl = new DeadLetterAutoRetry({ now: () => NOW })
      const first = dl.sweep(router)
      await dl.sweep(router) // 上轮仍挂起 → 第二轮直接跳过
      expect(resendFailed).toHaveBeenCalledTimes(1)
      if (release) release()
      await first
      expect(resendFailed).toHaveBeenCalledTimes(1)
    })

    it('台账读取失败 → sweep 不抛正常完成(存储故障非致命, 与发送路径同纪律)', async () => {
      const router = {
        sendGuard: {
          ledger: () => {
            throw new Error('disk offline')
          },
          getCooldownState: () => ({ inCooldown: false, remainingMs: 0, consecutiveFailures: 0 }),
        },
        resendFailed: vi.fn(),
      } as unknown as ChannelRouter
      const dl = new DeadLetterAutoRetry({ now: () => NOW })
      await expect(dl.sweep(router)).resolves.toBeUndefined()
    })
  })

  describe('生命周期', () => {
    it('start 幂等: 重复 start 不叠加定时器; 按间隔扫描; stop 生效且重复 stop 不抛', async () => {
      vi.useFakeTimers()
      try {
        const { router, resendFailed } = makeFakeRouter([rec()])
        const dl = new DeadLetterAutoRetry({ intervalMs: 10, now: () => NOW })
        dl.start(router)
        expect(vi.getTimerCount()).toBe(1)
        dl.start(router)
        expect(vi.getTimerCount()).toBe(1) // 重复 start 不叠加第二个定时器
        await vi.advanceTimersByTimeAsync(25)
        expect(resendFailed).toHaveBeenCalledTimes(2) // 10ms 与 20ms 各一轮
        dl.stop()
        dl.stop() // 重复 stop 不抛
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(25)
        expect(resendFailed).toHaveBeenCalledTimes(2) // stop 后不再扫描
      } finally {
        vi.useRealTimers()
      }
    })
  })
})

describe('inc-293: 永久投递错误条目失去自动重投资格(openclaw isPermanentDeliveryError 停止恢复等价)', () => {
  it('permanentError=true 条目 → isAutoRetryEligible false(其余条件全合格)', () => {
    expect(isAutoRetryEligible(rec({ permanentError: true }), NOW)).toBe(false)
  })

  it('permanentError 缺位条目 → 资格不变(旧记录语义)', () => {
    expect(isAutoRetryEligible(rec({ permanentError: undefined }), NOW)).toBe(true)
  })
})
