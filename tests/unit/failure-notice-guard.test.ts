/**
 * FailureNoticeGuard 单元测试(inc-263)
 *
 * 覆盖: 指纹归一 / scope 键 / 配置归一与解析 / always·once·silent 三模式决策 /
 * 冷却到期 / afterFailures 阈值 / reset 恢复 / 空指纹不写状态 / scope 有界逐出。
 * 取证: openclaw sent-thread-cache.ts failure-notice 族 + telegram-error-policy.ts +
 * cron/service/failure-alerts.ts(三族融合, 见 docs/release 调研文档 inc-263)。
 */
import { describe, it, expect } from 'vitest'
import {
  FailureNoticeGuard,
  normalizeFailureFingerprint,
  makeFailureNoticeScopeKey,
  normalizeFailureNoticeGovernance,
  resolveFailureNoticeGovernance,
} from '../../electron/channel/FailureNoticeGuard'
import type { ResolvedFailureNoticeGovernance } from '../../electron/channel/FailureNoticeGuard'

const gov = (over: Partial<ResolvedFailureNoticeGovernance> = {}): ResolvedFailureNoticeGovernance => ({
  mode: 'always',
  cooldownMs: 3_600_000,
  afterFailures: 1,
  ...over,
}) as ResolvedFailureNoticeGovernance

describe('FN-1: 指纹与 scope 键', () => {
  it('指纹归一: 内部空白折叠 + 首尾 trim(openclaw failureText 指纹纪律等价)', () => {
    expect(normalizeFailureFingerprint('  rate   limit\nexceeded  ')).toBe('rate limit exceeded')
  })

  it('指纹归一: 纯空白 → 空串(无法指纹化)', () => {
    expect(normalizeFailureFingerprint('   \t\n ')).toBe('')
  })

  it('scope 键: 无线程 = channelId|to', () => {
    expect(makeFailureNoticeScopeKey('im-telegram', 'chat-777')).toBe('im-telegram|chat-777')
  })

  it('scope 键: 带线程后缀(线程与通道分 scope)', () => {
    expect(makeFailureNoticeScopeKey('im-slack', 'C1', 'ts-9')).toBe('im-slack|C1|thread|ts-9')
  })
})

describe('FN-2: 配置归一与解析', () => {
  it('合法字段保留', () => {
    expect(normalizeFailureNoticeGovernance({ policy: 'once', cooldownMs: 60_000, afterFailures: 2 })).toEqual({
      policy: 'once',
      cooldownMs: 60_000,
      afterFailures: 2,
    })
  })

  it('非法字段逐项丢弃(policy 非法串 / cooldown 非整数 / afterFailures 越界)', () => {
    expect(normalizeFailureNoticeGovernance({ policy: 'loud', cooldownMs: 1.5, afterFailures: 0 })).toBeUndefined()
    expect(normalizeFailureNoticeGovernance({ policy: 'silent', cooldownMs: -1, afterFailures: 101 })).toEqual({ policy: 'silent' })
  })

  it('非对象 / 数组 / 全非法 → undefined(跟随缺省)', () => {
    expect(normalizeFailureNoticeGovernance(null)).toBeUndefined()
    expect(normalizeFailureNoticeGovernance([])).toBeUndefined()
    expect(normalizeFailureNoticeGovernance('always')).toBeUndefined()
  })

  it('resolve 缺省 = always / 3_600_000 / 1(failure-alerts 缺省族等价)', () => {
    expect(resolveFailureNoticeGovernance(undefined)).toEqual({ mode: 'always', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('resolve: 覆盖合并(部分配置 → 其余回落缺省)', () => {
    expect(resolveFailureNoticeGovernance({ policy: 'once', afterFailures: 3 })).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 3 })
  })
})

describe('FN-3: 决策与记录', () => {
  it('always: 首次失败通知', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov())).toEqual({ notify: true })
  })

  it('always: record 后同指纹抑制(same-fingerprint)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.record('s1', 'boom', gov())
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov())).toEqual({ notify: false, reason: 'same-fingerprint' })
  })

  it('always: 不同指纹照常通知(去重非全量抑制)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.record('s1', 'boom', gov())
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom 2', gov())).toEqual({ notify: true })
  })

  it('always: 指纹归一后同值视为同指纹(空白差异不重复通知)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.record('s1', 'rate limit exceeded', gov())
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', '  rate  limit\n exceeded ', gov())).toEqual({ notify: false, reason: 'same-fingerprint' })
  })

  it('always: 冷却到期后再通知(注入时钟)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    g.noteFailure('s1')
    g.record('s1', 'boom', gov({ cooldownMs: 5_000 }))
    t = 4_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: false, reason: 'same-fingerprint' })
    t = 7_000
    expect(g.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: true })
  })

  it('once: 窗内第二条(不同指纹)抑制(once-window, telegram 族等价)', () => {
    const g = new FailureNoticeGuard()
    const once = gov({ mode: 'once' })
    g.noteFailure('s1')
    g.record('s1', 'boom', once)
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'other failure', once)).toEqual({ notify: false, reason: 'once-window' })
  })

  it('silent: 恒抑制(事件照常, 仅不发回执)', () => {
    const g = new FailureNoticeGuard()
    const silent = gov({ mode: 'silent' })
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', silent)).toEqual({ notify: false, reason: 'silent' })
    expect(g.shouldNotify('s2', 'boom', silent)).toEqual({ notify: false, reason: 'silent' })
  })

  it('afterFailures=2: 首次 below-threshold, 第二次通知(openclaw after 阈值等价)', () => {
    const g = new FailureNoticeGuard()
    const thr = gov({ afterFailures: 2 })
    expect(g.noteFailure('s1')).toBe(1)
    expect(g.shouldNotify('s1', 'boom', thr)).toEqual({ notify: false, reason: 'below-threshold' })
    expect(g.noteFailure('s1')).toBe(2)
    expect(g.shouldNotify('s1', 'boom', thr)).toEqual({ notify: true })
  })

  it('reset: 恢复后同指纹可再通知且连续计数归零(recovery 纪律等价)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.record('s1', 'boom', gov())
    g.reset('s1')
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov())).toEqual({ notify: true })
    expect(g.shouldNotify('s1', 'boom', gov({ afterFailures: 2 }))).toEqual({ notify: false, reason: 'below-threshold' })
  })

  it('record 空指纹不写状态(无法指纹化 → 不落窗)', () => {
    const g = new FailureNoticeGuard()
    g.record('s1', '   ', gov())
    expect(g.scopeCount()).toBe(0)
  })

  it('有界: 超 1000 scope 逐出最早插入(OpenClaw MAX_FAILURE_NOTICES 纪律等价)', () => {
    const g = new FailureNoticeGuard()
    for (let i = 0; i < 1_001; i++) g.noteFailure('scope-' + i)
    expect(g.scopeCount()).toBe(1_000)
    expect(g.noteFailure('scope-0')).toBe(1)
  })
})
