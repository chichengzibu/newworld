/**
 * 实体关系图谱存储测试(inc-209)
 *
 * 【守的是什么】
 *   ① N1-N3 持久化纪律: applyExtraction → 落盘 → 新实例加载完整;
 *   ② 幂等收敛: 同一抽取再次应用不产生重复实体/关系(mentionCount 递增, 关系更新而非新增);
 *   ③ 悬空引用防御: from/to 解析不到实体的关系被丢弃并计数;
 *   ④ 溯源映射: factIndex → 事实 id 由调用方提供, 存储不解释批次下标;
 *   ⑤ 防御: 坏文件/版本不符 → 按空图谱继续, 不毒化不崩溃;
 *   ⑥ 有界性: 已审事实 id 容量封顶(最旧先走), 实体容量淘汰确定性。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir() + '/newworld-entity-graph-test') },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { EntityGraphStore } from '../../electron/hermes/EntityGraphStore'
import type { ExtractionContext } from '../../electron/hermes/EntityGraphStore'
import {
  entityIdFromName,
  normalizeEntityName,
  GRAPH_MAX_ENTITIES,
  GRAPH_PROCESSED_CAP,
} from '../../electron/hermes/EntityGraph'
import type { GraphExtraction, GraphEntity } from '../../electron/hermes/EntityGraph'

const T0 = 1_800_000_000_000

let tmpDir: string
let counter = 0
function tmpFile(): string {
  counter += 1
  return path.join(tmpDir, `entity-graph-${counter}.json`)
}

function freshStore(file: string): EntityGraphStore {
  const s = EntityGraphStore.__forTest()
  s.__setPersistencePathForTest(file)
  return s
}

function mkCtx(overrides: Partial<ExtractionContext> = {}): ExtractionContext {
  return {
    now: T0,
    factIdForIndex: (i) => (i === null ? null : `fact_${i}`),
    factValidFromForIndex: (i) => (i === null ? T0 : T0 + (i ?? 0) * 1000),
    sourceLinks: [],
    ...overrides,
  }
}

function mkExtraction(): GraphExtraction {
  return {
    entities: [
      { name: 'New World', kind: 'project' },
      { name: '张三', kind: 'person' },
    ],
    relations: [
      { from: 'New World', to: '张三', label: '负责', confidence: 0.9, factIndex: 0 },
    ],
  }
}

function fakeEntity(name: string, mentionCount: number, lastSeenAt: number): GraphEntity {
  const n = normalizeEntityName(name)
  return {
    id: entityIdFromName(n),
    name: n,
    displayName: name,
    kind: 'other',
    firstSeenAt: T0,
    lastSeenAt,
    mentionCount,
    sourceIds: [],
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-entity-graph-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('applyExtraction 与溯源', () => {
  it('抽取产生实体+关系; sourceLinks 回填; factIndex 映射为事实 id', async () => {
    const store = freshStore(tmpFile())
    const report = store.applyExtraction(mkExtraction(), mkCtx({
      sourceLinks: [
        { entityName: 'New World', memoryId: 'mem_1' },
        { entityName: '张三', memoryId: 'mem_1' },
      ],
    }))
    expect(report).toEqual({
      addedEntities: 2,
      mergedEntities: 0,
      addedRelations: 1,
      updatedRelations: 0,
      droppedDangling: 0,
      invalidatedRelations: 0,
      negationSignals: 0,
    })
    const ents = store.entitiesSnapshot()
    expect(ents).toHaveLength(2)
    const nw = ents.find((e) => e.name === normalizeEntityName('New World'))
    expect(nw?.sourceIds).toEqual(['mem_1'])
    const rels = store.relationsSnapshot()
    expect(rels).toHaveLength(1)
    expect(rels[0].factId).toBe('fact_0')
    expect(rels[0].validFrom).toBe(T0)
    expect(rels[0].validUntil).toBeNull()
    expect(rels[0].confidence).toBe(0.9)
    expect(rels[0].fromId).toBe(entityIdFromName(normalizeEntityName('New World')))
    expect(rels[0].toId).toBe(entityIdFromName(normalizeEntityName('张三')))
    await store.flush()
  })

  it('同一抽取再次应用: 实体合并不重复(mentionCount 递增), 关系更新不新增', async () => {
    const store = freshStore(tmpFile())
    store.applyExtraction(mkExtraction(), mkCtx())
    // mergeEntities 原地变更实体对象 —— 必须先取值再二次应用
    const mentionBefore = store.entitiesSnapshot().find((e) => e.name === normalizeEntityName('New World'))?.mentionCount ?? 0
    const report2 = store.applyExtraction(mkExtraction(), mkCtx({ now: T0 + 5000 }))
    expect(report2.addedEntities).toBe(0)
    expect(report2.mergedEntities).toBe(2)
    expect(report2.addedRelations).toBe(0)
    expect(report2.updatedRelations).toBe(1)
    expect(store.entitiesSnapshot()).toHaveLength(2)
    expect(store.relationsSnapshot()).toHaveLength(1)
    const nwAfter = store.entitiesSnapshot().find((e) => e.name === normalizeEntityName('New World'))
    expect(nwAfter?.mentionCount).toBe(mentionBefore + 1)
    expect(nwAfter?.lastSeenAt).toBe(T0 + 5000)
    await store.flush()
  })

  it('悬空引用丢弃: 端点解析不到实体与自环都不入图', async () => {
    const store = freshStore(tmpFile())
    const report = store.applyExtraction({
      entities: [{ name: 'A', kind: 'other' }],
      relations: [
        { from: 'A', to: 'B', label: '使用', confidence: 0.8, factIndex: 0 },
        { from: 'A', to: 'A', label: '自环', confidence: 0.8, factIndex: 0 },
      ],
    }, mkCtx())
    expect(report.droppedDangling).toBe(2)
    expect(report.addedRelations).toBe(0)
    expect(store.relationsSnapshot()).toHaveLength(0)
    await store.flush()
  })

  it('关系方向性: a→b 与 b→a 是两条独立关系', async () => {
    const store = freshStore(tmpFile())
    const report = store.applyExtraction({
      entities: [{ name: 'A', kind: 'other' }, { name: 'B', kind: 'other' }],
      relations: [
        { from: 'A', to: 'B', label: '依赖', confidence: 0.7, factIndex: 0 },
        { from: 'B', to: 'A', label: '依赖', confidence: 0.7, factIndex: 1 },
      ],
    }, mkCtx())
    expect(report.addedRelations).toBe(2)
    expect(store.relationsSnapshot()).toHaveLength(2)
    await store.flush()
  })
})

describe('已审事实标记', () => {
  it('markFactsProcessed 幂等; isFactProcessed 可查', async () => {
    const store = freshStore(tmpFile())
    store.markFactsProcessed(['f1', 'f2', 'f1'])
    expect(store.isFactProcessed('f1')).toBe(true)
    expect(store.isFactProcessed('f2')).toBe(true)
    expect(store.isFactProcessed('f3')).toBe(false)
    await store.flush()
  })

  it('已审 id 容量封顶: 最旧先走(防重复审是有界的)', async () => {
    const store = freshStore(tmpFile())
    const ids: string[] = []
    for (let i = 0; i < GRAPH_PROCESSED_CAP + 1; i++) ids.push(`fact_${i}`)
    store.markFactsProcessed(ids)
    expect(store.isFactProcessed('fact_0')).toBe(false)
    expect(store.isFactProcessed('fact_1')).toBe(true)
    expect(store.isFactProcessed(`fact_${GRAPH_PROCESSED_CAP}`)).toBe(true)
    await store.flush()
  })
})

describe('持久化(N1-N3 纪律)', () => {
  it('flush 后新实例加载完整(实体/关系/已审标记重启不丢)', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.applyExtraction(mkExtraction(), mkCtx({
      sourceLinks: [{ entityName: 'New World', memoryId: 'mem_1' }],
    }))
    store.markFactsProcessed(['fact_0'])
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    expect(reloaded.entitiesSnapshot()).toHaveLength(2)
    expect(reloaded.relationsSnapshot()).toHaveLength(1)
    expect(reloaded.relationsSnapshot()[0].factId).toBe('fact_0')
    expect(reloaded.isFactProcessed('fact_0')).toBe(true)
    const nw = reloaded.entitiesSnapshot().find((e) => e.name === normalizeEntityName('New World'))
    expect(nw?.sourceIds).toEqual(['mem_1'])
  })

  it('坏 JSON → 按空图谱继续, 不崩溃', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '{ not json !!!', 'utf8')
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.entitiesSnapshot()).toHaveLength(0)
    expect(store.relationsSnapshot()).toHaveLength(0)
    expect(store.isFactProcessed('x')).toBe(false)
  })

  it('版本不符 → 按空图谱继续(为 schema 演进留路)', () => {
    const file = tmpFile()
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 99, entities: [], relations: [], processedFactIds: [] }),
      'utf8',
    )
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.entitiesSnapshot()).toHaveLength(0)
    expect(store.relationsSnapshot()).toHaveLength(0)
  })

  it('缺关键字段的坏条目被跳过, 好条目保留', () => {
    const file = tmpFile()
    const good = fakeEntity('A', 3, T0)
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      entities: [good, { id: 123 }, null, { name: 'no-id' }],
      relations: [],
      processedFactIds: ['f1', '', 42],
    }), 'utf8')
    const store = freshStore(file)
    store.__loadFromDiskForTest()
    expect(store.entitiesSnapshot()).toHaveLength(1)
    expect(store.entitiesSnapshot()[0].id).toBe(good.id)
    expect(store.isFactProcessed('f1')).toBe(true)
    expect(store.isFactProcessed('42')).toBe(false)
  })
})

describe('查询路径', () => {
  it('queryEntityIds 命中实体; memoryIndex 反查 记忆→实体 id', async () => {
    const store = freshStore(tmpFile())
    store.applyExtraction(mkExtraction(), mkCtx({
      sourceLinks: [{ entityName: 'New World', memoryId: 'mem_1' }],
    }))
    const nwId = entityIdFromName(normalizeEntityName('New World'))
    expect(store.queryEntityIds('New World 的进展')).toContain(nwId)
    const idx = store.memoryIndex()
    expect(idx.get('mem_1')).toContain(nwId)
    expect(store.queryEntityIds('完全不相关的查询')).toHaveLength(0)
    await store.flush()
  })
})

describe('容量治理', () => {
  it('实体容量淘汰确定性: mentionCount 升序 → lastSeenAt 升序(白盒)', () => {
    const store = freshStore(tmpFile())
    // 302 个实体: 2 个 mentionCount=0(一旧一新) + 300 个 mentionCount=1 → 只淘汰 2 个
    const many: GraphEntity[] = [
      fakeEntity('ent_old', 0, T0),
      fakeEntity('ent_new', 0, T0 + 1),
    ]
    for (let i = 0; i < GRAPH_MAX_ENTITIES; i++) many.push(fakeEntity(`ent_${i}`, 1, T0 + 2 + i))
    const kept = (store as unknown as { enforceEntityCapacity(e: GraphEntity[]): GraphEntity[] })
      .enforceEntityCapacity(many)
    expect(kept).toHaveLength(GRAPH_MAX_ENTITIES)
    // 淘汰序 = mentionCount 升序 → lastSeenAt 升序: 先走 count=0 的旧者, 再走 count=0 的新者
    expect(kept.some((e) => e.name === 'ent_old')).toBe(false)
    expect(kept.some((e) => e.name === 'ent_new')).toBe(false)
    expect(kept.some((e) => e.name === 'ent_0')).toBe(true)
    expect(kept.some((e) => e.name === `ent_${GRAPH_MAX_ENTITIES - 1}`)).toBe(true)
  })
})

describe('clear', () => {
  it('clear 后快照与已审标记清空, 且落盘不复活', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.applyExtraction(mkExtraction(), mkCtx())
    store.markFactsProcessed(['fact_0'])
    store.clear()
    expect(store.entitiesSnapshot()).toHaveLength(0)
    expect(store.relationsSnapshot()).toHaveLength(0)
    expect(store.isFactProcessed('fact_0')).toBe(false)
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    expect(reloaded.entitiesSnapshot()).toHaveLength(0)
  })
})

describe('边失效内核接入(inc-218)', () => {
  function mkBatchCtx(now: number, marker?: (i: number | null) => 'change' | 'current' | null): ExtractionContext {
    const base: ExtractionContext = {
      now,
      factIdForIndex: (i) => (i === null ? null : `fact_${i}`),
      factValidFromForIndex: () => now,
      sourceLinks: [],
    }
    if (marker) base.factStateMarkerForIndex = marker
    return base
  }

  it('change 标记取代旧边: 失效在案(not deleted) + invalidatedBy 溯源 + 落盘复现', async () => {
    const file = tmpFile()
    const store = freshStore(file)
    store.applyExtraction({
      entities: [{ name: 'New World', kind: 'project' }, { name: 'Webpack', kind: 'tool' }],
      relations: [{ from: 'New World', to: 'Webpack', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0))
    const wd = entityIdFromName(normalizeEntityName('Webpack'))
    const report2 = store.applyExtraction({
      entities: [{ name: 'Vite', kind: 'tool' }],
      relations: [{ from: 'New World', to: 'Vite', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0 + 5000, (i) => (i === 0 ? 'change' : null)))
    expect(report2.invalidatedRelations).toBe(1)
    expect(report2.negationSignals).toBe(0)
    const rels = store.relationsSnapshot()
    expect(rels).toHaveLength(2) // 失效不在案删: 旧边仍在库(graphiti invalidated-not-deleted)
    const old = rels.find((r) => r.toId === wd)
    expect(old?.validUntil).toBe(T0 + 5000)
    expect(old?.invalidatedBy).toBe('fact_0')
    const cur = rels.find((r) => r.toId === entityIdFromName(normalizeEntityName('Vite')))
    expect(cur?.validUntil).toBeNull()
    await store.flush()
    const reloaded = freshStore(file)
    reloaded.__loadFromDiskForTest()
    const rrels = reloaded.relationsSnapshot()
    expect(rrels).toHaveLength(2)
    expect(rrels.find((r) => r.toId === wd)?.validUntil).toBe(T0 + 5000)
    expect(rrels.find((r) => r.toId === wd)?.invalidatedBy).toBe('fact_0')
  })

  it('否定信号降级: 不入库 + 对应正向边失效', () => {
    const store = freshStore(tmpFile())
    store.applyExtraction({
      entities: [{ name: '用户', kind: 'person' }, { name: 'Webpack', kind: 'tool' }],
      relations: [{ from: '用户', to: 'Webpack', label: '使用', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0))
    const report2 = store.applyExtraction({
      entities: [],
      relations: [{ from: '用户', to: 'Webpack', label: '不再使用', confidence: 0.8, factIndex: 0 }],
    }, mkBatchCtx(T0 + 1000))
    expect(report2.negationSignals).toBe(1)
    expect(report2.invalidatedRelations).toBe(1)
    expect(report2.addedRelations).toBe(0) // 否定关系不入库(契约 v2 纪律的存储层兜底)
    const rels = store.relationsSnapshot()
    expect(rels).toHaveLength(1)
    expect(rels[0].label).toBe('使用')
    expect(rels[0].validUntil).toBe(T0 + 1000)
    expect(rels[0].invalidatedBy).toBe('fact_0')
  })

  it('再立: 失效边同键重述复活(invalidatedBy 清除)', () => {
    const store = freshStore(tmpFile())
    store.applyExtraction({
      entities: [{ name: 'New World', kind: 'project' }, { name: 'Webpack', kind: 'tool' }, { name: 'Vite', kind: 'tool' }],
      relations: [{ from: 'New World', to: 'Webpack', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0))
    store.applyExtraction({
      entities: [],
      relations: [{ from: 'New World', to: 'Vite', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0 + 1000, (i) => (i === 0 ? 'change' : null)))
    store.applyExtraction({
      entities: [],
      relations: [{ from: 'New World', to: 'Webpack', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0 + 2000))
    const wd = entityIdFromName(normalizeEntityName('Webpack'))
    const rels = store.relationsSnapshot()
    expect(rels).toHaveLength(2)
    const old = rels.find((r) => r.toId === wd)
    expect(old?.validUntil).toBeNull()
    expect(old?.invalidatedBy).toBeNull()
  })

  it('退化: ctx 未提供状态标记时 change 关系不取代', () => {
    const store = freshStore(tmpFile())
    store.applyExtraction({
      entities: [{ name: 'New World', kind: 'project' }, { name: 'Webpack', kind: 'tool' }, { name: 'Vite', kind: 'tool' }],
      relations: [{ from: 'New World', to: 'Webpack', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0))
    const report2 = store.applyExtraction({
      entities: [],
      relations: [{ from: 'New World', to: 'Vite', label: '构建', confidence: 0.9, factIndex: 0 }],
    }, mkBatchCtx(T0 + 1000))
    expect(report2.invalidatedRelations).toBe(0)
    const rels = store.relationsSnapshot()
    expect(rels.every((r) => r.validUntil === null)).toBe(true)
  })
})
