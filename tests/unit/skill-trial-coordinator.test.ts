/**
 * New World - SkillTrialCoordinator 聚焦单测 (P1-10 ChatManager 拆分)
 *
 * 技能效用对照实验接线自 ChatManager 拆出后, 本文件独立覆盖此前无直接
 * 单测的协调器接线面:
 *   - 试验模型选择: 沿用最后有效 provider / 回退最近更新的可用 provider /
 *     无 provider 与无绑定模型两条明确报错 (M4-E)
 *   - 变体执行: 新会话 + suppressedSkills 下传 + finally 清理会话
 *   - 裁判门禁 (M4-V): 门禁不放行裁判一次都不被构造; 放行才 createPairwiseJudge;
 *     未请求裁判则连状态都不提; repeats 封顶 5
 * SkillTrial / RunJudge / JudgeTrust / LlmConfigStore 全部替身化, 不联网不调模型。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const state = vi.hoisted(() => ({
  active: null as { defaultModel?: string; provider?: unknown } | null,
  verdict: null as { trusted: boolean; model: string; basis?: string; reasons: string[] } | null,
  trustCalls: [] as string[],
  trialCalls: [] as Array<{ skillId: string; tasks: unknown[]; executor: unknown; opts: Record<string, unknown> }>,
  judgeCreated: [] as unknown[],
}))

vi.mock('../../electron/learning/SkillTrial', () => ({
  runSkillTrial: async (skillId: string, tasks: unknown[], executor: unknown, opts: Record<string, unknown>) => {
    state.trialCalls.push({ skillId, tasks, executor, opts })
    return { stub: true }
  },
}))

vi.mock('../../electron/learning/RunJudge', () => ({
  createPairwiseJudge: (cfg: unknown) => {
    state.judgeCreated.push(cfg)
    return async () => ({ winner: 'a' as const })
  },
}))

vi.mock('../../electron/learning/JudgeTrust', () => ({
  evaluateJudgeTrust: (model: string) => {
    state.trustCalls.push(model)
    return state.verdict
  },
  toJudgeGate: (v: { trusted: boolean; basis?: string; reasons: string[] }) => ({
    trusted: v.trusted,
    reason: v.trusted ? (v.basis ?? '') : v.reasons.join('；'),
  }),
}))

vi.mock('../../electron/llm/LlmConfigStore', () => ({
  LlmConfigStore: {
    getInstance: () => ({ getActive: () => state.active }),
  },
}))

import { SkillTrialCoordinator } from '../../electron/chat/SkillTrialCoordinator'
import type { AgentDispatchResult } from '../../electron/chat/ChatManager'

interface FakeProvider {
  id: string
  enabled: boolean
  defaultModel?: string
  models?: Array<{ id: string; disabled?: boolean }>
  updatedAt?: number
}

function makeConfig(overrides: Partial<{
  lastProviderId: string | null
  lastModel: string | null
}> = {}) {
  const calls: Array<Record<string, unknown>> = []
  let convSeq = 0
  return {
    calls,
    addMessage: (conversationId: string, message: Record<string, unknown>) => {
      calls.push({ op: 'addMessage', conversationId, message })
      return message
    },
    createConversation: (data?: Record<string, unknown>) => {
      convSeq += 1
      calls.push({ op: 'createConversation', data })
      return { id: `conv-${convSeq}` }
    },
    deleteConversation: (id: string) => {
      calls.push({ op: 'deleteConversation', id })
    },
    getLastProvider: () => overrides.lastProviderId ?? null,
    getLastModel: () => overrides.lastModel ?? null,
  }
}

function makeModelManager(providers: FakeProvider[]) {
  return {
    getProvider: (id: string) => providers.find((p) => p.id === id),
    getEnabledProviders: () => providers.filter((p) => p.enabled),
  }
}

function makeCoordinator(config: ReturnType<typeof makeConfig>, modelManager: ReturnType<typeof makeModelManager>) {
  const dispatchCalls: Array<{ conversationId: string; content: string; contextKind?: string; suppressedSkills?: string[] }> = []
  const coordinator = new SkillTrialCoordinator({
    getConfig: () => config as never,
    getModelManager: () => modelManager as never,
    dispatchToAgent: async (conversationId: string, content: string, contextKind?: string, suppressedSkills?: string[]) => {
      dispatchCalls.push({ conversationId, content, contextKind, suppressedSkills })
      return { handled: true, content: '答案', toolCalls: [{ name: 'Bash', ok: true, durationMs: 1 }] } as AgentDispatchResult
    },
  })
  return { coordinator, dispatchCalls }
}

const task = { id: 't1', instruction: '整理文件' }

beforeEach(() => {
  state.active = null
  state.verdict = null
  state.trustCalls = []
  state.trialCalls = []
  state.judgeCreated = []
})

describe('SkillTrialCoordinator: 试验模型选择 (M4-E)', () => {
  it('沿用最后有效 provider 与最后模型', async () => {
    const config = makeConfig({ lastProviderId: 'p1', lastModel: 'm1' })
    const { coordinator } = makeCoordinator(config, makeModelManager([
      { id: 'p1', enabled: true, models: [{ id: 'm1' }, { id: 'm2', disabled: true }] },
    ]))
    await coordinator.runSkillUtilityTrial('s1', [task])
    const executor = state.trialCalls[0].executor as (t: typeof task, o: { suppressedSkills: string[] }) => Promise<unknown>
    await executor(task, { suppressedSkills: [] })
    const created = config.calls.find((c) => c.op === 'createConversation')
    expect(created?.data).toMatchObject({ title: '技能验证:s1', providerId: 'p1', modelId: 'm1' })
  })

  it('最后 provider 失效时回退最近更新的可用 provider', async () => {
    const config = makeConfig({ lastProviderId: 'old' })
    const { coordinator } = makeCoordinator(config, makeModelManager([
      { id: 'a', enabled: true, updatedAt: 1 },
      { id: 'b', enabled: true, defaultModel: 'mb', updatedAt: 2 },
    ]))
    await coordinator.runSkillUtilityTrial('s1', [task])
    const executor = state.trialCalls[0].executor as (t: typeof task, o: { suppressedSkills: string[] }) => Promise<unknown>
    await executor(task, { suppressedSkills: [] })
    const created = config.calls.find((c) => c.op === 'createConversation')
    expect(created?.data).toMatchObject({ providerId: 'b', modelId: 'mb' })
  })

  it('没有启用的 provider 时明确报错', async () => {
    const config = makeConfig({ lastProviderId: null })
    const { coordinator } = makeCoordinator(config, makeModelManager([]))
    await expect(coordinator.runSkillUtilityTrial('s1', [task]))
      .rejects.toThrow('没有启用的模型 provider，无法运行技能对照实验')
  })

  it('启用了 provider 但没有绑定模型时明确报错', async () => {
    const config = makeConfig({ lastProviderId: null })
    const { coordinator } = makeCoordinator(config, makeModelManager([
      { id: 'a', enabled: true },
    ]))
    await expect(coordinator.runSkillUtilityTrial('s1', [task]))
      .rejects.toThrow('已启用的模型 provider 没有绑定模型，无法运行技能对照实验')
  })
})

describe('SkillTrialCoordinator: 变体执行 (M4-E)', () => {
  it('executor 建新会话 → 下传 suppressedSkills → finally 清理会话', async () => {
    const config = makeConfig({ lastProviderId: 'p1', lastModel: 'm1' })
    const { coordinator, dispatchCalls } = makeCoordinator(config, makeModelManager([
      { id: 'p1', enabled: true, models: [{ id: 'm1' }] },
    ]))
    await coordinator.runSkillUtilityTrial('s1', [task])
    const captured = state.trialCalls[0]
    expect(captured.skillId).toBe('s1')
    const executor = captured.executor as (t: typeof task, o: { suppressedSkills: string[] }) => Promise<unknown>
    const run = await executor(task, { suppressedSkills: ['skill-x'] })
    expect(run).toMatchObject({
      instruction: '整理文件',
      answer: '答案',
      toolsUsed: ['Bash'],
      hadToolFailure: false,
      hadError: false,
      producedAnswer: true,
    })
    expect(dispatchCalls).toHaveLength(1)
    expect(dispatchCalls[0]).toMatchObject({ conversationId: 'conv-1', content: '整理文件', contextKind: 'ui', suppressedSkills: ['skill-x'] })
    expect(config.calls.some((c) => c.op === 'addMessage')).toBe(true)
    expect(config.calls.some((c) => c.op === 'deleteConversation' && c.id === 'conv-1')).toBe(true)
  })

  it('repeats 封顶 5, 非法值不生效', async () => {
    const config = makeConfig({ lastProviderId: 'p1', lastModel: 'm1' })
    const { coordinator } = makeCoordinator(config, makeModelManager([
      { id: 'p1', enabled: true, models: [{ id: 'm1' }] },
    ]))
    await coordinator.runSkillUtilityTrial('s1', [task], { repeats: 99 })
    expect(state.trialCalls[0].opts.repeats).toBe(5)
    await coordinator.runSkillUtilityTrial('s1', [task], { repeats: 3 })
    expect(state.trialCalls[1].opts.repeats).toBe(3)
    await coordinator.runSkillUtilityTrial('s1', [task], { repeats: Number.NaN })
    expect(state.trialCalls[2].opts.repeats).toBeUndefined()
  })
})

describe('SkillTrialCoordinator: 裁判门禁 (M4-V)', () => {
  const provider = [{ id: 'p1', enabled: true, models: [{ id: 'm1' }] }]

  it('未请求裁判时连门禁状态都不提', async () => {
    const { coordinator } = makeCoordinator(makeConfig({ lastProviderId: 'p1', lastModel: 'm1' }), makeModelManager(provider))
    await coordinator.runSkillUtilityTrial('s1', [task])
    const opts = state.trialCalls[0].opts
    expect('pairwiseGate' in opts).toBe(false)
    expect('pairwiseJudge' in opts).toBe(false)
    expect(state.trustCalls).toHaveLength(0)
  })

  it('门禁不放行 → 裁判不被构造, 结果写明原因', async () => {
    state.active = { defaultModel: 'm1', provider: { id: 'p1' } }
    state.verdict = { trusted: false, model: 'm1', reasons: ['κ=0.411 低于门槛', '改口率 67.9% 高于门槛'] }
    const { coordinator } = makeCoordinator(makeConfig({ lastProviderId: 'p1', lastModel: 'm1' }), makeModelManager(provider))
    await coordinator.runSkillUtilityTrial('s1', [task], { enableJudge: true })
    const opts = state.trialCalls[0].opts
    expect(state.judgeCreated).toHaveLength(0)
    expect(opts.pairwiseJudge).toBeUndefined()
    expect(opts.pairwiseGate).toMatchObject({ trusted: false, reason: 'κ=0.411 低于门槛；改口率 67.9% 高于门槛' })
    expect(state.trustCalls).toEqual(['m1'])
  })

  it('门禁放行 → 构造裁判并带上门禁结果', async () => {
    state.active = { defaultModel: 'm1', provider: { id: 'p1' } }
    state.verdict = { trusted: true, model: 'm1', basis: 'κ=0.72,n=220', reasons: [] }
    const { coordinator } = makeCoordinator(makeConfig({ lastProviderId: 'p1', lastModel: 'm1' }), makeModelManager(provider))
    await coordinator.runSkillUtilityTrial('s1', [task], { enableJudge: true })
    const opts = state.trialCalls[0].opts
    expect(state.judgeCreated).toHaveLength(1)
    expect(state.judgeCreated[0]).toMatchObject({ model: 'm1' })
    expect(opts.pairwiseJudge).toBeDefined()
    expect(opts.pairwiseGate).toMatchObject({ trusted: true, reason: 'κ=0.72,n=220' })
  })

  it('没有可用 LLM provider 时门禁如实说明', async () => {
    state.active = null
    const { coordinator } = makeCoordinator(makeConfig({ lastProviderId: 'p1', lastModel: 'm1' }), makeModelManager(provider))
    await coordinator.runSkillUtilityTrial('s1', [task], { enableJudge: true })
    const opts = state.trialCalls[0].opts
    expect(opts.pairwiseGate).toMatchObject({
      trusted: false,
      reason: '没有可用的 LLM provider —— 无法构造裁判,也没有可查的校准记录',
    })
    expect(state.judgeCreated).toHaveLength(0)
  })
})

describe('SkillTrialCoordinator: getJudgeTrust (M4-V)', () => {
  it('没有启用 provider 时如实返回不可用', () => {
    state.active = null
    const { coordinator } = makeCoordinator(makeConfig(), makeModelManager([]))
    expect(coordinator.getJudgeTrust()).toEqual({
      trusted: false,
      model: '',
      reason: '没有启用任何 LLM provider —— 无法构造裁判',
    })
  })

  it('门禁通过时返回 basis 作为原因', () => {
    state.active = { defaultModel: 'm1', provider: { id: 'p1' } }
    state.verdict = { trusted: true, model: 'm1', basis: 'κ=0.72,n=220', reasons: [] }
    const { coordinator } = makeCoordinator(makeConfig(), makeModelManager([]))
    expect(coordinator.getJudgeTrust()).toEqual({
      trusted: true,
      model: 'm1',
      reason: 'κ=0.72,n=220',
      basis: 'κ=0.72,n=220',
    })
  })

  it('门禁不通过时拼接全部原因', () => {
    state.active = { defaultModel: 'm1', provider: { id: 'p1' } }
    state.verdict = { trusted: false, model: 'm1', reasons: ['κ 低', '改口率高'] }
    const { coordinator } = makeCoordinator(makeConfig(), makeModelManager([]))
    const trust = coordinator.getJudgeTrust()
    expect(trust.trusted).toBe(false)
    expect(trust.reason).toBe('κ 低；改口率高')
    expect(trust.basis).toBeUndefined()
  })
})