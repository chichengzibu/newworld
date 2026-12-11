/**
 * 实体关系图谱纯函数测试(inc-209 · 时序知识图谱 v2)
 *
 * 【守的是什么】
 *   ① 归一化与确定性 id: 同名实体跨进程同 id(关系引用重启不断链);
 *   ② parseGraphExtraction 的解析防御: LLM 输出的各种畸形形态要么合法解析,
 *      要么整体 null / 单条丢弃, 绝不带病入图;
 *   ③ 合并/去重/剪枝的治理语义: 归一化名精确匹配, 关系键去重, 悬空引用剪除;
 *   ④ 图遍历与查询命中: 跳数口径, ASCII 词边界防子串误报;
 *   ⑤ 溯源有界: sourceIds 封顶。
 */
import { describe, it, expect } from 'vitest'
import {
  normalizeEntityName,
  normalizeRelationLabel,
  entityIdFromName,
  parseGraphExtraction,
  coerceEntityKind,
  mergeEntities,
  attachSources,
  dedupeRelations,
  pruneRelations,
  neighborhood,
  detectQueryEntities,
  memoryEntityIndex,
  GRAPH_ENTITY_SOURCE_CAP,
  GRAPH_NAME_MAX_LEN,
  GRAPH_LABEL_MAX_LEN,
  GRAPH_MIN_QUERY_ENTITY_LEN,
} from '../../electron/hermes/EntityGraph'
import type { GraphEntity, GraphRelation } from '../../electron/hermes/EntityGraph'

const T0 = 1_800_000_000_000
const DAY = 86400000

function ent(name: string, kind: GraphEntity['kind'] = 'other', sourceIds: string[] = []): GraphEntity {
  const n = normalizeEntityName(name)
  return {
    id: entityIdFromName(n),
    name: n,
    displayName: name,
    kind,
    firstSeenAt: T0,
    lastSeenAt: T0,
    mentionCount: 1,
    sourceIds,
  }
}

function rel(fromId: string, toId: string, label: string, extra: Partial<GraphRelation> = {}): GraphRelation {
  return {
    id: 'rel_' + fromId + '_' + toId + '_' + label,
    fromId,
    toId,
    label,
    factId: null,
    validFrom: T0,
    validUntil: null,
    confidence: 0.8,
    ...extra,
  }
}

describe('归一化与确定性 id', () => {
  it('normalizeEntityName: 去首尾空白/折叠内部空白/转小写', () => {
    expect(normalizeEntityName('  VS   Code  ')).toBe('vs code')
    expect(normalizeEntityName('杭州')).toBe('杭州')
    expect(normalizeEntityName('')).toBe('')
  })

  it('normalizeRelationLabel: 截断到上限', () => {
    const long = '这这是一个非常非常长的关系标签描述超过上限'
    expect(normalizeRelationLabel(long).length).toBeLessThanOrEqual(GRAPH_LABEL_MAX_LEN)
    expect(normalizeRelationLabel('  使 用 ')).toBe('使 用')
  })

  it('entityIdFromName: 同名恒定, 异名不同, 前缀正确', () => {
    const a = entityIdFromName('vs code')
    const b = entityIdFromName('vs code')
    const c = entityIdFromName('neovim')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a.startsWith('ent_')).toBe(true)
  })

  it('大小写/空白差异归一后同 id(消歧键唯一)', () => {
    expect(entityIdFromName(normalizeEntityName('VS Code'))).toBe(entityIdFromName(normalizeEntityName('  vs   code ')))
  })
})

describe('parseGraphExtraction 解析防御', () => {
  it('合法 JSON → 正常解析(kind 白名单内保留)', () => {
    const raw = JSON.stringify({
      entities: [{ name: 'VS Code', kind: 'tool' }, { name: '杭州', kind: 'place' }],
      relations: [{ from: '我', to: 'VS Code', label: '使用', confidence: 0.9, factIndex: 0 }],
    })
    const r = parseGraphExtraction(raw)
    expect(r).not.toBeNull()
    expect(r!.entities).toHaveLength(2)
    expect(r!.entities[0]).toEqual({ name: 'vs code', kind: 'tool' })
    expect(r!.entities[1].kind).toBe('place')
    expect(r!.relations).toHaveLength(1)
    expect(r!.relations[0]).toEqual({ from: '我', to: 'vs code', label: '使用', confidence: 0.9, factIndex: 0 })
  })

  it('markdown 围栏与前后杂字容忍', () => {
    const raw = '这是输出:\n```json\n{"entities":[{"name":"vim","kind":"tool"}],"relations":[]}\n```\n以上。'
    const r = parseGraphExtraction(raw)
    expect(r).not.toBeNull()
    expect(r!.entities).toHaveLength(1)
  })

  it('非法输入 → null', () => {
    expect(parseGraphExtraction('')).toBeNull()
    expect(parseGraphExtraction('not json at all')).toBeNull()
    expect(parseGraphExtraction('{"relations":[]}')).toBeNull() // entities 非数组
    expect(parseGraphExtraction('[1,2,3]')).toBeNull()
  })

  it('单条实体非法(无名/超长)丢弃, 合法条目保留', () => {
    const raw = JSON.stringify({
      entities: [
        { name: '', kind: 'tool' },
        { name: 'x'.repeat(GRAPH_NAME_MAX_LEN + 1), kind: 'tool' },
        { name: 'neovim', kind: 'tool' },
        null,
        42,
      ],
      relations: [],
    })
    const r = parseGraphExtraction(raw)
    expect(r).not.toBeNull()
    expect(r!.entities).toHaveLength(1)
    expect(r!.entities[0].name).toBe('neovim')
  })

  it('重名实体去重(首见保留)', () => {
    const raw = JSON.stringify({
      entities: [{ name: 'VS Code', kind: 'tool' }, { name: 'vs code', kind: 'project' }],
      relations: [],
    })
    const r = parseGraphExtraction(raw)
    expect(r!.entities).toHaveLength(1)
    expect(r!.entities[0].kind).toBe('tool')
  })

  it('非法 kind 收敛为 other', () => {
    const r = parseGraphExtraction(JSON.stringify({ entities: [{ name: 'x', kind: 'wizard' }], relations: [] }))
    expect(r!.entities[0].kind).toBe('other')
  })

  it('非法关系丢弃: 空 from/to/label, 自环', () => {
    const raw = JSON.stringify({
      entities: [],
      relations: [
        { from: '', to: 'b', label: 'x' },
        { from: 'a', to: '', label: 'x' },
        { from: 'a', to: 'b', label: '' },
        { from: 'a', to: 'a', label: 'x' },
        { from: 'a', to: 'b', label: '使用' },
      ],
    })
    const r = parseGraphExtraction(raw)
    expect(r!.relations).toHaveLength(1)
  })

  it('confidence 钳制 [0,1], 缺省 0.5; 非法值收敛', () => {
    const raw = JSON.stringify({
      entities: [],
      relations: [
        { from: 'a', to: 'b', label: 'x', confidence: 5 },
        { from: 'a', to: 'b', label: 'y', confidence: -1 },
        { from: 'a', to: 'b', label: 'z' },
        { from: 'a', to: 'b', label: 'w', confidence: 'high' },
      ],
    })
    const r = parseGraphExtraction(raw)
    expect(r!.relations.map((x) => x.confidence)).toEqual([1, 0, 0.5, 0.5])
  })

  it('factIndex 非法 → null(调用方置溯源缺失)', () => {
    const raw = JSON.stringify({
      entities: [],
      relations: [
        { from: 'a', to: 'b', label: 'x', factIndex: -1 },
        { from: 'a', to: 'b', label: 'y', factIndex: 1.5 },
        { from: 'a', to: 'b', label: 'z', factIndex: '0' },
      ],
    })
    const r = parseGraphExtraction(raw)
    expect(r!.relations.map((x) => x.factIndex)).toEqual([null, null, null])
  })

  it('全空 → 合法空产物(不是错误)', () => {
    const r = parseGraphExtraction('{"entities":[],"relations":[]}')
    expect(r).not.toBeNull()
    expect(r!.entities).toHaveLength(0)
    expect(r!.relations).toHaveLength(0)
  })

  it('coerceEntityKind 白名单口径', () => {
    expect(coerceEntityKind('person')).toBe('person')
    expect(coerceEntityKind('bogus')).toBe('other')
    expect(coerceEntityKind(undefined)).toBe('other')
    expect(coerceEntityKind(42)).toBe('other')
  })
})

describe('mergeEntities 实体合并', () => {
  it('新增实体: 确定性 id + displayName 保留原貌', () => {
    const r = mergeEntities([], [{ name: 'VS Code', kind: 'tool' }], T0)
    expect(r.added).toBe(1)
    expect(r.entities[0].id).toBe(entityIdFromName('vs code'))
    expect(r.entities[0].displayName).toBe('VS Code')
    expect(r.entities[0].firstSeenAt).toBe(T0)
    expect(r.entities[0].mentionCount).toBe(1)
  })

  it('归一化命中既有实体: 计数+1, firstSeenAt 保持, lastSeenAt 更新', () => {
    const existing = [ent('VS Code', 'tool')]
    const r = mergeEntities(existing, [{ name: '  vs   code ', kind: 'other' }], T0 + DAY)
    expect(r.merged).toBe(1)
    expect(r.added).toBe(0)
    expect(r.entities).toHaveLength(1)
    expect(r.entities[0].mentionCount).toBe(2)
    expect(r.entities[0].firstSeenAt).toBe(T0)
    expect(r.entities[0].lastSeenAt).toBe(T0 + DAY)
    // kind 保持首见(实体类别以首次判定为准, 避免后续噪声改写)
    expect(r.entities[0].kind).toBe('tool')
  })

  it('同批内重名只算一次', () => {
    const r = mergeEntities([], [{ name: 'vim', kind: 'tool' }, { name: 'VIM', kind: 'other' }], T0)
    expect(r.added).toBe(1)
    expect(r.entities[0].mentionCount).toBe(2)
  })
})

describe('attachSources 溯源回填', () => {
  it('链接入 sourceIds, 去重, 封顶保留最早', () => {
    const entities = [ent('杭州', 'place')]
    const links = []
    for (let i = 0; i < GRAPH_ENTITY_SOURCE_CAP + 5; i++) {
      links.push({ entityName: '杭州', memoryId: 'm' + i })
    }
    links.push({ entityName: '杭州', memoryId: 'm0' }) // 重复
    attachSources(entities, links)
    expect(entities[0].sourceIds).toHaveLength(GRAPH_ENTITY_SOURCE_CAP)
    expect(entities[0].sourceIds[0]).toBe('m0') // 保最早
    expect(entities[0].sourceIds).toContain('m' + (GRAPH_ENTITY_SOURCE_CAP - 1))
  })

  it('未知名链接跳过, 大小写/空白差异命中', () => {
    const entities = [ent('VS Code')]
    attachSources(entities, [{ entityName: '  Vs CODE ', memoryId: 'm1' }, { entityName: '不存在', memoryId: 'm2' }])
    expect(entities[0].sourceIds).toEqual(['m1'])
  })
})

describe('dedupeRelations 关系治理', () => {
  const a = entityIdFromName('a')
  const b = entityIdFromName('b')

  it('新关系入图', () => {
    const r = dedupeRelations([], [{ fromId: a, toId: b, label: '使用', factId: 'f1', validFrom: T0, validUntil: null, confidence: 0.7 }])
    expect(r.added).toBe(1)
    expect(r.relations).toHaveLength(1)
    expect(r.relations[0].factId).toBe('f1')
  })

  it('既有仍有效: 溯源更新 + 置信度取高, validFrom 不动', () => {
    const existing = [rel(a, b, '使用', { factId: 'f1', validFrom: T0, confidence: 0.6 })]
    const r = dedupeRelations(existing, [{ fromId: a, toId: b, label: '使用', factId: 'f2', validFrom: T0 + DAY, validUntil: null, confidence: 0.8 }])
    expect(r.updated).toBe(1)
    expect(r.added).toBe(0)
    expect(r.relations[0].factId).toBe('f2')
    expect(r.relations[0].confidence).toBe(0.8)
    expect(r.relations[0].validFrom).toBe(T0)
  })

  it('既有已失效: 重新激活(关系可再立)', () => {
    const existing = [rel(a, b, '使用', { factId: 'f1', validFrom: T0 - DAY, validUntil: T0, confidence: 0.9 })]
    const r = dedupeRelations(existing, [{ fromId: a, toId: b, label: '使用', factId: 'f2', validFrom: T0 + DAY, validUntil: null, confidence: 0.5 }])
    expect(r.relations[0].validUntil).toBeNull()
    expect(r.relations[0].validFrom).toBe(T0 + DAY)
    expect(r.relations[0].factId).toBe('f2')
    expect(r.relations[0].confidence).toBe(0.9) // 置信度取高
  })

  it('方向性: a→b 与 b→a 是不同关系', () => {
    const r = dedupeRelations(
      [rel(a, b, '使用')],
      [
        { fromId: b, toId: a, label: '使用', factId: 'f2', validFrom: T0, validUntil: null, confidence: 0.7 },
      ],
    )
    expect(r.added).toBe(1)
    expect(r.relations).toHaveLength(2)
  })
})

describe('pruneRelations 悬空剪枝', () => {
  it('引用不存在实体的关系被剪除', () => {
    const a = entityIdFromName('a')
    const ghost = entityIdFromName('ghost')
    const kept = rel(a, entityIdFromName('b'), '使用')
    const dangling = rel(a, ghost, '使用')
    const ids = new Set([a, entityIdFromName('b')])
    const r = pruneRelations([kept, dangling], ids)
    expect(r).toHaveLength(1)
    expect(r[0].id).toBe(kept.id)
  })
})

describe('neighborhood 图遍历', () => {
  const a = entityIdFromName('a')
  const b = entityIdFromName('b')
  const c = entityIdFromName('c')
  const d = entityIdFromName('d')
  const chain = [rel(a, b, 'x'), rel(b, c, 'y')]

  it('0/1/2 跳口径', () => {
    expect(neighborhood(chain, a, 0)).toEqual(new Set([a]))
    expect(neighborhood(chain, a, 1)).toEqual(new Set([a, b]))
    expect(neighborhood(chain, a, 2)).toEqual(new Set([a, b, c]))
  })

  it('无向遍历: 从 b 出发能到 a', () => {
    expect(neighborhood(chain, b, 1).has(a)).toBe(true)
  })

  it('validOnly: 已失效关系不走', () => {
    const dead = [rel(a, b, 'x', { validUntil: T0, invalidatedAt: undefined } as Partial<GraphRelation>)]
    expect(neighborhood(dead, a, 1)).toEqual(new Set([a]))
    expect(neighborhood(dead, a, 1, false)).toEqual(new Set([a, b]))
  })

  it('孤立起点只返回自身', () => {
    expect(neighborhood(chain, d, 2)).toEqual(new Set([d]))
  })

  it('环: a-b-a 不死循环', () => {
    const cyc = [rel(a, b, 'x'), rel(b, a, 'y')]
    expect(neighborhood(cyc, a, 2)).toEqual(new Set([a, b]))
  })
})

describe('detectQueryEntities 查询命中', () => {
  it('CJK 包含匹配', () => {
    const entities = [ent('杭州'), ent('北京')]
    const hits = detectQueryEntities('我上个月搬到了杭州', entities)
    expect(hits).toEqual([entityIdFromName('杭州')])
  })

  it('ASCII 词边界: ai 不被 said 命中', () => {
    const entities = [ent('ai')]
    expect(detectQueryEntities('he said nothing', entities)).toHaveLength(0)
    expect(detectQueryEntities('the ai model', entities)).toHaveLength(1)
  })

  it('大小写不敏感', () => {
    const entities = [ent('VS Code')]
    expect(detectQueryEntities('use vs code daily', entities)).toHaveLength(1)
  })

  it('短于最小长度的实体名不参与', () => {
    const entities = [ent('ab')]
    expect(GRAPH_MIN_QUERY_ENTITY_LEN).toBe(2)
    expect(detectQueryEntities('ab test', entities)).toHaveLength(1) // 长度=2 参与且命中
    const one = ent('a')
    expect(detectQueryEntities('a b', [one])).toHaveLength(0) // 长度 1 不参与
  })

  it('空查询 → 空', () => {
    expect(detectQueryEntities('', [ent('x')])).toHaveLength(0)
    expect(detectQueryEntities('   ', [ent('x')])).toHaveLength(0)
  })
})

describe('memoryEntityIndex 反向索引', () => {
  it('sourceIds 反向映射为 记忆→实体集合', () => {
    const e1 = ent('杭州', 'place', ['m1', 'm2'])
    const e2 = ent('支付宝', 'org', ['m2'])
    const idx = memoryEntityIndex([e1, e2])
    expect(idx.get('m1')).toEqual(new Set([e1.id]))
    expect(idx.get('m2')).toEqual(new Set([e1.id, e2.id]))
    expect(idx.get('m3')).toBeUndefined()
  })
})
