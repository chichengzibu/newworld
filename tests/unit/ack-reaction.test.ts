/**
 * inc-244: ack 反应门控与句柄单测(openclaw ack-reactions.ts 等价纪律)。
 *
 * 锁住红线:
 *  ① 门控: scope 缺省 group-mentions; off/none 静默; room_event 除 all 外静默;
 *    direct/group-all 按会话形态; group-mentions 需 mentionable+canDetect+mentioned(或上游 bypass); 未知 scope 不猜。
 *  ② 句柄: eager send; 空 emoji 返 null; 同步抛出折算进同一 Promise<boolean> 流; 失败经 onSendError 上报。
 *  ③ 移除: 仅附加成功才移除; handle 缺位/removeAfterReply=false 不动; 移除失败经 onError 上报非致命。
 *  ④ 【inc-245】resolveAckScope 按会话类型解析: DM = direct, 群 = group-mentions。
 */
import { describe, it, expect, vi } from 'vitest'

import {
  shouldAckReaction,
  createAckReactionHandle,
  removeAckReactionAfterReply,
  ACK_REACTION_EMOJI,
  ACK_REACTION_SCOPE_DM,
  resolveAckScope,
} from '../../electron/channel/AckReaction'
import type { AckReactionGateParams } from '../../electron/channel/AckReaction'

function gate(overrides: Partial<AckReactionGateParams> = {}): AckReactionGateParams {
  return {
    scope: 'group-mentions',
    inboundEventKind: 'user_request',
    isDirect: false,
    isGroup: true,
    isMentionableGroup: true,
    canDetectMention: true,
    effectiveWasMentioned: false,
    ...overrides,
  }
}

describe('inc-244: ack 反应门控 shouldAckReaction', () => {
  it('常量纪律: emoji = 👀(openclaw queued 同值), DM scope = direct', () => {
    expect(ACK_REACTION_EMOJI).toBe('👀')
    expect(ACK_REACTION_SCOPE_DM).toBe('direct')
  })

  it('scope 缺省 = group-mentions(openclaw 同): 未提及不 ack', () => {
    expect(shouldAckReaction(gate({ scope: undefined, effectiveWasMentioned: false }))).toBe(false)
  })

  it('off / none 一律静默', () => {
    expect(shouldAckReaction(gate({ scope: 'off', isDirect: true }))).toBe(false)
    expect(shouldAckReaction(gate({ scope: 'none', isDirect: true }))).toBe(false)
  })

  it('room_event 环境事件静默, 除非显式 all', () => {
    expect(shouldAckReaction(gate({ scope: 'all', inboundEventKind: 'room_event' }))).toBe(true)
    expect(shouldAckReaction(gate({ scope: 'direct', inboundEventKind: 'room_event', isDirect: true }))).toBe(false)
    expect(shouldAckReaction(gate({ scope: 'group-all', inboundEventKind: 'room_event' }))).toBe(false)
  })

  it('all 无条件 ack; direct 仅直聊; group-all 仅群', () => {
    expect(shouldAckReaction(gate({ scope: 'all', isDirect: false, isGroup: false }))).toBe(true)
    expect(shouldAckReaction(gate({ scope: 'direct', isDirect: true }))).toBe(true)
    expect(shouldAckReaction(gate({ scope: 'direct', isDirect: false, isGroup: true }))).toBe(false)
    expect(shouldAckReaction(gate({ scope: 'group-all', isGroup: true }))).toBe(true)
    expect(shouldAckReaction(gate({ scope: 'group-all', isGroup: false, isDirect: true }))).toBe(false)
  })

  it('group-mentions: 需 mentionable+canDetect+mentioned; 上游 bypass 可代替; 缺能力不 ack', () => {
    expect(shouldAckReaction(gate({ effectiveWasMentioned: true }))).toBe(true)
    expect(shouldAckReaction(gate({ effectiveWasMentioned: false }))).toBe(false)
    expect(shouldAckReaction(gate({ effectiveWasMentioned: false, shouldBypassMention: true }))).toBe(true)
    expect(shouldAckReaction(gate({ effectiveWasMentioned: true, canDetectMention: false }))).toBe(false)
    expect(shouldAckReaction(gate({ effectiveWasMentioned: true, isMentionableGroup: false }))).toBe(false)
  })

  it('未知 scope 值不猜一律 false', () => {
    expect(shouldAckReaction(gate({ scope: 'whatever' as AckReactionGateParams['scope'], isDirect: true }))).toBe(false)
  })
})

describe('inc-244: ack 反应句柄 createAckReactionHandle / removeAckReactionAfterReply', () => {
  it('空 emoji → 返 null, send 不发起(无物可加)', () => {
    const send = vi.fn(async () => {})
    const h = createAckReactionHandle({ ackReactionValue: '   ', send, remove: async () => {} })
    expect(h).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('eager send: 创建即发起, 成功 → promise true, 不上报错误', async () => {
    const send = vi.fn(async () => {})
    const errs: unknown[] = []
    const h = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send, remove: async () => {}, onSendError: (e) => { errs.push(e) } })
    expect(h).not.toBeNull()
    expect(send).toHaveBeenCalledOnce() // eager: 创建时已发起
    expect(await h!.ackReactionPromise).toBe(true)
    expect(errs).toHaveLength(0)
  })

  it('异步失败 → promise false + onSendError 上报', async () => {
    const send = vi.fn(async () => { throw new Error('platform down') })
    const errs: unknown[] = []
    const h = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send, remove: async () => {}, onSendError: (e) => { errs.push(e) } })
    expect(await h!.ackReactionPromise).toBe(false)
    expect(errs).toHaveLength(1)
  })

  it('同步抛出 → 折算进同一 Promise<boolean> 流(不炸调用方)', async () => {
    const send = vi.fn(() => { throw new Error('sync boom') })
    const errs: unknown[] = []
    const h = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send, remove: async () => {}, onSendError: (e) => { errs.push(e) } })
    expect(await h!.ackReactionPromise).toBe(false)
    expect(errs).toHaveLength(1)
  })

  it('removeAckReactionAfterReply: 仅附加成功才移除', async () => {
    const remove = vi.fn(async () => {})
    const hOk = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send: async () => {}, remove })
    removeAckReactionAfterReply({ removeAfterReply: true, handle: hOk })
    await new Promise((r) => setTimeout(r, 0))
    expect(remove).toHaveBeenCalledOnce()
    const remove2 = vi.fn(async () => {})
    const hFail = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send: async () => { throw new Error('down') }, remove: remove2 })
    removeAckReactionAfterReply({ removeAfterReply: true, handle: hFail })
    await new Promise((r) => setTimeout(r, 0))
    expect(remove2).not.toHaveBeenCalled() // 附加失败不尝试移除
  })

  it('handle 缺位 / removeAfterReply=false → 不动; 移除失败经 onError 上报', async () => {
    const remove = vi.fn(async () => {})
    removeAckReactionAfterReply({ removeAfterReply: true, handle: null })
    const h = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send: async () => {}, remove })
    removeAckReactionAfterReply({ removeAfterReply: false, handle: h })
    await new Promise((r) => setTimeout(r, 0))
    expect(remove).not.toHaveBeenCalled()
    const errs: unknown[] = []
    const h2 = createAckReactionHandle({ ackReactionValue: ACK_REACTION_EMOJI, send: async () => {}, remove: async () => { throw new Error('remove failed') } })
    removeAckReactionAfterReply({ removeAfterReply: true, handle: h2, onError: (e) => { errs.push(e) } })
    await new Promise((r) => setTimeout(r, 0))
    expect(errs).toHaveLength(1)
  })
})

describe('inc-245: resolveAckScope 按会话类型解析', () => {
  it('DM → direct(保留 inc-244 行为); 群 → group-mentions(openclaw 缺省 scope)', () => {
    expect(resolveAckScope('direct')).toBe('direct')
    expect(resolveAckScope('group')).toBe('group-mentions')
    expect(resolveAckScope(undefined)).toBe('direct') // 缺位 → direct(isDirect 亦 false → 门控 false, 诚实不 ack)
  })

  it('DM 臂与 ACK_REACTION_SCOPE_DM 常量同值; 群臂不同', () => {
    expect(resolveAckScope('direct')).toBe(ACK_REACTION_SCOPE_DM)
    expect(resolveAckScope('group')).not.toBe(ACK_REACTION_SCOPE_DM)
  })
})
