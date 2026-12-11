/**
 * MemoryFeedback 存储语义单测（长期记忆闭环 v1 · Part A）
 *
 * 守的是证据存储的三条底线：
 *   ① 有界 —— 超限丢最旧，桌面端磁盘不被证据撑爆
 *   ② 可恢复 —— 进程重启后证据还在（原子持久化往返）
 *   ③ 不阻塞 —— 损坏文件按空开始，任何异常不抛给主链
 *
 * 接线语义（recall/expand 留痕 → 策展调分）见 memory-feedback-loop.test.ts。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryFeedback } from '../../electron/hermes/MemoryFeedback'

describe('MemoryFeedback（存储语义）', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'newworld-memory-feedback-'))
    file = join(dir, 'feedback.json')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function makeStore(): MemoryFeedback {
    const f = MemoryFeedback.__forTest()
    f.__setPersistencePathForTest(file)
    return f
  }

  it('record → aggregate 按 id 聚合 recall/expand 计数', () => {
    const f = makeStore()
    f.recordRecall(['a', 'b'])
    f.recordRecall(['a'])
    f.recordExpand(['a'])
    const agg = f.aggregate()
    expect(agg.get('a')).toMatchObject({ recallCount: 2, expandCount: 1 })
    expect(agg.get('b')).toMatchObject({ recallCount: 1, expandCount: 0 })
    expect(f.stats()).toEqual({ events: 3, memoriesWithEvidence: 2 })
  })

  it('同一事件内 id 去重；全空/非字符串 id 不产生事件', () => {
    const f = makeStore()
    f.recordRecall(['a', 'a', '', '  '])
    expect(f.stats().events).toBe(1)
    expect(f.aggregate().get('a')?.recallCount).toBe(1)
    f.recordRecall([])
    f.recordExpand(['', 42 as unknown as string])
    expect(f.stats().events).toBe(1)
  })

  it('超过容量上限丢最旧（有界存储）', () => {
    const f = makeStore()
    f.__setMaxEventsForTest(3)
    f.recordRecall(['e1'])
    f.recordRecall(['e2'])
    f.recordRecall(['e3'])
    f.recordRecall(['e4'])
    expect(f.stats().events).toBe(3)
    const agg = f.aggregate()
    expect(agg.has('e1')).toBe(false)
    expect(agg.has('e4')).toBe(true)
  })

  it('单事件 id 数封顶 20（防御性截断）', () => {
    const f = makeStore()
    const many = Array.from({ length: 30 }, (_, i) => 'id' + i)
    f.recordRecall(many)
    expect(f.aggregate().size).toBe(20)
  })

  it('持久化往返：新实例从同一文件恢复证据（模拟进程重启）', () => {
    const a = makeStore()
    a.recordRecall(['x'])
    a.recordExpand(['x', 'y'])
    expect(existsSync(file)).toBe(true)
    const b = makeStore()
    const agg = b.aggregate()
    expect(agg.get('x')).toMatchObject({ recallCount: 1, expandCount: 1 })
    expect(agg.get('y')?.expandCount).toBe(1)
    expect(b.stats().events).toBe(2)
  })

  it('损坏文件按空开始，不抛异常，后续记录正常', () => {
    writeFileSync(file, '{{{ not json', 'utf8')
    const f = makeStore()
    expect(() => f.aggregate()).not.toThrow()
    expect(f.stats().events).toBe(0)
    f.recordRecall(['z'])
    expect(f.stats().events).toBe(1)
    expect(f.aggregate().get('z')?.recallCount).toBe(1)
  })
})
