/**
 * 时序层接线测试(inc-208) —— HermesAdapter × TemporalFactStore × 冲突闸。
 *
 * 【守的是什么】
 *   ① 写入派生: 强标记状态记忆 → 事实登记(id = tf_<来源 id>, 幂等);
 *      普通记忆不进事实库(高精度守门);
 *   ② supersede 时序侧: 被取代记忆的事实**失效而非删除**(as-of 可回放),
 *      文本层删除照常; 裁决由 mock LLM 驱动, 验证的是接线不是裁决质量;
 *   ③ 召回时序通路: 事实库非空时 recall 正常返回(乘性调整不破坏主链);
 *   ④ 意图条件调整(inc-220): 过去意图把 stale-only 来源抬为首位, 当前意图反转 —— 同一对记忆随查询意图换位;
 *   ⑤ 锚点条件化(inc-221): 显式时序锚(「3天前」)把时效状态重定位到锚点时刻, 与无锚对照组换位
 *      (specificity principle: 锚点 > 模糊意图)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-temporal-wiring-'))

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

const { adjudicateMock } = vi.hoisted(() => ({ adjudicateMock: vi.fn() }))
vi.mock('../../electron/hermes/MemoryDistiller', () => ({
  MemoryDistiller: {
    getInstance: () => ({ adjudicateConflict: adjudicateMock, synthesizeReflection: vi.fn(async () => null) }),
  },
}))

process.env.NW_TMP_ROOT = tmpRoot

const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')
const { TEMPORAL_FACT_ID_PREFIX, createFact } = await import('../../electron/hermes/TemporalGraph')

const NOW = Date.now()

beforeEach(() => {
  adjudicateMock.mockReset()
  // 事实库隔离: 每用例从空库开始(单例但可清)
  TemporalFactStore.getInstance().clear()
})

describe('写入派生(inc-208)', () => {
  it('强标记状态记忆 → 事实登记, id = tf_<来源 id>', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'tw-derive-1', content: '我现在住在杭州西湖区', score: 60, createdAt: NOW - 1000 })
    const facts = TemporalFactStore.getInstance().factsForSource('tw-derive-1')
    expect(facts).toHaveLength(1)
    expect(facts[0].id).toBe(TEMPORAL_FACT_ID_PREFIX + 'tw-derive-1')
    expect(facts[0].value).toBe('我现在住在杭州西湖区')
    expect(facts[0].validFrom).toBe(NOW - 1000)
    expect(facts[0].validUntil).toBeNull()
    expect(facts[0].invalidatedAt).toBeNull()
  })

  it('普通对话记忆 → 不进事实库(高精度守门)', async () => {
    const adapter = HermesAdapter.getInstance()
    const before = TemporalFactStore.getInstance().snapshot().length
    await adapter.store({ id: 'tw-derive-2', content: '今天会议讨论了季度目标的拆解方式', score: 50, createdAt: NOW })
    const after = TemporalFactStore.getInstance().snapshot().length
    expect(after).toBe(before)
    expect(TemporalFactStore.getInstance().factsForSource('tw-derive-2')).toHaveLength(0)
  })

  it('同 id 重复存入 → 事实不重复累加, 且忠实镜像文本层幂等语义', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'tw-derive-3', content: '我现在改用 pnpm 了', score: 50, createdAt: NOW })
    await adapter.store({ id: 'tw-derive-3', content: '我现在改用 yarn 了', score: 50, createdAt: NOW })
    const facts = TemporalFactStore.getInstance().factsForSource('tw-derive-3')
    expect(facts).toHaveLength(1)
    expect(facts[0].value).toBe('我现在改用 pnpm 了') // 文本层同 id 幂等跳过, 事实层镜像文本真源
  })
})

describe('supersede 时序侧(冲突闸接线)', () => {
  it('LLM 裁决 supersede → 旧记忆事实失效而非删除, 文本层照常删除', async () => {
    const adapter = HermesAdapter.getInstance() as any
    // 旧记忆: 状态声明 → 派生事实
    await adapter.store({ id: 'tw-sup-old', content: '我的默认编辑器现在是 Vim', score: 60, createdAt: NOW - 60000 })
    const factBefore = TemporalFactStore.getInstance().factsForSource('tw-sup-old')
    expect(factBefore).toHaveLength(1)

    // LLM 裁决: 新记忆取代旧记忆
    adjudicateMock.mockResolvedValue({ verdict: 'supersede', targetId: 'tw-sup-old', reason: '编辑器偏好变更' })
    await adapter.store({ id: 'tw-sup-new', content: '我的默认编辑器改为 Neovim 了', score: 60, createdAt: NOW })

    // 事实仍在库中(失效而非删除), 区间已关闭
    const factsAfter = TemporalFactStore.getInstance().factsForSource('tw-sup-old')
    expect(factsAfter).toHaveLength(1)
    expect(factsAfter[0].invalidatedAt).not.toBeNull()
    expect(factsAfter[0].validUntil).not.toBeNull()
    // 文本层: 旧记忆被删, 新记忆在
    const allIds = adapter.legacy.getAllMemories().map((m: any) => m.id)
    expect(allIds).not.toContain('tw-sup-old')
    expect(allIds).toContain('tw-sup-new')
    // 新记忆(强标记)派生了当前有效事实
    const newFacts = TemporalFactStore.getInstance().factsForSource('tw-sup-new')
    expect(newFacts).toHaveLength(1)
    expect(newFacts[0].invalidatedAt).toBeNull()
  })

  it('裁决非 supersede(keep-both) → 事实不失效', async () => {
    const adapter = HermesAdapter.getInstance() as any
    await adapter.store({ id: 'tw-keep-old', content: '我目前使用深色主题', score: 50, createdAt: NOW - 60000 })
    adjudicateMock.mockResolvedValue({ verdict: 'keep-both', reason: '两条并存' })
    await adapter.store({ id: 'tw-keep-new', content: '我目前也使用浅色主题作为备选', score: 50, createdAt: NOW })
    const facts = TemporalFactStore.getInstance().factsForSource('tw-keep-old')
    expect(facts).toHaveLength(1)
    expect(facts[0].invalidatedAt).toBeNull()
  })
})

describe('召回时序通路', () => {
  it('事实库非空时 recall 正常返回(乘性调整不破坏主链)', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'tw-recall-1', content: '我的默认编辑器现在是 Emacs', score: 50, createdAt: NOW })
    const results = await adapter.recall('默认编辑器', { topK: 5 })
    expect(Array.isArray(results)).toBe(true)
    // 时序调整已生效(该来源有当前有效事实 → validityBySource 非空)
    const validity = TemporalFactStore.getInstance().validityBySource()
    expect(validity.get('tw-recall-1')!.hasCurrent).toBe(true)
  })
})

describe('召回时序意图条件化(inc-220)', () => {
  /**
   * 【对称词面设计】stale-only 来源 A 与 current 来源 B 共享唯一词「公寓」,
   * 关键词路评分 = 命中数/查询词数(与内容长度无关) → 两候选词面同分,
   * 次序只由时序乘性因子决定。A 的事实手工登记为已关闭(内容无状态标记,
   * 文本层不派生); B 的内容含「现在」→ store 自动派生当前有效事实。
   */
  async function seedPair(): Promise<void> {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'ti-int-stale', content: '我住在公寓楼南翼', score: 50, createdAt: NOW - 2 * 86400000 })
    TemporalFactStore.getInstance().record(createFact({
      value: '我住在公寓楼南翼',
      sourceId: 'ti-int-stale',
      validFrom: NOW - 2 * 86400000,
      validUntil: NOW - 86400000,
      observedAt: NOW - 2 * 86400000,
      invalidatedAt: NOW - 86400000,
    }, NOW))
    await adapter.store({ id: 'ti-int-current', content: '她住在公寓北翼, 现在用深色主题', score: 50, createdAt: NOW - 86400000 })
  }

  it('过去意图(以前): stale-only 来源抬为首位', async () => {
    await seedPair()
    const results = await HermesAdapter.getInstance().recall('以前住在公寓哪', { topK: 5 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-int-stale')
    const b = ids.indexOf('ti-int-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(b)
  })

  it('当前意图(目前): current 来源抬回首位(同一对记忆换位)', async () => {
    await seedPair()
    const results = await HermesAdapter.getInstance().recall('目前住在公寓哪', { topK: 5 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-int-stale')
    const b = ids.indexOf('ti-int-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(a)
  })
})

describe('召回锚点条件化 (inc-221)', () => {
  /**
   * 【与 inc-220 同款对称词面设计】A(手工登记已关闭事实)与 B(自动派生当前事实)共享唯一词「公寓」。
   * 差异: 本组锚点查询「3天前住在公寓哪」带显式锚(无意图线索, 走 parseTemporalAnchor 通路);
   * 对照组「住在公寓哪」无锚无线索, 走 inc-220 current 口径。A 的事实区间 [NOW-5d, NOW-2d)
   * 覆盖锚点时刻 NOW-3d, 而 B 的事实(NOW-1d 起生效)不覆盖 → A 抬升为首位。
   */
  async function seedAnchorPair(): Promise<void> {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'ti-anc-stale', content: '我住在公寓楼南翼', score: 50, createdAt: NOW - 5 * 86400000 })
    TemporalFactStore.getInstance().record(createFact({
      value: '我住在公寓楼南翼',
      sourceId: 'ti-anc-stale',
      validFrom: NOW - 5 * 86400000,
      validUntil: NOW - 2 * 86400000,
      observedAt: NOW - 5 * 86400000,
      invalidatedAt: NOW - 2 * 86400000,
    }, NOW))
    await adapter.store({ id: 'ti-anc-current', content: '她住在公寓北翼, 现在用深色主题', score: 50, createdAt: NOW - 86400000 })
  }

  it('显式锚(3天前): 锚点时刻成立的来源抬为首位', async () => {
    await seedAnchorPair()
    const results = await HermesAdapter.getInstance().recall('3天前住在公寓哪', { topK: 5 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-anc-stale')
    const b = ids.indexOf('ti-anc-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(b)
  })

  it('无锚对照(住在公寓哪): current 来源仍首位(锚点通路对无锚查询零侵入)', async () => {
    await seedAnchorPair()
    const results = await HermesAdapter.getInstance().recall('住在公寓哪', { topK: 5 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-anc-stale')
    const b = ids.indexOf('ti-anc-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(a)
  })
})

describe('召回显式参考时刻 (inc-222)', () => {
  /**
   * 【设计】沿用 inc-221 对称词面(A 手工事实区间 [NOW-5d, NOW-2d) / B 自动派生 NOW-1d 起)。
   * 钉住 specificity 链: 显式 referenceDate > 文本锚 > 意图条件化 ——
   * 「3天前住在公寓哪」文本锚 NOW-3d 覆盖 A(A 首位, inc-221 已钉); 叠加显式 referenceDate = NOW-1d
   * 把锚点时刻移出 A 区间(B validFrom = NOW-1d, 左闭边界成立) → B 首位, 证明显式覆盖文本;
   * 非法显式参数 → 防御式按缺位, 回落文本锚(A 首位, 行为零变化)。
   * topK 用 20 而非 5 —— 文本层跨用例累积(HermesAdapter 单例), 「公寓」词面候选池
   * 已有 6 条; 小 topK 会把被测对截出窗口(inc-220/221 只断言相对序故不受影响, 本组要求双员可见)。
   */
  async function seedRefPair(): Promise<void> {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'ti-ref-stale', content: '我住在公寓楼南翼', score: 50, createdAt: NOW - 5 * 86400000 })
    TemporalFactStore.getInstance().record(createFact({
      value: '我住在公寓楼南翼',
      sourceId: 'ti-ref-stale',
      validFrom: NOW - 5 * 86400000,
      validUntil: NOW - 2 * 86400000,
      observedAt: NOW - 5 * 86400000,
      invalidatedAt: NOW - 2 * 86400000,
    }, NOW))
    await adapter.store({ id: 'ti-ref-current', content: '她住在公寓北翼, 现在用深色主题', score: 50, createdAt: NOW - 86400000 })
  }

  it('显式 referenceDate 覆盖文本锚(specificity 链): NOW-1d 使 B(左闭边界)首位', async () => {
    await seedRefPair()
    const results = await HermesAdapter.getInstance().recall('3天前住在公寓哪', { topK: 20, referenceDate: NOW - 86400000 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-ref-stale')
    const b = ids.indexOf('ti-ref-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(a)
  })

  it('显式 referenceDate 对无锚查询生效: NOW-3d 覆盖 A → A 首位', async () => {
    await seedRefPair()
    const results = await HermesAdapter.getInstance().recall('住在公寓哪', { topK: 20, referenceDate: NOW - 3 * 86400000 })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-ref-stale')
    const b = ids.indexOf('ti-ref-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(b)
  })

  it('非法显式参数 → 防御式按缺位, 回落文本锚(A 首位, 行为零变化)', async () => {
    await seedRefPair()
    const results = await HermesAdapter.getInstance().recall('3天前住在公寓哪', { topK: 20, referenceDate: 'not-a-date' })
    const ids = results.map((m) => m.id)
    const a = ids.indexOf('ti-ref-stale')
    const b = ids.indexOf('ti-ref-current')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(b)
  })
})
