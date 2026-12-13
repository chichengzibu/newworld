/**
 * inc-318: 飞书提及渲染归一测试 —— FeishuMention(openclaw extensions/feishu/src/mention.ts 融合等价)
 *
 * 锁住红线:
 *  ① 占位键 → <at user_id="open_id">name</at>(v2 对象 id / v1 字符串 id 双形态);
 *  ② id 缺位 → @name 回落(name 原样, openclaw 等价);
 *  ③ name 内 < > 转义(at 标签内);
 *  ④ 键最长优先(@_user_1 与 @_user_11 并存不 prefix 误替换);
 *  ⑤ mentions 缺位/空/全非法 → 原样返回(不编造);
 *  ⑥ 广播判定 @all/@_all key 与 id 三元 all(openclaw isFeishuBroadcastMention 等价)。
 */
import { describe, it, expect } from 'vitest'
import { isFeishuBroadcastMention, normalizeFeishuMentionText } from '../../electron/channel/FeishuMention'

describe('inc-318: FeishuMention 提及渲染归一(纯函数)', () => {
  it('占位键命中 → <at user_id> 渲染(v2 对象 id)', () => {
    const text = normalizeFeishuMentionText('请 @_user_1 看一下', [{ key: '@_user_1', id: { open_id: 'ou_x' }, name: '张三' }])
    expect(text).toBe('请 <at user_id="ou_x">张三</at> 看一下')
  })

  it('v1 字符串 id 形态 + id 缺位 → @name 回落', () => {
    expect(normalizeFeishuMentionText('@ou_1 好', [{ key: '@ou_1', id: 'ou_1', name: '李四' }])).toBe('<at user_id="ou_1">李四</at> 好')
    expect(normalizeFeishuMentionText('@_user_2 好', [{ key: '@_user_2', name: '王五' }])).toBe('@王五 好')
  })

  it('name 内 < > 转义(at 标签内, openclaw escapeName 等价)', () => {
    const text = normalizeFeishuMentionText('@_user_1', [{ key: '@_user_1', id: { open_id: 'ou_x' }, name: 'a<b>c' }])
    expect(text).toBe('<at user_id="ou_x">a&lt;b&gt;c</at>')
  })

  it('键最长优先(@_user_1 与 @_user_11 并存不 prefix 误替换)', () => {
    const text = normalizeFeishuMentionText('@_user_11 与 @_user_1', [
      { key: '@_user_1', id: { open_id: 'ou_a' }, name: 'A' },
      { key: '@_user_11', id: { open_id: 'ou_b' }, name: 'B' },
    ])
    expect(text).toBe('<at user_id="ou_b">B</at> 与 <at user_id="ou_a">A</at>')
  })

  it('mentions 缺位/空/全非法 → 原样返回(不编造)', () => {
    expect(normalizeFeishuMentionText('@_user_1 好', undefined)).toBe('@_user_1 好')
    expect(normalizeFeishuMentionText('@_user_1 好', [])).toBe('@_user_1 好')
    expect(normalizeFeishuMentionText('@_user_1 好', ['garbage', null, 42])).toBe('@_user_1 好')
    expect(normalizeFeishuMentionText('@_user_1 好', [{ id: { open_id: 'ou_x' }, name: 'no key' }])).toBe('@_user_1 好')
  })

  it('文本无键命中 → 原样返回', () => {
    expect(normalizeFeishuMentionText('大家好', [{ key: '@_user_1', id: { open_id: 'ou_x' }, name: 'A' }])).toBe('大家好')
  })

  it('广播判定: @all/@_all key 与 id 三元 all; 普通提及 false', () => {
    expect(isFeishuBroadcastMention({ key: '@all' })).toBe(true)
    expect(isFeishuBroadcastMention({ key: '@_ALL' })).toBe(true)
    expect(isFeishuBroadcastMention({ key: '@_user_1', id: { open_id: 'all' } })).toBe(true)
    expect(isFeishuBroadcastMention({ key: '@_user_1', id: { user_id: ' ALL ' } })).toBe(true)
    expect(isFeishuBroadcastMention({ key: '@_user_1', id: { open_id: 'ou_x' }, name: 'A' })).toBe(false)
    expect(isFeishuBroadcastMention(null)).toBe(false)
    expect(isFeishuBroadcastMention('garbage')).toBe(false)
  })
})
