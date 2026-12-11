/**
 * 社区检测内核测试(inc-210)
 *
 * 【守的是什么】
 *   ① 确定性: 相同输入(含任意两次调用)→ 逐字节一致产出; 输入顺序不影响成员划分;
 *   ② 标签传播正确性: 链/三角/星型收敛为单社区, 不连通块各自成团;
 *   ③ 材料纪律: 失效关系不连边, 悬空端点/自环忽略, 平行边去重;
 *   ④ 指纹契约: 成员集不变 → 指纹恒定(摘要免重做); 成员变更 → 指纹必变;
 *   ⑤ 摘要解析防御: 围栏/尾随文本/非法 JSON/非字符串字段/超长钳制;
 *   ⑥ 社区层召回内核(inc-214): 邻接证据正交性(直接命中不重复计分) + 多社区去重 + 空输入穿速 + 不可变纪律。
 */
import { describe, it, expect } from 'vitest'
import {
  detectCommunities,
  internalRelations,
  parseCommunitySummary,
  fnv1aHex,
  COMMUNITY_TITLE_MAX_LEN,
  COMMUNITY_SUMMARY_MAX_LEN,
  communityCoMemberBoosts,
  COMMUNITY_QUERY_BOOST,
} from '../../electron/hermes/GraphCommunity'
import type { Community } from '../../electron/hermes/GraphCommunity'
import { entityIdFromName, normalizeEntityName } from '../../electron/hermes/EntityGraph'
import type { GraphEntity, GraphRelation } from '../../electron/hermes/EntityGraph'

const T0 = 1_800_000_000_000

function mkEntity(name: string, over: Partial<GraphEntity> = {}): GraphEntity {
  const n = normalizeEntityName(name)
  return {
    id: entityIdFromName(n),
    name: n,
    displayName: name,
    kind: 'other',
    firstSeenAt: T0,
    lastSeenAt: T0,
    mentionCount: 1,
    sourceIds: [],
    ...over,
  }
}

function mkRelation(fromId: string, toId: string, label = 'linked', over: Partial<GraphRelation> = {}): GraphRelation {
  return {
    id: 'rel_' + fromId + '_' + toId + '_' + label,
    fromId,
    toId,
    label,
    factId: null,
    validFrom: T0,
    validUntil: null,
    confidence: 0.9,
    ...over,
  }
}

/** 成员集合比较(顺序无关; 期望值也走同一比较器, 避免手写序出错) */
function asMemberSet(communities: Community[]): string[][] {
  return communities.map((c) => [...c.memberIds].sort()).sort((a, b) => a.join(',') < b.join(',') ? -1 : 1)
}

function normGroups(groups: string[][]): string[][] {
  return groups.map((g) => [...g].sort()).sort((a, b) => a.join(',') < b.join(',') ? -1 : 1)
}

describe('detectCommunities 基础形态', () => {
  it('空实体表 → 空社区列表', () => {
    expect(detectCommunities([], [])).toEqual([])
  })

  it('单实体无关系 → 1 个单成员社区', () => {
    const ents = [mkEntity('Solo')]
    const coms = detectCommunities(ents, [])
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(1)
    expect(coms[0].memberIds).toEqual([entityIdFromName(normalizeEntityName('Solo'))])
  })

  it('三实体无关系 → 各自独立单成员社区', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C')]
    const coms = detectCommunities(ents, [])
    expect(coms).toHaveLength(3)
    expect(coms.every((c) => c.size === 1)).toBe(true)
  })

  it('链 A-B-C → 收敛为 1 个三成员社区', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C')]
    const ids = ents.map((e) => e.id)
    const coms = detectCommunities(ents, [mkRelation(ids[0], ids[1]), mkRelation(ids[1], ids[2])])
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(3)
  })

  it('两个不连通三角形 → 2 个三成员社区(按规模降序排列)', () => {
    const ents = [mkEntity('A1'), mkEntity('A2'), mkEntity('A3'), mkEntity('B1'), mkEntity('B2'), mkEntity('B3')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const rels = [
      mkRelation(id('A1'), id('A2')), mkRelation(id('A2'), id('A3')), mkRelation(id('A3'), id('A1')),
      mkRelation(id('B1'), id('B2')), mkRelation(id('B2'), id('B3')), mkRelation(id('B3'), id('B1')),
    ]
    const coms = detectCommunities(ents, rels)
    expect(coms).toHaveLength(2)
    expect(coms.every((c) => c.size === 3)).toBe(true)
    expect(asMemberSet(coms)).toEqual(normGroups([
      [id('A1'), id('A2'), id('A3')],
      [id('B1'), id('B2'), id('B3')],
    ]))
  })

  it('星型(hub + 3 叶) → 1 个四成员社区', () => {
    const ents = [mkEntity('Hub'), mkEntity('L1'), mkEntity('L2'), mkEntity('L3')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const rels = [mkRelation(id('Hub'), id('L1')), mkRelation(id('Hub'), id('L2')), mkRelation(id('Hub'), id('L3'))]
    const coms = detectCommunities(ents, rels)
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(4)
  })
})

describe('材料纪律', () => {
  it('自环忽略: A-B + B-B 自环 → 社区只含 A,B', () => {
    const ents = [mkEntity('A'), mkEntity('B')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const coms = detectCommunities(ents, [mkRelation(id('A'), id('B')), mkRelation(id('B'), id('B'))])
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(2)
  })

  it('悬空端点忽略: 指向不存在实体的关系不连边', () => {
    const ents = [mkEntity('A'), mkEntity('B')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const coms = detectCommunities(ents, [
      mkRelation(id('A'), id('B')),
      mkRelation(id('B'), 'ghost-entity-id'),
    ])
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(2)
  })

  it('失效关系不连边(validUntil 非空)', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const coms = detectCommunities(ents, [
      mkRelation(id('A'), id('B'), 'linked', { validUntil: T0 + 1000 }),
      mkRelation(id('B'), id('C')),
    ])
    expect(coms).toHaveLength(2)
    expect(asMemberSet(coms)).toEqual(normGroups([
      [id('B'), id('C')],
      [id('A')],
    ]))
  })

  it('平行边去重不影响划分', () => {
    const ents = [mkEntity('A'), mkEntity('B')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const coms = detectCommunities(ents, [
      mkRelation(id('A'), id('B')),
      mkRelation(id('B'), id('A')),
      mkRelation(id('A'), id('B'), 'other-label'),
    ])
    expect(coms).toHaveLength(1)
    expect(coms[0].size).toBe(2)
  })
})

describe('确定性与指纹契约', () => {
  it('相同输入两次调用 → 逐字节一致', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C'), mkEntity('D')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const rels = [mkRelation(id('A'), id('B')), mkRelation(id('C'), id('D')), mkRelation(id('B'), id('C'))]
    expect(detectCommunities(ents, rels)).toEqual(detectCommunities(ents, rels))
  })

  it('输入顺序颠倒 → 成员划分一致(顺序无关性)', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C'), mkEntity('D'), mkEntity('E'), mkEntity('F')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const rels = [
      mkRelation(id('A'), id('B')), mkRelation(id('B'), id('C')), mkRelation(id('C'), id('A')),
      mkRelation(id('D'), id('E')), mkRelation(id('E'), id('F')), mkRelation(id('F'), id('D')),
    ]
    const forward = detectCommunities(ents, rels)
    const reversed = detectCommunities([...ents].reverse(), [...rels].reverse())
    expect(asMemberSet(forward)).toEqual(asMemberSet(reversed))
  })

  it('指纹稳定: 成员集不变 → 指纹恒定; 成员变更 → 指纹必变', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    const rels = [mkRelation(id('A'), id('B')), mkRelation(id('B'), id('C'))]
    const before = detectCommunities(ents, rels)[0]
    const again = detectCommunities([...ents].reverse(), [...rels].reverse())[0]
    expect(again.fingerprint).toBe(before.fingerprint)
    expect(again.id).toBe(before.id)
    // 加一个成员 → 指纹变
    const ents2 = [...ents, mkEntity('D')]
    const after = detectCommunities(ents2, [...rels, mkRelation(id('C'), id('D'))])[0]
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  it('fnv1aHex 确定性: 同输入同输出, 顺序不同输出不同', () => {
    expect(fnv1aHex('a,b,c')).toBe(fnv1aHex('a,b,c'))
    expect(fnv1aHex('a,b,c')).not.toBe(fnv1aHex('c,b,a'))
    expect(fnv1aHex('')).toMatch(/^[0-9a-f]{8}$/)
  })

  it('成员排序: mentionCount 降序 → lastSeenAt 降序 → id 升序', () => {
    const x = mkEntity('X', { mentionCount: 5, lastSeenAt: T0 + 100 })
    const y = mkEntity('Y', { mentionCount: 5, lastSeenAt: T0 })
    const z = mkEntity('Z', { mentionCount: 1 })
    const coms = detectCommunities([x, y, z], [
      mkRelation(x.id, y.id), mkRelation(y.id, z.id), mkRelation(z.id, x.id),
    ])
    expect(coms).toHaveLength(1)
    expect(coms[0].memberIds).toEqual([x.id, y.id, z.id])
  })

  it('社区排序: 规模降序', () => {
    const ents = [mkEntity('A'), mkEntity('B'), mkEntity('C'), mkEntity('D'), mkEntity('E')]
    const id = (n: string) => entityIdFromName(normalizeEntityName(n))
    // 三角(A,B,C) + 链(D,E) → 3 成员社区在前
    const coms = detectCommunities(ents, [
      mkRelation(id('A'), id('B')), mkRelation(id('B'), id('C')), mkRelation(id('C'), id('A')),
      mkRelation(id('D'), id('E')),
    ])
    expect(coms[0].size).toBe(3)
    expect(coms[1].size).toBe(2)
  })
})

describe('internalRelations', () => {
  it('只取仍有效 + 双端都在成员集内的关系', () => {
    const a = mkEntity('A')
    const b = mkEntity('B')
    const c = mkEntity('C')
    const rels = [
      mkRelation(a.id, b.id),
      mkRelation(b.id, c.id, 'linked', { validUntil: T0 + 1 }),
      mkRelation(a.id, c.id),
    ]
    const out = internalRelations(rels, new Set([a.id, b.id]))
    expect(out).toHaveLength(1)
    expect(out[0].fromId).toBe(a.id)
    expect(out[0].toId).toBe(b.id)
  })
})

describe('parseCommunitySummary 防御', () => {
  it('合法 JSON → 解析成功', () => {
    const out = parseCommunitySummary('{"title":"开发工具簇","summary":"围绕编辑器的实体。"}')
    expect(out).toEqual({ title: '开发工具簇', summary: '围绕编辑器的实体。' })
  })

  it('代码围栏包裹 → 剥离后解析', () => {
    const out = parseCommunitySummary('```json\n{"title":"T","summary":"S"}\n```')
    expect(out).toEqual({ title: 'T', summary: 'S' })
  })

  it('尾随解释文字 → 定位大括号后解析', () => {
    const out = parseCommunitySummary('这是结果: {"title":"T","summary":"S"} 完毕')
    expect(out).toEqual({ title: 'T', summary: 'S' })
  })

  it('非法 JSON / 无大括号 / 空输入 → null', () => {
    expect(parseCommunitySummary('not json')).toBeNull()
    expect(parseCommunitySummary('{"title": broken}')).toBeNull()
    expect(parseCommunitySummary('   ')).toBeNull()
    expect(parseCommunitySummary('')).toBeNull()
  })

  it('非字符串字段 → 空串(显式「无法摘要」语义)', () => {
    const out = parseCommunitySummary('{"title":123,"summary":null}')
    expect(out).toEqual({ title: '', summary: '' })
  })

  it('超长字段 → 钳制到上限', () => {
    const out = parseCommunitySummary(JSON.stringify({ title: '长'.repeat(50), summary: '述'.repeat(500) }))
    expect(out?.title).toHaveLength(COMMUNITY_TITLE_MAX_LEN)
    expect(out?.summary).toHaveLength(COMMUNITY_SUMMARY_MAX_LEN)
  })
})

describe('社区层召回内核(inc-214)', () => {
  const eid = (name: string): string => entityIdFromName(normalizeEntityName(name))

  it('基础邻接: 查询命中实体的社区共成员进入集合; 直接命中不重复计分', () => {
    const communities = [{ memberIds: [eid('Alice'), eid('New World'), eid('Electron')] }]
    const memoryIndex = new Map<string, ReadonlySet<string>>([
      ['m-adjacent', new Set([eid('Electron')])],
      ['m-direct', new Set([eid('Alice')])],
      ['m-mixed', new Set([eid('Alice'), eid('Vite')])],
      ['m-outside', new Set([eid('Webpack')])],
    ])
    const out = communityCoMemberBoosts(communities, [eid('Alice')], memoryIndex)
    expect([...out].sort()).toEqual(['m-adjacent'])
  })

  it('多社区/多命中去重: 跨社区共成员只计一次', () => {
    const communities = [
      { memberIds: [eid('A'), eid('B')] },
      { memberIds: [eid('B'), eid('C')] },
    ]
    const memoryIndex = new Map<string, ReadonlySet<string>>([
      ['m1', new Set([eid('B')])],
      ['m2', new Set([eid('B'), eid('D')])],
    ])
    const out = communityCoMemberBoosts(communities, [eid('A'), eid('C')], memoryIndex)
    expect([...out].sort()).toEqual(['m1', 'm2'])
  })

  it('空输入/无命中 → 空集(零成本穿速)', () => {
    const communities = [{ memberIds: [eid('A'), eid('B')] }]
    const memoryIndex = new Map<string, ReadonlySet<string>>([['m', new Set([eid('B')])]])
    expect(communityCoMemberBoosts([], [eid('A')], memoryIndex).size).toBe(0)
    expect(communityCoMemberBoosts(communities, [], memoryIndex).size).toBe(0)
    expect(communityCoMemberBoosts(communities, [eid('A')], new Map()).size).toBe(0)
    expect(communityCoMemberBoosts(communities, [eid('Z')], memoryIndex).size).toBe(0)
  })

  it('不变更输入(纯函数纪律)', () => {
    const communities = [{ memberIds: [eid('A'), eid('B')] }]
    const memberIdsCopy = [...communities[0].memberIds]
    const memoryIndex = new Map<string, ReadonlySet<string>>([['m', new Set([eid('B')])]])
    const entitiesCopy = [...(memoryIndex.get('m') as ReadonlySet<string>)]
    communityCoMemberBoosts(communities, [eid('A')], memoryIndex)
    expect(communities[0].memberIds).toEqual(memberIdsCopy)
    expect([...(memoryIndex.get('m') as ReadonlySet<string>)]).toEqual(entitiesCopy)
  })

  it('加成常数阻尼区间: 直接命中 1.2 > 社区邻接', () => {
    expect(COMMUNITY_QUERY_BOOST).toBeGreaterThan(1)
    expect(COMMUNITY_QUERY_BOOST).toBeLessThan(1.2)
  })
})
