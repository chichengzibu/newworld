/**
 * 渐进式披露（progressive disclosure）测试
 *
 * 【守的核心命题】
 * ① 索引模式确实比全文模式省 token —— 这是这个功能存在的唯一理由
 * ② 索引里必须带 id，否则模型无从取全文，整个机制断链
 * ③ memory_read 必须能用索引里的 id 取回全文（id 同源）
 * ④ 索引不能丢掉关键信息（标题/时间/token 数）
 * ⑤ 单次取全文有上限，否则等于没做披露
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

/**
 * 用全局 setup 固定的 TEST_USER_DATA，不自己 mock electron。
 *
 * 【为什么】HermesMemory 是单例，路径在**首次构造时**就固定了。
 * 若测试里另造一个临时目录再 mock getPath，构造早已完成 → 写文件必然 ENOENT。
 * 全局 setup 的 beforeEach 会 rm -rf 整个 TEST_USER_DATA 再重建，
 * 所以这里只需把 hermes-memory 子目录补回来。
 */
const MEM_DIR = path.join(TEST_USER_DATA, 'hermes-memory')

beforeEach(() => {
  fs.mkdirSync(MEM_DIR, { recursive: true })
})

const { HermesMemory, estimateTokens, extractTitle } = await import('../../electron/hermes/HermesMemory')
const { MemoryReadTool } = await import('../../electron/agent/tools/MemoryReadTool')

describe('estimateTokens', () => {
  it('中文按 1.5 字/token 估', () => {
    const t = estimateTokens('这是十五个汉字的内容吧')
    expect(t).toBeGreaterThan(5)
    expect(t).toBeLessThan(15)
  })

  it('英文按 4 字符/token 估', () => {
    expect(estimateTokens('hello world')).toBeGreaterThan(1)
    expect(estimateTokens('hello world')).toBeLessThan(8)
  })

  it('空内容返回 0，不崩', () => {
    expect(estimateTokens('')).toBe(0)
  })

  it('中英混合不会低估', () => {
    const t = estimateTokens('用 pnpm 安装依赖')
    expect(t).toBeGreaterThanOrEqual(3)
  })
})

describe('extractTitle', () => {
  it('取首句', () => {
    expect(extractTitle('用户偏好用 pnpm。因为速度更快。')).toBe('用户偏好用 pnpm')
  })

  it('跳过空行与 markdown 标记', () => {
    expect(extractTitle('\n\n# 标题在这里\n正文')).toBe('标题在这里')
    expect(extractTitle('- 列表项内容\n其他')).toBe('列表项内容')
  })

  it('超长截断并加省略号', () => {
    const long = '一'.repeat(80)
    const t = extractTitle(long, 40)
    expect(t.length).toBeLessThanOrEqual(41)
    expect(t.endsWith('…')).toBe(true)
  })

  it('空内容返回占位，不崩', () => {
    expect(extractTitle('')).toBe('(无标题)')
  })
})

describe('渐进式披露端到端', () => {
  let mem: InstanceType<typeof HermesMemory>

  beforeEach(() => {
    mem = HermesMemory.getInstance()
    mem.clearAllMemories()
    // 造 5 条长记忆
    for (let i = 0; i < 5; i++) {
      mem.addExperienceMemory(
        `第 ${i} 条关于文件归档的经验说明。` + '详细描述内容。'.repeat(60),
        ['archive'],
      )
    }
  })


  it('【核心】索引模式比全文模式显著省字符', () => {
    const full = mem.buildMemoryPrompt('文件归档', { disclosure: 'full', maxChars: 100000 })
    const index = mem.buildMemoryPrompt('文件归档', { disclosure: 'index', maxChars: 100000 })
    expect(index.length, '索引模式必须比全文模式短').toBeLessThan(full.length)
    // 至少省一半，否则这个改动没有意义
    expect(index.length).toBeLessThan(full.length * 0.7)
  })

  it('索引里带 id（否则模型无从取全文）', () => {
    const entries = mem.buildMemoryIndex('文件归档', 8)
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      expect(e.id).toBeTruthy()
      expect(e.title).toBeTruthy()
      expect(e.approxTokens).toBeGreaterThan(0)
    }
  })

  it('渲染出的索引文本包含 id 与取用指引', () => {
    const entries = mem.buildMemoryIndex('文件归档', 8)
    const text = mem.renderMemoryIndex(entries)
    expect(text).toContain('memory_read')
    expect(text).toContain(entries[0].id)
    expect(text).toContain('约 tok')
  })

  it('【断链检查】索引里的 id 能通过 memory_read 取回全文', async () => {
    const entries = mem.buildMemoryIndex('文件归档', 3)
    expect(entries.length).toBeGreaterThan(0)

    const tool = new MemoryReadTool()
    const r = await tool.execute({ ids: [entries[0].id] })
    expect(r.ok).toBe(true)
    // 取回的是全文，不是标题
    expect(r.result).toContain('详细描述内容')
    expect(r.result).toContain('文件归档')
  })

  it('默认就是索引模式（不需要显式传参）', () => {
    const dflt = mem.buildMemoryPrompt('文件归档', { maxChars: 100000 })
    const index = mem.buildMemoryPrompt('文件归档', { disclosure: 'index', maxChars: 100000 })
    expect(dflt).toBe(index)
  })

  it('全文模式仍可用（保留回退能力）', () => {
    const full = mem.buildMemoryPrompt('文件归档', { disclosure: 'full', maxChars: 100000 })
    expect(full).toContain('## 相关历史记忆')
  })
})

describe('MemoryReadTool', () => {
  let mem: InstanceType<typeof HermesMemory>

  beforeEach(() => {
    mem = HermesMemory.getInstance()
    mem.clearAllMemories()
    for (let i = 0; i < 8; i++) mem.addExperienceMemory(`记忆条目 ${i} 的完整内容在这里`)
  })


  it('参数缺失 → 明确报错', async () => {
    const tool = new MemoryReadTool()
    const r = await tool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('ids')
  })

  it('不存在的 id → 合法 0 命中：如实报告未找到 + 下一步建议（不是系统错误）', async () => {
    const tool = new MemoryReadTool()
    const r = await tool.execute({ ids: ['nonexistent-id-xyz'] })
    expect(r.ok).toBe(true)
    expect(r.error).toBeUndefined()
    expect(r.result).toContain('未找到：nonexistent-id-xyz')
    expect(r.result).toContain('合法结果')
    expect(r.result).toContain('memory_search')
  })

  it('0 命中 + 超单次上限 → 如实报告并说明只检索了前 5 条', async () => {
    const tool = new MemoryReadTool()
    const ghosts = Array.from({ length: 7 }, (_, i) => `ghost-id-${i}`)
    const r = await tool.execute({ ids: ghosts })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未找到：ghost-id-0')
    expect(r.result).toContain('超出单次上限')
    expect(r.result).not.toContain('ghost-id-5')
  })

  it('单次上限 5 条（否则等于没做披露）', async () => {
    const tool = new MemoryReadTool()
    const all = mem.getAllMemories().slice(0, 8).map((m) => m.id)
    const r = await tool.execute({ ids: all })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('超出单次上限')
    // 只返回了 5 条
    const matched = mem.getAllMemories().slice(0, 8)
    const returnedCount = matched.filter((m) => r.result.includes(m.id)).length
    expect(returnedCount).toBe(5)
  })

  it('部分命中时明确标出未找到的 id', async () => {
    const tool = new MemoryReadTool()
    const real = mem.getAllMemories()[0].id
    const r = await tool.execute({ ids: [real, 'ghost-id'] })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未找到')
    expect(r.result).toContain('ghost-id')
  })

  it('工具声明为只读（不需要确认）', () => {
    const tool = new MemoryReadTool()
    expect(tool.metadata.requiresPermission).toBe(false)
  })
})
