/**
 * 记忆工具家族诚实失败分类测试(inc-228) —— buildMemoryToolFailureError 六面统一渲染。
 *
 * 【守的是什么】
 *   ① 渲染器: 六面(search/read/write/graph/timeline/community)各带工具名 + 三态结构
 *      (类别/原因/建议动作/原始错误) + 工具面专属诚实声明; 非法 surface 回落 search 面;
 *      inc-227 别名 buildMemorySearchUnavailableError 输出稳定(公共契约);
 *   ② 工具集成: 五个工具(memory_read/write/graph/timeline/community)的 catch 接入家族渲染 ——
 *      旧单态文本 must not contain 钉死替换, 诚实声明区分「未完成」与该面「空结果」语义;
 *   ③ memory_write 的 mutated 路径(改动已生效但编辑日志收尾失败 → ok:true 如实说明)不受影响。
 *
 * 【测试环境】零配置记忆栈(NW_TMP_ROOT 隔离 + MemoryDistiller mock,
 * 与 memory-search-tool.test.ts 同接线)。核心 store 方法以 spy 抛错驱动失败面 ——
 * 失败分类不依赖真实故障注入。
 * 【单例累积纪律】vi.restoreAllMocks + 降级状态复位, 用例间零泄漏。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import type { MemoryToolFailureSurface } from '../../electron/hermes/MemorySearchHealth'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-memtool-fail-'))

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

const { MemoryReadTool } = await import('../../electron/agent/tools/MemoryReadTool')
const { MemoryWriteTool } = await import('../../electron/agent/tools/MemoryWriteTool')
const { MemoryGraphTool } = await import('../../electron/agent/tools/MemoryGraphTool')
const { MemoryTimelineTool } = await import('../../electron/agent/tools/MemoryTimelineTool')
const { MemoryCommunityTool } = await import('../../electron/agent/tools/MemoryCommunityTool')
const { HermesMemory } = await import('../../electron/hermes/HermesMemory')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')
const { EntityGraphStore } = await import('../../electron/hermes/EntityGraphStore')
const { CommunityStore } = await import('../../electron/hermes/CommunityStore')
const {
  buildMemoryToolFailureError,
  buildMemorySearchUnavailableError,
  resetMemorySearchHealthForTests,
} = await import('../../electron/hermes/MemorySearchHealth')

const readTool = new MemoryReadTool()
const writeTool = new MemoryWriteTool()
const graphTool = new MemoryGraphTool()
const timelineTool = new MemoryTimelineTool()
const communityTool = new MemoryCommunityTool()

afterEach(() => {
  vi.restoreAllMocks()
  resetMemorySearchHealthForTests()
})

describe('甲 渲染器: 六面画像', () => {
  const surfaces: Array<[MemoryToolFailureSurface, string]> = [
    ['search', 'memory_search'],
    ['read', 'memory_read'],
    ['write', 'memory_write'],
    ['graph', 'memory_graph'],
    ['timeline', 'memory_timeline'],
    ['community', 'memory_community'],
  ]

  it('六面都渲染工具名 + 三态结构(类别/原因/建议动作/原始错误)', () => {
    for (const [surface, toolName] of surfaces) {
      const text = buildMemoryToolFailureError(surface, new Error('boom'))
      expect(text.startsWith(`${toolName} 当前不可用(类别:`), `${surface} 头部`).toBe(true)
      expect(text).toContain('原因:')
      expect(text).toContain('建议动作:')
      expect(text).toContain('原始错误: boom')
      expect(text).toContain('注意:')
    }
  })

  it('每面诚实声明区分「未完成」与该面「空结果」语义', () => {
    expect(buildMemoryToolFailureError('search', new Error('x'))).toContain('不是「没有相关记忆」')
    expect(buildMemoryToolFailureError('read', new Error('x'))).toContain('不是「该记忆不存在」')
    expect(buildMemoryToolFailureError('write', new Error('x'))).toContain('记忆可能没有保存')
    expect(buildMemoryToolFailureError('graph', new Error('x'))).toContain('不是「没有关系」')
    expect(buildMemoryToolFailureError('timeline', new Error('x'))).toContain('不是「没有时序事实」')
    expect(buildMemoryToolFailureError('community', new Error('x'))).toContain('不是「没有社区摘要」')
  })

  it('非法 surface 回落 search 面(诚实不依赖输入合法)', () => {
    const bogus = buildMemoryToolFailureError('not-a-surface' as MemoryToolFailureSurface, new Error('x'))
    expect(bogus).toBe(buildMemoryToolFailureError('search', new Error('x')))
  })

  it('inc-227 别名输出稳定(公共契约)', () => {
    const e = new Error('Ollama HTTP 503')
    expect(buildMemorySearchUnavailableError(e)).toBe(buildMemoryToolFailureError('search', e))
    expect(buildMemorySearchUnavailableError(e)).toContain('memory_search 当前不可用')
  })

  it('原始错误截断 200 字 + 接受非 Error 输入', () => {
    const long = buildMemoryToolFailureError('read', new Error('y'.repeat(500)))
    const rawLine = long.split('\n').find(l => l.startsWith('原始错误:'))
    expect(rawLine!.length).toBe('原始错误: '.length + 200)
    expect(buildMemoryToolFailureError('write', 'boom-string')).toContain('boom-string')
  })
})

describe('乙 工具集成: catch 接入家族渲染', () => {
  it('memory_read: 底层抛错 → 三态诚实失败(旧单态「读取记忆出错」消失)', async () => {
    vi.spyOn(HermesMemory.getInstance(), 'getMemoriesByIds').mockImplementation(() => {
      throw new Error('EPERM: operation not permitted')
    })
    const r = await readTool.execute({ ids: ['mem_probe_read'] })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_read 当前不可用')
    expect(r.error).toContain('存储/权限')
    expect(r.error).toContain('不是「该记忆不存在」')
    expect(r.error).not.toContain('读取记忆出错')
  })

  it('memory_write: add 底层抛错 → 三态诚实失败(旧单态「记忆操作出错」消失)', async () => {
    vi.spyOn(HermesMemory.getInstance(), 'addExperienceMemory').mockImplementation(() => {
      throw new Error('模拟写入失败')
    })
    const r = await writeTool.execute({ action: 'add', content: '探针写入内容' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_write 当前不可用')
    expect(r.error).toContain('记忆可能没有保存')
    expect(r.error).not.toContain('记忆操作出错')
  })

  it('memory_graph: 实体库抛错 → 三态诚实失败(旧单态「图谱查询出错」消失)', async () => {
    vi.spyOn(EntityGraphStore.getInstance(), 'entitiesSnapshot').mockImplementation(() => {
      throw new Error('图谱库读取失败')
    })
    const r = await graphTool.execute({ query: '探针实体' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_graph 当前不可用')
    expect(r.error).toContain('不是「没有关系」')
    expect(r.error).not.toContain('图谱查询出错')
  })

  it('memory_timeline: 事实库抛错 → 三态诚实失败(旧单态「时序回放出错」消失)', async () => {
    vi.spyOn(TemporalFactStore.getInstance(), 'factsForSource').mockImplementation(() => {
      throw new Error('事实库读取失败')
    })
    const r = await timelineTool.execute({ memoryId: 'mem_probe_timeline' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_timeline 当前不可用')
    expect(r.error).toContain('不是「没有时序事实」')
    expect(r.error).not.toContain('时序回放出错')
  })

  it('memory_community: 社区库抛错 → 三态诚实失败(旧单态「社区摘要查询出错」消失)', async () => {
    vi.spyOn(CommunityStore.getInstance(), 'snapshot').mockImplementation(() => {
      throw new Error('社区库读取失败')
    })
    const r = await communityTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_community 当前不可用')
    expect(r.error).toContain('不是「没有社区摘要」')
    expect(r.error).not.toContain('社区摘要查询出错')
  })

  it('memory_write: 参数错误仍走原显式报错通道(不与失败面混淆)', async () => {
    const r = await writeTool.execute({ action: 'add' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('content 必填')
    expect(r.error).not.toContain('当前不可用')
  })
})
