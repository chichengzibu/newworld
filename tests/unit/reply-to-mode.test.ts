/**
 * inc-258/inc-284: 回复线程治理纯函数测试 —— ReplyToMode(openclaw reply-threading.ts +
 * reply-reply-reference.ts 等价)。
 *
 * 锁住红线:
 *  ① 归一封闭枚举(inc-284 全集): 收显式 off/first/all/batched(openclaw 文档全集);
 *     未知值 → undefined(诚实回落不假支持);
 *  ② 优先序: replyToModeByChatType[chatType] ?? replyToMode ?? all(openclaw resolveConfiguredReplyToMode 等价,
 *     每 chat-type 覆盖通道缺省; 非法值视同缺位回落下一层);
 *  ③ 配置缺位 → all(保持既有回复携带行为);
 *  ④ isSingleUseReplyToMode: first/batched = true(openclaw 单次语义判定等价; 折叠声明见源码头注)。
 */
import { describe, it, expect } from 'vitest'
import { isSingleUseReplyToMode, normalizeReplyToMode, resolveReplyToMode } from '../../electron/channel/ReplyToMode'

describe('inc-284: normalizeReplyToMode 封闭枚举(全集接受)', () => {
  it('显式 off/all → 原样保留', () => {
    expect(normalizeReplyToMode('off')).toBe('off')
    expect(normalizeReplyToMode('all')).toBe('all')
  })

  it('inc-284: 显式 first/batched → 原样保留(openclaw 文档全集, 单次语义折叠见源码头注)', () => {
    expect(normalizeReplyToMode('first')).toBe('first')
    expect(normalizeReplyToMode('batched')).toBe('batched')
  })

  it('未知值 → undefined(诚实回落不假支持)', () => {
    expect(normalizeReplyToMode('OFF')).toBeUndefined()
    expect(normalizeReplyToMode('bogus')).toBeUndefined()
    expect(normalizeReplyToMode('')).toBeUndefined()
    expect(normalizeReplyToMode(undefined)).toBeUndefined()
    expect(normalizeReplyToMode(123)).toBeUndefined()
  })
})

describe('inc-284: isSingleUseReplyToMode(openclaw reply-reply-reference.ts 等价)', () => {
  it('first/batched → true(单次使用)', () => {
    expect(isSingleUseReplyToMode('first')).toBe(true)
    expect(isSingleUseReplyToMode('batched')).toBe(true)
  })

  it('off/all/undefined → false', () => {
    expect(isSingleUseReplyToMode('off')).toBe(false)
    expect(isSingleUseReplyToMode('all')).toBe(false)
    expect(isSingleUseReplyToMode(undefined)).toBe(false)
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

  it('inc-284: per-type first/batched 合法值 → 覆盖生效(不再视同缺位)', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'first' }, replyToMode: 'off' }, 'group')).toBe('first')
    expect(resolveReplyToMode({ replyToModeByChatType: { direct: 'batched' }, replyToMode: 'off' }, 'direct')).toBe('batched')
  })

  it('非法 per-type 值 → 视同缺位回落通道级', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'bogus' } }, 'group')).toBe('all')
  })

  it('inc-284: 通道级 first/batched 合法值 → 原样解析', () => {
    expect(resolveReplyToMode({ replyToMode: 'first' }, 'group')).toBe('first')
    expect(resolveReplyToMode({ replyToMode: 'batched' }, 'group')).toBe('batched')
  })

  it('非法通道级值 → 回落缺省 all', () => {
    expect(resolveReplyToMode({ replyToMode: 'bogus' }, 'group')).toBe('all')
    expect(resolveReplyToMode({ replyToMode: 123 }, 'group')).toBe('all')
  })

  it('inc-284: 主动发送无 conversationType → 每 chat-type 覆盖不适用, 仅通道级 ?? 缺省', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' }, replyToMode: 'all' }, undefined)).toBe('all')
    expect(resolveReplyToMode({ replyToModeByChatType: { group: 'off' } }, undefined)).toBe('all')
    expect(resolveReplyToMode({ replyToMode: 'off' }, undefined)).toBe('off')
  })

  it('byChatType 非对象 → 诚实忽略(不抛错)', () => {
    expect(resolveReplyToMode({ replyToModeByChatType: 'nope' as unknown, replyToMode: 'all' }, 'group')).toBe('all')
    expect(resolveReplyToMode({ replyToModeByChatType: null as unknown, replyToMode: 'off' }, 'group')).toBe('off')
  })
})
