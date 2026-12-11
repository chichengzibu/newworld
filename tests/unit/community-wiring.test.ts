/**
 * 社区摘要接线测试(inc-210) —— HermesAdapter × EntityGraphStore × CommunityStore × 调度器。
 *
 * 【守的是什么】
 *   ① 闸: 实体不足/无达标社区 → noRun 不调 LLM;
 *   ② 增量纪律: 指纹未变不重摘要(省 LLM); 成员变更 → 重新摘要覆盖;
 *   ③ 批量纪律: 单轮 ≤ COMMUNITY_BATCH_CAP 个社区(LLM 成本有界);
 *   ④ 失败按社区 fail-open: 单社区失败只计 failed, 不拖垮本轮;
 *   ⑤ 调度器增量阶段: 社区失败不影响 ran, ran 才报 community。
 * LLM 全程 mock —— 验证的是接线, 不是摘要质量。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-community-wiring-'))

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
const { MemoryCuratorScheduler } = await import('../../electron/hermes/MemoryCuratorScheduler')
const { detectCommunities, COMMUNITY_BATCH_CAP, fnv1aHex, communityCoMemberBoosts } = await import('../../electron/hermes/GraphCommunity')
const { entityIdFromName, normalizeEntityName } = await import('../../electron/hermes/EntityGraph')

const MIN = 60 * 1000
const HOUR = 60 * MIN

/** 种子一个三角形社区(绕开 LLM, 直接走图谱存储写路径) */
function seedTriangle(names: [string, string, string]): void {
  EntityGraphStore.getInstance().applyExtraction(
    {
      entities: names.map((n) => ({ name: n, kind: 'other' as const })),
      relations: [
        { from: names[0], to: names[1], label: 'linked', confidence: 0.9, factIndex: 0 },
        { from: names[1], to: names[2], label: 'linked', confidence: 0.9, factIndex: 0 },
        { from: names[2], to: names[0], label: 'linked', confidence: 0.9, factIndex: 0 },
      ],
    },
    {
      now: Date.now(),
      factIdForIndex: () => null,
      factValidFromForIndex: () => Date.now(),
      sourceLinks: [],
    },
  )
}

beforeEach(() => {
  adjudicateMock.mockReset()
  extractGraphMock.mockReset()
  summarizeMock.mockReset()
  // 三层隔离: 事实库/图谱库/社区库都从空态开始(单例但可清)
  TemporalFactStore.getInstance().clear()
  EntityGraphStore.getInstance().clear()
  CommunityStore.getInstance().clear()
})

describe('buildCommunitySummaries 闸与增量', () => {
  it('实体不足 → noRun, 不调 LLM', async () => {
    seedTriangle(['alpha', 'beta', 'gamma']) // 3 实体 < COMMUNITY_MIN_ENTITIES(6)
    const report = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(report.ran).toBe(false)
    expect(report.reason).toContain('实体不足')
    expect(summarizeMock).not.toHaveBeenCalled()
  })

  it('两个三角形社区 + LLM 成功 → 摘要入库, 指纹与图谱自洽', async () => {
    seedTriangle(['alpha', 'beta', 'gamma'])
    seedTriangle(['delta', 'eps', 'zeta'])
    summarizeMock.mockResolvedValue({ title: '测试社区', summary: '这是一段测试摘要。' })
    const report = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(report.ran).toBe(true)
    expect(report.summarized).toBe(2)
    expect(report.skipped).toBe(0)
    expect(report.failed).toBe(0)
    expect(summarizeMock).toHaveBeenCalledTimes(2)
    // 存储记录与检测器自洽: id/指纹对得上
    const egs = EntityGraphStore.getInstance()
    const coms = detectCommunities(egs.entitiesSnapshot(), egs.relationsSnapshot())
    const cs = CommunityStore.getInstance()
    expect(coms).toHaveLength(2)
    for (const c of coms) {
      const rec = cs.get(c.id)
      expect(rec).toBeDefined()
      expect(rec?.fingerprint).toBe(c.fingerprint)
      expect(rec?.title).toBe('测试社区')
      expect(rec?.memberIds).toHaveLength(3)
    }
  })

  it('图谱未变再跑 → 指纹命中跳过, 不再调 LLM', async () => {
    seedTriangle(['alpha', 'beta', 'gamma'])
    seedTriangle(['delta', 'eps', 'zeta'])
    summarizeMock.mockResolvedValue({ title: 'T', summary: 'S' })
    const adapter = HermesAdapter.getInstance()
    await adapter.buildCommunitySummaries()
    summarizeMock.mockReset()
    const report2 = await adapter.buildCommunitySummaries()
    expect(summarizeMock).not.toHaveBeenCalled()
    expect(report2.ran).toBe(false)
    expect(report2.reason).toContain('成员未变')
  })

  it('成员变更 → 只重摘要变更的社区(增量纪律)', async () => {
    seedTriangle(['alpha', 'beta', 'gamma'])
    seedTriangle(['delta', 'eps', 'zeta'])
    summarizeMock.mockResolvedValue({ title: 'T', summary: 'S' })
    const adapter = HermesAdapter.getInstance()
    await adapter.buildCommunitySummaries()
    // gamma 三角形加入 omega → 该社区成员变更; delta 三角形不变
    EntityGraphStore.getInstance().applyExtraction(
      {
        entities: [{ name: 'omega', kind: 'other' }],
        relations: [{ from: 'gamma', to: 'omega', label: 'linked', confidence: 0.9, factIndex: 0 }],
      },
      {
        now: Date.now(),
        factIdForIndex: () => null,
        factValidFromForIndex: () => Date.now(),
        sourceLinks: [],
      },
    )
    summarizeMock.mockReset()
    summarizeMock.mockResolvedValue({ title: 'T2', summary: 'S2' })
    const report2 = await adapter.buildCommunitySummaries()
    expect(report2.ran).toBe(true)
    expect(report2.summarized).toBe(1)
    expect(report2.skipped).toBe(1)
    expect(summarizeMock).toHaveBeenCalledTimes(1)
    // 变更后社区成员 4 个; 未变更社区记录保持 3 成员
    const sizes = CommunityStore.getInstance().snapshot().map((r) => r.memberIds.length).sort()
    expect(sizes).toEqual([3, 4])
  })

  it('LLM 失败(null) → 按社区计 failed, 不入库, 本轮仍 ran', async () => {
    seedTriangle(['alpha', 'beta', 'gamma'])
    seedTriangle(['delta', 'eps', 'zeta'])
    summarizeMock.mockResolvedValue(null)
    const report = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(report.ran).toBe(true)
    expect(report.summarized).toBe(0)
    expect(report.failed).toBe(2)
    expect(CommunityStore.getInstance().snapshot()).toHaveLength(0)
  })

  it('批量上限: 达标社区超过 COMMUNITY_BATCH_CAP → 单轮只摘要前 N 个', async () => {
    seedTriangle(['alpha', 'beta', 'gamma'])
    seedTriangle(['delta', 'eps', 'zeta'])
    seedTriangle(['eta', 'theta', 'iota'])
    seedTriangle(['kappa', 'lambda', 'mu'])
    summarizeMock.mockResolvedValue({ title: 'T', summary: 'S' })
    const report = await HermesAdapter.getInstance().buildCommunitySummaries()
    expect(report.ran).toBe(true)
    expect(report.summarized).toBe(COMMUNITY_BATCH_CAP)
    expect(CommunityStore.getInstance().snapshot()).toHaveLength(COMMUNITY_BATCH_CAP)
  })
})

describe('调度器社区增量阶段(inc-210)', () => {
  function makeClock(start = 1_000_000_000_000) {
    let t = start
    return { now: () => t, advance: (ms: number) => { t += ms } }
  }

  it('buildCommunitySummaries ran → report.community 上报', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildCommunitySummaries = vi.fn().mockResolvedValue({
      ran: true, reason: 'ok', summarized: 2, skipped: 1, failed: 0,
    })
    const s = new MemoryCuratorScheduler({ curate, buildCommunitySummaries }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.community).toEqual({ summaries: 2, skipped: 1 })
    expect(buildCommunitySummaries).toHaveBeenCalledTimes(1)
  })

  it('buildCommunitySummaries ran:false → community 缺省', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildCommunitySummaries = vi.fn().mockResolvedValue({
      ran: false, reason: '实体不足(3/6)', summarized: 0, skipped: 0, failed: 0,
    })
    const s = new MemoryCuratorScheduler({ curate, buildCommunitySummaries }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.community).toBeUndefined()
  })

  it('buildCommunitySummaries 抛异常 → 本轮仍 ran:true, community 缺省(fail-open)', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 0, promoted: 0 })
    const buildCommunitySummaries = vi.fn().mockRejectedValue(new Error('boom'))
    const s = new MemoryCuratorScheduler({ curate, buildCommunitySummaries }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.community).toBeUndefined()
  })

  it('未注入 buildCommunitySummaries → 向后兼容, 行为同前', async () => {
    const clock = makeClock()
    const curate = vi.fn().mockResolvedValue({ removed: 1, promoted: 0 })
    const s = new MemoryCuratorScheduler({ curate }, { now: clock.now, idleMs: 10 * MIN, minIntervalMs: 2 * HOUR })
    clock.advance(15 * MIN)
    const r = await s.tick()
    expect(r.ran).toBe(true)
    expect(r.community).toBeUndefined()
  })
})

describe('召回社区通路(inc-214)', () => {
  it('社区非空且查询命中实体 → 邻接记忆获证据集; 召回主链不被乘性调整破坏', async () => {
    const adapter = HermesAdapter.getInstance()
    const now = Date.now()
    await adapter.store({ id: 'cw-rc-1', content: '我现在用 Electron 做 New World 项目', score: 60, createdAt: now })
    await adapter.store({ id: 'cw-rc-2', content: 'Alice 负责 New World 前端', score: 60, createdAt: now })
    await adapter.store({ id: 'cw-rc-3', content: '项目技术栈里用了 Electron', score: 60, createdAt: now })
    // 种子图谱库(绕开 LLM): 实体 ← 记忆溯源; 社区库直 put(绕开 LLM 摘要)
    EntityGraphStore.getInstance().applyExtraction(
      {
        entities: [
          { name: 'New World', kind: 'project' },
          { name: 'Electron', kind: 'tool' },
          { name: 'Alice', kind: 'person' },
        ],
        relations: [
          { from: 'New World', to: 'Electron', label: '技术栈', confidence: 0.9, factIndex: 0 },
          { from: 'Alice', to: 'New World', label: '负责', confidence: 0.9, factIndex: 0 },
        ],
      },
      {
        now,
        factIdForIndex: () => null,
        factValidFromForIndex: () => now,
        sourceLinks: [
          { entityName: 'New World', memoryId: 'cw-rc-1' },
          { entityName: 'Electron', memoryId: 'cw-rc-1' },
          { entityName: 'Alice', memoryId: 'cw-rc-2' },
          { entityName: 'New World', memoryId: 'cw-rc-2' },
          { entityName: 'Electron', memoryId: 'cw-rc-3' },
        ],
      },
    )
    const eids = ['New World', 'Electron', 'Alice'].map((n) => entityIdFromName(normalizeEntityName(n)))
    const fingerprint = fnv1aHex([...eids].sort().join(','))
    const cs = CommunityStore.getInstance()
    cs.put({ id: 'com_' + fingerprint, fingerprint, memberIds: eids, title: 'New World 项目', summary: '围绕 New World 项目的技术栈与分工。', createdAt: now, updatedAt: now })
    expect(cs.snapshot()).toHaveLength(1)
    // 机制前置: 查询命中实体 + 溯源索引在场
    const egs = EntityGraphStore.getInstance()
    const queryEntities = egs.queryEntityIds('New World 用什么技术栈')
    expect(queryEntities).toContain(entityIdFromName(normalizeEntityName('New World')))
    expect(egs.memoryIndex().get('cw-rc-3')).toContain(entityIdFromName(normalizeEntityName('Electron')))
    // 效果级断言(确定性内核): 证据集恰为 {cw-rc-3} —— 直接命中(cw-rc-1/cw-rc-2 含 New World)不重复计分
    const boosted = communityCoMemberBoosts(cs.snapshot(), queryEntities, egs.memoryIndex())
    expect([...boosted].sort()).toEqual(['cw-rc-3'])
    // 召回主链不被乘性调整破坏
    const results = await adapter.recall('New World 用什么技术栈', { topK: 5 })
    expect(Array.isArray(results)).toBe(true)
    expect(results.some((m) => m.id === 'cw-rc-3')).toBe(true)
  })
})
