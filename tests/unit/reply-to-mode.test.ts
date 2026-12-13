/**
 * inc-258: 回复线程治理纯函数测试 —— ReplyToMode(openclaw reply-threading.ts 等价)。
 *
 * 锁住红线:
 *  ① 归一封闭枚举: 仅收显式 off/all; openclaw first/batched 及未知值 → undefined(诚实回落, 不假支持);
 *  ② 优先序: replyToModeByChatType[chatType] ?? replyToMode ?? all(openclaw resolveConfiguredReplyToMode 等价,
 *     每 chat-type 覆盖通道缺省; 非法值视同缺位回落下一层);
 *  ③ 配置缺位 → all(保持既有回复携带行为)。
 */
import { describe, it, expect } from 'vitest'
import { normalizeReplyToMode, resolveReplyToMode } from '../../electron/channel/ReplyToMode'

describe('inc-258: normalizeReplyToMode 封闭枚举', () => {
  it('显式 off/all → 原样保留', () => {
    expect(normalizeReplyToMode('off')).toBe('off')
    expect(normalizeReplyToMode('all')).toBe('all')
  })

  it('openclaw first/batched 及未知值 → undefined(v1 未接线, 诚实回落不假支持)', () => {
    expect(normalizeReplyToMode('first')).toBeUndefined()
    expect(normalizeReplyToMode('batched')).toBeUndefined()
    expect(normalizeReplyToMode('OFF')).toBeUndefined()
    expect(normalizeReplyToMode('')).toBeUndefined()
    expect(normalizeReplyToMode(undefined)).toBeUndefined()
    expect(normalizeReplyToMode(123)).toBeUndefined()
  })
})

describe('inc-258: resolveReplyToMode 优先序(openclaw resolveConfiguredReplyToMode 等价)', () => {
  it('配置缺位 → all(保持既有行为)', () => {
    expect(resolveReplyToMode(undefined, 'group')).toBe('all')
    expect(resolveReplyToMode({}, 'direct')).toBe('all')
  })

  it('通道级 off → off', () => {
    expect(resolveReplyToMode({ replyToMode: 'off' }, 'group')).toBe('off')
    expect(resolveReplyToMode({ replyToMode: 'off' }, undefined)).toBe('off')
  })

  it('每 chat-type 覆盖通道缺省', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' } }, 'group')).toBe('off')
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' }, replyToMode: 'all' }, 'group')).toBe('off')
  })

  it('chat-type 未命中 → 回落通道级', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' } }, 'direct')).toBe('all')
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' }, replyToMode: 'off' }, 'direct')).toBe('off')
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' } }, undefined)).toBe('all')
  })

  it('非法 per-type 值 → 视同缺位回落通道级', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'first' }, replyToMode: 'off' }, 'group')).toBe('off')
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'bogus' } }, 'group')).toBe('all')
  })

  it('非法通道级值 → 回落缺省 all', () => {
    expect(resolveReplyToMode({ replyToMode: 'first' }, 'group')).toBe('all')
    expect(resolveReplyToMode({ replyToMode: 123 }, 'group')).toBe('all')
  })

  it('byChatType 非对象 → 诚实忽略(不抛错)', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: 'nope' as unknown, replyToMode: 'all' }, 'group')).toBe('all')
    expect(resolveReplyToMode({ replyToModeByChatType: null as unknown, replyToMode: 'off' }, 'group')).toBe('off')
  })
})
