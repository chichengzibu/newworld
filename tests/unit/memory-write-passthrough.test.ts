/**
 * 写侧元数据透传测试(inc-226) —— importance × createdAt 写入文本层。
 *
 * 【守的是什么】
 *   ① addExperienceMemory meta 基座: timestamp/importance 调用方给定值优先; 缺位/非法回落默认
 *      (时间戳 = 当前时刻, importance = 50); importance 夹 0-100 且四舍五入(与 updateMemory 同口径,
 *      越界值会扭曲 inc-225 importance 乘数);
 *   ② HermesAdapter.store 透传: score/createdAt 进文本层 —— 此前硬编码 50/now 丢弃,
 *      ChatManager LLM 提炼的 importance 信号(openclaw「importance is scored once when an entry
 *      is written by a memory workflow that already has a model in the loop」同谱系)被浪费;
 *      canonical 由 saved 构造, 向量层天然同值;
 *   ③ 端到端判别: store 透传接通 inc-225 排序 —— 低分先种、高分后种时高分必须排前
 *      (无透传时两者同为默认 50, 稳定序低分在前 → 红);
 *   ④ 回归钉: score 缺位仍默认 50。
 *
 * 【测试环境】零配置记忆栈(NW_TMP_ROOT 隔离 + MemoryDistiller mock),
 * recall 走 stub 伪向量 → 关键词召回路径(与 memory-search-tool.test.ts 同接线)。
 * 【探针纪律】各用例探针词面 bigram 完全不相交(inc-225 教训): 甲组透传词面 / 乙组判别探针 / 丙组基线参照。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-writepass-'))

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

const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')

const DAY = 86400000

interface LegacyLike {
  addExperienceMemory: (content: string, tags?: string[], id?: string, meta?: { timestamp?: number; importance?: number }) => { id: string; timestamp: number; importance: number }
}

function legacyOf(adapter: unknown): LegacyLike {
  return (adapter as { legacy: LegacyLike }).legacy
}

describe('addExperienceMemory meta(写侧透传基座)', () => {
  beforeEach(() => {
    adjudicateMock.mockReset()
    TemporalFactStore.getInstance().clear()
  })

  it('meta 给定时 timestamp/importance 原样落库', () => {
    const adapter = HermesAdapter.getInstance()
    const legacy = legacyOf(adapter)
    const ts = Date.now() - 10 * DAY
    const item = legacy.addExperienceMemory('元数据基础内容甲', [], 'mwp-meta-1', { timestamp: ts, importance: 80 })
    expect(item.timestamp).toBe(ts)
    expect(item.importance).toBe(80)
  })

  it('importance 夹 0-100(与 updateMemory 同口径): 150 → 100, -5 → 0', () => {
    const legacy = legacyOf(HermesAdapter.getInstance())
    const hi = legacy.addExperienceMemory('元数据基础内容乙', [], 'mwp-meta-2', { importance: 150 })
    const lo = legacy.addExperienceMemory('元数据基础内容丙', [], 'mwp-meta-3', { importance: -5 })
    expect(hi.importance).toBe(100)
    expect(lo.importance).toBe(0)
  })

  it('importance 四舍五入: 66.6 → 67', () => {
    const legacy = legacyOf(HermesAdapter.getInstance())
    const item = legacy.addExperienceMemory('元数据基础内容丁', [], 'mwp-meta-4', { importance: 66.6 })
    expect(item.importance).toBe(67)
  })

  it('非法值回落默认: NaN/非有限 → 时间戳当前时刻、importance 50', () => {
    const legacy = legacyOf(HermesAdapter.getInstance())
    const before = Date.now()
    const item = legacy.addExperienceMemory('元数据基础内容戊', [], 'mwp-meta-5', { timestamp: Number.NaN, importance: Number.NaN })
    expect(item.timestamp).toBeGreaterThanOrEqual(before)
    expect(item.importance).toBe(50)
  })

  it('meta 缺位(回归钉): 既有调用形态行为不变 → 50/当前时刻', () => {
    const legacy = legacyOf(HermesAdapter.getInstance())
    const before = Date.now()
    const item = legacy.addExperienceMemory('元数据基础内容己')
    expect(item.timestamp).toBeGreaterThanOrEqual(before)
    expect(item.importance).toBe(50)
  })
})

describe('HermesAdapter.store 透传(端到端)', () => {
  beforeEach(() => {
    adjudicateMock.mockReset()
    TemporalFactStore.getInstance().clear()
  })

  it('store 的 score/createdAt 进文本层并在 recall 输出可见', async () => {
    const adapter = HermesAdapter.getInstance()
    const createdAt = Date.now() - 5 * DAY
    await adapter.store({ id: 'mwp-obs-1', content: '甲组透传词面 观察内容记录', score: 80, createdAt })
    const results = await adapter.recall('甲组透传词面', { topK: 5 })
    const hit = results.find(r => r.id === 'mwp-obs-1')
    expect(hit, 'probe 应命中').toBeDefined()
    expect(hit?.score, 'recall 输出 score = 文本层 importance = 调用方 score').toBe(80)
    expect(hit?.createdAt, 'recall 输出 createdAt = 文本层 timestamp = 调用方 createdAt').toBe(createdAt)
  })

  it('score 缺位 → 默认 50(回归钉)', async () => {
    const adapter = HermesAdapter.getInstance()
    const createdAt = Date.now()
    await adapter.store({ id: 'mwp-def-1', content: '丙组基线参照 记录', createdAt })
    const stored = (adapter as unknown as { legacy: { getAllMemories: () => Array<{ id: string; importance: number; timestamp: number }> } }).legacy
      .getAllMemories().find(m => m.id === 'mwp-def-1')
    expect(stored?.importance).toBe(50)
    expect(stored?.timestamp).toBe(createdAt)
  })

  it('端到端判别: 低分先种、高分后种 → 高分排前(透传接通 inc-225 乘数)', async () => {
    const adapter = HermesAdapter.getInstance()
    // 低分先种(候选序在前); 无透传时两者同为默认 50, 稳定序 [低, 高] → 红
    await adapter.store({ id: 'mwp-rank-low', content: '乙组判别探针 低分记录', score: 0, createdAt: Date.now() })
    await adapter.store({ id: 'mwp-rank-high', content: '乙组判别探针 高分记录', score: 100, createdAt: Date.now() })
    const results = await adapter.recall('乙组判别探针', { topK: 5 })
    expect(results[0].id, 'importance 0 vs 100 → 乘数 0.75 vs 1.25 经透传生效').toBe('mwp-rank-high')
  })
})
