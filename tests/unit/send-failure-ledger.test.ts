/**
 * inc-239: 发送失败台账持久化(dead letter 持久层) —— pruneSendFailureLedger 保留龄/上限纪律 +
 * SendFailureLedgerStore 版本化 JSON 快照读写(磁盘数据是不可信输入: 逐条形状校验; 存储失败非致命)。
 * 对标 openclaw ingress-retry-policy(24h 死信保留龄) + delivery-queue-sqlite(tombstone 年龄界物理清除、
 * 存储读失败不得拖垮健康端点)。活体实取存档 .tmp-build-logs/inc239-research-raw1.json。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-sendfailureledger-test') },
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
  SEND_FAILURE_LEDGER_RETENTION_MS,
  SEND_FAILURE_LEDGER_MAX_ENTRIES,
  pruneSendFailureLedger,
  SendFailureLedgerStore,
} from '../../electron/channel/SendFailureLedger'
import type { SendFailureRecord } from '../../electron/channel/ChannelSendGuard'

const NOW = Date.parse('2026-12-12T08:00:00Z')

function rec(id: string, ts: number, over: Partial<SendFailureRecord> = {}): SendFailureRecord {
  return {
    id,
    channelId: 'im-qq',
    ts,
    error: `boom ${id}`,
    partial: false,
    cooldownArmed: false,
    rejectedByCooldown: false,
    cooldownRemainingMs: 0,
    attempts: 1,
    ...over,
  }
}

describe('inc-239: pruneSendFailureLedger 保留龄与上限纪律', () => {
  it('超过 24h 保留龄的条目丢弃; 恰好 24h 的保留(边界 ts >= cutoff)', () => {
    const fresh = rec('fresh', NOW - 1000)
    const edge = rec('edge', NOW - SEND_FAILURE_LEDGER_RETENTION_MS)
    const stale = rec('stale', NOW - SEND_FAILURE_LEDGER_RETENTION_MS - 1)
    const kept = pruneSendFailureLedger([stale, edge, fresh], NOW)
    expect(kept.map((r) => r.id)).toEqual(['edge', 'fresh'])
  })

  it('非有限 ts 的条目丢弃(磁盘脏数据)', () => {
    const kept = pruneSendFailureLedger([rec('ok', NOW), rec('bad', Number.NaN)], NOW)
    expect(kept.map((r) => r.id)).toEqual(['ok'])
  })

  it('超上限时保留最近 N 条(FIFO 截断)', () => {
    const records = Array.from({ length: 7 }, (_, i) => rec(`r${i}`, NOW - (7 - i) * 1000))
    const kept = pruneSendFailureLedger(records, NOW, 3)
    expect(kept.map((r) => r.id)).toEqual(['r4', 'r5', 'r6'])
  })

  it('常量口径: 保留龄 24h / 上限 200(openclaw 死信纪律等价)', () => {
    expect(SEND_FAILURE_LEDGER_RETENTION_MS).toBe(24 * 60 * 60 * 1000)
    expect(SEND_FAILURE_LEDGER_MAX_ENTRIES).toBe(200)
  })
})

describe('inc-239: SendFailureLedgerStore 快照读写', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwh-ledger-'))
    file = path.join(dir, 'send-failure-ledger.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('save → load 往返(payload/sentChunks/attempts 等字段保真)', () => {
    const store = new SendFailureLedgerStore(file)
    const records = [
      rec('a', NOW - 5000, {
        payload: { to: 'u1', from: 'bot', text: 'hello' },
        partial: true,
        sentChunks: 1,
        totalChunks: 2,
        attempts: 2,
        cooldownArmed: true,
        cooldownRemainingMs: 60000,
      }),
      rec('b', NOW - 1000),
    ]
    store.save(records)
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(2)
    expect(loaded[0]?.payload).toEqual({ to: 'u1', from: 'bot', text: 'hello' })
    expect(loaded[0]?.sentChunks).toBe(1)
    expect(loaded[0]?.totalChunks).toBe(2)
    expect(loaded[0]?.attempts).toBe(2)
    expect(loaded[0]?.cooldownRemainingMs).toBe(60000)
    expect(loaded[1]?.payload).toBeUndefined()
  })

  it('load 按保留龄裁剪(过龄条目不返回)', () => {
    const store = new SendFailureLedgerStore(file)
    store.save([rec('old', NOW - SEND_FAILURE_LEDGER_RETENTION_MS - 10), rec('new', NOW)])
    const loaded = store.load(NOW)
    expect(loaded.map((r) => r.id)).toEqual(['new'])
  })

  it('磁盘非法形状条目逐条丢弃(磁盘数据是不可信输入)', () => {
    fs.writeFileSync(file, JSON.stringify({
      schemaVersion: 1,
      entries: [
        { id: 'ok', channelId: 'im-qq', ts: NOW, error: 'x', attempts: 1 },
        { id: 'no-channel', ts: NOW, error: 'x' },
        { channelId: 'im-qq', ts: NOW, error: 'x' },
        'not-a-record',
        { id: 'bad-ts', channelId: 'im-qq', ts: 'soon', error: 'x' },
      ],
    }), 'utf-8')
    const store = new SendFailureLedgerStore(file)
    const loaded = store.load(NOW)
    expect(loaded.map((r) => r.id)).toEqual(['ok'])
    expect(loaded[0]?.attempts).toBe(1)
  })

  it('文件缺失 → 空台账(非致命)', () => {
    const store = new SendFailureLedgerStore(path.join(dir, 'nope.json'))
    expect(store.load(NOW)).toEqual([])
  })

  it('损坏文件 → 空台账(非致命, 持久层自恢复)', () => {
    fs.writeFileSync(file, '{broken', 'utf-8')
    const store = new SendFailureLedgerStore(file)
    expect(store.load(NOW)).toEqual([])
  })

  it('落盘失败不抛(存储故障不得拖垮发送路径)', () => {
    const blocker = path.join(dir, 'blocked')
    fs.writeFileSync(blocker, 'x', 'utf-8')
    const store = new SendFailureLedgerStore(path.join(blocker, 'ledger.json'))
    expect(() => store.save([rec('a', NOW)])).not.toThrow()
    expect(store.load(NOW)).toEqual([])
  })
})

describe('inc-241: certainty 字段快照保真与非法值丢弃', () => {
  it('save → load 往返 certainty 保真; 磁盘非法 certainty 值丢弃(字段缺位, 条目保留)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwh-ledger241-'))
    try {
      const file = path.join(dir, 'ledger.json')
      const store = new SendFailureLedgerStore(file)
      store.save([
        rec('a', NOW - 1000, { certainty: 'possibly-delivered' }),
        rec('b', NOW, { certainty: 'definitely-not-delivered' }),
      ])
      const loaded = store.load(NOW)
      expect(loaded.map((r) => r.certainty)).toEqual(['possibly-delivered', 'definitely-not-delivered'])
      // 磁盘写非法 certainty → 载入丢弃该字段(条目保留 —— 磁盘是不可信输入纪律)
      fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('c', NOW), certainty: 'maybe' }] }), 'utf-8')
      const reloaded = store.load(NOW)
      expect(reloaded).toHaveLength(1)
      expect(reloaded[0]?.certainty).toBeUndefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('inc-270: dispatch 终端核算持久化', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwh-ledger270-'))
    file = path.join(dir, 'send-failure-ledger.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('dispatch 字段随快照往返(save → load 保真)', () => {
    const store = new SendFailureLedgerStore(file)
    const records = [
      rec('d1', NOW, { dispatch: { outcome: 'failed', stage: 'queue', sentBeforeError: false } }),
      rec('d2', NOW, { dispatch: { outcome: 'suppressed', reason: 'cooldown-gate' } }),
      rec('d3', NOW, { dispatch: { outcome: 'unknown', stage: 'platform_send', sentBeforeError: true } }),
    ]
    store.save(records)
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(3)
    expect(loaded.map((r) => r.dispatch)).toEqual(records.map((r) => r.dispatch))
  })

  it('磁盘投毒 dispatch → 载入丢弃该字段(条目保留 —— 磁盘是不可信输入纪律)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('p', NOW), dispatch: { outcome: 'sent-ish' } }] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.dispatch).toBeUndefined()
  })

  it('旧版快照(无 dispatch 字段)载入行为不变(附加字段向后兼容)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [rec('old', NOW)] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.dispatch).toBeUndefined()
    expect(reloaded[0]?.id).toBe('old')
  })
})

describe('inc-282: deliveryIdentity 与 payload.threadId 快照保真', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwh-ledger282-'))
    file = path.join(dir, 'send-failure-ledger.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('deliveryIdentity 与 payload.threadId 随快照往返保真(save → load 保真)', () => {
    const store = new SendFailureLedgerStore(file)
    const records = [rec('x1', NOW, { deliveryIdentity: 'inc282-identity-1', payload: { to: 'C1', text: 'hi', threadId: '100.1' } })]
    store.save(records)
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.deliveryIdentity).toBe('inc282-identity-1')
    expect(loaded[0]?.payload).toEqual({ to: 'C1', text: 'hi', threadId: '100.1' })
  })

  it('磁盘投毒 deliveryIdentity(非字符串) → 载入丢弃该字段(条目保留 —— 磁盘是不可信输入纪律)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('p', NOW), deliveryIdentity: 42 }] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.deliveryIdentity).toBeUndefined()
  })

  it('磁盘投毒 payload.threadId(非字符串) → 载入丢弃该字段(payload 其余保留)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('q', NOW), payload: { to: 'C1', text: 'hi', threadId: { bad: true } } }] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.payload).toEqual({ to: 'C1', text: 'hi' })
  })
})

describe('inc-291: sentChunkIds 快照保真与磁盘投毒', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwh-ledger291-'))
    file = path.join(dir, 'send-failure-ledger.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('sentChunkIds 随快照往返保真(save → load 保真, 部分失败证据跨重启可见)', () => {
    const store = new SendFailureLedgerStore(file)
    const records = [rec('s1', NOW, { partial: true, sentChunks: 1, totalChunks: 2, sentChunkIds: ['111.222', '111.223'] })]
    store.save(records)
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.sentChunkIds).toEqual(['111.222', '111.223'])
  })

  it('磁盘投毒 sentChunkIds(非数组) → 载入丢弃该字段(条目保留 —— 磁盘是不可信输入纪律)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('p', NOW), sentChunkIds: 'not-an-array' }] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.sentChunkIds).toBeUndefined()
  })

  it('磁盘投毒 sentChunkIds 含非字符串 → 非字符串项逐项过滤(条目保留)', () => {
    const store = new SendFailureLedgerStore(file)
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, entries: [{ ...rec('q', NOW), sentChunkIds: ['111.222', 42, ''] }] }), 'utf-8')
    const reloaded = store.load(NOW)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.sentChunkIds).toEqual(['111.222'])
  })
})

describe('inc-293: permanentError 快照保真与磁盘投毒', () => {
  it('save-load 往返保真(permanentError=true 条目)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-ledger-inc293-'))
    const store = new SendFailureLedgerStore(path.join(dir, 'ledger.json'))
    const record = rec('inc293-1', NOW, { permanentError: true })
    store.save([record])
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.permanentError).toBe(true)
  })

  it('磁盘投毒: 非 true 值一律缺位(磁盘是不可信输入纪律)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-ledger-inc293b-'))
    const file = path.join(dir, 'ledger.json')
    const base = rec('inc293-2', NOW)
    // 直接落盘含非法 permanentError 的原始条目(绕过内存校验路径)
    const payload = {
      schemaVersion: 1,
      entries: [
        { ...base, permanentError: 'yes' },
        { ...base, id: 'inc293-3', permanentError: 1 },
      ],
    }
    fs.writeFileSync(file, JSON.stringify(payload))
    const store = new SendFailureLedgerStore(file)
    const loaded = store.load(NOW)
    expect(loaded).toHaveLength(2)
    expect(loaded[0]?.permanentError).toBeUndefined()
    expect(loaded[1]?.permanentError).toBeUndefined()
  })
})
