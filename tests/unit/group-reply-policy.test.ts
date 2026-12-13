/**
 * inc-254: 群回复门控纯函数测试 —— GroupReplyPolicy 决策表。
 *
 * 锁住红线(openclaw resolveFeishuReplyPolicy + mentionedBot || !requireMention 等价):
 *  ① 直聊永不门控(conversationType=direct/缺位 → 分派, 含门控开 + 无提及);
 *  ② 门控关(缺位/false/非布尔归一 false) → 分派(保持既有逐条回复行为);
 *  ③ 门控开 + 平台无法检测提及(canDetectMention=false) → 分派(缺事实 → 保持可响应, 不静默);
 *  ④ 门控开 + 可检测 + 无提及 → 静默(suppressReason mention-required, 诚实回执);
 *  ⑤ 有效提及(显式 || 隐式经 allowlist 过滤) → 分派;
 *  ⑥ normalizeGroupRequireMention 只收显式 true(与 normalizeImplicitMentionsConfig 同纪律)。
 */
import { describe, it, expect } from 'vitest'
import {
  normalizeGroupRequireMention,
  normalizeRequireMentionInBotThreads,
  resolveGroupReplyDecision,
} from '../../electron/channel/GroupReplyPolicy'

describe('GRP-1: normalizeGroupRequireMention(通道级开关归一)', () => {
  it('缺位/空对象/false/非布尔 → 关闭(只收显式 true)', () => {
    expect(normalizeGroupRequireMention(undefined)).toBe(false)
    expect(normalizeGroupRequireMention({})).toBe(false)
    expect(normalizeGroupRequireMention({ requireMention: false })).toBe(false)
    expect(normalizeGroupRequireMention({ requireMention: 'yes' })).toBe(false)
    expect(normalizeGroupRequireMention({ requireMention: 1 })).toBe(false)
    expect(normalizeGroupRequireMention({ requireMention: null })).toBe(false)
  })

  it('显式 true → 启用', () => {
    expect(normalizeGroupRequireMention({ requireMention: true })).toBe(true)
  })
})

describe('GRP-2: resolveGroupReplyDecision(决策表)', () => {
  it('直聊永不门控(门控开 + 可检测 + 无提及仍分派)', () => {
    const d = resolveGroupReplyDecision({
      conversationType: 'direct',
      requireMention: true,
      canDetectMention: true,
      effectiveWasMentioned: false,
    })
    expect(d.dispatch).toBe(true)
    expect(d.suppressReason).toBeUndefined()
  })

  it('会话类型缺位 → 不门控(平台未声明按非群处理)', () => {
    const d = resolveGroupReplyDecision({
      conversationType: undefined,
      requireMention: true,
      canDetectMention: false,
      effectiveWasMentioned: false,
    })
    expect(d.dispatch).toBe(true)
  })

  it('群 + 门控关 → 分派(保持既有逐条回复行为)', () => {
    const d = resolveGroupReplyDecision({
      conversationType: 'group',
      requireMention: false,
      canDetectMention: true,
      effectiveWasMentioned: false,
    })
    expect(d.dispatch).toBe(true)
  })

  it('群 + 门控开 + 平台无法检测提及 → 分派(缺事实保持可响应, 不静默)', () => {
    const d = resolveGroupReplyDecision({
      conversationType: 'group',
      requireMention: true,
      canDetectMention: false,
      effectiveWasMentioned: false,
    })
    expect(d.dispatch).toBe(true)
  })

  it('群 + 门控开 + 可检测 + 有效提及 → 分派', () => {
    const d = resolveGroupReplyDecision({
      conversationType: 'group',
      requireMention: true,
      canDetectMention: true,
      effectiveWasMentioned: true,
    })
    expect(d.dispatch).toBe(true)
  })

  it('群 + 门控开 + 可检测 + 无提及 → 静默(mention-required 诚实回执)', () => {
    const d = resolveGroupReplyDecision({
      conversationType: 'group',
      requireMention: true,
      canDetectMention: true,
      effectiveWasMentioned: false,
    })
    expect(d.dispatch).toBe(false)
    expect(d.suppressReason).toBe('mention-required')
  })
})

describe('GRP-3: normalizeRequireMentionInBotThreads(inc-274 三态归一)', () => {
  it('显式 true/false 原样保留(三态)', () => {
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: true })).toBe(true)
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: false })).toBe(false)
  })

  it('缺位/undefined → undefined(不覆盖, 跟随通道级)', () => {
    expect(normalizeRequireMentionInBotThreads(undefined)).toBeUndefined()
    expect(normalizeRequireMentionInBotThreads({})).toBeUndefined()
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: undefined })).toBeUndefined()
  })

  it('非布尔一律 undefined(只收显式布尔, 与 normalizeGroupRequireMention 同纪律)', () => {
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: 'yes' })).toBeUndefined()
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: 1 })).toBeUndefined()
    expect(normalizeRequireMentionInBotThreads({ requireMentionInBotThreads: null })).toBeUndefined()
  })
})
