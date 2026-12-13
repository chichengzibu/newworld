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
  normalizeGroupMentions,
  resolveGroupMentionOverride,
  resolveGroupBotThreadMentionOverride,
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

/**
 * inc-275: 每群提及策略覆盖 —— normalizeGroupMentions 有界归一 + resolveGroupMentionOverride 字段级级联.
 * openclaw 取证(活体实取 .tmp-build-logs/inc275-*): group-policy.ts resolveChannelGroupRequireMention
 * (buildSelectedGroupScope 只收显式布尔) + group-scope-tree.ts resolveFromScopes(精确键 > '*' 通配 > 缺位)
 * + types.telegram.ts groups.<chatId> 每群配置表契约.
 */
describe('GRP-4: normalizeGroupMentions(每群覆盖有界归一)', () => {
  it('非对象输入 → undefined(null/string/array/number)', () => {
    expect(normalizeGroupMentions(undefined)).toBeUndefined()
    expect(normalizeGroupMentions(null)).toBeUndefined()
    expect(normalizeGroupMentions('chat-1')).toBeUndefined()
    expect(normalizeGroupMentions([{ requireMention: true }])).toBeUndefined()
    expect(normalizeGroupMentions(42)).toBeUndefined()
  })

  it('显式布尔保留; 无显式字段的条目不写(非布尔/缺位条目无解析面)', () => {
    expect(normalizeGroupMentions({ 'chat-1': { requireMention: true }, 'chat-2': { requireMention: false } }))
      .toEqual({ 'chat-1': { requireMention: true }, 'chat-2': { requireMention: false } })
    expect(normalizeGroupMentions({ 'chat-1': { requireMention: 'yes' } })).toBeUndefined()
    expect(normalizeGroupMentions({ 'chat-1': {} })).toBeUndefined()
  })

  it('原型链键拒收无污染; 非对象条目跳过', () => {
    const input = JSON.parse('{"__proto__": {"requireMention": true}, "constructor": {"requireMention": true}, "prototype": {"requireMention": true}, "chat-1": {"requireMention": true}, "chat-2": "not-object"}')
    const out = normalizeGroupMentions(input)
    expect(out).toEqual({ 'chat-1': { requireMention: true } })
    expect(Object.prototype.hasOwnProperty.call(out ?? {}, '__proto__')).toBe(false)
  })

  it('空/超长键丢弃; trim 归一; '*' 通配键保留', () => {
    const longKey = 'x'.repeat(201)
    expect(normalizeGroupMentions({ '': { requireMention: true }, '   ': { requireMention: true }, [longKey]: { requireMention: true } })).toBeUndefined()
    expect(normalizeGroupMentions({ ' chat-1 ': { requireMention: true } })).toEqual({ 'chat-1': { requireMention: true } })
    expect(normalizeGroupMentions({ '*': { requireMention: true } })).toEqual({ '*': { requireMention: true } })
  })

  it('有界 100 条目截断(超出部分不写)', () => {
    const input: Record<string, { requireMention: boolean }> = {}
    for (let i = 0; i < 105; i++) input['chat-' + i] = { requireMention: true }
    const out = normalizeGroupMentions(input)
    expect(Object.keys(out ?? {})).toHaveLength(100)
  })
})

describe('GRP-4: resolveGroupMentionOverride(字段级级联解析)', () => {
  const groups = {
    'chat-1': { requireMention: true },
    'chat-2': { requireMention: false },
    '*': { requireMention: true },
  }

  it('精确键命中返回显式布尔(true/false 各一)', () => {
    expect(resolveGroupMentionOverride(groups, 'chat-1')).toBe(true)
    expect(resolveGroupMentionOverride(groups, 'chat-2')).toBe(false)
  })

  it('精确键优先于通配(exact false 屏蔽 wildcard true)', () => {
    expect(resolveGroupMentionOverride(groups, 'chat-2')).toBe(false)
  })

  it('无精确键 → 通配回落; 无命中 → undefined; groups 缺位 → undefined', () => {
    expect(resolveGroupMentionOverride(groups, 'chat-unknown')).toBe(true)
    expect(resolveGroupMentionOverride({ 'chat-1': { requireMention: true } }, 'chat-x')).toBeUndefined()
    expect(resolveGroupMentionOverride(undefined, 'chat-1')).toBeUndefined()
  })

  it('空/缺位 chatId → undefined; trim 归一', () => {
    expect(resolveGroupMentionOverride(groups, undefined)).toBeUndefined()
    expect(resolveGroupMentionOverride(groups, null)).toBeUndefined()
    expect(resolveGroupMentionOverride(groups, '')).toBeUndefined()
    expect(resolveGroupMentionOverride(groups, ' chat-1 ')).toBe(true)
  })

  it('原型链键不作为精确键命中(hasOwn 严格查找); 通配存在时仍正常回落', () => {
    const noWild = { 'chat-1': { requireMention: true } }
    expect(resolveGroupMentionOverride(noWild, '__proto__')).toBeUndefined()
    expect(resolveGroupMentionOverride(noWild, 'toString')).toBeUndefined()
    expect(resolveGroupMentionOverride(groups, '__proto__')).toBe(true)
  })

  it('集成: 非法字段混杂 → 合法子集生效(normalize → resolve)', () => {
    const raw = JSON.parse('{"chat-1": {"requireMention": true}, "chat-2": {"requireMention": "yes"}, "__proto__": {"requireMention": true}, "*": {"requireMention": false}}')
    const out = normalizeGroupMentions(raw)
    expect(resolveGroupMentionOverride(out, 'chat-1')).toBe(true)
    expect(resolveGroupMentionOverride(out, 'chat-2')).toBe(false)
    expect(resolveGroupMentionOverride(out, 'chat-x')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(out ?? {}, '__proto__')).toBe(false)
  })
})

/**
 * inc-276: 每群 bot 线程提及继承 —— 条目双字段归一 + resolveGroupBotThreadMentionOverride 字段级级联.
 * openclaw 取证(活体实取 .tmp-build-logs/inc276-*): feishu policy.ts resolveFeishuGroupConfig
 * (精确键 hasOwn + 可选大小写扫描排除 * → groups[*] 回落) + bot-thread-mentions.ts
 * configuredBotThreadMention = groupConfig?.requireMentionInBotThreads ?? account.config 同字段.
 */
describe('GRP-5: 每群 bot 线程提及继承(inc-276)', () => {
  it('归一: bot-thread 单字段条目被写入; 双字段条目双字段写入', () => {
    expect(normalizeGroupMentions({ '*': { requireMentionInBotThreads: true } }))
      .toEqual({ '*': { requireMentionInBotThreads: true } })
    expect(normalizeGroupMentions({ 'chat-1': { requireMention: true, requireMentionInBotThreads: false } }))
      .toEqual({ 'chat-1': { requireMention: true, requireMentionInBotThreads: false } })
  })

  it('归一: 非布尔逐项丢弃(单字段非布尔 → 该字段不写另一字段保留; 双非布尔 → 条目不写)', () => {
    expect(normalizeGroupMentions({ 'chat-1': { requireMention: true, requireMentionInBotThreads: 'yes' } }))
      .toEqual({ 'chat-1': { requireMention: true } })
    expect(normalizeGroupMentions({ 'chat-1': { requireMentionInBotThreads: false, requireMention: 1 } }))
      .toEqual({ 'chat-1': { requireMentionInBotThreads: false } })
    expect(normalizeGroupMentions({ 'chat-1': { requireMention: 'yes', requireMentionInBotThreads: null } })).toBeUndefined()
  })

  it('解析: 精确键命中返回显式布尔(true/false 各一)', () => {
    const groups = {
      'chat-1': { requireMentionInBotThreads: true },
      'chat-2': { requireMentionInBotThreads: false },
      '*': { requireMentionInBotThreads: true },
    }
    expect(resolveGroupBotThreadMentionOverride(groups, 'chat-1')).toBe(true)
    expect(resolveGroupBotThreadMentionOverride(groups, 'chat-2')).toBe(false)
  })

  it('解析: 精确键优先于通配; 无精确键 → 通配回落; 无命中 → undefined', () => {
    const groups = {
      'chat-2': { requireMentionInBotThreads: false },
      '*': { requireMentionInBotThreads: true },
    }
    expect(resolveGroupBotThreadMentionOverride(groups, 'chat-2')).toBe(false)
    expect(resolveGroupBotThreadMentionOverride(groups, 'chat-x')).toBe(true)
    expect(resolveGroupBotThreadMentionOverride({ 'chat-1': { requireMentionInBotThreads: true } }, 'chat-x')).toBeUndefined()
  })

  it('解析: 空/缺位 chatId → undefined; trim 归一; 原型链键不作为精确键命中', () => {
    const groups = {
      'chat-1': { requireMentionInBotThreads: true },
      '*': { requireMentionInBotThreads: true },
    }
    expect(resolveGroupBotThreadMentionOverride(groups, undefined)).toBeUndefined()
    expect(resolveGroupBotThreadMentionOverride(groups, '')).toBeUndefined()
    expect(resolveGroupBotThreadMentionOverride(groups, ' chat-1 ')).toBe(true)
    const noWild = { 'chat-1': { requireMentionInBotThreads: true } }
    expect(resolveGroupBotThreadMentionOverride(noWild, '__proto__')).toBeUndefined()
  })

  it('字段级不串扰 + 集成: 条目仅一字段 → 另一字段解析缺位(normalize → resolve)', () => {
    const raw = JSON.parse('{"chat-1": {"requireMention": true}, "chat-2": {"requireMentionInBotThreads": false}, "chat-3": {"requireMention": "yes", "requireMentionInBotThreads": true}}')
    const out = normalizeGroupMentions(raw)
    expect(resolveGroupBotThreadMentionOverride(out, 'chat-1')).toBeUndefined()
    expect(resolveGroupMentionOverride(out, 'chat-1')).toBe(true)
    expect(resolveGroupMentionOverride(out, 'chat-2')).toBeUndefined()
    expect(resolveGroupBotThreadMentionOverride(out, 'chat-2')).toBe(false)
    expect(resolveGroupBotThreadMentionOverride(out, 'chat-3')).toBe(true)
    expect(resolveGroupMentionOverride(out, 'chat-3')).toBeUndefined()
  })
})

/**
 * inc-281: 大小写不敏感群键级联 —— pickGroupScopedBoolean 三层级联解析(openclaw
 * resolveFeishuExplicitGroupConfigKey + resolveScopeKeyCaseInsensitive 等价):
 * 精确会话键 > 大小写不敏感会话键(两侧 trim + toLowerCase, 插入序首键命中, '*' 除外) > '*' 通配.
 */
describe('GRP-6: 大小写不敏感群键级联(inc-281)', () => {
  it('大小写变体命中: 双向命中同一条目', () => {
    const groups = { 'Chat-1': { requireMention: true } }
    expect(resolveGroupMentionOverride(groups, 'Chat-1')).toBe(true)
    expect(resolveGroupMentionOverride(groups, 'chat-1')).toBe(true)
    expect(resolveGroupMentionOverride(groups, 'CHAT-1')).toBe(true)
  })

  it('精确键优先于大小写不敏感', () => {
    const groups = { 'Chat-1': { requireMention: true }, 'chat-1': { requireMention: false } }
    expect(resolveGroupMentionOverride(groups, 'chat-1')).toBe(false)
    expect(resolveGroupMentionOverride(groups, 'CHAT-1')).toBe(true)
  })

  it('大小写不敏感优先于通配', () => {
    const groups = { '*': { requireMention: false }, 'Chat-x': { requireMention: true } }
    expect(resolveGroupMentionOverride(groups, 'chat-x')).toBe(true)
    expect(resolveGroupMentionOverride(groups, 'Chat-y')).toBe(false)
  })

  it('多大小写变体 → 插入序首键命中', () => {
    const groups = { 'CHAT-1': { requireMention: true }, 'chat-1': { requireMention: false } }
    expect(resolveGroupMentionOverride(groups, 'Chat-1')).toBe(true)
  })

  it('字段级级联跨变体: 候选条目无该字段续下一候选', () => {
    const groups = {
      'CHAT-1': { requireMentionInBotThreads: true },
      'chat-1': { requireMention: true },
    }
    expect(resolveGroupMentionOverride(groups, 'Chat-1')).toBe(true)
    expect(resolveGroupBotThreadMentionOverride(groups, 'Chat-1')).toBe(true)
  })

  it('无大小写误命中: 前缀/后缀变体不命中', () => {
    const groups = { 'Chat-1': { requireMention: true } }
    expect(resolveGroupMentionOverride(groups, 'chat')).toBeUndefined()
    expect(resolveGroupMentionOverride(groups, 'chat-1x')).toBeUndefined()
  })

  it('trim + 大小写复合: 空白变体仍命中', () => {
    const groups = { 'Chat-1': { requireMention: false } }
    expect(resolveGroupMentionOverride(groups, '  chat-1  ')).toBe(false)
  })

  it('bot 线程维度继承同级联', () => {
    const groups = { 'Chat-9': { requireMentionInBotThreads: false } }
    expect(resolveGroupBotThreadMentionOverride(groups, 'CHAT-9')).toBe(false)
    expect(resolveGroupBotThreadMentionOverride(groups, 'chat-9')).toBe(false)
  })

  it('无字段 → 级联通配 → 缺位(跟随通道级)', () => {
    const groups = { 'Chat-x': { requireMention: true }, '*': { requireMentionInBotThreads: false } }
    expect(resolveGroupBotThreadMentionOverride(groups, 'CHAT-X')).toBe(false)
    const noWild = { 'Chat-x': { requireMention: true } }
    expect(resolveGroupBotThreadMentionOverride(noWild, 'CHAT-X')).toBeUndefined()
  })

  it('chatId "*" 语义不变: 命中通配条目', () => {
    const groups = { '*': { requireMention: true }, 'Chat-1': { requireMention: false } }
    expect(resolveGroupMentionOverride(groups, '*')).toBe(true)
  })
})
