/**
 * HermesAdapter.evolve() 语义归并（长期记忆闭环 v2）—— 适配器级回归
 *
 * 【守的是什么】
 *   · 诚实边界：stub 伪向量下语义归并必须跳过（在噪声上归并 = 随机删记忆），
 *     且词面归并/强化不受影响
 *   · 真 embedding 下换措辞重复被归并：文本层删被并者、保留者加分并 tag 并集、
 *     向量层同步删除
 *   · 新鲜度双锚定：模型不一致 / contentHash 过期 / 文本层已不存在的条目不参与
 *   · 向量层删除失败 fail-soft（文本层纪律优先，与词面归并一致）
 *   · 单轮上限（MAX_SEMANTIC_MERGES_PER_PASS = 5）
 *
 * 【隔离】所有单例依赖（HermesMemory/MemoryVectorStore/EmbeddingService/
 * MemoryFeedback/KeywordRetriever/ConfigStore/LogManager）全部 mock，
 * 不触盘、不联网、不依赖 electron。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'

const harness = vi.hoisted(() => {
  const memories: Array<{
    id: string
    type: 'core' | 'experience' | 'conversation'
    content: string
    timestamp: number
    tags?: string[]
    importance?: number
  }> = []
  const vectorEntries = new Map<
    string,
    { id: string; memory: unknown; vector: number[]; norm: number; ts: number; model?: string; contentHash?: string }
  >()
  const state = {
    activeModel: 'stub-deterministic' as string,
    vectorDeleteShouldThrow: false,
  }
  return { memories, vectorEntries, state }
})

vi.mock('../../electron/hermes/HermesMemory', () => ({
  HermesMemory: {
    getInstance: () => ({
      getAllMemories: () => harness.memories.map((m) => ({ ...m })),
      updateMemory: (id: string, patch: Record<string, unknown>) => {
        const m = harness.memories.find((x) => x.id === id)
        if (!m) return false
        Object.assign(m, patch)
        return true
      },
      removeByIds: (ids: readonly string[]) => {
        const set = new Set(ids)
        const before = harness.memories.length
        const kept = harness.memories.filter((m) => !set.has(m.id))
        harness.memories.length = 0
        harness.memories.push(...kept)
        return before - kept.length
      },
    }),
  },
}))

vi.mock('../../electron/hermes/MemoryVectorStore', async () => {
  const { createHash } = await import('node:crypto')
  return {
    memoryContentFingerprint: (content: string) =>
      createHash('sha256').update(content, 'utf8').digest('hex'),
    MemoryVectorStore: {
      getInstance: () => ({
        entriesSnapshot: () => Array.from(harness.vectorEntries.values()),
        upsert: async () => {},
        delete: async (id: string) => {
          if (harness.state.vectorDeleteShouldThrow) throw new Error('vector store down')
          return harness.vectorEntries.delete(id)
        },
        search: async () => [],
      }),
    },
  }
})

vi.mock('../../electron/hermes/EmbeddingService', () => ({
  EmbeddingService: {
    getInstance: () => ({
      getActiveModelName: () => harness.state.activeModel,
    }),
  },
}))

vi.mock('../../electron/hermes/MemoryFeedback', () => ({
  MemoryFeedback: {
    getInstance: () => ({
      aggregate: () => new Map(),
      stats: () => ({ events: 0, memoriesWithEvidence: 0 }),
      recordRecall: () => {},
      recordExpand: () => {},
    }),
  },
}))

vi.mock('../../electron/hermes/KeywordRetriever', () => ({
  KeywordRetriever: { getInstance: () => ({ search: () => [] }) },
}))

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: { getInstance: () => ({ get: () => undefined, set: () => {} }) },
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
  },
}))

import { HermesAdapter } from '../../electron/hermes/HermesAdapter'
import { MAX_SEMANTIC_MERGES_PER_PASS } from '../../electron/hermes/MemoryConsolidation'

const fingerprint = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')

function seedMemory(
  id: string,
  content: string,
  opts: { importance?: number; timestamp?: number; tags?: string[]; type?: 'core' | 'experience' | 'conversation' } = {},
) {
  harness.memories.push({
    id,
    content,
    importance: opts.importance ?? 50,
    timestamp: opts.timestamp ?? 1000,
    tags: opts.tags,
    type: opts.type ?? 'conversation',
  })
}

function seedVector(
  id: string,
  content: string,
  vector: number[],
  opts: { model?: string; ts?: number; contentHash?: string } = {},
) {
  harness.vectorEntries.set(id, {
    id,
    memory: { id, content },
    vector,
    norm: Math.sqrt(vector.reduce((s, v) => s + v * v, 0)),
    ts: opts.ts ?? 2000,
    model: opts.model ?? 'ollama-nomic',
    contentHash: opts.contentHash === undefined ? fingerprint(content) : opts.contentHash,
  })
}

function makeAdapter() {
  // 构造函数私有（单例纪律）—— 测试用 as any 绕过,依赖已全部 mock
  return new (HermesAdapter as any)()
}

describe('HermesAdapter.evolve 语义归并（v2）', () => {
  beforeEach(() => {
    harness.memories.length = 0
    harness.vectorEntries.clear()
    harness.state.activeModel = 'stub-deterministic'
    harness.state.vectorDeleteShouldThrow = false
  })

  it('stub 伪向量：语义归并跳过（诚实边界），记忆原样保留', async () => {
    harness.state.activeModel = 'stub-deterministic'
    seedMemory('m1', '用户偏好中文回复')
    seedMemory('m2', '用户喜欢用中文交流')
    seedVector('m1', '用户偏好中文回复', [1, 0])
    seedVector('m2', '用户喜欢用中文交流', [1, 0])

    const report = await makeAdapter().evolve()
    expect(report.semanticMerged).toBe(0)
    expect(harness.memories.map((m) => m.id).sort()).toEqual(['m1', 'm2'])
    expect(harness.vectorEntries.size).toBe(2)
  })

  it('真 embedding：换措辞重复被归并 —— 文本层/向量层同步,保留者加分并 tag 并集', async () => {
    harness.state.activeModel = 'ollama-nomic'
    seedMemory('m1', '用户偏好中文回复', { importance: 60, timestamp: 2000, tags: ['preference'] })
    seedMemory('m2', '用户喜欢用中文交流', { importance: 50, timestamp: 1000, tags: ['distilled'] })
    seedVector('m1', '用户偏好中文回复', [1, 0], { ts: 3000 })
    seedVector('m2', '用户喜欢用中文交流', [1, 0], { ts: 2000 })

    const report = await makeAdapter().evolve()
    expect(report.semanticMerged).toBe(1)
    // 被并者从两层消失
    expect(harness.memories.map((m) => m.id)).toEqual(['m1'])
    expect(harness.vectorEntries.has('m2')).toBe(false)
    // 保留者：重要性 60+5、tag 并集
    const kept = harness.memories[0]
    expect(kept.id).toBe('m1')
    expect(kept.importance).toBe(65)
    expect(kept.tags).toEqual(['preference', 'distilled'])
  })

  it('新鲜度锚定：模型不一致 / contentHash 过期 / 文本层缺失的条目不参与', async () => {
    harness.state.activeModel = 'ollama-nomic'
    // 模型不一致
    seedMemory('x1', '用户习惯把文件归档到 D 盘工作区')
    seedMemory('x2', '用户习惯将文件按类型归档到 D 盘')
    seedVector('x1', '用户习惯把文件归档到 D 盘工作区', [1, 0], { model: 'openai-ada' })
    seedVector('x2', '用户习惯将文件按类型归档到 D 盘', [1, 0])
    // contentHash 过期（正文改过未重嵌）
    seedMemory('y1', '用户偏好在下午处理报表')
    seedMemory('y2', '用户倾向下午时段处理报表')
    seedVector('y1', '旧版正文内容不一样', [0, 1])
    seedVector('y2', '用户倾向下午时段处理报表', [0, 1])
    // 文本层已不存在（孤儿向量）
    seedVector('z1', '孤儿向量记忆内容', [1, 0])

    const report = await makeAdapter().evolve()
    expect(report.semanticMerged).toBe(0)
    for (const id of ['x1', 'x2', 'y1', 'y2']) {
      expect(harness.memories.some((m) => m.id === id)).toBe(true)
    }
  })

  it('向量层删除失败 fail-soft：文本层已归并,不抛异常', async () => {
    harness.state.activeModel = 'ollama-nomic'
    harness.state.vectorDeleteShouldThrow = true
    seedMemory('k1', '用户要求回复保持简洁', { importance: 55 })
    seedMemory('k2', '用户要求回复尽量简洁一点', { importance: 45 })
    seedVector('k1', '用户要求回复保持简洁', [1, 0])
    seedVector('k2', '用户要求回复尽量简洁一点', [1, 0])

    const report = await makeAdapter().evolve()
    expect(report.semanticMerged).toBe(1)
    expect(harness.memories.map((m) => m.id)).toEqual(['k1'])
    expect(harness.memories[0].importance).toBe(60)
  })

  it('单轮上限：6 对重复只归并 MAX_SEMANTIC_MERGES_PER_PASS 对', async () => {
    harness.state.activeModel = 'ollama-nomic'
    for (let i = 0; i < MAX_SEMANTIC_MERGES_PER_PASS + 1; i++) {
      seedMemory(`p${i}a`, `用户偏好甲内容编号${i}之一`, { timestamp: 1000 + i })
      seedMemory(`p${i}b`, `用户偏好乙内容编号${i}之一`, { timestamp: 1000 + i })
      seedVector(`p${i}a`, `用户偏好甲内容编号${i}之一`, [1, 0], { ts: 2000 + i })
      seedVector(`p${i}b`, `用户偏好乙内容编号${i}之一`, [1, 0], { ts: 2000 + i })
    }

    const report = await makeAdapter().evolve()
    expect(report.semanticMerged).toBe(MAX_SEMANTIC_MERGES_PER_PASS)
    // 12 条记忆 - 5 条被并 = 7 条保留
    expect(harness.memories.length).toBe(12 - MAX_SEMANTIC_MERGES_PER_PASS)
  })
})
