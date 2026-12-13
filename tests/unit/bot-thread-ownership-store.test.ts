/**
 * inc-277: bot 线程所有权持久化 —— BotThreadOwnershipStore 版本化 JSON 快照读写 +
 * boundOwnershipEntries 上限纪律 + 所有权缓存 × 持久层挂接集成
 * (openclaw slack 线程参与 ttlMs=0 仅计数有界 / mattermost+msteams readTimestamp 原时刻纪律等价;
 * 磁盘数据是不可信输入: 逐条形状校验; 存储失败非致命)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-bto-store-test') },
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
  BOT_THREAD_OWNERSHIP_SCHEMA_VERSION,
  BOT_THREAD_OWNERSHIP_PERSIST_MAX_ENTRIES,
  boundOwnershipEntries,
  BotThreadOwnershipStore,
} from '../../electron/channel/BotThreadOwnershipStore'
import type { BotThreadOwnershipEntry } from '../../electron/channel/BotThreadOwnershipStore'
import {
  recordBotThreadOwnership,
  isBotThreadOwned,
  clearBotThreadOwnership,
  botThreadOwnershipSize,
  attachBotThreadOwnershipStore,
  detachBotThreadOwnershipStore,
} from '../../electron/channel/BotThreadOwnership'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-bto-store-'))
  detachBotThreadOwnershipStore()
  clearBotThreadOwnership()
})

afterEach(() => {
  detachBotThreadOwnershipStore()
  clearBotThreadOwnership()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function entry(channelId: string, conversationId: string, threadId: string, ownedAt: number): BotThreadOwnershipEntry {
  return { channelId, conversationId, threadId, ownedAt }
}

describe('BTO-S1: 版本化快照读写', () => {
  it('save + load 往返(ownedAt 升序)', () => {
    const store = new BotThreadOwnershipStore(path.join(tmpDir, 'p.json'))
    store.save([entry('im-feishu', 'oc_g1', 'om_t1', 3000), entry('im-telegram', 'chat-2', '9001', 1000)])
    expect(store.load()).toEqual([entry('im-telegram', 'chat-2', '9001', 1000), entry('im-feishu', 'oc_g1', 'om_t1', 3000)])
  })

  it('文件缺失 → 空表(非致命)', () => {
    expect(new BotThreadOwnershipStore(path.join(tmpDir, 'absent.json')).load()).toEqual([])
  })

  it('损坏文件 → 空表(非致命自恢复)', () => {
    const p = path.join(tmpDir, 'corrupt.json')
    fs.writeFileSync(p, '{not json', 'utf8')
    expect(new BotThreadOwnershipStore(p).load()).toEqual([])
  })

  it('未来 schema → 空表(高版本保护不载入)', () => {
    const p = path.join(tmpDir, 'future.json')
    fs.writeFileSync(p, JSON.stringify({ entries: [], schemaVersion: BOT_THREAD_OWNERSHIP_SCHEMA_VERSION + 98 }), 'utf8')
    expect(new BotThreadOwnershipStore(p).load()).toEqual([])
  })

  it('磁盘条目逐条校验: 非法丢弃, 合法重建(不可信输入纪律)', () => {
    const p = path.join(tmpDir, 'mixed.json')
    fs.writeFileSync(p, JSON.stringify({
      schemaVersion: BOT_THREAD_OWNERSHIP_SCHEMA_VERSION,
      entries: [
        { channelId: 'im-feishu', conversationId: 'oc_g1', threadId: 'om_t1', ownedAt: 1000 },
        { channelId: '', conversationId: 'oc_g2', threadId: 'om_t2', ownedAt: 1001 },
        { channelId: 'im-telegram', conversationId: '', threadId: 'om_t3', ownedAt: 1002 },
        { channelId: 'im-telegram', conversationId: 'chat-3', threadId: '', ownedAt: 1003 },
        { channelId: 'im-telegram', conversationId: 'chat-4', threadId: 'om_t5', ownedAt: 'x' },
        { channelId: 'im-telegram', conversationId: 'chat-5', threadId: 'om_t6' },
        'nonsense',
        { channelId: 'im-telegram', conversationId: 'chat-7', threadId: 'om_t8', ownedAt: 1009 },
      ],
    }), 'utf8')
    expect(new BotThreadOwnershipStore(p).load()).toEqual([
      entry('im-feishu', 'oc_g1', 'om_t1', 1000),
      entry('im-telegram', 'chat-7', 'om_t8', 1009),
    ])
  })

  it('boundOwnershipEntries: 超界取最近, 非有限 ownedAt 剔除', () => {
    const many = Array.from({ length: 12 }, (_, i) => entry('im-telegram', 'chat', 't' + i, i * 1000))
    expect(boundOwnershipEntries(many, 10).length).toBe(10)
    expect(boundOwnershipEntries(many, 10)[0]).toEqual(entry('im-telegram', 'chat', 't2', 2000))
    expect(boundOwnershipEntries([entry('im-telegram', 'chat', 't1', Number.NaN), entry('im-telegram', 'chat', 't2', 1)], 10)).toEqual([entry('im-telegram', 'chat', 't2', 1)])
  })

  it('load 上限 1000: 超量快照保留最近(openclaw 三平台 PERSISTENT_MAX_ENTRIES 同口径)', () => {
    const store = new BotThreadOwnershipStore(path.join(tmpDir, 'bound.json'))
    const many = Array.from({ length: BOT_THREAD_OWNERSHIP_PERSIST_MAX_ENTRIES + 200 }, (_, i) =>
      entry('im-telegram', 'chat-' + i, 't-' + i, 1000000 + i * 1000))
    store.save(many)
    const loaded = store.load()
    expect(loaded.length).toBe(BOT_THREAD_OWNERSHIP_PERSIST_MAX_ENTRIES)
    expect(loaded[loaded.length - 1]).toEqual(many[many.length - 1])
  })

  it('存储失败非致命: save/load 异常只 warn 不抛', () => {
    const blocker = path.join(tmpDir, 'blocker')
    fs.writeFileSync(blocker, 'x', 'utf8')
    const store = new BotThreadOwnershipStore(path.join(blocker, 'nested.json'))
    expect(() => store.save([entry('im-telegram', 'chat', 't', 1)])).not.toThrow()
    expect(() => store.load()).not.toThrow()
    expect(store.load()).toEqual([])
  })

  it('defaultPath 指向 bot-thread-ownership.json', () => {
    expect(BotThreadOwnershipStore.defaultPath()).toContain('bot-thread-ownership.json')
  })
})

describe('BTO-S2: 所有权缓存 × 持久层挂接(inc-277 集成)', () => {
  it('record → 整表快照落盘(openclaw register 持久语义等价)', () => {
    const store = new BotThreadOwnershipStore(path.join(tmpDir, 'r.json'))
    attachBotThreadOwnershipStore(store)
    recordBotThreadOwnership('im-feishu', 'oc_g1', 'om_t1')
    detachBotThreadOwnershipStore()
    const loaded = store.load()
    expect(loaded.length).toBe(1)
    expect(loaded[0].channelId).toBe('im-feishu')
    expect(loaded[0].conversationId).toBe('oc_g1')
    expect(loaded[0].threadId).toBe('om_t1')
    expect(Number.isFinite(loaded[0].ownedAt)).toBe(true)
  })

  it('attach 水合: 所有权记录跨「重启」保留(三维键往返保真)', () => {
    const p = path.join(tmpDir, 'restart.json')
    attachBotThreadOwnershipStore(new BotThreadOwnershipStore(p))
    recordBotThreadOwnership('im-feishu', 'oc_group_1', 'om_root_1')
    recordBotThreadOwnership('im-telegram', 'chat-9', 't-9')
    // 模拟重启: detach 后 clear 只清内存, 持久保留
    detachBotThreadOwnershipStore()
    clearBotThreadOwnership()
    expect(botThreadOwnershipSize()).toBe(0)
    // 新进程: 重新 attach 自快照水合
    attachBotThreadOwnershipStore(new BotThreadOwnershipStore(p))
    expect(isBotThreadOwned('im-feishu', 'oc_group_1', 'om_root_1')).toBe(true)
    expect(isBotThreadOwned('im-telegram', 'chat-9', 't-9')).toBe(true)
    expect(botThreadOwnershipSize()).toBe(2)
  })

  it('threadId 含竖线字符: 快照往返保真(第二个竖线后余部)', () => {
    const p = path.join(tmpDir, 'pipe.json')
    attachBotThreadOwnershipStore(new BotThreadOwnershipStore(p))
    recordBotThreadOwnership('im-telegram', 'chat-p', 't|9|x')
    detachBotThreadOwnershipStore()
    clearBotThreadOwnership()
    attachBotThreadOwnershipStore(new BotThreadOwnershipStore(p))
    expect(isBotThreadOwned('im-telegram', 'chat-p', 't|9|x')).toBe(true)
  })

  it('clear 清内存与持久双清(诚实清除语义)', () => {
    const store = new BotThreadOwnershipStore(path.join(tmpDir, 'clear.json'))
    attachBotThreadOwnershipStore(store)
    recordBotThreadOwnership('im-feishu', 'oc_g1', 'om_t1')
    clearBotThreadOwnership()
    expect(botThreadOwnershipSize()).toBe(0)
    expect(store.load()).toEqual([])
  })

  it('未挂接持久层: 纯内存 v1 行为不变(不落任何文件)', () => {
    const p = path.join(tmpDir, 'noattach.json')
    detachBotThreadOwnershipStore()
    recordBotThreadOwnership('im-feishu', 'oc_g1', 'om_t1')
    expect(isBotThreadOwned('im-feishu', 'oc_g1', 'om_t1')).toBe(true)
    expect(fs.existsSync(p)).toBe(false)
  })

  it('重复 record 同键: 快照单条且 ownedAt 更新(LRU 移尾保活)', () => {
    const store = new BotThreadOwnershipStore(path.join(tmpDir, 'dup.json'))
    attachBotThreadOwnershipStore(store)
    recordBotThreadOwnership('im-feishu', 'oc_g1', 'om_t1')
    const first = store.load()[0].ownedAt
    recordBotThreadOwnership('im-feishu', 'oc_g1', 'om_t1')
    const loaded = store.load()
    expect(loaded.length).toBe(1)
    expect(loaded[0].ownedAt).toBeGreaterThanOrEqual(first)
  })
})
