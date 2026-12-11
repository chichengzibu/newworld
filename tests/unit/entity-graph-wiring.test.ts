/**
 * 实体图谱接线测试(inc-209) —— HermesAdapter × EntityGraphStore × MemoryDistiller × 调度器。
 *
 * 【守的是什么】
 *   ① 构建闸: 新事实不足不调 LLM; 抽取失败/无 LLM → 不标已审(下次可重审);
 *   ② 批量纪律: 单批不超过 GRAPH_BATCH_CAP; 抽取为空也标已审(防重审是有界的);
 *   ③ 溯源接线: 实体名出现在批次事实文本 → 链接该事实的来源记忆(提及式回填);
 *   ④ 召回 smoke: 图谱非空时 recall 正常返回(乘性加成不破坏主链);
 *   ⑤ 调度器增量阶段: 图谱失败不影响本轮 ran, ran 才报 graph。
 * LLM 全程 mock —— 验证的是接线, 不是抽取质量。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-entity-graph-wiring-'))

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

const { adjudicateMock, extractGraphMock } = vi.hoisted(() => ({
  adjudicateMock: vi.fn(),
  extractGraphMock: vi.fn(),
}))
vi.mock('../../electron/hermes/MemoryDistiller', () => ({
  MemoryDistiller: {
    getInstance: () => ({
      adjudicateConflict: adjudicateMock,
      synthesizeReflection: vi.fn(async () => null),
      extractGraphFacts: extractGraphMock,
    }),
  },
}))

process.env.NW_TMP_ROOT = tmpRoot

const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')
const { EntityGraphStore } = await import('../../electron/hermes/EntityGraphStore')
const { MemoryCuratorScheduler } = await import('../../electron/hermes/MemoryCuratorScheduler')
const { TEMPORAL_FACT_ID_PREFIX } = await import('../../electron/hermes/TemporalGraph')
const { entityIdFromName, normalizeEntityName, GRAPH_BATCH_CAP } = await import('../../electron/hermes/EntityGraph')

const NOW = Date.now()
const MIN = 60 * 1000
const HOUR = 60 * MIN

async function storeFact(id: string, content: string): Promise<void> {
  await HermesAdapter.getInstance().store({ id, content, score: 60, createdAt: NOW })
}

beforeEach(() => {
  adjudicateMock.mockReset()
  extractGraphMock.mockReset()
  // 双层隔离: 时序事实库与图谱库都从空态开始(单例但可清)
  TemporalFactStore.getInstance().clear()
  EntityGraphStore.getInstance().clear()
})

describe('buildEntityGraph 闸与批量纪律', () => {
  it('新事实不足 → noRun, 不调 LLM', async () => {
    await storeFact('eg-gate-1', '我现在住在杭州西湖区')
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(false)
    expect(report.reason).toContain('新事实不足')
    expect(extractGraphMock).not.toHaveBeenCalled()
  })

  it('抽取失败(无 LLM) → ran:false, 事实不标已审(下次可重审)', async () => {
    await storeFact('eg-fail-1', '我现在住在杭州西湖区')
    await storeFact('eg-fail-2', '我现在改用 pnpm 了')
    await storeFact('eg-fail-3', '我现在在做 New World 项目')
    extractGraphMock.mockResolvedValue(null)
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(false)
    expect(report.reason).toContain('LLM')
    const egs = EntityGraphStore.getInstance()
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-fail-1')).toBe(false)
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-fail-2')).toBe(false)
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-fail-3')).toBe(false)
  })

  it('抽取抛异常 → ran:false 带异常原因, 不向上抛(fail-open)', async () => {
    await storeFact('eg-err-1', '我现在住在杭州西湖区')
    await storeFact('eg-err-2', '我现在改用 pnpm 了')
    await storeFact('eg-err-3', '我现在在做 New World 项目')
    extractGraphMock.mockRejectedValue(new Error('llm down'))
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(false)
    expect(report.reason).toContain('异常')
  })

  it('3 事实 + 抽取成功 → 实体入库/事实标已审/提及式溯源/悬空关系丢弃', async () => {
    await storeFact('eg-ok-1', '我现在住在杭州西湖区')
    await storeFact('eg-ok-2', '我现在在做 New World 项目')
    await storeFact('eg-ok-3', '我现在改用 pnpm 了')
    extractGraphMock.mockResolvedValue({
      entities: [
        { name: '杭州', kind: 'place' },
        { name: 'New World', kind: 'project' },
      ],
      relations: [
        // 西湖区未被抽取为实体 → 悬空引用, 应被丢弃
        { from: '西湖区', to: '杭州', label: '位于', confidence: 0.9, factIndex: 0 },
        { from: 'New World', to: '杭州', label: '代码托管于', confidence: 0.8, factIndex: 1 },
      ],
    })
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(true)
    expect(report.entities).toBe(2)
    expect(report.relations).toBe(1)
    expect(report.factsProcessed).toBe(3)
    // LLM 收到的是 {id, value} 批次, 顺序 = 事实快照顺序
    expect(extractGraphMock).toHaveBeenCalledTimes(1)
    const sent = extractGraphMock.mock.calls[0][0] as Array<{ id: string; value: string }>
    expect(sent).toHaveLength(3)
    expect(sent[0].id).toBe(TEMPORAL_FACT_ID_PREFIX + 'eg-ok-1')
    // 已审标记
    const egs = EntityGraphStore.getInstance()
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-ok-1')).toBe(true)
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-ok-2')).toBe(true)
    expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + 'eg-ok-3')).toBe(true)
    // 查询命中 + 提及式溯源(实体名出现在哪条事实 → 链接那条事实的来源记忆)
    const hzId = entityIdFromName(normalizeEntityName('杭州'))
    const nwId = entityIdFromName(normalizeEntityName('New World'))
    expect(egs.queryEntityIds('杭州在哪里')).toContain(hzId)
    const idx = egs.memoryIndex()
    expect(idx.get('eg-ok-1')).toContain(hzId)
    expect(idx.get('eg-ok-2')).toContain(nwId)
    // 关系溯源: factIndex=1 → 第 2 条事实 id, validFrom = 该事实成立时刻
    const rels = egs.relationsSnapshot()
    expect(rels).toHaveLength(1)
    expect(rels[0].factId).toBe(TEMPORAL_FACT_ID_PREFIX + 'eg-ok-2')
    expect(rels[0].validFrom).toBe(NOW)
    expect(rels[0].fromId).toBe(nwId)
    expect(rels[0].toId).toBe(hzId)
  })

  it('事实超过 GRAPH_BATCH_CAP → 只处理首批; 抽取为空也标已审(防重审有界)', async () => {
    const total = GRAPH_BATCH_CAP + 5
    for (let i = 0; i < total; i++) {
      await storeFact(`eg-batch-${i}`, `我现在住在 ${i} 号楼 ${i} 单元`)
    }
    extractGraphMock.mockResolvedValue({ entities: [], relations: [] })
    const report = await HermesAdapter.getInstance().buildEntityGraph()
    expect(report.ran).toBe(true)
    expect(report.factsProcessed).toBe(GRAPH_BATCH_CAP)
    const egs = EntityGraphStore.getInstance()
    for (let i = 0; i < GRAPH_BATCH_CAP; i++) {
      expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + `eg-batch-${i}`)).toBe(true)
    }
    for (let i = GRAPH_BATCH_CAP; i < total; i++) {
      expect(egs.isFactProcessed(TEMPORAL_FACT_ID_PREFIX + `eg-batch-${i}`)).toBe(false)
    }
  })
})

describe('召回图谱通路(smoke)', () => {
  it('图谱非空时 recall 正常返回; 实体→记忆溯源索引可用', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'eg-rc-1', content: '我现在住在杭州市西湖区文一西路 969 号', score: 60, createdAt: NOW })
    // 直接种子图谱库(绕开 LLM): 实体 杭州 ← 记忆 eg-rc-1
    EntityGraphStore.getInstance().applyExtraction(
      { entities: [{ name: '杭州', kind: 'place' }], relations: [] },
      {
        now: Date.now(),
        factIdForIndex: () => null,
        factValidFromForIndex: () => Date.now(),
        sourceLinks: [{ entityName: '杭州', memoryId: 'eg-rc-1' }],
      },
    )
    const egs = EntityGraphStore.getInstance()
    expect(egs.queryEntityIds('杭州 天气')).toContain(entityIdFromName(normalizeEntityName('杭州')))
    expect(egs.memoryIndex().get('eg-rc-1')).toContain(entityIdFromName(normalizeEntityName('杭州')))
    // 召回主链不被乘性加成破坏
    const results = await adapter.recall('我现在住在杭州市西湖区文一西路 969 号', { topK: 5 })
    expect(Array.isArray(results)).toBe(true)
    expect(results.some((m) => m.id === 'eg-rc-1')).toBe(true)
  })
})

describe('调度器图谱增量阶段(inc-209)', () => {
  function makeClock(start = 1_000_000_000_000) {
    let t = start
    return { now: () => t, advance: (ms: number) => { t += ms } }
  }

  it('buildEntityGraph ran → report.graph 上报实体与关系数', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildEntityGraph = vi.fn().mockResolvedValue({
      ran: true, reason: 'ok', entities: 2, mergedEntities: 1, relations: 3, updatedRelations: 0, factsProcessed: 5,
    })
    const s = new MemoryCuratorScheduler({ curate, buildEntityGraph }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.graph).toEqual({ entities: 2, relations: 3 })
    expect(buildEntityGraph).toHaveBeenCalledTimes(1)
  })

  it('buildEntityGraph ran:false(新事实不足) → graph 缺省', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildEntityGraph = vi.fn().mockResolvedValue({
      ran: false, reason: '新事实不足(0/3)', entities: 0, mergedEntities: 0, relations: 0, updatedRelations: 0, factsProcessed: 0,
    })
    const s = new MemoryCuratorScheduler({ curate, buildEntityGraph }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.graph).toBeUndefined()
  })

  it('buildEntityGraph 抛异常 → 本轮仍 ran:true, graph 缺省(fail-open)', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildEntityGraph = vi.fn().mockRejectedValue(new Error('boom'))
    const s = new MemoryCuratorScheduler({ curate, buildEntityGraph }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.graph).toBeUndefined()
  })

  it('未注入 buildEntityGraph → 向后兼容, 行为同前', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 1, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.graph).toBeUndefined()
  })
})
