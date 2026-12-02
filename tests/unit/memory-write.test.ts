/**
 * MemoryWriteTool 测试（记忆自编辑）
 *
 * 【这个工具刻意不加防投毒限制】—— 见 MemoryWriteTool 头部说明。
 * 所以测试要守的不是"能不能越权"，而是：
 *   ① 三种操作（add/update/delete）都能真生效
 *   ② 出错时明确报错，不静默成功（否则模型以为改了其实没改）
 *   ③ 改动真的落到存储（不是只改了内存）
 *   ④ importance 越界会夹紧，不让排序逻辑失真
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

const mockUserData = { value: '' }

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((k: string) => (k === 'userData' ? mockUserData.value : mockUserData.value)),
  },
}))

const { TEST_USER_DATA } = await import('./test-host')
const MEM_DIR = path.join(TEST_USER_DATA, 'hermes-memory')

beforeEach(() => {
  fs.mkdirSync(MEM_DIR, { recursive: true })
  mockUserData.value = TEST_USER_DATA
})

const { HermesMemory } = await import('../../electron/hermes/HermesMemory')
const { MemoryWriteTool } = await import('../../electron/agent/tools/MemoryWriteTool')

function freshMem() {
  const mem = HermesMemory.getInstance()
  mem.clearAllMemories()
  return mem
}

describe('MemoryWriteTool action=add', () => {
  it('新增记忆，返回 id', async () => {
    const mem = freshMem()
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'add', content: '用户偏好用 pnpm 而不是 npm' })

    expect(r.ok).toBe(true)
    expect(r.result).toContain('已新增')
    expect(mem.getAllMemories().some((m) => m.content.includes('pnpm'))).toBe(true)
  })

  it('可同时指定 importance 与 tags', async () => {
    const mem = freshMem()
    const tool = new MemoryWriteTool()
    await tool.execute({
      action: 'add',
      content: '用户要求所有文档用 Markdown 格式',
      importance: 80,
      tags: ['偏好', '文档'],
    })

    const item = mem.getAllMemories().find((m) => m.content.includes('Markdown'))
    expect(item?.importance).toBe(80)
    expect(item?.tags).toEqual(['偏好', '文档'])
  })

  it('缺 content → 明确报错，不创建空记忆', async () => {
    const mem = freshMem()
    const before = mem.getAllMemories().length
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'add' })

    expect(r.ok).toBe(false)
    expect(r.error).toContain('content')
    expect(mem.getAllMemories().length).toBe(before)
  })
})

describe('MemoryWriteTool action=update', () => {
  it('修改内容真生效', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('旧的错误内容：用户喜欢 npm')
    const tool = new MemoryWriteTool()

    const r = await tool.execute({
      action: 'update',
      id: item.id,
      content: '更正：用户偏好 pnpm，不喜欢 npm',
    })

    expect(r.ok).toBe(true)
    const after = mem.getAllMemories().find((m) => m.id === item.id)
    expect(after?.content).toContain('pnpm')
    // 旧句子「旧的错误内容：用户喜欢 npm」应被整条替换
    expect(after?.content).not.toContain('旧的错误内容')
  })

  it('importance 越界会被夹到 0-100', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('测试条目内容')
    const tool = new MemoryWriteTool()

    await tool.execute({ action: 'update', id: item.id, importance: 999 })
    expect(mem.getAllMemories().find((m) => m.id === item.id)?.importance).toBe(100)

    await tool.execute({ action: 'update', id: item.id, importance: -50 })
    expect(mem.getAllMemories().find((m) => m.id === item.id)?.importance).toBe(0)
  })

  it('修改会刷新时间戳（避免被遗忘规则当陈旧条目清掉）', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('待更新的条目内容')
    const oldTs = item.timestamp
    // 等 2ms 确保时间戳能变
    await new Promise((r) => setTimeout(r, 2))

    const tool = new MemoryWriteTool()
    await tool.execute({ action: 'update', id: item.id, content: '更新后的内容' })

    const after = mem.getAllMemories().find((m) => m.id === item.id)
    expect(after!.timestamp).toBeGreaterThan(oldTs)
  })

  it('id 不存在 → 明确报错', async () => {
    freshMem()
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'update', id: 'ghost', content: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不存在')
  })

  it('没给任何可改字段 → 明确报错', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('某条内容')
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'update', id: item.id })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('至少需要')
  })
})

describe('MemoryWriteTool action=delete', () => {
  it('删除真生效', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('这条要被删掉的记忆内容')
    const tool = new MemoryWriteTool()

    const r = await tool.execute({ action: 'delete', id: item.id })
    expect(r.ok).toBe(true)
    expect(mem.getAllMemories().some((m) => m.id === item.id)).toBe(false)
  })

  it('id 不存在 → 明确报错（不静默成功）', async () => {
    freshMem()
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'delete', id: 'nope' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不存在')
  })
})

describe('MemoryWriteTool 边界', () => {
  it('未知 action → 明确报错', async () => {
    freshMem()
    const tool = new MemoryWriteTool()
    const r = await tool.execute({ action: 'destroy' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未知 action')
  })

  it('改动会落盘（不是只改内存）', async () => {
    const mem = freshMem()
    const tool = new MemoryWriteTool()
    await tool.execute({ action: 'add', content: '需要持久化的记忆内容' })

    // HermesMemory 的持久化落点是 MEMORY.md（不是 json）
    const mdPath = path.join(MEM_DIR, 'MEMORY.md')
    expect(fs.existsSync(mdPath), `应存在 ${mdPath}`).toBe(true)
    expect(fs.readFileSync(mdPath, 'utf8')).toContain('需要持久化的记忆内容')
  })

  it('写操作需要确认（不静默改用户记忆）', () => {
    const tool = new MemoryWriteTool()
    expect(tool.metadata.requiresPermission).toBe(true)
  })

  it('读操作不需要确认', async () => {
    const { MemoryReadTool } = await import('../../electron/agent/tools/MemoryReadTool')
    expect(new MemoryReadTool().metadata.requiresPermission).toBe(false)
  })
})
