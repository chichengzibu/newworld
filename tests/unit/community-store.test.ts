/**
 * 社区摘要存储测试(inc-210)
 *
 * 【守的是什么】
 *   ① N1-N3 持久化纪律: put → 落盘 → 重启(新实例)加载完整;
 *   ② 按 id 覆盖语义: 同 id 再 put 整体替换(成员变更覆盖旧摘要);
 *   ③ 防御: 坏文件/坏条目/版本不符 → 按空存储继续, 不毒化不崩溃;
 *   ④ 有界性: 记录容量 200, 最久未更新先走;
 *   ⑤ 成员反查(未来查询面的输入)与 clear 不复活。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir() + '/newworld-community-test') },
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

import { CommunityStore, COMMUNITY_MAX_RECORDS } from '../../electron/hermes/CommunityStore'
import type { CommunityRecord } from '../../electron/hermes/CommunityStore'

const T0 = 1_800_000_000_000

let tmpDir: string
let counter = 0
function tmpFile(): string {
  counter += 1
  return path.join(tmpDir, `community-${counter}.json`)
}

function freshStore(file: string): CommunityStore {
  const s = CommunityStore.__forTest()
  s.__setPersistencePathForTest(file)
  return s
}

function mkRecord(id: string, over: Partial<CommunityRecord> = {}): CommunityRecord {
  return {
    id,
    fingerprint: 'fp-' + id,
    memberIds: ['ent_a', 'ent_b'],
    title: '社区 ' + id,
    summary: '摘要 ' + id,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-community-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('put 与读取', () => {
  it('put 后 get/snapshot 可见; 空 id 被忽略', async () => {
    const store = freshStore(tmpFile())
    store.put(mkRecord('com_1'))
    store.put(null as unknown as CommunityRecord)
    store.put({ ...mkRecord(''), id: '' })
    expect(store.get('com_1')?.title).toBe('社区 com_1')
    expect(store.snapshot()).toHaveLength(1)
    await store.flush()
  })

  it('同 id 再 put → 整体替换(成员变更覆盖旧摘要)', async () => {
    const store = freshStore(tmpFile())
    store.put(mkRecord('com_1', { title: '旧标题', memberIds: ['ent_a'] }))
    store.put(mkRecord('com_1', { title: '新标题', memberIds: ['ent_a', 'ent_b', 'ent_c'], fingerprint: 'fp-new' }))
    expect(store.snapshot()).toHaveLength(1)
    const rec = store.get('com_1')
    expect(rec?.title).toBe('新标题')
    expect(rec?.fingerprint).toBe('fp-new')
    expect(rec?.memberIds).toHaveLength(3)
    await store.flush()
  })
})

describe('持久化(N1-N3 纪律)', () => {
  it('flush 后新实例加载完整(重启不丢摘要)', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.put(mkRecord('com_1'))
    store.put(mkRecord('com_2', { updatedAt: T0 + 1000 }))
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    expect(reloaded.snapshot()).toHaveLength(2)
    expect(reloaded.get('com_2')?.updatedAt).toBe(T0 + 1000)
  })

  it('坏 JSON → 按空存储继续, 不崩溃', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '{ broken !!!', 'utf8')
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.snapshot()).toHaveLength(0)
  })

  it('版本不符 → 按空存储继续(为 schema 演进留路)', () => {
    const file = tmpFile()
    fs.writeFileSync(file, JSON.stringify({ version: 99, communities: [] }), 'utf8')
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.snapshot()).toHaveLength(0)
  })

  it('缺关键字段的坏条目被跳过, 好条目保留', () => {
    const file = tmpFile()
    const good = mkRecord('com_good')
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      communities: [good, { id: 'com_bad1' }, null, { id: 'com_bad2', fingerprint: 'x', memberIds: [], title: 't' }],
    }), 'utf8')
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.snapshot()).toHaveLength(1)
    expect(store.get('com_good')?.id).toBe('com_good')
  })
})

describe('容量与反查', () => {
  it('记录容量封顶: 最久未更新先走', () => {
    const store = freshStore(tmpFile())
    for (let i = 0; i < COMMUNITY_MAX_RECORDS + 5; i++) {
      store.put(mkRecord('com_' + i, { updatedAt: T0 + i }))
    }
    expect(store.snapshot()).toHaveLength(COMMUNITY_MAX_RECORDS)
    // 最旧的 5 个(T0..T0+4)被淘汰, 最新的保留
    expect(store.get('com_0')).toBeUndefined()
    expect(store.get('com_4')).toBeUndefined()
    expect(store.get('com_5')).toBeDefined()
    expect(store.get('com_' + (COMMUNITY_MAX_RECORDS + 4))).toBeDefined()
  })

  it('findByEntityId 成员反查', async () => {
    const store = freshStore(tmpFile())
    store.put(mkRecord('com_1', { memberIds: ['ent_a', 'ent_b'] }))
    store.put(mkRecord('com_2', { memberIds: ['ent_b', 'ent_c'] }))
    expect(store.findByEntityId('ent_b')).toHaveLength(2)
    expect(store.findByEntityId('ent_a')).toHaveLength(1)
    expect(store.findByEntityId('ent_x')).toHaveLength(0)
    expect(store.findByEntityId('')).toHaveLength(0)
    await store.flush()
  })
})

describe('remove(同步剪枝用)', () => {
  it('按 id 删除并落盘; 删不存在返回 false', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.put(mkRecord('com_1'))
    store.put(mkRecord('com_2'))
    expect(store.remove('com_1')).toBe(true)
    expect(store.remove('com_1')).toBe(false)
    expect(store.snapshot()).toHaveLength(1)
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    expect(reloaded.get('com_1')).toBeUndefined()
    expect(reloaded.get('com_2')).toBeDefined()
  })
})

describe('clear', () => {
  it('clear 后快照为空, 且落盘不复活', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.put(mkRecord('com_1'))
    store.clear()
    expect(store.snapshot()).toHaveLength(0)
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    expect(reloaded.snapshot()).toHaveLength(0)
  })
})
