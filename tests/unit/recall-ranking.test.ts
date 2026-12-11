/**
 * 召回排序管线测试(inc-225) —— importance 乘数 × recency decay × MMR 多样性。
 *
 * 【守的是什么】
 *   ① openclaw 排序管线等价: importance 乘数 [0.75,1.25] 且默认 50 恰中性 1.0
 *      (「nullable importance is neutral」纪律); recency decay 半衰期语义(30 天 → 0.5);
 *   ② evergreen: type core(策展记忆)不衰减 —— openclaw MEMORY.md/USER.md 等价;
 *   ③ 防御口径: 非法输入一律回落中性(乘数 1 / 因子 1 / 原顺序), 召回主链不因排序异常失败;
 *   ④ MMR(Carbonell & Goldstein 1998, λ=0.7): 近重复降位、异质内容上升, λ=1 退化为纯分数序;
 *   ⑤ 集成: recall 排序端到端 —— 新记忆压旧记忆(同覆盖率判别)、常青 core 压同龄经验、
 *      高重要度压低重要度、近重复簇被异质命中越过。
 *
 * 【测试环境】零配置记忆栈(NW_TMP_ROOT 隔离 + MemoryDistiller mock),
 * recall 走 stub 伪向量 → 关键词召回路径(与 memory-search-tool.test.ts 同接线)。
 * 【种子口径】直接写 legacy 层(addExperienceMemory 返回引用后改 type/timestamp/importance) ——
 * store() 硬编码 experience/50/now(createdAt 透传是 backlog 项), 排序维度只能 legacy 层构造。
 * 【探针纪律】各用例探针词面 bigram 完全不相交(inc-222 教训升级: 「专属词面」这类共享后缀
 * 会产生共享 bigram → 跨用例误匹配), 断言只认自己的 id。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-recallrank-'))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => process.env.NW_TMP_ROOT || os.tmpdir()), getAppPath: () => os.tmpdir(), getVersion: () => '0.0.0', getName: () => 'newworld' },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  BrowserWindow: class {},
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
  globalShortcut: { register: () => true, unregister: () => false },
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

const { adjudicateMock } = vi.hoisted(() => ({ adjudicateMock: vi.fn() }))
vi.mock('../../electron/hermes/MemoryDistiller', () => ({
  MemoryDistiller: {
    getInstance: () => ({ adjudicateConflict: adjudicateMock, synthesizeReflection: vi.fn(async () => null) }),
  },
}))

process.env.NW_TMP_ROOT = tmpRoot

const {
  importanceMultiplier,
  recencyDecayFactor,
  jaccardTokenSimilarity,
  applyMMRToScored,
  RECALL_DECAY_HALF_LIFE_DAYS,
  RECALL_MMR_LAMBDA,
} = await import('../../electron/hermes/RecallRanking')
const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')

const DAY = 86400000

describe('importance 乘数(openclaw applyRetrievalRanking 等价)', () => {
  it('缺位/非法 → 中性 1.0(nullable importance is neutral)', () => {
    expect(importanceMultiplier()).toBe(1)
    expect(importanceMultiplier(Number.NaN)).toBe(1)
    expect(importanceMultiplier(Number.POSITIVE_INFINITY)).toBe(1)
  })

  it('默认 50 → 恰中性 1.0(本项目口径的锚点)', () => {
    expect(importanceMultiplier(50)).toBe(1)
  })

  it('值域 [0.75, 1.25]: 0 → 0.75, 100 → 1.25, 越界夹取', () => {
    expect(importanceMultiplier(0)).toBe(0.75)
    expect(importanceMultiplier(100)).toBe(1.25)
    expect(importanceMultiplier(-20)).toBe(0.75)
    expect(importanceMultiplier(200)).toBe(1.25)
  })

  it('单调性: 重要度越高乘数越大', () => {
    expect(importanceMultiplier(30)).toBeLessThan(importanceMultiplier(50))
    expect(importanceMultiplier(50)).toBeLessThan(importanceMultiplier(80))
  })
})

describe('recency 衰减因子(openclaw applyTemporalDecayToScore 等价)', () => {
  const NOW = 1765000000000

  it('半衰期语义: 30 天 → 0.5, 60 天 → 0.25, 90 天 → 0.125', () => {
    expect(recencyDecayFactor(NOW - 30 * DAY, NOW)).toBeCloseTo(0.5, 10)
    expect(recencyDecayFactor(NOW - 60 * DAY, NOW)).toBeCloseTo(0.25, 10)
    expect(recencyDecayFactor(NOW - 90 * DAY, NOW)).toBeCloseTo(0.125, 10)
  })

  it('零龄/未来时间 → 1(负年龄夹到 0)', () => {
    expect(recencyDecayFactor(NOW, NOW)).toBe(1)
    expect(recencyDecayFactor(NOW + 5 * DAY, NOW)).toBe(1)
  })

  it('evergreen(core 策展记忆)不衰减 —— openclaw MEMORY.md/USER.md 等价', () => {
    expect(recencyDecayFactor(NOW - 365 * DAY, NOW, { evergreen: true })).toBe(1)
  })

  it('防御: 非有限 createdAt/nowMs/半衰期 → 1', () => {
    expect(recencyDecayFactor(Number.NaN, NOW)).toBe(1)
    expect(recencyDecayFactor(undefined, NOW)).toBe(1)
    expect(recencyDecayFactor(NOW - DAY, Number.NaN)).toBe(1)
    expect(recencyDecayFactor(NOW - DAY, NOW, { halfLifeDays: Number.NaN })).toBe(1)
  })

  it('自定义半衰期: 60 天半衰期下 60 天 → 0.5', () => {
    expect(recencyDecayFactor(NOW - 60 * DAY, NOW, { halfLifeDays: 60 })).toBeCloseTo(0.5, 10)
  })

  it('常量口径: 半衰期 30 天 / MMR λ 0.7(openclaw 默认等价)', () => {
    expect(RECALL_DECAY_HALF_LIFE_DAYS).toBe(30)
    expect(RECALL_MMR_LAMBDA).toBe(0.7)
  })
})

describe('Jaccard token 相似度(openclaw tokenize.ts 等价)', () => {
  it('相同 token 集 → 1; 完全不相交 → 0', () => {
    expect(jaccardTokenSimilarity(['a', 'b'], ['a', 'b'])).toBe(1)
    expect(jaccardTokenSimilarity(['a', 'b'], ['c', 'd'])).toBe(0)
  })

  it('部分重叠: 交集/并集', () => {
    expect(jaccardTokenSimilarity(['a', 'b', 'c'], ['b', 'c', 'd'])).toBeCloseTo(0.5, 10)
  })

  it('双空集 → 1(openclaw 同口径)', () => {
    expect(jaccardTokenSimilarity([], [])).toBe(1)
  })
})

describe('MMR 多样性重排(openclaw mmr.ts 等价, Carbonell & Goldstein 1998)', () => {
  type Item = { id: string; score: number; tokens: string[] }
  const scoreOf = (x: Item) => x.score
  const simOf = (a: Item, b: Item) => jaccardTokenSimilarity(a.tokens, b.tokens)

  it('空/单项快速路径', () => {
    expect(applyMMRToScored([], 0.7, scoreOf, simOf)).toEqual([])
    const one: Item[] = [{ id: 'a', score: 0.5, tokens: ['x'] }]
    expect(applyMMRToScored(one, 0.7, scoreOf, simOf)).toEqual(one)
  })

  it('λ=1 退化为纯分数降序', () => {
    const items: Item[] = [
      { id: 'a', score: 0.3, tokens: ['x'] },
      { id: 'b', score: 0.9, tokens: ['x'] },
      { id: 'c', score: 0.6, tokens: ['x'] },
    ]
    const out = applyMMRToScored(items, 1, scoreOf, simOf)
    expect(out.map(x => x.id)).toEqual(['b', 'c', 'a'])
  })

  it('近重复降位: 高分近重复对被不相交命中越过', () => {
    // relevance(min-max): A=1, B=0.2, C=0; 选中 A 后 B = .7×.2 − .3×1 = −.16 < C = 0
    const items: Item[] = [
      { id: 'A', score: 1.0, tokens: ['x', 'y', 'z'] },
      { id: 'B', score: 0.6, tokens: ['x', 'y', 'z'] },
      { id: 'C', score: 0.5, tokens: ['q'] },
    ]
    const out = applyMMRToScored(items, 0.7, scoreOf, simOf)
    expect(out.map(x => x.id)).toEqual(['A', 'C', 'B'])
  })

  it('分数全等(range=0 → relevance 全 1): 平分取原序, 近重复仍降位', () => {
    const items: Item[] = [
      { id: 'A', score: 0.5, tokens: ['x', 'y'] },
      { id: 'B', score: 0.5, tokens: ['x', 'y'] },
      { id: 'C', score: 0.5, tokens: ['q'] },
    ]
    const out = applyMMRToScored(items, 0.7, scoreOf, simOf)
    expect(out.map(x => x.id)).toEqual(['A', 'C', 'B'])
  })

  it('全部不相交 → 分数序不变(多样性不误伤)', () => {
    const items: Item[] = [
      { id: 'A', score: 0.9, tokens: ['x'] },
      { id: 'B', score: 0.6, tokens: ['y'] },
      { id: 'C', score: 0.3, tokens: ['z'] },
    ]
    const out = applyMMRToScored(items, 0.7, scoreOf, simOf)
    expect(out.map(x => x.id)).toEqual(['A', 'B', 'C'])
  })
})

describe('recall 集成: 衰减/常青/重要度/MMR(stub 关键词路)', () => {
  beforeEach(() => {
    adjudicateMock.mockReset()
    // 事实库隔离: 每用例从空库开始(单例但可清)
    TemporalFactStore.getInstance().clear()
  })

  interface SeedOpts {
    id: string
    content: string
    ageDays: number
    type?: 'core' | 'experience'
    importance?: number
  }

  /** 直接写 legacy 层: addExperienceMemory 返回引用, 改 type/timestamp/importance。 */
  function seedLegacy(adapter: ReturnType<typeof HermesAdapter.getInstance>, opts: SeedOpts) {
    const legacy = (adapter as unknown as { legacy: { addExperienceMemory: (content: string, tags?: string[], id?: string) => { type: string; timestamp: number; importance: number } } }).legacy
    const item = legacy.addExperienceMemory(opts.content, [], opts.id)
    item.timestamp = Date.now() - opts.ageDays * DAY
    if (opts.type) item.type = opts.type
    if (opts.importance !== undefined) item.importance = opts.importance
    return item
  }

  it('recency decay: 同覆盖率的旧/新记忆 → 新记忆排前', async () => {
    const adapter = HermesAdapter.getInstance()
    // 探针「秋分落叶」bigram 与其他用例完全不相交
    seedLegacy(adapter, { id: 'rr-decay-old', content: '秋分落叶 数据库迁移决策记录与取舍理由说明', ageDays: 90 })
    seedLegacy(adapter, { id: 'rr-decay-new', content: '秋分落叶 数据库迁移决策记录与取舍理由补充', ageDays: 0 })
    const results = await adapter.recall('秋分落叶', { topK: 5 })
    const ids = results.map(r => r.id)
    expect(ids[0], '90 天旧记忆应被衰减压后').toBe('rr-decay-new')
    expect(ids).toContain('rr-decay-old')
  })

  it('evergreen: 同龄 core 记忆不衰减 → 压过同龄经验记忆', async () => {
    const adapter = HermesAdapter.getInstance()
    // 经验记忆先种(候选序在前); 无 evergreen 时平票稳定序应为 [经验, core]
    seedLegacy(adapter, { id: 'rr-ever-exp', content: '春泉初涌 甲组迁移决策记录', ageDays: 90 })
    seedLegacy(adapter, { id: 'rr-ever-core', content: '春泉初涌 乙组迁移决策记录', ageDays: 90, type: 'core' })
    const results = await adapter.recall('春泉初涌', { topK: 5 })
    expect(results[0].id, 'core 常青不衰减应排前').toBe('rr-ever-core')
  })

  it('importance 乘数: 高重要度记忆压过低重要度记忆(同龄同覆盖率)', async () => {
    const adapter = HermesAdapter.getInstance()
    seedLegacy(adapter, { id: 'rr-imp-low', content: '夏雷骤响 低分记录探针', ageDays: 0, importance: 0 })
    seedLegacy(adapter, { id: 'rr-imp-high', content: '夏雷骤响 高分记录探针', ageDays: 0, importance: 100 })
    const results = await adapter.recall('夏雷骤响', { topK: 5 })
    expect(results[0].id, 'importance 0 vs 100 → 乘数 0.75 vs 1.25').toBe('rr-imp-high')
  })

  it('MMR 多样性: 异质命中越过近重复簇(端到端, 9 候选)', async () => {
    const adapter = HermesAdapter.getInstance()
    // 3 条近重复(正文全同, 相互 Jaccard=1) + 6 条彼此异质的命中(共享探针, 正文互不相同)。
    // 同龄同重要度 → RRF 稳定序 = 种子序 [dup-0..2, oth-0..5]; 无 MMR 时该序即输出序。
    for (let i = 0; i < 3; i += 1) {
      seedLegacy(adapter, { id: `rr-mmr-dup-${i}`, content: '冬雪消融 数据库迁移决策记录与取舍理由说明', ageDays: 0 })
    }
    const otherContents = [
      '冬雪消融 网络配置排障之完整步骤记录',
      '冬雪消融 磁盘分区整理与文件系统维护',
      '冬雪消融 内存泄漏排查的性能剖析过程',
      '冬雪消融 接口超时重试的退避策略调整',
      '冬雪消融 日志轮转归档的压缩方案对比',
      '冬雪消融 证书续期自动化的脚本编写',
    ]
    otherContents.forEach((content, i) => {
      seedLegacy(adapter, { id: `rr-mmr-oth-${i}`, content, ageDays: 0 })
    })
    const results = await adapter.recall('冬雪消融', { topK: 6 })
    const ids = results.map(r => r.id)
    expect(ids[0], '最高相关命中保持首位').toBe('rr-mmr-dup-0')
    // 判别点: 异质 oth-0(与 dup 簇低相似)必须越过第二条近重复 dup-1;
    // 无 MMR 时稳定序 dup-1 在前 → 红; MMR 后 oth-0 第 2 位 → 绿。
    expect(ids.indexOf('rr-mmr-oth-0'), 'MMR 应让异质命中越过近重复').toBeLessThan(ids.indexOf('rr-mmr-dup-1'))
  })
})
