/**
 * 记忆质量评测测试(inc-212) —— MemoryQuality 纯函数内核 + golden 标注集回归。
 *
 * 【守的是什么】
 *   ① 空集口径: 双空/单空路径都不奖励「什么都不抽」(单测钉住);
 *   ② 归一化匹配: 大小写/空白变体命中, 重复抽取去重(跨会话同实体合并);
 *   ③ 关系严格口径: 方向与标签参与匹配, 标签变体与反向计 missed+spurious;
 *   ④ 摘要 coverage/grounding: 忠实摘要高分, 编造摘要低分(词汇启发式);
 *   ⑤ golden 回归: mock 完美 LLM → 库存快照 F1 = 1; mock 退化 LLM → 评分器抓出退化;
 *   ⑥ 报告文本化: 关键数字 + 口径提示在场, 防止断章解读。
 * LLM 全程 mock —— 验证的是评测尺子本身, 不是真实抽取质量
 * (带真实模型的评测属后续批次, 见调研报告 §五)。
 */
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-memory-quality-'))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => process.env.NW_TMP_ROOT || os.tmpdir()), getAppPath: () => os.tmpdir(), getVersion: () => '0.0.0', getName: () => 'newworld' },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  BrowserWindow: class {},
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
  globalShortcut: { register: () => true, unregister: () => {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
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

const { adjudicateMock, extractGraphMock, summarizeMock } = vi.hoisted(() => ({
  adjudicateMock: vi.fn(),
  extractGraphMock: vi.fn(),
  summarizeMock: vi.fn(),
}))
vi.mock('../../electron/hermes/MemoryDistiller', () => ({
  MemoryDistiller: {
    getInstance: () => ({
      adjudicateConflict: adjudicateMock,
      synthesizeReflection: vi.fn(async () => null),
      extractGraphFacts: extractGraphMock,
      summarizeCommunity: summarizeMock,
    }),
  },
}))

process.env.NW_TMP_ROOT = tmpRoot

const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')
const { EntityGraphStore } = await import('../../electron/hermes/EntityGraphStore')
const { CommunityStore } = await import('../../electron/hermes/CommunityStore')
const { normalizeEntityName } = await import('../../electron/hermes/EntityGraph')
const {
  scoreEntityExtraction,
  scoreRelationExtraction,
  scoreCommunitySummary,
  contentTokens,
  buildPipelineQualityReport,
  formatPipelineQualityReport,
} = await import('../../electron/hermes/MemoryQuality')

// ── golden 标注集 ─────────────────────────────────────────────────────

interface AnnotationScenario {
  id: string
  name: string
  memories: Array<{ id: string; content: string }>
  entities: Array<{ name: string; kind: string }>
  relations: Array<{ from: string; to: string; label: string }>
  community?: {
    memberNames: string[]
    corpus: string[]
    faithfulSummary?: { title: string; summary: string }
    fabricatedSummary?: { title: string; summary: string }
  }
}
const annotations = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', 'benchmarks', 'memory-quality', 'v1', 'annotations.json'), 'utf8'),
) as { scenarios: AnnotationScenario[] }
const scenario = (id: string): AnnotationScenario => {
  const s = annotations.scenarios.find((x) => x.id === id)
  if (!s) throw new Error('golden 标注集缺少场景: ' + id)
  return s
}

const NOW = Date.now()

async function seedScenario(sc: AnnotationScenario): Promise<void> {
  for (const m of sc.memories) {
    await HermesAdapter.getInstance().store({ id: m.id, content: m.content, score: 60, createdAt: NOW })
  }
}

/** 库存实体快照 → 评分器形态(name/kind)。 */
function snapshotEntities(): Array<{ name: string; kind: string }> {
  return EntityGraphStore.getInstance().entitiesSnapshot().map((e) => ({ name: e.name, kind: e.kind }))
}

/** 库存关系快照 → 评分器形态(id 映射回名字; 悬空 id 保留原样以便暴露)。 */
function snapshotRelations(): Array<{ from: string; to: string; label: string }> {
  const nameById = new Map(EntityGraphStore.getInstance().entitiesSnapshot().map((e) => [e.id, e.name]))
  return EntityGraphStore.getInstance().relationsSnapshot().map((r) => ({
    from: nameById.get(r.fromId) ?? r.fromId,
    to: nameById.get(r.toId) ?? r.toId,
    label: r.label,
  }))
}

beforeEach(() => {
  adjudicateMock.mockReset()
  extractGraphMock.mockReset()
  summarizeMock.mockReset()
  TemporalFactStore.getInstance().clear()
  EntityGraphStore.getInstance().clear()
  CommunityStore.getInstance().clear()
})

// ── Part A: 评分器纯函数口径 ──────────────────────────────────────────

describe('实体评分口径', () => {
  const s1 = scenario('mixed-entities')

  it('完美抽取 → P/R/F1 全 1, 类别一致率 1, 三分清单皆空', () => {
    const r = scoreEntityExtraction(s1.entities, s1.entities)
    expect(r.precision).toBe(1)
    expect(r.recall).toBe(1)
    expect(r.f1).toBe(1)
    expect(r.kindAccuracy).toBe(1)
    expect(r.matched).toHaveLength(7)
    expect(r.missed).toEqual([])
    expect(r.spurious).toEqual([])
  })

  it('部分抽取 → 精确率/召回率为真分数(2/3 与 2/7)', () => {
    const got = [
      { name: 'Electron', kind: 'tool' },
      { name: 'New World', kind: 'project' },
      { name: 'Ghost Project', kind: 'project' },
    ]
    const r = scoreEntityExtraction(got, s1.entities)
    expect(r.precision).toBeCloseTo(2 / 3)
    expect(r.recall).toBeCloseTo(2 / 7)
    expect(r.f1).toBeCloseTo((2 * (2 / 3) * (2 / 7)) / ((2 / 3) + (2 / 7)))
    expect(r.spurious).toEqual(['ghost project'])
    expect(r.missed).toContain('alice')
    expect(r.missed).toContain('webpack')
  })

  it('归一化变体命中: 大小写与多余空白不影响匹配', () => {
    const r = scoreEntityExtraction(
      [{ name: 'NEW  WORLD' }, { name: '  bob ' }],
      [{ name: 'New World' }, { name: 'Bob' }],
    )
    expect(r.f1).toBe(1)
    expect(r.matched).toEqual(['bob', 'new world'])
  })

  it('跨会话重复抽取去重: 同一实体多次提及只计一次', () => {
    const r = scoreEntityExtraction(
      [{ name: 'Alice', kind: 'person' }, { name: 'alice' }, { name: 'ALICE ' }],
      [{ name: 'Alice', kind: 'person' }],
    )
    expect(r.precision).toBe(1)
    expect(r.recall).toBe(1)
    expect(r.f1).toBe(1)
  })

  it('空集口径: 有 golden 无抽取 → P/R/F1 全 0(什么都不抽不奖励)', () => {
    const r = scoreEntityExtraction([], s1.entities)
    expect(r.precision).toBe(0)
    expect(r.recall).toBe(0)
    expect(r.f1).toBe(0)
    expect(r.missed).toHaveLength(7)
  })

  it('空集口径: 有抽取无 golden → P = 0 / R = 1 / F1 = 0(无中生有不奖励)', () => {
    const r = scoreEntityExtraction([{ name: 'Ghost' }], [])
    expect(r.precision).toBe(0)
    expect(r.recall).toBe(1)
    expect(r.f1).toBe(0)
    expect(r.spurious).toEqual(['ghost'])
  })

  it('空集口径: 双空 → 空真完美 1/1/1', () => {
    const r = scoreEntityExtraction([], [])
    expect(r.precision).toBe(1)
    expect(r.recall).toBe(1)
    expect(r.f1).toBe(1)
    expect(r.kindAccuracy).toBeNull()
  })

  it('类别一致率: 双方缺 kind 信息时如实 null, 不装懂', () => {
    const r = scoreEntityExtraction([{ name: '张伟' }], [{ name: '张伟' }])
    expect(r.kindAccuracy).toBeNull()
    const r2 = scoreEntityExtraction([{ name: '张伟', kind: 'person' }], [{ name: '张伟', kind: 'org' }])
    expect(r2.kindAccuracy).toBe(0)
  })
})

describe('关系评分口径', () => {
  const s1 = scenario('mixed-entities')

  it('完美抽取 → F1 = 1', () => {
    const r = scoreRelationExtraction(s1.relations, s1.relations)
    expect(r.f1).toBe(1)
    expect(r.matched).toHaveLength(5)
  })

  it('严格口径: 标签变体计 missed + spurious(语义标签匹配未做)', () => {
    const got = s1.relations.map((rel, i) => (i === 0 ? { ...rel, label: 'formerly 负责' } : rel))
    const r = scoreRelationExtraction(got, s1.relations)
    expect(r.f1).toBeCloseTo(4 / 5)
    // golden 侧的原标签才是 missed(没抽到), 变体标签是 spurious(多出来的) —— 方向不写反
    expect(r.missed).toContain('alice --负责--> new world')
    expect(r.spurious).toContain('alice --formerly 负责--> new world')
  })

  it('方向参与匹配: 反向三元组不算命中', () => {
    const reversed = s1.relations.map((rel) => ({ from: rel.to, to: rel.from, label: rel.label }))
    const r = scoreRelationExtraction(reversed, s1.relations)
    expect(r.f1).toBe(0)
    expect(r.missed).toHaveLength(5)
    expect(r.spurious).toHaveLength(5)
  })

  it('空集口径与实体评分同规约', () => {
    const r1 = scoreRelationExtraction([], s1.relations)
    expect(r1.f1).toBe(0)
    const r2 = scoreRelationExtraction([], [])
    expect(r2.f1).toBe(1)
  })
})

describe('摘要评分口径', () => {
  const s1 = scenario('mixed-entities')
  const s2 = scenario('english-memory')
  const s3 = scenario('multi-session-merge')

  it('忠实摘要(中英混合) → coverage 1 且综合分 ≥ 0.8', () => {
    const c = s1.community
    if (!c || !c.faithfulSummary) throw new Error('场景缺少社区块')
    const r = scoreCommunitySummary({
      title: c.faithfulSummary.title,
      summary: c.faithfulSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })
    expect(r.coverage).toBe(1)
    expect(r.score).toBeGreaterThanOrEqual(0.8)
  })

  it('编造摘要(中英混合) → coverage 0 且综合分 ≤ 0.2', () => {
    const c = s1.community
    if (!c || !c.fabricatedSummary) throw new Error('场景缺少编造摘要对照')
    const r = scoreCommunitySummary({
      title: c.fabricatedSummary.title,
      summary: c.fabricatedSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })
    expect(r.coverage).toBe(0)
    expect(r.grounding).toBeLessThan(0.2)
    expect(r.score).toBeLessThanOrEqual(0.2)
  })

  it('拉丁词 grounding: 英文忠实摘要高分, 英文编造摘要低分', () => {
    const c = s2.community
    if (!c || !c.faithfulSummary || !c.fabricatedSummary) throw new Error('场景缺少社区块')
    const fr = scoreCommunitySummary({
      title: c.faithfulSummary.title,
      summary: c.faithfulSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })
    expect(fr.coverage).toBe(1)
    expect(fr.grounding).toBeGreaterThan(0.8)
    const fab = scoreCommunitySummary({
      title: c.fabricatedSummary.title,
      summary: c.fabricatedSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })
    expect(fab.coverage).toBe(0)
    expect(fab.score).toBeLessThanOrEqual(0.2)
  })

  it('场景 3(多会话合并)忠实摘要 → coverage 1(标注集三场景全覆盖)', () => {
    const c = s3.community
    if (!c || !c.faithfulSummary) throw new Error('场景缺少社区块')
    const r = scoreCommunitySummary({
      title: c.faithfulSummary.title,
      summary: c.faithfulSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })
    expect(r.coverage).toBe(1)
    expect(r.score).toBeGreaterThanOrEqual(0.7)
  })

  it('coverage 子集命中率与空成员名单空真口径', () => {
    const half = scoreCommunitySummary({
      title: '张伟与项目',
      summary: '张伟负责项目。',
      memberNames: ['张伟', 'Ghost'],
      corpus: ['张伟负责 New World 项目。'],
    })
    expect(half.coverage).toBeCloseTo(0.5)
    const vacuous = scoreCommunitySummary({ title: '任意', summary: '内容', memberNames: [], corpus: [] })
    expect(vacuous.coverage).toBe(1)
  })

  it('空摘要 → coverage 0 / grounding 0 / 综合 0', () => {
    const r = scoreCommunitySummary({ title: '', summary: '', memberNames: ['张伟'], corpus: ['张伟负责。'] })
    expect(r.coverage).toBe(0)
    expect(r.grounding).toBe(0)
    expect(r.score).toBe(0)
  })

  it('contentTokens 确定性: CJK 二元组 + 拉丁词, 顺序稳定', () => {
    expect(contentTokens('张伟负责')).toEqual(['张伟', '伟负', '负责'])
    expect(contentTokens('Hello World')).toEqual(['hello', 'world'])
    expect(contentTokens('Mixed 混合文本')).toEqual(['mixed', '混合', '合文', '文本'])
  })
})

describe('报告组装与文本化', () => {
  it('buildPipelineQualityReport 携带口径提示, format 渲染关键数字', () => {
    const s1 = scenario('mixed-entities')
    const c = s1.community
    if (!c || !c.faithfulSummary) throw new Error('场景缺少社区块')
    const entities = scoreEntityExtraction(s1.entities, s1.entities)
    const relations = scoreRelationExtraction(s1.relations, s1.relations)
    const summaries = [scoreCommunitySummary({
      title: c.faithfulSummary.title,
      summary: c.faithfulSummary.summary,
      memberNames: c.memberNames,
      corpus: c.corpus,
    })]
    const report = buildPipelineQualityReport(entities, relations, summaries)
    expect(report.notes.length).toBeGreaterThan(0)
    const text = formatPipelineQualityReport(report)
    expect(text).toContain('实体抽取')
    expect(text).toContain('F1 100.0%')
    expect(text).toContain('关系抽取')
    expect(text).toContain('摘要 #1')
    expect(text).toContain('口径提示')
    // 完美场景不应出现漏抽/伪实体行
    expect(text).not.toContain('漏抽实体')
    expect(text).not.toContain('伪实体')
  })
})

// ── Part B: golden 标注集回归(全管线, LLM mock) ──────────────────────

describe('golden 回归: 完美 LLM → 库存快照满分', () => {
  it('场景 1(中英混合): 库存实体/关系对 golden F1 = 1, 类别一致率 1', async () => {
    const s1 = scenario('mixed-entities')
    await seedScenario(s1)
    extractGraphMock.mockResolvedValue({
      entities: s1.entities,
      relations: s1.relations.map((r, i) => ({ ...r, confidence: 0.9, factIndex: i % s1.memories.length })),
    })
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(true)
    const ent = scoreEntityExtraction(snapshotEntities(), s1.entities)
    expect(ent.f1).toBe(1)
    expect(ent.kindAccuracy).toBe(1)
    const rel = scoreRelationExtraction(snapshotRelations(), s1.relations)
    expect(rel.f1).toBe(1)
  })

  it('场景 2(纯英文): 拉丁名库存快照 F1 = 1', async () => {
    const s2 = scenario('english-memory')
    await seedScenario(s2)
    extractGraphMock.mockResolvedValue({
      entities: s2.entities,
      relations: s2.relations.map((r, i) => ({ ...r, confidence: 0.9, factIndex: i % s2.memories.length })),
    })
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(true)
    const ent = scoreEntityExtraction(snapshotEntities(), s2.entities)
    expect(ent.f1).toBe(1)
    const rel = scoreRelationExtraction(snapshotRelations(), s2.relations)
    expect(rel.f1).toBe(1)
  })

  it('场景 1 社区摘要: 忠实摘要入库后评分 ≥ 0.8, 编造摘要 ≤ 0.2', async () => {
    const s1 = scenario('mixed-entities')
    const c = s1.community
    if (!c || !c.faithfulSummary || !c.fabricatedSummary) throw new Error('场景缺少社区块')
    await seedScenario(s1)
    extractGraphMock.mockResolvedValue({
      entities: s1.entities,
      relations: s1.relations.map((r, i) => ({ ...r, confidence: 0.9, factIndex: i % s1.memories.length })),
    })
    await HermesAdapter.getInstance().buildEntityGraph()
    // 第一轮: 忠实摘要入库
    summarizeMock.mockResolvedValue({ title: c.faithfulSummary.title, summary: c.faithfulSummary.summary })
    const rep1 = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(rep1.ran).toBe(true)
    expect(rep1.summarized).toBe(1)
    const rec1 = CommunityStore.getInstance().snapshot()[0]
    // 真实社区成员(库存 id → 名)与标注集成员一致 —— 标注与图谱自洽
    const memberNames = rec1.memberIds
      .map((id) => EntityGraphStore.getInstance().entitiesSnapshot().find((e) => e.id === id)?.name ?? id)
    expect(memberNames.map(normalizeEntityName).sort()).toEqual([...c.memberNames].map(normalizeEntityName).sort())
    const faithful = scoreCommunitySummary({
      title: rec1.title,
      summary: rec1.summary,
      memberNames,
      corpus: c.corpus,
    })
    expect(faithful.coverage).toBe(1)
    expect(faithful.score).toBeGreaterThanOrEqual(0.8)
    // 第二轮: 编造摘要(清存储绕开指纹增量, 重新摘要)
    CommunityStore.getInstance().clear()
    summarizeMock.mockReset()
    summarizeMock.mockResolvedValue({ title: c.fabricatedSummary.title, summary: c.fabricatedSummary.summary })
    const rep2 = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(rep2.summarized).toBe(1)
    const rec2 = CommunityStore.getInstance().snapshot()[0]
    const fabricated = scoreCommunitySummary({
      title: rec2.title,
      summary: rec2.summary,
      memberNames,
      corpus: c.corpus,
    })
    expect(fabricated.coverage).toBe(0)
    expect(fabricated.score).toBeLessThanOrEqual(0.2)
  })
})

describe('golden 回归: 退化 LLM → 评分器抓出退化', () => {
  it('场景 1 退化抽取: F1 < 1, 漏抽/伪实体清单如实', async () => {
    const s1 = scenario('mixed-entities')
    await seedScenario(s1)
    extractGraphMock.mockResolvedValue({
      entities: [
        { name: 'Alice', kind: 'person' },
        { name: 'New World', kind: 'project' },
        { name: 'Ghost Tool', kind: 'tool' },
      ],
      relations: [{ from: 'Alice', to: 'New World', label: '负责', confidence: 0.9, factIndex: 0 }],
    })
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(true)
    const ent = scoreEntityExtraction(snapshotEntities(), s1.entities)
    expect(ent.f1).toBeLessThan(1)
    expect(ent.recall).toBeCloseTo(2 / 7)
    expect(ent.missed).toContain('electron')
    expect(ent.missed).toContain('vue3')
    expect(ent.missed).toContain('pnpm')
    expect(ent.missed).toContain('vite')
    expect(ent.missed).toContain('webpack')
    expect(ent.spurious).toEqual(['ghost tool'])
    const rel = scoreRelationExtraction(snapshotRelations(), s1.relations)
    expect(rel.f1).toBeLessThan(1)
    expect(rel.spurious).toEqual([])
    expect(rel.missed.length).toBe(4)
  })
})
