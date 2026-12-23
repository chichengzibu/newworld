/**
 * 【inc-430】HistoryAssembler.sliceForRewind 纯函数契约。
 *
 * 语义钉死:
 *   - 无回退标记 / 锚点缺失 / 锚点为空 → 原样返回全量(fail-open,宁多勿缺);
 *   - 有标记 → 保留锚点(含)之前的消息 + 回退时刻之后追加的消息(ts > at);
 *   - 锚点之后 ts <= at 的消息 = 被折叠轮次,不进 LLM 上下文。
 */
import { describe, it, expect } from 'vitest'
import { HistoryAssembler } from '../../electron/chat/HistoryAssembler'

const msgs = (n: number, tsStep = 1000) =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `m${i + 1}`,
    id: `m${i + 1}`,
    timestamp: (i + 1) * tsStep,
  }))

describe('HistoryAssembler.sliceForRewind', () => {
  it('无回退标记: 原样返回全量', () => {
    const src = msgs(5)
    expect(HistoryAssembler.sliceForRewind(src, undefined)).toBe(src)
  })

  it('锚点为空串: 原样返回全量(锚点不可定位时不裁)', () => {
    const src = msgs(5)
    expect(HistoryAssembler.sliceForRewind(src, { anchorMessageId: '', at: 3000 })).toBe(src)
  })

  it('锚点缺失(消息已删): fail-open 返回全量', () => {
    const src = msgs(5)
    expect(HistoryAssembler.sliceForRewind(src, { anchorMessageId: 'gone', at: 3000 })).toBe(src)
  })

  it('有标记: 保留锚点(含) + 回退后新轮,折叠锚点后的旧轮', () => {
    // m1..m5, ts 1000..5000; 锚点 = m2(ts 2000), 回退时刻 at = 4000
    // → 折叠 m3(3000)/m4(4000); m5 若 ts > at 保留(回退后新轮)
    const src = [
      { role: 'user', content: 'm1', id: 'm1', timestamp: 1000 },
      { role: 'assistant', content: 'm2', id: 'm2', timestamp: 2000 },
      { role: 'user', content: 'm3', id: 'm3', timestamp: 3000 },
      { role: 'assistant', content: 'm4', id: 'm4', timestamp: 4000 },
      { role: 'user', content: 'm5', id: 'm5', timestamp: 9000 },
    ]
    const out = HistoryAssembler.sliceForRewind(src, { anchorMessageId: 'm2', at: 4000 })
    expect(out.map((m) => m.id)).toEqual(['m1', 'm2', 'm5'])
  })

  it('锚点是最后一条: 折叠其后全部旧轮,无新轮则只留锚点前', () => {
    const src = msgs(3) // ts 1000..3000
    const out = HistoryAssembler.sliceForRewind(src, { anchorMessageId: 'm3', at: 5000 })
    expect(out.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('timestamp 缺失的消息: 回退后无法判定新旧,按「非新轮」处理(不进上下文)', () => {
    const src = [
      { role: 'user', content: 'm1', id: 'm1', timestamp: 1000 },
      { role: 'assistant', content: 'm2', id: 'm2', timestamp: 2000 },
      { role: 'user', content: 'm3', id: 'm3' } as { role: string; content: string; id: string },
    ]
    const out = HistoryAssembler.sliceForRewind(src, { anchorMessageId: 'm2', at: 4000 })
    expect(out.map((m) => m.id)).toEqual(['m1', 'm2'])
  })
})
