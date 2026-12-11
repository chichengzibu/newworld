/**
 * New World - LearningSignalCoordinator 聚焦单测 (P1-10 ChatManager 拆分)
 *
 * 学习信号簇自 ChatManager 拆出后, 本文件独立覆盖协调器的四个写入边界:
 * LLM 记忆提炼降级 (M4.9)、技能反哺记忆的确定性 id 与失败静默、
 * 任务类别归一口径 (M4-D)、agent loop 轨迹观察与工具/技能级效果反馈
 * (M4-B, 含异常吞噬不阻塞主流程红线)。
 * 单例依赖全部按 chat-checkpoint-wiring 同款配方 vi.mock 成可断言替身。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'node:crypto'

const state = vi.hoisted(() => ({
  distillResult: [] as Array<{ content: string; importance: number; kind: 'preference' | 'fact' | 'procedure' | 'correction' }>,
  distillError: null as Error | null,
  skillMemory: null as { content: string; importance: number } | null,
  skillMemoryError: null as Error | null,
  storeCalls: [] as Array<Record<string, unknown>>,
  storeError: null as Error | null,
  observations: [] as unknown[][],
  observeError: null as Error | null,
  trackerRecords: [] as Array<Record<string, unknown>>,
}))

vi.mock('../../electron/hermes/HermesAdapter', () => ({
  RECALL_CHAT_MIN_SCORE: 0.1,
  HermesAdapter: {
    getInstance: () => ({
      store: async (entry: Record<string, unknown>) => {
        if (state.storeError) throw state.storeError
        state.storeCalls.push(entry)
      },
      recall: async () => [],
    }),
  },
}))

vi.mock('../../electron/hermes/MemoryDistiller', () => ({
  MemoryDistiller: {
    getInstance: () => ({
      distill: async () => {
        if (state.distillError) throw state.distillError
        return state.distillResult
      },
      buildSkillMemory: (proposal: { name: string }) => {
        if (state.skillMemoryError) throw state.skillMemoryError
        return state.skillMemory ?? { content: `skill:${proposal.name}`, importance: 3 }
      },
    }),
  },
}))

vi.mock('../../electron/learning/SelfLearner', () => ({
  SelfLearner: {
    getInstance: () => ({
      observeExecution: (...args: unknown[]) => {
        if (state.observeError) throw state.observeError
        state.observations.push(args)
      },
    }),
  },
}))

vi.mock('../../electron/learning/SkillEffectivenessTracker', () => ({
  SkillEffectivenessTracker: {
    getInstance: () => ({
      record: (rec: Record<string, unknown>) => { state.trackerRecords.push(rec) },
    }),
  },
}))

import { LearningSignalCoordinator } from '../../electron/chat/LearningSignalCoordinator'
import type { AgentDispatchResult } from '../../electron/chat/ChatManager'
import type { LogManager } from '../../electron/core/LogManager'

const logs: Array<{ level: string; args: unknown[] }> = []
const logStub = {
  info: (...args: unknown[]) => { logs.push({ level: 'info', args }) },
  warn: (...args: unknown[]) => { logs.push({ level: 'warn', args }) },
  error: (...args: unknown[]) => { logs.push({ level: 'error', args }) },
  debug: (...args: unknown[]) => { logs.push({ level: 'debug', args }) },
} as unknown as LogManager

const coordinator = new LearningSignalCoordinator({ log: logStub })

function warnTexts(): string[] {
  return logs.filter((l) => l.level === 'warn').map((l) => String(l.args[0]))
}

function dispatchResult(overrides: Partial<AgentDispatchResult> = {}): AgentDispatchResult {
  return { handled: true, ...overrides }
}

beforeEach(() => {
  state.distillResult = []
  state.distillError = null
  state.skillMemory = null
  state.skillMemoryError = null
  state.storeCalls = []
  state.storeError = null
  state.observations = []
  state.observeError = null
  state.trackerRecords = []
  logs.length = 0
})

describe('LearningSignalCoordinator: distillMemories (M4.9)', () => {
  it('模型可用时原样返回结构化结论', async () => {
    state.distillResult = [{ content: '用户偏好简洁回复', importance: 4, kind: 'preference' }]
    const result = await coordinator.distillMemories('帮我回短一点', '好的')
    expect(result).toEqual(state.distillResult)
  })

  it('提炼异常时降级为空数组并按原口径告警', async () => {
    state.distillError = new Error('timeout')
    const result = await coordinator.distillMemories('a', 'b')
    expect(result).toEqual([])
    expect(warnTexts().some((t) => t.includes('[ChatManager] 记忆提炼异常，降级为正则门控'))).toBe(true)
  })
})

describe('LearningSignalCoordinator: recordSkillToMemory', () => {
  it('以确定性 id (skill- + sha256 前 16 位) 反哺记忆库', async () => {
    state.skillMemory = { content: '固化周报排版流程', importance: 5 }
    await coordinator.recordSkillToMemory({
      name: '周报排版',
      description: 'd',
      triggerCondition: 't',
      keywords: ['周报'],
    })
    expect(state.storeCalls).toHaveLength(1)
    const entry = state.storeCalls[0]
    const expectedId = `skill-${createHash('sha256').update(`skill|周报排版|固化周报排版流程`).digest('hex').slice(0, 16)}`
    expect(entry.id).toBe(expectedId)
    expect(entry.content).toBe('固化周报排版流程')
    expect(entry.score).toBe(5)
    expect(typeof entry.createdAt).toBe('number')
    expect(logs.some((l) => l.level === 'info' && String(l.args[0]).includes('[ChatManager] 技能已反哺记忆库'))).toBe(true)
  })

  it('提炼或入库失败只告警, 不向调用方抛出', async () => {
    state.storeError = new Error('disk full')
    await expect(coordinator.recordSkillToMemory({
      name: 'S', description: 'd', triggerCondition: 't', keywords: [],
    })).resolves.toBeUndefined()
    expect(warnTexts().some((t) => t.includes('[ChatManager] 技能反哺记忆失败（不影响技能保存）'))).toBe(true)

    logs.length = 0
    state.storeError = null
    state.skillMemoryError = new Error('no model')
    await expect(coordinator.recordSkillToMemory({
      name: 'S2', description: 'd', triggerCondition: 't', keywords: [],
    })).resolves.toBeUndefined()
    expect(state.storeCalls).toHaveLength(0)
    expect(warnTexts().some((t) => t.includes('[ChatManager] 技能反哺记忆失败（不影响技能保存）'))).toBe(true)
  })
})

describe('LearningSignalCoordinator: normalizeTaskCategory (M4-D)', () => {
  it('与 SelfLearner 共用同一归一口径 (小写/去标点/空白折叠)', () => {
    expect(coordinator.normalizeTaskCategory('  整理, 文件! ')).toBe('整理 文件')
    expect(coordinator.normalizeTaskCategory('')).toBe('')
  })
})

describe('LearningSignalCoordinator: recordAgentOutcome (M4-B)', () => {
  it('全成功 run: outcome=ok, 轨迹观察 + 工具级与技能级反馈齐备', () => {
    coordinator.recordAgentOutcome('conv-1', '整理 文件', dispatchResult({
      runId: 'run-1',
      toolCalls: [{ name: 'Bash', ok: true, durationMs: 10 }],
      appliedSkills: ['skill-a'],
    }))
    expect(state.observations).toHaveLength(1)
    const [instruction, calls, outcome, opts] = state.observations[0] as [
      string,
      Array<{ name: string; ok: boolean; durationMs: number }>,
      string,
      Record<string, unknown>,
    ]
    expect(instruction).toBe('整理 文件')
    expect(calls).toEqual([{ name: 'Bash', ok: true, durationMs: 10 }])
    expect(outcome).toBe('ok')
    expect(opts).toMatchObject({ trajectoryId: 'run-1', toolsUsed: ['Bash'], source: 'agent_loop' })
    expect(opts.failure).toBeUndefined()

    const toolRec = state.trackerRecords.find((r) => r.unitType === 'tool')
    expect(toolRec).toMatchObject({ skillName: 'Bash', success: true, conversationId: 'conv-1' })
    const skillRec = state.trackerRecords.find((r) => r.unitType === 'skill')
    expect(skillRec).toMatchObject({ skillName: 'skill-a', success: true, category: '整理 文件' })
  })

  it('部分失败: outcome=partial 且 failure 带失败步骤索引与分类', () => {
    coordinator.recordAgentOutcome('conv-2', '任务', dispatchResult({
      runId: 'run-2',
      toolCalls: [
        { name: 'Read', ok: true, durationMs: 5 },
        { name: 'Bash', ok: false, durationMs: 7 },
      ],
    }))
    const [, , outcome, opts] = state.observations[0] as [string, unknown[], string, Record<string, unknown>]
    expect(outcome).toBe('partial')
    const failure = opts.failure as { stepIndex: number } & Record<string, unknown>
    expect(failure.stepIndex).toBe(1)
    expect(Object.keys(failure).length).toBeGreaterThan(1)
    expect(state.trackerRecords.filter((r) => r.unitType === 'tool')).toHaveLength(2)
  })

  it('全部失败: outcome=fail', () => {
    coordinator.recordAgentOutcome('conv-3', '任务', dispatchResult({
      runId: 'run-3',
      toolCalls: [{ name: 'Bash', ok: false, durationMs: 7 }],
    }))
    const [, , outcome] = state.observations[0] as [string, unknown[], string]
    expect(outcome).toBe('fail')
  })

  it('无工具调用的纯对话 run: outcome=ok 且不产生工具级反馈', () => {
    coordinator.recordAgentOutcome('conv-4', '聊天', dispatchResult({ runId: 'run-4' }))
    const [, , outcome] = state.observations[0] as [string, unknown[], string]
    expect(outcome).toBe('ok')
    expect(state.trackerRecords).toHaveLength(0)
  })

  it('appliedSkills 为空时不产生技能级反馈', () => {
    coordinator.recordAgentOutcome('conv-5', '任务', dispatchResult({
      runId: 'run-5',
      toolCalls: [{ name: 'Bash', ok: true, durationMs: 1 }],
    }))
    expect(state.trackerRecords.every((r) => r.unitType === 'tool')).toBe(true)
  })

  it('观察端抛错被吞掉, 不阻塞主流程 (红线)', () => {
    state.observeError = new Error('boom')
    expect(() => coordinator.recordAgentOutcome('conv-6', '任务', dispatchResult({
      runId: 'run-6',
      toolCalls: [{ name: 'Bash', ok: true, durationMs: 1 }],
    }))).not.toThrow()
    expect(warnTexts().some((t) => t.includes('[ChatManager] recordAgentOutcome 失败(不阻塞)'))).toBe(true)
  })
})