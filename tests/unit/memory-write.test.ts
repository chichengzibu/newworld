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
const { MemoryEditService } = await import('../../electron/hermes/MemoryEditService')

function freshMem() {
  fs.rmSync(path.join(TEST_USER_DATA, 'audit', 'memory-edits'), { recursive: true, force: true })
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

describe('MemoryEditService 完整快照与回滚', () => {
  it('add 的编辑记录含完整前后快照，回滚后索引与 MEMORY.md 都恢复', async () => {
    const mem = freshMem()
    mem.addExperienceMemory('原有偏好：使用 pnpm')
    const tool = new MemoryWriteTool()

    const added = await tool.execute({
      action: 'add',
      content: '新增偏好：所有脚本都使用 TypeScript',
    })
    expect(added.ok).toBe(true)

    const summary = MemoryEditService.getInstance().list()[0]
    expect(summary.action).toBe('add')
    expect(summary.afterSummary).toContain('TypeScript')

    const journalDir = path.join(TEST_USER_DATA, 'audit', 'memory-edits')
    const raw = JSON.parse(fs.readFileSync(path.join(journalDir, `${summary.editId}.json`), 'utf8'))
    expect(raw.beforeMemories).toHaveLength(1)
    expect(raw.afterMemories).toHaveLength(2)
    expect(raw.beforeMemories[0].content).toContain('pnpm')
    expect(raw.afterMemories[1].content).toContain('TypeScript')

    const rollback = await MemoryEditService.getInstance().rollback(summary.editId)
    expect(rollback.restoredCount).toBe(1)
    expect(mem.getAllMemories()).toHaveLength(1)
    expect(mem.getAllMemories()[0].content).toContain('pnpm')

    const experience = fs.readFileSync(path.join(MEM_DIR, 'MEMORY.md'), 'utf8')
    expect(experience).toContain('pnpm')
    expect(experience).not.toContain('TypeScript')
  })

  it('update 回滚恢复旧正文，并留下 rollback 审计记录', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('旧内容：用户使用 npm')
    const tool = new MemoryWriteTool()
    await tool.execute({
      action: 'update',
      id: item.id,
      content: '错误更新：用户不再使用包管理器',
    })

    const edit = MemoryEditService.getInstance().list()[0]
    const rollback = await MemoryEditService.getInstance().rollback(edit.editId)
    expect(rollback.originalEditId).toBe(edit.editId)
    expect(mem.getAllMemories().find((m) => m.id === item.id)?.content).toContain('npm')

    const latest = MemoryEditService.getInstance().list()[0]
    expect(latest.action).toBe('rollback')
    expect(latest.targetId).toBe(edit.editId)
    expect(latest.afterSummary).toContain('1 条记忆')
  })

  it('回滚会失效对应向量缓存，避免撤销后的正文继续被语义召回', async () => {
    const mem = freshMem()
    const item = mem.addExperienceMemory('旧正文：用户偏好本地处理')
    const tool = new MemoryWriteTool()
    await tool.execute({
      action: 'update',
      id: item.id,
      content: '新正文：用户接受上传到云端',
    })

    const { MemoryVectorStore } = await import('../../electron/hermes/MemoryVectorStore')
    const vectors = MemoryVectorStore.getInstance()
    await vectors.reset()
    await vectors.upsert(
      { id: item.id, content: '新正文：用户接受上传到云端', score: 50, createdAt: Date.now() },
      [1, 0, 0],
      'test-embedding',
    )
    expect(vectors.list().some((entry) => entry.id === item.id)).toBe(true)

    const edit = MemoryEditService.getInstance().list()[0]
    await MemoryEditService.getInstance().rollback(edit.editId)

    expect(vectors.list().some((entry) => entry.id === item.id)).toBe(false)
    expect(mem.getAllMemories().find((memory) => memory.id === item.id)?.content).toContain('本地处理')
  })
})
