import { describe, it, expect } from 'vitest'
import { describeDispatchTerminal } from '../../src/utils/dispatchTerminalDisplay'

/**
 * inc-271: 调度终端展示映射单元测试 —— 死信台账 UI 终端标签(inc-270 DispatchAccounting 用户面闭合)。
 * 对标 openclaw 审计行扁平化终端/原因/阶段码呈现(upstream audit-event-row.ts 取证)。
 */
describe('inc-271: describeDispatchTerminal 展示映射', () => {
  it('suppressed 族: 冷却门 → 本端抑制(info); 通道缺位 → 通道缺位(info)', () => {
    expect(describeDispatchTerminal({ outcome: 'suppressed', reason: 'cooldown-gate' })).toEqual({ label: '本端抑制', type: 'info' })
    expect(describeDispatchTerminal({ outcome: 'suppressed', reason: 'channel-missing' })).toEqual({ label: '通道缺位', type: 'info' })
  })

  it('suppressed 非法原因形态 → undefined(不编造标签)', () => {
    expect(describeDispatchTerminal({ outcome: 'suppressed', reason: 'hook-cancelled' })).toBeUndefined()
    expect(describeDispatchTerminal({ outcome: 'suppressed' })).toBeUndefined()
  })

  it('failed 族: queue → 未派发(info); platform_send/unknown → 派发失败(danger)', () => {
    expect(describeDispatchTerminal({ outcome: 'failed', stage: 'queue', sentBeforeError: false })).toEqual({ label: '未派发', type: 'info' })
    expect(describeDispatchTerminal({ outcome: 'failed', stage: 'platform_send', sentBeforeError: false })).toEqual({ label: '派发失败', type: 'danger' })
    expect(describeDispatchTerminal({ outcome: 'failed', stage: 'unknown', sentBeforeError: false })).toEqual({ label: '派发失败', type: 'danger' })
  })

  it('failed + sentBeforeError true 同为派发失败(部分投递事实在部分投递列呈现)', () => {
    expect(describeDispatchTerminal({ outcome: 'failed', stage: 'platform_send', sentBeforeError: true })).toEqual({ label: '派发失败', type: 'danger' })
  })

  it('unknown 终端 → 投递不明(warning, 歧义不猜)', () => {
    expect(describeDispatchTerminal({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: false })).toEqual({ label: '投递不明', type: 'warning' })
    expect(describeDispatchTerminal({ outcome: 'unknown', stage: 'platform_send', sentBeforeError: true })).toEqual({ label: '投递不明', type: 'warning' })
  })

  it('sent / 缺位 / 非法形态 → undefined(失败台账不渲染已投递; 旧记录无核算)', () => {
    expect(describeDispatchTerminal({ outcome: 'sent' })).toBeUndefined()
    expect(describeDispatchTerminal(undefined)).toBeUndefined()
    expect(describeDispatchTerminal(null)).toBeUndefined()
    expect(describeDispatchTerminal('failed')).toBeUndefined()
    expect(describeDispatchTerminal({ outcome: 'bogus' })).toBeUndefined()
  })
})