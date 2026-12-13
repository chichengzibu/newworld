/**
 * FailureNoticeGuard 单元测试(inc-263)
 *
 * 覆盖: 指纹归一 / scope 键 / 配置归一与解析 / always·once·silent 三模式决策 /
 * 长提醒窗(inc-266) / afterFailures 阈值 / reset 恢复 / 空指纹不写状态 / scope 有界逐出 / 未送达回执追踪(inc-267) /
 * 每会话覆盖(inc-268, openclaw errorPolicy 层叠等价)。
 * 取证: openclaw sent-thread-cache.ts failure-notice 族 + telegram-error-policy.ts +
 * cron/service/failure-alerts.ts(三族融合, 见 docs/release 调研文档 inc-263; inc-266 长提醒窗 = SAME_FAILURE_REMINDER_MS 字面公式)。
 */
import { describe, it, expect } from 'vitest'
import {
  FailureNoticeGuard,
  normalizeFailureFingerprint,
  makeFailureNoticeScopeKey,
  normalizeFailureNoticeGovernance,
  resolveFailureNoticeGovernance,
  resolveFailureNoticeGovernanceFor,
  FAILURE_NOTICE_BOUNDS,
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

  it('always: 同因静默窗 = max(24h, cooldown) —— 长提醒窗到期再通知(注入时钟, inc-266)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    g.noteFailure('s1')
    g.record('s1', 'boom', gov({ cooldownMs: 5_000 }))
    t = 7_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: false, reason: 'same-fingerprint' })
    t = 86_400_999
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: false, reason: 'same-fingerprint' })
    t = 86_401_000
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

describe('FN-4: 同失败长提醒窗(inc-266, openclaw SAME_FAILURE_REMINDER_MS 等价)', () => {
  it('cooldownMs = 0: 同因仍静默 24h(防噪地板主导)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    const g0 = gov({ cooldownMs: 0 })
    g.noteFailure('s1')
    g.record('s1', 'boom', g0)
    t = 2_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', g0)).toEqual({ notify: false, reason: 'same-fingerprint' })
  })

  it('cooldownMs > 24h 主导静默窗(48h 配置: 24h+1ms 仍抑制, 48h+1ms 通知)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    const g48 = gov({ cooldownMs: 172_800_000 })
    g.noteFailure('s1')
    g.record('s1', 'boom', g48)
    t = 86_401_001
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', g48)).toEqual({ notify: false, reason: 'same-fingerprint' })
    t = 172_801_001
    expect(g.shouldNotify('s1', 'boom', g48)).toEqual({ notify: true })
  })

  it('提醒再通知续窗(24h 处再 record, 窗内仍抑制)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    g.noteFailure('s1')
    g.record('s1', 'boom', gov())
    t = 86_401_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov())).toEqual({ notify: true })
    g.record('s1', 'boom', gov())
    t = 172_800_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'boom', gov())).toEqual({ notify: false, reason: 'same-fingerprint' })
  })

  it('不同签名互不受彼此 24h 窗影响(每签名独立)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.record('s1', 'boom', gov())
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'different cause', gov())).toEqual({ notify: true })
  })

  it('once 模式: 窗长同取 max(24h, cooldown)', () => {
    let t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    const once = gov({ mode: 'once', cooldownMs: 5_000 })
    g.noteFailure('s1')
    g.record('s1', 'boom', once)
    t = 6_000
    g.noteFailure('s1')
    expect(g.shouldNotify('s1', 'other failure', once)).toEqual({ notify: false, reason: 'once-window' })
  })

  it('边界: cooldownMs 提至 0..604800000(7 天) —— 604800000 合法, 604800001 丢弃', () => {
    expect(normalizeFailureNoticeGovernance({ cooldownMs: 604_800_000 })).toEqual({ cooldownMs: 604_800_000 })
    expect(normalizeFailureNoticeGovernance({ cooldownMs: 604_800_001 })).toBeUndefined()
  })
})

describe('FN-5: 未送达回执追踪(inc-267, openclaw delivery trace 等价)', () => {
  it('markReceiptUndelivered → 快照可见; 空白 trim; 空 error 回落 unknown', () => {
    const t = 1_000
    const g = new FailureNoticeGuard({ now: () => t })
    g.markReceiptUndelivered('s1', '  network down  ')
    expect(g.receiptTraces()).toEqual([{ scopeKey: 's1', atMs: 1_000, error: 'network down' }])
    g.markReceiptUndelivered('s2', '   ')
    expect(g.receiptTraces()).toHaveLength(2)
    expect(g.receiptTraces()[1].error).toBe('unknown')
  })

  it('错误文本有界 500(FAILURE_RECEIPT_TRACE_ERROR_MAX 同口径)', () => {
    const g = new FailureNoticeGuard()
    g.markReceiptUndelivered('s1', 'x'.repeat(800))
    expect(g.receiptTraces()[0].error).toHaveLength(500)
  })

  it('record 送达成功清除追踪(delivered 状态推进等价)', () => {
    const g = new FailureNoticeGuard()
    g.markReceiptUndelivered('s1', 'network down')
    expect(g.receiptTraces()).toHaveLength(1)
    g.record('s1', 'boom', gov())
    expect(g.receiptTraces()).toHaveLength(0)
  })

  it('reset 恢复清除追踪(scope 整清)', () => {
    const g = new FailureNoticeGuard()
    g.noteFailure('s1')
    g.markReceiptUndelivered('s1', 'network down')
    g.reset('s1')
    expect(g.receiptTraces()).toHaveLength(0)
  })
})

describe('FN-6: 每会话覆盖(inc-268, openclaw errorPolicy 层叠等价)', () => {
  it('overrides 归一: 有效条目保留; 空键/超长键/非对象值/全非法字段条目逐项丢弃', () => {
    const out = normalizeFailureNoticeGovernance({
      policy: 'always',
      overrides: {
        'chat-1': { policy: 'silent' },
        '   ': { policy: 'once' },
        ['x'.repeat(201)]: { policy: 'once' },
        'chat-2': 'nope',
        'chat-3': { policy: 'bogus', cooldownMs: 99_999_999_999 },
      },
    })
    expect(out?.overrides).toEqual({ 'chat-1': { policy: 'silent' } })
    expect(out?.policy).toBe('always')
  })

  it('overrides 有界: 条目截断 maxEntries; 键长边界 200 合法', () => {
    const many: Record<string, unknown> = {}
    for (let i = 0; i < 105; i++) many['chat-' + i] = { policy: 'silent' }
    const out = normalizeFailureNoticeGovernance({ overrides: many })
    expect(Object.keys(out?.overrides ?? {})).toHaveLength(FAILURE_NOTICE_BOUNDS.overrides.maxEntries)
    expect(out?.overrides?.['chat-99']).toEqual({ policy: 'silent' })
    expect(out?.overrides?.['chat-100']).toBeUndefined()
    const out2 = normalizeFailureNoticeGovernance({ overrides: { ['x'.repeat(200)]: { policy: 'once' } } })
    expect(out2?.overrides?.['x'.repeat(200)]).toEqual({ policy: 'once' })
  })

  it('原型链键拒收: __proto__/constructor/prototype 丢弃且无污染', () => {
    const raw = JSON.parse('{"__proto__": {"policy": "silent"}, "constructor": {"policy": "once"}, "prototype": {"policy": "once"}, "chat-ok": {"policy": "once"}}')
    const out = normalizeFailureNoticeGovernance({ overrides: raw })
    expect(out?.overrides).toEqual({ 'chat-ok': { policy: 'once' } })
    expect(Object.getPrototypeOf(out?.overrides ?? {})).toBe(Object.prototype)
  })

  it('resolveFor: 精确键优先于 * 与通道级', () => {
    const raw = { policy: 'always', cooldownMs: 7200_000, overrides: { 'chat-1': { policy: 'silent' }, '*': { policy: 'once' } } }
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1')).toEqual({ mode: 'silent', cooldownMs: 7200_000, afterFailures: 1 })
  })

  it('resolveFor: 无精确命中回落 *; 字段级联未设字段回落通道级', () => {
    const raw = { policy: 'always', cooldownMs: 7200_000, overrides: { 'chat-1': { policy: 'silent' }, '*': { policy: 'once' } } }
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-2')).toEqual({ mode: 'once', cooldownMs: 7200_000, afterFailures: 1 })
    const raw2 = { cooldownMs: 7200_000, afterFailures: 3, overrides: { 'chat-1': { afterFailures: 5 } } }
    expect(resolveFailureNoticeGovernanceFor(raw2, 'chat-1')).toEqual({ mode: 'always', cooldownMs: 7200_000, afterFailures: 5 })
  })

  it('resolveFor: cooldownMs 0 nullish 安全不穿底', () => {
    const raw = { cooldownMs: 7200_000, overrides: { 'chat-1': { cooldownMs: 0 } } }
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1').cooldownMs).toBe(0)
  })

  it('resolveFor: 无命中无 * → 通道级等价旧解析; 无 overrides 行为不变', () => {
    const raw = { policy: 'once', overrides: { 'chat-1': { policy: 'silent' } } }
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-9')).toEqual(resolveFailureNoticeGovernance(raw))
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-9')).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 1 })
    expect(resolveFailureNoticeGovernanceFor({ policy: 'silent' }, 'any')).toEqual({ mode: 'silent', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('resolveFor: 仅 overrides 无通道级字段 → 覆盖字段 + 缺省', () => {
    expect(resolveFailureNoticeGovernanceFor({ overrides: { 'chat-1': { policy: 'silent', afterFailures: 2 } } }, 'chat-1'))
      .toEqual({ mode: 'silent', cooldownMs: 3_600_000, afterFailures: 2 })
  })
})

describe('FN-7: 话题级覆盖(inc-272, openclaw topics 字段合并纪律等价)', () => {
  it('话题精确 policy 优先于会话条目字段', () => {
    const raw = { overrides: { 'chat-1': { policy: 'once', topics: { '42': { policy: 'silent' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42')).toEqual({ mode: 'silent', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('话题通配回落: 无精确话题命中时用 topics['*'] —— openclaw { ...default, ...exact } 单一命中侧等价', () => {
    const raw = { overrides: { 'chat-1': { topics: { '*': { policy: 'silent' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '99')).toEqual({ mode: 'silent', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('话题字段合并: 通配 cooldownMs + 精确 policy 各取所长', () => {
    const raw = { overrides: { 'chat-1': { topics: { '*': { cooldownMs: 7200_000 }, '42': { policy: 'silent' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42')).toEqual({ mode: 'silent', cooldownMs: 7200_000, afterFailures: 1 })
  })

  it('合并时精确逐字段优先: policy 取精确, 未设字段保留通配', () => {
    const raw = { overrides: { 'chat-1': { topics: { '*': { policy: 'once', cooldownMs: 7200_000 }, '42': { policy: 'silent' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42')).toEqual({ mode: 'silent', cooldownMs: 7200_000, afterFailures: 1 })
  })

  it('threadId 缺位 → 会话级行为不变(向后兼容)', () => {
    const raw = { overrides: { 'chat-1': { policy: 'once', topics: { '42': { policy: 'silent' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1')).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('threadId 有值但条目无 topics → 会话级', () => {
    const raw = { overrides: { 'chat-1': { policy: 'once' } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42')).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('话题 cooldownMs 0 nullish 安全不穿底', () => {
    const raw = { cooldownMs: 7200_000, overrides: { 'chat-1': { topics: { '42': { cooldownMs: 0 } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42').cooldownMs).toBe(0)
  })

  it('话题原型链键拒收: __proto__ 话题键丢弃回落会话级', () => {
    const raw = JSON.parse('{"overrides": {"chat-1": {"policy": "once", "topics": {"__proto__": {"policy": "silent"}}}}}')
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '__proto__')).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('话题条目全非法字段丢弃回落会话级', () => {
    const raw = { overrides: { 'chat-1': { policy: 'once', topics: { '42': { policy: 'bogus' } } } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '42')).toEqual({ mode: 'once', cooldownMs: 3_600_000, afterFailures: 1 })
  })

  it('话题子表有界: 每会话条目至多 50 条(超限按插入序截断)', () => {
    const topics: Record<string, { policy: 'silent' }> = {}
    for (let i = 1; i <= 51; i += 1) topics[String(i)] = { policy: 'silent' }
    const out = normalizeFailureNoticeGovernance({ overrides: { 'chat-1': { topics } } })
    expect(Object.keys(out?.overrides?.['chat-1']?.topics ?? {})).toHaveLength(50)
    const raw = { overrides: { 'chat-1': { policy: 'once', topics } } };
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '50').mode).toBe('silent')
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '51').mode).toBe('once')
  })

  it('仅携带 topics 的会话条目保留(无直接治理字段不丢弃); 话题层嵌套 topics 剥离', () => {
    const raw = { overrides: { 'chat-1': { topics: { '*': { policy: 'silent', topics: { 'x': { policy: 'once' } } } } } } };
    const out = normalizeFailureNoticeGovernance(raw)
    expect(out?.overrides?.['chat-1']?.topics?.['*']).toEqual({ policy: 'silent' })
    expect(resolveFailureNoticeGovernanceFor(raw, 'chat-1', '7')).toEqual({ mode: 'silent', cooldownMs: 3_600_000, afterFailures: 1 })
  })
})
