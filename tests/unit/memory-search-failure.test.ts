/**
 * memory_search 诚实失败分类测试(inc-227) —— MemorySearchHealth 三态 + 降级诚实。
 *
 * 【守的是什么】
 *   ① 分类法: 结构化归属(AbortError/code) > HTTP 状态码 > 无歧义词组 > unknown
 *      (openclaw tools.shared.ts / search-deadline.ts 归属纪律的本项目适配);
 *   ② 三态文本: 类别/原因/建议动作/原始错误 + 「搜索未完成 ≠ 空结果」声明
 *      (运行时失败工具只渲染 Error: {error} 单通道, 声明必须由文本自身承载);
 *   ③ 降级状态: 记录/窗口读取/非法窗口/过期/复位(单例累积纪律);
 *   ④ 工具集成: recall 抛出 → 三态诚实失败(旧单态「记忆搜索出错」消失);
 *      降级窗口内 → 命中与 0 命中都披露; 无降级 → 零噪音。
 *
 * 【测试环境】零配置记忆栈(NW_TMP_ROOT 隔离 + MemoryDistiller mock),
 * recall 走 stub 伪向量 → 关键词召回路径(与 memory-search-tool.test.ts 同接线)。
 * 【单例累积纪律】HermesAdapter 文本层跨用例累积(inc-222 教训) —— 各用例
 * 使用互不重叠的专属词面, 断言只认自己的 id/词面; 降级状态每用例复位。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-memsearch-fail-'))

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

const { MemorySearchTool } = await import('../../electron/agent/tools/MemorySearchTool')
const { HermesAdapter } = await import('../../electron/hermes/HermesAdapter')
const { TemporalFactStore } = await import('../../electron/hermes/TemporalFactStore')
const {
  classifyMemorySearchFailure,
  buildMemorySearchUnavailableError,
  recordEmbeddingDegradation,
  getRecentEmbeddingDegradation,
  resetMemorySearchHealthForTests,
} = await import('../../electron/hermes/MemorySearchHealth')

const tool = new MemorySearchTool()
const NOW = Date.now()
const DAY = 86400000

beforeEach(() => {
  adjudicateMock.mockReset()
  TemporalFactStore.getInstance().clear()
  resetMemorySearchHealthForTests()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('甲 分类器: 分类法', () => {
  it('AbortError → timeout(归属级信号优先)', () => {
    const e = new Error('search was aborted')
    e.name = 'AbortError'
    expect(classifyMemorySearchFailure(e).kind).toBe('timeout')
  })

  it('code ABORT_ERR → timeout', () => {
    const e = Object.assign(new Error('socket aborted'), { code: 'ABORT_ERR' })
    expect(classifyMemorySearchFailure(e).kind).toBe('timeout')
  })

  it('HTTP 429 → rate-limit', () => {
    expect(classifyMemorySearchFailure(new Error('Embedding API HTTP 429 too many requests')).kind).toBe('rate-limit')
  })

  it('HTTP 401 → config(凭证被拒, 重试无意义)', () => {
    expect(classifyMemorySearchFailure(new Error('Embedding API HTTP 401 unauthorized')).kind).toBe('config')
  })

  it('缺少 API Key → config', () => {
    expect(classifyMemorySearchFailure(new Error('缺少 API Key(配置 hermes.embedding.apiKey)')).kind).toBe('config')
  })

  it('HTTP 500 → provider(服务端错误, 可能瞬时)', () => {
    expect(classifyMemorySearchFailure(new Error('Ollama HTTP 500')).kind).toBe('provider')
  })

  it('ECONNREFUSED → provider(不可达)', () => {
    expect(classifyMemorySearchFailure(new Error('connect ECONNREFUSED 127.0.0.1:11434')).kind).toBe('provider')
  })

  it('EPERM → storage', () => {
    expect(classifyMemorySearchFailure(new Error('EPERM: operation not permitted')).kind).toBe('storage')
  })

  it('timed out 词面 → timeout', () => {
    expect(classifyMemorySearchFailure(new Error('request timed out after 30s')).kind).toBe('timeout')
  })

  it('insufficient_quota → rate-limit(openclaw 无歧义词组口径)', () => {
    expect(classifyMemorySearchFailure(new Error('insufficient_quota: billing')).kind).toBe('rate-limit')
  })

  it('无信号 → unknown(诚实兜底, 不猜测; 裸字符串同样兜底)', () => {
    expect(classifyMemorySearchFailure(new Error('Ollama 返回空向量')).kind).toBe('unknown')
    expect(classifyMemorySearchFailure('bare string').kind).toBe('unknown')
  })

  it('每类都带 warning + action(模型既读到解释也读到动作)', () => {
    const samples = [
      new Error('unrelated'),
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
      new Error('Embedding API HTTP 429'),
      new Error('Embedding API HTTP 400'),
      new Error('Ollama HTTP 503'),
      new Error('ENOENT no such file'),
    ]
    for (const e of samples) {
      const c = classifyMemorySearchFailure(e)
      expect(c.warning.length, `warning for ${e.message}`).toBeGreaterThan(0)
      expect(c.action.length, `action for ${e.message}`).toBeGreaterThan(0)
    }
  })
})

describe('乙 渲染器: 三态文本', () => {
  it('含类别/原因/建议动作/原始错误 + 空结果区分声明', () => {
    const text = buildMemorySearchUnavailableError(new Error('Ollama HTTP 503'))
    expect(text).toContain('memory_search 当前不可用')
    expect(text).toContain('原因:')
    expect(text).toContain('建议动作:')
    expect(text).toContain('原始错误: Ollama HTTP 503')
    expect(text).toContain('不是「没有相关记忆」')
    expect(text).toContain('服务不可达')
  })

  it('原始错误截断 200 字', () => {
    const text = buildMemorySearchUnavailableError(new Error('x'.repeat(500)))
    const rawLine = text.split('\n').find(l => l.startsWith('原始错误:'))
    expect(rawLine).toBeDefined()
    expect(rawLine!.length).toBe('原始错误: '.length + 200)
  })

  it('接受非 Error 输入(字符串)', () => {
    const text = buildMemorySearchUnavailableError('boom')
    expect(text).toContain('boom')
    expect(text).toContain('memory_search 当前不可用')
  })
})

describe('丙 降级状态', () => {
  it('记录 → 窗口内可读(模型名 + 原因)', () => {
    recordEmbeddingDegradation('ollama-nomic', 'ECONNREFUSED')
    const d = getRecentEmbeddingDegradation(600000)
    expect(d?.model).toBe('ollama-nomic')
    expect(d?.reason).toBe('ECONNREFUSED')
  })

  it('非法 windowMs 按缺位 → null(防御式口径与 recall 主链一致)', () => {
    recordEmbeddingDegradation('m', 'r')
    expect(getRecentEmbeddingDegradation(0)).toBeNull()
    expect(getRecentEmbeddingDegradation(NaN)).toBeNull()
    expect(getRecentEmbeddingDegradation(-1)).toBeNull()
  })

  it('窗口过期 → null(降级披露不永久污染后续搜索)', () => {
    vi.useFakeTimers()
    recordEmbeddingDegradation('m', 'r')
    vi.advanceTimersByTime(11 * 60_000)
    expect(getRecentEmbeddingDegradation(10 * 60_000)).toBeNull()
  })

  it('复位 → null(单例累积纪律)', () => {
    recordEmbeddingDegradation('m', 'r')
    resetMemorySearchHealthForTests()
    expect(getRecentEmbeddingDegradation(600000)).toBeNull()
  })
})

describe('丁 工具集成', () => {
  it('recall 抛出 → 三态诚实失败(旧单态「记忆搜索出错」消失)', async () => {
    const adapter = HermesAdapter.getInstance()
    vi.spyOn(adapter, 'recall').mockRejectedValue(new Error('Ollama HTTP 503'))
    const r = await tool.execute({ query: '周报 格式 偏好' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('memory_search 当前不可用')
    expect(r.error).toContain('原始错误: Ollama HTTP 503')
    expect(r.error).toContain('不是「没有相关记忆」')
    expect(r.error).not.toContain('记忆搜索出错')
  })

  it('降级窗口内 → 命中结果披露降级', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'msf-deg-hit', content: '用户偏好周报表格化呈现, 喜欢简洁', score: 50, createdAt: NOW - DAY })
    recordEmbeddingDegradation('stub-deterministic', '模拟失败原因')
    const r = await tool.execute({ query: '周报 表格化 呈现' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('msf-deg-hit')
    expect(r.result).toContain('语义搜索路当前降级')
    expect(r.result).toContain('模拟失败原因')
  })

  it('降级窗口内 + 0 命中 → 未命中说明同样披露降级', async () => {
    recordEmbeddingDegradation('stub-deterministic', '模拟失败原因')
    const r = await tool.execute({ query: 'zzz-no-such-memory-zzz' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未命中')
    expect(r.result).toContain('语义搜索路当前降级')
  })

  it('无降级 → 结果不含降级披露(零噪音)', async () => {
    const adapter = HermesAdapter.getInstance()
    await adapter.store({ id: 'msf-clean-hit', content: '用户偏好周报使用要点列表', score: 50, createdAt: NOW - DAY })
    const r = await tool.execute({ query: '周报 要点列表' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('msf-clean-hit')
    expect(r.result).not.toContain('降级')
  })
})
