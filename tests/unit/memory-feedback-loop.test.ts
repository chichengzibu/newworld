/**
 * 记忆使用反馈闭环接线测试（长期记忆闭环 v1 · Part B/C）
 *
 * 守的是「证据 → 策展修正 → 工具留痕」三段接线：
 *   B. HermesAdapter：recall 留痕（弱信号）；curate ⓪ 调分
 *      （boost 边际递减/封顶、cool 冷却、totalEvents 护栏、core 豁免、
 *        boost 先于遗忘的顺序）
 *   C. MemoryReadTool：展开留痕（强信号，只记真实命中的 id）
 *
 * 反馈是补充证据 —— 每个接线点同时验证「反馈异常不阻塞主链」。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.cwd() + '/.smoke-tmp', getAppPath: () => process.cwd(), getVersion: () => '0.0.0', getName: () => 'newworld' },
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
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

const h = vi.hoisted(() => {
  type Item = { id: string; type: string; content: string; timestamp: number; importance?: number }
  const state = {
    items: [] as Item[],
    aggregate: new Map<string, { recallCount: number; expandCount: number; lastUsedTs: number }>(),
    events: 0,
    removedCalls: [] as string[][],
    kwSearch: null as null | ((q: string, cands: Item[], limit: number) => Array<{ memory: Item; score: number }>),
    found: [] as Item[],
  }
  const fns = {
    recordRecall: vi.fn(),
    recordExpand: vi.fn(),
  }
  return { state, fns }
})

vi.mock('../../electron/hermes/MemoryFeedback', () => ({
  MemoryFeedback: {
    getInstance: () => ({
      recordRecall: h.fns.recordRecall,
      recordExpand: h.fns.recordExpand,
      aggregate: () => h.state.aggregate,
      stats: () => ({ events: h.state.events, memoriesWithEvidence: h.state.aggregate.size }),
    }),
  },
}))
vi.mock('../../electron/hermes/HermesMemory', () => ({
  HermesMemory: {
    getInstance: () => ({
      getAllMemories: () => [...h.state.items],
      updateMemory: (id: string, patch: { importance?: number }) => {
        const m = h.state.items.find((x) => x.id === id)
        if (!m) return false
        if (patch.importance !== undefined) {
          m.importance = Math.max(0, Math.min(100, Math.round(patch.importance)))
        }
        return true
      },
      removeByIds: (ids: string[]) => {
        h.state.removedCalls.push([...ids])
        return ids.length
      },
      promoteMemories: () => ({ promoted: 0 }),
      compactExperience: () => {},
      getMemoriesByIds: (ids: string[]) => h.state.found.filter((m) => ids.includes(m.id)),
    }),
  },
}))
vi.mock('../../electron/hermes/MemoryVectorStore', () => ({
  MemoryVectorStore: {
    getInstance: () => ({
      delete: async (id: string) => {},
    }),
  },
  memoryContentFingerprint: (s: string) => s,
}))
vi.mock('../../electron/hermes/EmbeddingService', () => ({
  EmbeddingService: { getInstance: () => ({ getActiveModelName: () => 'stub-deterministic' }) },
}))
vi.mock('../../electron/hermes/KeywordRetriever', () => ({
  KeywordRetriever: {
    getInstance: () => ({
      search: (q: string, cands: any[], limit: number) => {
        if (h.state.kwSearch) return h.state.kwSearch(q, cands, limit)
        return cands.slice(0, limit).map((m) => ({ memory: m, score: 1 }))
      },
    }),
  },
}))
vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: { getInstance: () => ({}) },
}))
vi.mock('../../electron/core/LogManager', () => ({
  LogManager: { getInstance: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) },
}))

const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { MemoryReadTool } = await import('../../electron/agent/tools/MemoryReadTool')

const DAY = 86400000

function item(p: { id?: string; type?: string; content?: string; timestamp?: number; importance?: number }) {
  return {
    id: p.id ?? 'm1',
    type: p.type ?? 'conversation',
    content: p.content ?? '内容',
    timestamp: p.timestamp ?? Date.now(),
    importance: p.importance ?? 50,
  }
}

describe('B. HermesAdapter × 使用反馈', () => {
  let adapter: any

  beforeEach(() => {
    h.state.items = []
    h.state.aggregate = new Map()
    h.state.events = 0
    h.state.removedCalls = []
    h.state.kwSearch = null
    h.state.found = []
    h.fns.recordRecall.mockReset()
    h.fns.recordExpand.mockReset()
    adapter = HermesAdapter.getInstance()
  })

  it('curate ⓪：expand×2 → importance 50→60，boosted=1', async () => {
    h.state.items = [item({ id: 'm1', importance: 50 })]
    h.state.events = 2
    h.state.aggregate = new Map([['m1', { recallCount: 0, expandCount: 2, lastUsedTs: Date.now() }]])
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(60)
    expect(report).toMatchObject({ boosted: 1, cooled: 0 })
  })

  it('boost 封顶：expandCount=10 也只 +15，且不超过 100', async () => {
    h.state.items = [item({ id: 'm1', importance: 95 })]
    h.state.events = 10
    h.state.aggregate = new Map([['m1', { recallCount: 0, expandCount: 10, lastUsedTs: Date.now() }]])
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(100)
    expect(report.boosted).toBe(1)
  })

  it('cool：40 天旧 + 当前 <30 + 窗口有证据但本条零证据 → 缓降 10 且不被误删', async () => {
    h.state.items = [item({ id: 'm1', importance: 20, timestamp: Date.now() - 40 * DAY })]
    h.state.events = 5
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(10)
    expect(report).toMatchObject({ cooled: 1, boosted: 0, removed: 0 })
    expect(h.state.removedCalls[0]).toEqual([])
  })

  it('cool 护栏：反馈窗口全空（totalEvents=0）时不冷却 —— 数据缺失不罚内容', async () => {
    h.state.items = [item({ id: 'm1', importance: 20, timestamp: Date.now() - 40 * DAY })]
    h.state.events = 0
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(20)
    expect(report.cooled).toBe(0)
  })

  it('core（用户画像）豁免：有证据不 boost，无证据也不 cool', async () => {
    h.state.items = [
      item({ id: 'core1', type: 'core', importance: 50 }),
      item({ id: 'core2', type: 'core', importance: 20, timestamp: Date.now() - 40 * DAY }),
    ]
    h.state.events = 3
    h.state.aggregate = new Map([['core1', { recallCount: 0, expandCount: 2, lastUsedTs: Date.now() }]])
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(50)
    expect(h.state.items[1].importance).toBe(20)
    expect(report).toMatchObject({ boosted: 0, cooled: 0 })
  })

  it('boost 先于遗忘：低分但被展开过 → 先加分再判定，不被误删', async () => {
    h.state.items = [item({ id: 'm1', importance: 5, timestamp: Date.now() - 40 * DAY })]
    h.state.events = 1
    h.state.aggregate = new Map([['m1', { recallCount: 0, expandCount: 1, lastUsedTs: Date.now() }]])
    const report = await adapter.curate()
    expect(h.state.items[0].importance).toBe(10)
    expect(report.boosted).toBe(1)
    expect(h.state.removedCalls[0]).toEqual([])
  })

  it('recall 留痕：返回非空结果 → recordRecall 收到全部返回 id', async () => {
    h.state.items = [item({ id: 'm1' }), item({ id: 'm2' })]
    const results = await adapter.recall('用户喜欢什么')
    expect(results).toHaveLength(2)
    expect(h.fns.recordRecall).toHaveBeenCalledTimes(1)
    expect(h.fns.recordRecall).toHaveBeenCalledWith(['m1', 'm2'])
  })

  it('recordRecall 抛异常 → 召回结果照常返回（补充证据不阻塞主链）', async () => {
    h.state.items = [item({ id: 'm1' }), item({ id: 'm2' })]
    h.fns.recordRecall.mockImplementation(() => {
      throw new Error('disk on fire')
    })
    const results = await adapter.recall('任意查询')
    expect(results).toHaveLength(2)
  })

  it('召回为空 → 不留痕', async () => {
    h.state.items = []
    const results = await adapter.recall('任意查询')
    expect(results).toHaveLength(0)
    expect(h.fns.recordRecall).not.toHaveBeenCalled()
  })
})

describe('C. MemoryReadTool × 使用反馈', () => {
  let tool: any

  beforeEach(() => {
    h.state.items = []
    h.state.aggregate = new Map()
    h.state.events = 0
    h.state.found = []
    h.fns.recordRecall.mockReset()
    h.fns.recordExpand.mockReset()
    tool = new MemoryReadTool()
  })

  it('展开留痕：只记真实命中的 id，未命中不算证据', async () => {
    h.state.found = [item({ id: 'm1', content: '用户偏好中文回复' })]
    const r = await tool.execute({ ids: ['m1', 'm3'] })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未找到：m3')
    expect(h.fns.recordExpand).toHaveBeenCalledTimes(1)
    expect(h.fns.recordExpand).toHaveBeenCalledWith(['m1'])
  })

  it('recordExpand 抛异常 → 工具照常返回全文（补充证据不阻塞读取）', async () => {
    h.state.found = [item({ id: 'm1', content: '内容' })]
    h.fns.recordExpand.mockImplementation(() => {
      throw new Error('disk on fire')
    })
    const r = await tool.execute({ ids: ['m1'] })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('内容')
  })

  it('全部未命中 → 合法 0 命中 ok:true 且不留痕（无命中即无证据）', async () => {
    h.state.found = []
    const r = await tool.execute({ ids: ['ghost'] })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未找到：ghost')
    expect(h.fns.recordExpand).not.toHaveBeenCalled()
  })
})
