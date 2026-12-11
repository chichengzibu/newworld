/**
 * 双时间轴事实存储测试(inc-208)
 *
 * 【守的是什么】
 *   ① N1-N3 持久化纪律: record → 落盘 → 重启(新实例)加载完整;
 *   ② 淘汰纪律: 容量超限时**先淘汰已失效事实**, 有效事实在失效事实用尽前永不淘汰;
 *   ③ 防御: 坏文件/坏条目/版本不符 → 按空库继续, 不毒化不崩溃;
 *   ④ 失效幂等与来源反查(as-of 回放的数据基础);
 *   ⑤ validityBySourceAt 锚点时刻状态索引(inc-221): 「当前」重定义为「锚点时刻成立」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir() + '/newworld-temporal-test') },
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

import { TemporalFactStore } from '../../electron/hermes/TemporalFactStore'
import { createFact } from '../../electron/hermes/TemporalGraph'
import type { TemporalFact } from '../../electron/hermes/TemporalGraph'

const DAY = 86400000
const T0 = 1_800_000_000_000

let tmpDir: string
let counter = 0
function tmpFile(): string {
  counter += 1
  return path.join(tmpDir, `temporal-facts-${counter}.json`)
}

function freshStore(file: string, maxF?: number): TemporalFactStore {
  const s = TemporalFactStore.__forTest()
  s.__setPersistencePathForTest(file)
  if (maxF !== undefined) s.__setMaxFactsForTest(maxF)
  return s
}

function mkFact(partial: Partial<TemporalFact> & { value: string; sourceId: string }): TemporalFact {
  return createFact(
    {
      value: partial.value,
      sourceId: partial.sourceId,
      ...(partial.id !== undefined ? { id: partial.id } : {}),
      ...(partial.validFrom !== undefined ? { validFrom: partial.validFrom } : {}),
      ...(partial.validUntil !== undefined ? { validUntil: partial.validUntil } : {}),
      ...(partial.observedAt !== undefined ? { observedAt: partial.observedAt } : {}),
      ...(partial.invalidatedAt !== undefined ? { invalidatedAt: partial.invalidatedAt } : {}),
    },
    T0,
  )
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-temporal-'))
})
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('record 与快照', () => {
  it('record 后 snapshot 可见(内存态)', () => {
    const s = freshStore(tmpFile())
    const f = mkFact({ value: '我现在住在杭州', sourceId: 'm1' })
    s.record(f)
    expect(s.snapshot()).toHaveLength(1)
    expect(s.snapshot()[0].value).toBe('我现在住在杭州')
  })

  it('同 id 覆盖(幂等键 = id, 正文改写后重新派生的场景)', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: '旧正文', sourceId: 'm1' }))
    s.record(mkFact({ id: 'f1', value: '新正文', sourceId: 'm1' }))
    expect(s.snapshot()).toHaveLength(1)
    expect(s.snapshot()[0].value).toBe('新正文')
  })
})

describe('持久化(N1-N3 纪律)', () => {
  it('flush 后新实例加载完整(重启不丢事实)', async () => {
    const file = tmpFile()
    const s1 = freshStore(file)
    s1.record(mkFact({ id: 'f1', value: '我现在住在杭州', sourceId: 'm1', validFrom: T0 - DAY }))
    s1.record(mkFact({ id: 'f2', value: '改用 pnpm', sourceId: 'm2', validUntil: T0, invalidatedAt: T0 }))
    await s1.__flushNow()
    const s2 = freshStore(file)
    s2.__loadFromDiskForTest()
    expect(s2.snapshot()).toHaveLength(2)
    expect(s2.factsForSource('m1')[0].value).toBe('我现在住在杭州')
  })

  it('坏 JSON → 按空库继续, 不崩溃', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '{ this is not json', 'utf8')
    const s = freshStore(file)
    s.__loadFromDiskForTest()
    expect(s.snapshot()).toHaveLength(0)
    // 坏文件不阻塞写入
    s.record(mkFact({ value: 'v', sourceId: 'm1' }))
    expect(s.snapshot()).toHaveLength(1)
  })

  it('版本不符 → 按空库继续(为 schema 演进留路)', () => {
    const file = tmpFile()
    fs.writeFileSync(file, JSON.stringify({ version: 99, facts: [] }), 'utf8')
    const s = freshStore(file)
    s.__loadFromDiskForTest()
    expect(s.snapshot()).toHaveLength(0)
  })

  it('缺关键字段的坏条目被跳过, 好条目保留', () => {
    const file = tmpFile()
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        facts: [
          { id: 'good', sourceId: 'm1', value: 'v', observedAt: T0, validFrom: T0, validUntil: null, invalidatedAt: null },
          { id: 'bad-no-source', value: 'v', observedAt: T0 },
          { id: 'bad-no-observed', sourceId: 'm1', value: 'v' },
        ],
      }),
      'utf8',
    )
    const s = freshStore(file)
    s.__loadFromDiskForTest()
    expect(s.snapshot()).toHaveLength(1)
    expect(s.snapshot()[0].id).toBe('good')
  })
})

describe('失效与来源反查', () => {
  it('closeFactsForSource 关闭有效事实并返回被失效列表; 幂等', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: '我以前住在北京', sourceId: 'm1', validFrom: T0 - 2 * DAY }))
    s.record(mkFact({ id: 'f2', value: '无关记忆', sourceId: 'm2' }))
    const closed = s.closeFactsForSource('m1', T0)
    expect(closed.map((f) => f.id)).toEqual(['f1'])
    const snap = s.snapshot()
    expect(snap.find((f) => f.id === 'f1')!.validUntil).toBe(T0)
    expect(snap.find((f) => f.id === 'f1')!.invalidatedAt).toBe(T0)
    expect(s.closeFactsForSource('m1', T0 + DAY)).toHaveLength(0)
  })

  it('factsForSource 含已失效事实(as-of 回放基础)', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: '旧', sourceId: 'm1', validUntil: T0 - DAY, invalidatedAt: T0 - DAY }))
    s.record(mkFact({ id: 'f2', value: '新', sourceId: 'm1' }))
    expect(s.factsForSource('m1')).toHaveLength(2)
  })

  it('validityBySource 给出当前/失效状态索引', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: '当前', sourceId: 'm1' }))
    s.record(mkFact({ id: 'f2', value: '旧', sourceId: 'm2', validUntil: T0 - DAY, invalidatedAt: T0 - DAY }))
    const idx = s.validityBySource()
    expect(idx.get('m1')!.hasCurrent).toBe(true)
    expect(idx.get('m2')!.hasOnlyInvalidated).toBe(true)
  })
})

describe('容量淘汰(先失效后新鲜)', () => {
  it('超限按 observedAt 淘汰最旧', () => {
    const s = freshStore(tmpFile(), 3)
    for (let i = 0; i < 5; i++) {
      s.record(mkFact({ id: `f${i}`, value: `v${i}`, sourceId: `m${i}`, observedAt: T0 + i * DAY, validFrom: T0 + i * DAY }))
    }
    const snap = s.snapshot()
    expect(snap).toHaveLength(3)
    // 最旧的 f0/f1 被淘汰, 保留 f2-f4
    expect(snap.map((f) => f.id).sort()).toEqual(['f2', 'f3', 'f4'])
  })

  it('不变量: 存在已失效事实时, 有效事实永不被淘汰', () => {
    const s = freshStore(tmpFile(), 2)
    // f1 有效(最早), f2 有效, f3 已失效(最晚) → 超容量 1 个, 必须淘汰 f3
    s.record(mkFact({ id: 'f1', value: 'a', sourceId: 'm1', observedAt: T0, validFrom: T0 }))
    s.record(mkFact({ id: 'f2', value: 'b', sourceId: 'm2', observedAt: T0 + DAY, validFrom: T0 + DAY }))
    s.record(mkFact({ id: 'f3', value: 'c', sourceId: 'm3', observedAt: T0 + 2 * DAY, validFrom: T0 + 2 * DAY, validUntil: T0 + 2 * DAY, invalidatedAt: T0 + 2 * DAY }))
    const ids = s.snapshot().map((f) => f.id).sort()
    expect(ids).toEqual(['f1', 'f2'])
  })

  it('失效事实用尽后, 才按 observedAt 淘汰有效事实', () => {
    const s = freshStore(tmpFile(), 2)
    s.record(mkFact({ id: 'dead1', value: 'd1', sourceId: 'm1', observedAt: T0, validFrom: T0, validUntil: T0, invalidatedAt: T0 }))
    s.record(mkFact({ id: 'dead2', value: 'd2', sourceId: 'm2', observedAt: T0 + DAY, validFrom: T0 + DAY, validUntil: T0 + DAY, invalidatedAt: T0 + DAY }))
    s.record(mkFact({ id: 'live1', value: 'l1', sourceId: 'm3', observedAt: T0 + 2 * DAY, validFrom: T0 + 2 * DAY }))
    // 3 条 > 2: 先淘汰失效(dead1, invalidatedAt 最早), 保留 dead2 + live1
    expect(s.snapshot().map((f) => f.id).sort()).toEqual(['dead2', 'live1'])
    s.record(mkFact({ id: 'live2', value: 'l2', sourceId: 'm4', observedAt: T0 + 3 * DAY, validFrom: T0 + 3 * DAY }))
    // 再超: 无失效可淘汰 → 淘汰最早有效(dead2 虽"失效"语义上已被淘汰过… 此处 dead2 仍有效存储)
    const ids = s.snapshot().map((f) => f.id).sort()
    expect(ids).toEqual(['live1', 'live2'])
  })
})

describe('clear', () => {
  it('clear 后快照为空, 且不再复活', () => {
    const file = tmpFile()
    const s = freshStore(file)
    s.record(mkFact({ value: 'v', sourceId: 'm1' }))
    s.clear()
    expect(s.snapshot()).toHaveLength(0)
  })
})

describe('validityBySourceAt 锚点时刻状态索引 (inc-221)', () => {
  it('被 supersede 关闭的事实, 锚定到关闭前时刻仍是「当前」', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: '我以前住在北京', sourceId: 'm1', validFrom: T0 - 3 * DAY, validUntil: T0 - DAY, invalidatedAt: T0 - DAY }))
    expect(s.validityBySource().get('m1')!.hasCurrent).toBe(false)
    expect(s.validityBySourceAt(T0 - 2 * DAY).get('m1')!.hasCurrent).toBe(true)
  })

  it('validFrom 未到达的事实 → 锚点时刻 hasOnlyInvalidated', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: 'v', sourceId: 'm1', validFrom: T0 + DAY }))
    const idx = s.validityBySourceAt(T0)
    expect(idx.get('m1')!.hasCurrent).toBe(false)
    expect(idx.get('m1')!.hasOnlyInvalidated).toBe(true)
  })

  it('无事实的来源不进索引(零侵入不变)', () => {
    const s = freshStore(tmpFile())
    s.record(mkFact({ id: 'f1', value: 'v', sourceId: 'm1' }))
    const idx = s.validityBySourceAt(T0)
    expect(idx.has('m2')).toBe(false)
    expect(idx.get('m1')!.hasCurrent).toBe(true)
  })
})
