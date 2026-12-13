/**
 * inc-262: Slack 线程参与持久化 —— SlackThreadParticipationStore 版本化 JSON 快照读写 +
 * boundParticipationEntries 上限纪律 + 参与缓存 × 持久层挂接集成
 * (openclaw sent-thread-cache PERSISTENT_MAX_ENTRIES=1000 / ttlMs=0 仅计数有界等价;
 * 磁盘数据是不可信输入: 逐条形状校验; 存储失败非致命)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-stp-store-test') },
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
  SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION,
  SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES,
  boundParticipationEntries,
  SlackThreadParticipationStore,
} from '../../electron/channel/SlackThreadParticipationStore'
import type { SlackThreadParticipationEntry } from '../../electron/channel/SlackThreadParticipationStore'
import {
  recordSlackThreadParticipation,
  hasSlackThreadParticipation,
  clearSlackThreadParticipationCache,
  slackThreadParticipationSize,
  attachSlackThreadParticipationStore,
  detachSlackThreadParticipationStore,
} from '../../electron/channel/SlackThreadParticipation'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-stp-store-'))
  detachSlackThreadParticipationStore()
  clearSlackThreadParticipationCache()
})

afterEach(() => {
  detachSlackThreadParticipationStore()
  clearSlackThreadParticipationCache()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function entry(channelId: string, threadTs: string, repliedAt: number): SlackThreadParticipationEntry {
  return { channelId, threadTs, repliedAt }
}

describe('STP-S1: 版本化快照读写', () => {
  it('save + load 往返(repliedAt 升序)', () => {
    const store = new SlackThreadParticipationStore(path.join(tmpDir, 'p.json'))
    store.save([entry('C1', '100.1', 3000), entry('C2', '200.1', 1000)])
    expect(store.load()).toEqual([entry('C2', '200.1', 1000), entry('C1', '100.1', 3000)])
  })

  it('文件缺失 → 空表(非致命)', () => {
    expect(new SlackThreadParticipationStore(path.join(tmpDir, 'absent.json')).load()).toEqual([])
  })

  it('损坏文件 → 空表(非致命自恢复)', () => {
    const p = path.join(tmpDir, 'corrupt.json')
    fs.writeFileSync(p, '{not json', 'utf8')
    expect(new SlackThreadParticipationStore(p).load()).toEqual([])
  })

  it('未来 schema → 空表(高版本保护不载入)', () => {
    const p = path.join(tmpDir, 'future.json')
    fs.writeFileSync(p, JSON.stringify({ entries: [], schemaVersion: SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION + 98 }), 'utf8')
    expect(new SlackThreadParticipationStore(p).load()).toEqual([])
  })

  it('磁盘条目逐条校验: 非法丢弃, 合法重建(不可信输入纪律)', () => {
    const p = path.join(tmpDir, 'mixed.json')
    fs.writeFileSync(p, JSON.stringify({
      schemaVersion: SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION,
      entries: [
        { channelId: 'C1', threadTs: '100.1', repliedAt: 1000 },
        { channelId: '', threadTs: '200.1', repliedAt: 1001 },
        { channelId: 'C3', threadTs: '', repliedAt: 1002 },
        { channelId: 'C4', threadTs: '400.1', repliedAt: 'x' },
        { channelId: 'C5', threadTs: '500.1' },
        'nonsense',
        { channelId: 'C6', threadTs: '600.1', repliedAt: 1003 },
      ],
    }), 'utf8')
    expect(new SlackThreadParticipationStore(p).load()).toEqual([entry('C1', '100.1', 1000), entry('C6', '600.1', 1003)])
  })

  it('boundParticipationEntries: 超界取最近, 非有限 repliedAt 剔除', () => {
    const many = Array.from({ length: 12 }, (_, i) => entry('C' + i, '1.1', i * 1000))
    expect(boundParticipationEntries(many, 10).length).toBe(10)
    expect(boundParticipationEntries(many, 10)[0]).toEqual(entry('C2', '1.1', 2000))
    expect(boundParticipationEntries([entry('C1', '1.1', Number.NaN), entry('C2', '2.1', 1)], 10)).toEqual([entry('C2', '2.1', 1)])
  })

  it('load 上限 1000: 超量快照保留最近(openclaw PERSISTENT_MAX_ENTRIES 同口径)', () => {
    const store = new SlackThreadParticipationStore(path.join(tmpDir, 'bound.json'))
    const many = Array.from({ length: SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES + 200 }, (_, i) =>
      entry('C' + i, '1.' + i, 1000000 + i * 1000))
    store.save(many)
    const loaded = store.load()
    expect(loaded.length).toBe(SLACK_THREAD_PARTICIPATION_PERSIST_MAX_ENTRIES)
    expect(loaded[loaded.length - 1]).toEqual(many[many.length - 1])
  })

  it('存储失败非致命: save/load 异常只 warn 不抛', () => {
    const blocker = path.join(tmpDir, 'blocker')
    fs.writeFileSync(blocker, 'x', 'utf8')
    const store = new SlackThreadParticipationStore(path.join(blocker, 'nested.json'))
    expect(() => store.save([entry('C1', '1.1', 1)])).not.toThrow()
    expect(() => store.load()).not.toThrow()
    expect(store.load()).toEqual([])
  })

  it('defaultPath 指向 slack-thread-participation.json', () => {
    expect(SlackThreadParticipationStore.defaultPath()).toContain('slack-thread-participation.json')
  })
})

describe('STP-S2: 参与缓存 × 持久层挂接(inc-262 集成)', () => {
  it('record → 整表快照落盘(openclaw register 持久语义等价)', () => {
    const store = new SlackThreadParticipationStore(path.join(tmpDir, 'r.json'))
    attachSlackThreadParticipationStore(store)
    recordSlackThreadParticipation('C1', '100.1')
    detachSlackThreadParticipationStore()
    const loaded = store.load()
    expect(loaded.length).toBe(1)
    expect(loaded[0].channelId).toBe('C1')
    expect(loaded[0].threadTs).toBe('100.1')
    expect(Number.isFinite(loaded[0].repliedAt)).toBe(true)
  })

  it('attach 水合: 参与记录跨「重启」保留', () => {
    const p = path.join(tmpDir, 'restart.json')
    attachSlackThreadParticipationStore(new SlackThreadParticipationStore(p))
    recordSlackThreadParticipation('C1', '100.1')
    // 模拟重启: detach + 清内存(detach 后 clear 只清内存, 持久保留)
    detachSlackThreadParticipationStore()
    clearSlackThreadParticipationCache()
    expect(slackThreadParticipationSize()).toBe(0)
    // 新进程: 重新 attach 自快照水合
    attachSlackThreadParticipationStore(new SlackThreadParticipationStore(p))
    expect(hasSlackThreadParticipation('C1', '100.1')).toBe(true)
    expect(slackThreadParticipationSize()).toBe(1)
  })

  it('clear 清内存与持久双清(诚实清除语义)', () => {
    const store = new SlackThreadParticipationStore(path.join(tmpDir, 'clear.json'))
    attachSlackThreadParticipationStore(store)
    recordSlackThreadParticipation('C1', '100.1')
    clearSlackThreadParticipationCache()
    expect(slackThreadParticipationSize()).toBe(0)
    expect(store.load()).toEqual([])
  })

  it('未挂接持久层: 纯内存 v1 行为不变(不落任何文件)', () => {
    const p = path.join(tmpDir, 'noattach.json')
    detachSlackThreadParticipationStore()
    recordSlackThreadParticipation('C1', '100.1')
    expect(hasSlackThreadParticipation('C1', '100.1')).toBe(true)
    expect(fs.existsSync(p)).toBe(false)
  })

  it('重复 record 同键: 快照单条且 repliedAt 更新(LRU 移尾保活)', () => {
    const store = new SlackThreadParticipationStore(path.join(tmpDir, 'dup.json'))
    attachSlackThreadParticipationStore(store)
    recordSlackThreadParticipation('C1', '100.1')
    const first = store.load()[0].repliedAt
    recordSlackThreadParticipation('C1', '100.1')
    const loaded = store.load()
    expect(loaded.length).toBe(1)
    expect(loaded[0].repliedAt).toBeGreaterThanOrEqual(first)
  })
})
