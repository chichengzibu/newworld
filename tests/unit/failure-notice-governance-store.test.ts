/**
 * inc-264: 失败通知治理状态持久化(inc-267 扩展: 条目可选 receiptTrace 未送达回执追踪, 兼容扩展不升版本)。
 * 失败禁用纪律(openclaw disablePersistentStore 等价) + FailureNoticeGuard × 持久层挂接集成
 * (openclaw cron job state 持久化冷却等价 —— 重启保留冷却窗与连续失败计数; 磁盘数据是不可信输入)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-fng-store-test') },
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

import {
  FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION,
  FAILURE_NOTICE_GOVERNANCE_PERSIST_MAX_SCOPES,
  boundGovernanceEntries,
  pruneExpiredFingerprints,
  FailureNoticeGovernanceStore,
} from '../../electron/channel/FailureNoticeGovernanceStore'
import type { FailureNoticeGovernanceEntry } from '../../electron/channel/FailureNoticeGovernanceStore'
import {
  FailureNoticeGuard,
  attachFailureNoticeGovernanceStore,
  detachFailureNoticeGovernanceStore,
} from '../../electron/channel/FailureNoticeGuard'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-fng-store-'))
  detachFailureNoticeGovernanceStore()
})

afterEach(() => {
  detachFailureNoticeGovernanceStore()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function entry(scopeKey: string, fingerprints: Array<{ fingerprint: string; expiresAt: number }>, consecutiveFailures: number): FailureNoticeGovernanceEntry {
  return { scopeKey, fingerprints, consecutiveFailures }
}

const gov = (over: { cooldownMs?: number; afterFailures?: number } = {}) => ({
  mode: 'always' as const,
  cooldownMs: over.cooldownMs ?? 3_600_000,
  afterFailures: over.afterFailures ?? 1,
})

describe('FNG-S1: 版本化快照读写', () => {
  it('save + load 往返(scope/指纹/计数守恒)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'p.json'))
    store.save([entry('s1', [{ fingerprint: 'boom', expiresAt: 9_999_999_999_999 }], 2)])
    expect(store.load(1_000)).toEqual([entry('s1', [{ fingerprint: 'boom', expiresAt: 9_999_999_999_999 }], 2)])
  })

  it('文件缺失 → 空表(非致命)', () => {
    expect(new FailureNoticeGovernanceStore(path.join(tmpDir, 'absent.json')).load()).toEqual([])
  })

  it('损坏文件 → 空表(非致命自恢复)', () => {
    const p = path.join(tmpDir, 'corrupt.json')
    fs.writeFileSync(p, '{not json', 'utf8')
    expect(new FailureNoticeGovernanceStore(p).load()).toEqual([])
  })

  it('未来 schema → 空表(高版本保护不载入)', () => {
    const p = path.join(tmpDir, 'future.json')
    fs.writeFileSync(p, JSON.stringify({ entries: [], schemaVersion: FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION + 98 }), 'utf8')
    expect(new FailureNoticeGovernanceStore(p).load()).toEqual([])
  })

  it('磁盘条目逐条校验: 非法条目丢弃, 条目内非法指纹丢弃但 scope 保留(不可信输入纪律)', () => {
    const p = path.join(tmpDir, 'mixed.json')
    fs.writeFileSync(p, JSON.stringify({
      schemaVersion: FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION,
      entries: [
        { scopeKey: 's1', fingerprints: [{ fingerprint: 'boom', expiresAt: 9_999_999_999_999 }], consecutiveFailures: 1 },
        { scopeKey: '', fingerprints: [], consecutiveFailures: 1 },
        { scopeKey: 's2', fingerprints: [], consecutiveFailures: -1 },
        { scopeKey: 's3', fingerprints: [{ fingerprint: '', expiresAt: 1 }, { fingerprint: 'x', expiresAt: 'y' }, { fingerprint: 'ok', expiresAt: 9_999_999_999_999 }], consecutiveFailures: 0 },
        { scopeKey: 's4', fingerprints: 'nope', consecutiveFailures: 2.5 },
        'nonsense',
        { scopeKey: 's5', fingerprints: [], consecutiveFailures: 3 },
      ],
    }), 'utf8')
    expect(new FailureNoticeGovernanceStore(p).load(1_000)).toEqual([
      entry('s1', [{ fingerprint: 'boom', expiresAt: 9_999_999_999_999 }], 1),
      entry('s3', [{ fingerprint: 'ok', expiresAt: 9_999_999_999_999 }], 0),
      entry('s5', [], 3),
    ])
  })

  it('load 剪除过期指纹(重启后过期冷却窗自然失效)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'expire.json'))
    store.save([entry('s1', [{ fingerprint: 'old', expiresAt: 5_000 }, { fingerprint: 'new', expiresAt: 9_999_999_999_999 }], 1)])
    expect(store.load(6_000)).toEqual([entry('s1', [{ fingerprint: 'new', expiresAt: 9_999_999_999_999 }], 1)])
  })

  it('receiptTrace save/load 往返; 非法形状丢字段保留条目(inc-267)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'trace-rt.json'))
    store.save([{ scopeKey: 's1', fingerprints: [{ fingerprint: 'text:boom', expiresAt: 9_999_999_999_999 }], consecutiveFailures: 2, receiptTrace: { atMs: 500, error: 'network down' } }])
    expect(store.load(1_000)).toEqual([{ scopeKey: 's1', fingerprints: [{ fingerprint: 'text:boom', expiresAt: 9_999_999_999_999 }], consecutiveFailures: 2, receiptTrace: { atMs: 500, error: 'network down' } }])
    const p = path.join(tmpDir, 'trace-bad.json')
    fs.writeFileSync(p, JSON.stringify({
      schemaVersion: FAILURE_NOTICE_GOVERNANCE_SCHEMA_VERSION,
      entries: [
        { scopeKey: 's1', fingerprints: [], consecutiveFailures: 1, receiptTrace: { atMs: Number.NaN, error: 'x' } },
        { scopeKey: 's2', fingerprints: [], consecutiveFailures: 1, receiptTrace: { atMs: 5, error: '  ' } },
        { scopeKey: 's3', fingerprints: [], consecutiveFailures: 1, receiptTrace: 'nope' },
        { scopeKey: 's4', fingerprints: [], consecutiveFailures: 1 },
      ],
    }), 'utf8')
    const loaded = new FailureNoticeGovernanceStore(p).load(1_000)
    expect(loaded.map((e) => e.scopeKey)).toEqual(['s1', 's2', 's3', 's4'])
    expect(loaded.every((e) => e.receiptTrace === undefined)).toBe(true)
  })

  it('pruneExpiredFingerprints 保留 receiptTrace(inc-267)', () => {
    const pruned = pruneExpiredFingerprints([
      { scopeKey: 's1', fingerprints: [{ fingerprint: 'x', expiresAt: 500 }], consecutiveFailures: 1, receiptTrace: { atMs: 400, error: 'network down' } },
    ], 1_000)
    expect(pruned[0].fingerprints).toHaveLength(0)
    expect(pruned[0].receiptTrace).toEqual({ atMs: 400, error: 'network down' })
  })

  it('boundGovernanceEntries: 超界防御性裁剪取前 maxScopes(与插入序逐出口径一致)', () => {
    const many = Array.from({ length: 12 }, (_, i) => entry('s' + i, [], i))
    expect(boundGovernanceEntries(many, 10).length).toBe(10)
    expect(boundGovernanceEntries(many, 10)[0]).toEqual(entry('s0', [], 0))
    expect(boundGovernanceEntries(many).length).toBe(12)
    expect(pruneExpiredFingerprints([entry('s1', [{ fingerprint: 'x', expiresAt: 1 }], 0)], 2)).toEqual([entry('s1', [], 0)])
  })

  it('存储失败非致命 + 失败禁用纪律: 异常只 warn 不抛, 禁用后 load/save no-op(openclaw disablePersistentStore 等价)', () => {
    const blocker = path.join(tmpDir, 'blocker')
    fs.writeFileSync(blocker, 'x', 'utf8')
    const store = new FailureNoticeGovernanceStore(path.join(blocker, 'nested.json'))
    expect(() => store.save([entry('s1', [], 1)])).not.toThrow()
    expect(store.isDisabled()).toBe(true)
    expect(() => store.load()).not.toThrow()
    expect(store.load()).toEqual([])
  })

  it('defaultPath 指向 failure-notice-governance.json', () => {
    expect(FailureNoticeGovernanceStore.defaultPath()).toContain('failure-notice-governance.json')
  })
})

describe('FNG-S2: FailureNoticeGuard × 持久层挂接(inc-264 集成)', () => {
  it('record → 整表快照落盘(noteFailure/record 均持久)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'r.json'))
    const guard = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard.noteFailure('s1')
    guard.record('s1', 'boom', gov())
    const loaded = store.load(1_500)
    expect(loaded.length).toBe(1)
    expect(loaded[0].scopeKey).toBe('s1')
    expect(loaded[0].consecutiveFailures).toBe(1)
    expect(loaded[0].fingerprints[0].fingerprint).toBe('text:boom')
  })

  it('冷却窗跨重启保留(新 guard 水合后同指纹仍抑制 —— openclaw cron 持久化冷却等价)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'restart.json'))
    const guard1 = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard1.noteFailure('s1')
    guard1.record('s1', 'boom', gov())
    const guard2 = new FailureNoticeGuard({ store, now: () => 2_000 })
    expect(guard2.shouldNotify('s1', 'boom', gov())).toEqual({ notify: false, reason: 'same-fingerprint' })
  })

  it('长提醒窗跨重启保留(24h 静默窗水合: 重启 10h 后仍抑制, 24h 后通知 —— inc-266)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'reminder.json'))
    const guard1 = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard1.noteFailure('s1')
    guard1.record('s1', 'boom', gov({ cooldownMs: 5_000 }))
    const guard2 = new FailureNoticeGuard({ store, now: () => 37_000_000 })
    expect(guard2.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: false, reason: 'same-fingerprint' })
    const guard3 = new FailureNoticeGuard({ store, now: () => 86_401_000 })
    expect(guard3.shouldNotify('s1', 'boom', gov({ cooldownMs: 5_000 }))).toEqual({ notify: true })
  })

  it('未送达回执追踪跨重启保留(新 guard 水合可见 —— inc-267)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'trace-restart.json'))
    const guard1 = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard1.noteFailure('s1')
    guard1.markReceiptUndelivered('s1', 'network down')
    const guard2 = new FailureNoticeGuard({ store, now: () => 2_000 })
    expect(guard2.receiptTraces()).toEqual([{ scopeKey: 's1', atMs: 1_000, error: 'network down' }])
  })

  it('连续失败计数跨重启保留(afterFailures 阈值水合)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'count.json'))
    const guard1 = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard1.noteFailure('s1')
    const guard2 = new FailureNoticeGuard({ store, now: () => 2_000 })
    const thr = gov({ afterFailures: 2 })
    expect(guard2.shouldNotify('s1', 'boom', thr)).toEqual({ notify: false, reason: 'below-threshold' })
    guard2.noteFailure('s1')
    expect(guard2.shouldNotify('s1', 'boom', thr)).toEqual({ notify: true })
  })

  it('reset 双清: 内存与磁盘同清(健康恢复跨重启一致)', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'reset.json'))
    const guard = new FailureNoticeGuard({ store, now: () => 1_000 })
    guard.noteFailure('s1')
    guard.record('s1', 'boom', gov())
    guard.reset('s1')
    expect(store.load(1_500)).toEqual([])
  })

  it('模块级 attach/detach: 挂接后新 guard 自动持久化, 解除后纯内存不落盘', () => {
    const store = new FailureNoticeGovernanceStore(path.join(tmpDir, 'attach.json'))
    attachFailureNoticeGovernanceStore(store)
    const guardA = new FailureNoticeGuard({ now: () => 1_000 })
    guardA.noteFailure('s1')
    expect(store.load(1_500).length).toBe(1)
    detachFailureNoticeGovernanceStore()
    const guardB = new FailureNoticeGuard({ now: () => 1_000 })
    guardB.noteFailure('s2')
    expect(store.load(1_500).length).toBe(1)
    expect(guardB.shouldNotify('s2', 'boom', gov())).toEqual({ notify: true })
  })
})
