/**
 * inc-408: 命令面板跨域检索源纯函数测试
 * 覆盖: fuzzyMatch 迁移语义不变 / 会话过滤排序帽 / 技能过滤排序徽章 / 畸形输入守卫
 */
import { describe, it, expect } from 'vitest'
import {
  fuzzyMatch,
  buildConversationItems,
  buildSkillItems,
} from '../../../src/components/common/palette-sources'

function conv(id: string, title: string, over: Record<string, unknown> = {}) {
  return { id, title, status: 'active', pinned: false, updatedAt: 1000, messages: [], createdAt: 0, ...over }
}

function skill(id: string, name: string, over: Record<string, unknown> = {}) {
  return { id, name, description: '', enabled: true, triggerKeywords: [], ...over }
}

describe('fuzzyMatch (inc-408 迁移语义)', () => {
  it('空 needle 恒为 1', () => {
    expect(fuzzyMatch('', 'anything')).toBe(1)
  })
  it('子串包含 = 2 强匹配', () => {
    expect(fuzzyMatch('翻译', '翻译一段文字')).toBe(2)
    expect(fuzzyMatch('abc', 'xxabcyy')).toBe(2)
  })
  it('字符顺序匹配 = 1', () => {
    expect(fuzzyMatch('ac', 'abc')).toBe(1)
  })
  it('不匹配 = 0', () => {
    expect(fuzzyMatch('xyz', 'abc')).toBe(0)
  })
  it('大小写不敏感', () => {
    expect(fuzzyMatch('ABC', 'abc')).toBe(2)
  })
})

describe('buildConversationItems', () => {
  it('无 query 时全量(active)按数量帽截断', () => {
    const list = [conv('1', 'A'), conv('2', 'B'), conv('3', 'C')]
    const items = buildConversationItems(list, { limit: 2 })
    expect(items).toHaveLength(2)
    expect(items[0]!.kind).toBe('conversation')
    expect(items[0]!.refId).toBe('1')
  })

  it('只取 active 会话', () => {
    const list = [conv('1', 'A'), conv('2', 'B', { status: 'archived' })]
    const items = buildConversationItems(list)
    expect(items.map((i) => i.refId)).toEqual(['1'])
  })

  it('query 过滤: 标题命中才保留', () => {
    const list = [conv('1', '翻译任务'), conv('2', '代码审查')]
    const items = buildConversationItems(list, { query: '翻译' })
    expect(items.map((i) => i.refId)).toEqual(['1'])
  })

  it('排序: 相关性强匹配优先, 同分置顶优先, 再同分新优先', () => {
    const list = [
      conv('1', '周报', { updatedAt: 500 }),
      conv('2', '翻译一下', { pinned: true, updatedAt: 100 }),
      conv('3', '翻译一下', { updatedAt: 900 }),
    ]
    const items = buildConversationItems(list, { query: '翻译' })
    // 2/3 都是强匹配(2 分); 2 置顶在前
    expect(items.map((i) => i.refId)).toEqual(['2', '3', '1'].filter((x) => x !== '1'))
  })

  it('excludeIds 去重(最近对话组不重复出现)', () => {
    const list = [conv('1', 'A'), conv('2', 'B')]
    const items = buildConversationItems(list, { excludeIds: ['1'] })
    expect(items.map((i) => i.refId)).toEqual(['2'])
  })

  it('畸形输入守卫: null / 非对象 / 缺 id·title 静默跳过', () => {
    expect(buildConversationItems(null)).toEqual([])
    expect(buildConversationItems(undefined)).toEqual([])
    const list = [null, 42, { id: '', title: 'x' }, { id: '1', title: '' }, conv('2', 'ok')]
    expect(buildConversationItems(list).map((i) => i.refId)).toEqual(['2'])
  })
})

describe('buildSkillItems', () => {
  it('启用优先于停用', () => {
    const list = [
      skill('1', 'off-skill', { enabled: false }),
      skill('2', 'on-skill', { enabled: true }),
    ]
    const items = buildSkillItems(list)
    expect(items[0]!.refId).toBe('2')
    expect(items[1]!.badge).toBe('已停用')
    expect(items[0]!.badge).toBeUndefined()
  })

  it('名称命中加权高于仅描述命中', () => {
    const list = [
      skill('1', 'alpha', { description: 'contains 翻译 capability' }),
      skill('2', '翻译助手', { description: 'generic' }),
    ]
    const items = buildSkillItems(list, { query: '翻译' })
    expect(items[0]!.refId).toBe('2')
  })

  it('触发词可命中', () => {
    const list = [skill('1', 'voice-tool', { triggerKeywords: ['朗读', 'tts'] })]
    const items = buildSkillItems(list, { query: 'tts' })
    expect(items.map((i) => i.refId)).toEqual(['1'])
  })

  it('query 无命中全部过滤; 数量帽生效', () => {
    const list = [skill('1', 'a'), skill('2', 'b'), skill('3', 'c')]
    expect(buildSkillItems(list, { query: 'zzz' })).toEqual([])
    expect(buildSkillItems(list, { limit: 2 })).toHaveLength(2)
  })

  it('畸形输入守卫', () => {
    expect(buildSkillItems(null)).toEqual([])
    const list = [null, 'x', { id: '1' }, skill('2', 'ok')]
    expect(buildSkillItems(list).map((i) => i.refId)).toEqual(['2'])
  })

  it('triggerKeywords 非数组时忽略而非崩溃', () => {
    const list = [{ id: '1', name: 'x', enabled: true, triggerKeywords: 'not-array' }]
    expect(buildSkillItems(list).map((i) => i.refId)).toEqual(['1'])
  })
})
