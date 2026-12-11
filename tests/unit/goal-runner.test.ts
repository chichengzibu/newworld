/**
 * v4.9 /goal 目标持续推进 · 守卫
 * ═══════════════════════════════════════════════════════════════
 * 【这个能力解决什么】
 * 单次 run 的 maxIter=10 是"防跑偏"的上界，但它表达不了「目标达成」——
 * 用户要的是"给个目标，AI 一直做到完成"。GoalRunner 在 run 之外串多批：
 *   达成 → 停；未达成 → 把进展喂进下一批继续；批数/预算耗尽 → 如实说未完成。
 *
 * 【本守卫锁住的契约】
 *   A. 达成即停（不白跑多余批次）
 *   B. 未达成继续，且下一批能看到上一批进展（不是从零重来）
 *   C. 批数耗尽 → achieved:false + reason（绝不谎称完成）
 *   D. 预算耗尽 → 立即停，不超支
 *   E. 模型判定不可用 → 按未达成处理（不猜成功）
 *   F. 每批 run 的 token 正确累计
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── 打桩：LlmClient.complete 由各用例控制（用于"目标达成判定"） ──
const completeMock = vi.fn()
vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: {
    getInstance: () => ({ complete: completeMock }),
  },
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

// ── 打桩: 用户画像归纳(hermes/UserProfile.currentUserProfileSection), 由用例控制 ──
const profileSectionMock = vi.hoisted(() => vi.fn(() => ''))
vi.mock('../../electron/hermes/UserProfile', () => ({
  currentUserProfileSection: () => profileSectionMock(),
}))

import { GoalRunner } from '../../electron/agent/GoalRunner'

/** 造一个假的 brain：run 的返回值由队列驱动 */
function fakeBrain(results: Array<{ content: string; iterations?: number; totalTokens?: number } | Error>) {
  let i = 0
  return {
    run: vi.fn(async () => {
      const r = results[Math.min(i, results.length - 1)]
      i++
      if (r instanceof Error) throw r
      return {
        runId: `run_${i}`,
        content: r.content,
        iterations: r.iterations ?? 1,
        totalDurationMs: 10,
        totalTokens: r.totalTokens ?? 100,
        promptTokens: 50,
        completionTokens: 50,
        reasoningTokens: 0,
        model: 'm',
        toolCalls: [],
        appliedSkills: [],
      }
    }),
  } as unknown as import('../../electron/agent/LlmAgentBrain').LlmAgentBrain
}

const verdict = (done: boolean, reason = '') =>
  ({ ok: true, content: JSON.stringify({ done, reason }), model: 'm', durationMs: 1 })

beforeEach(() => {
  completeMock.mockReset()
  profileSectionMock.mockReset()
  profileSectionMock.mockReturnValue('')
})

describe('v4.9 GoalRunner', () => {
  it('A. 判定达成 → 只跑 1 批就停，achieved=true', async () => {
    completeMock.mockResolvedValue(verdict(true, '文件已生成'))
    const brain = fakeBrain([{ content: '已完成' }])
    const r = await new GoalRunner(brain).run({ goal: '生成报告' })

    expect(r.achieved).toBe(true)
    expect(r.batches).toBe(1)
    expect((brain as any).run).toHaveBeenCalledTimes(1)
  })

  it('B. 未达成 → 继续下一批，且下一批能看到上一批进展', async () => {
    completeMock
      .mockResolvedValueOnce(verdict(false, '还差收尾'))
      .mockResolvedValueOnce(verdict(true, '完成了'))

    const brain = fakeBrain([
      { content: '第一批做了 A' },
      { content: '第二批做了 B' },
    ])
    const r = await new GoalRunner(brain).run({ goal: '大工程' })

    expect(r.achieved).toBe(true)
    expect(r.batches).toBe(2)
    // 第二批的 prompt 必须包含第一批的产出（不是从零重来）
    const secondPrompt = (brain as any).run.mock.calls[1][0] as string
    expect(secondPrompt).toContain('第一批做了 A')
    expect(secondPrompt).toContain('已有进展')
  })

  it('C. 批数耗尽 → achieved=false + reason（绝不谎称完成）', async () => {
    completeMock.mockResolvedValue(verdict(false, '还没完'))
    const brain = fakeBrain([{ content: '一直在做' }])
    const r = await new GoalRunner(brain).run({ goal: '永远做不完的事', maxBatches: 3 })

    expect(r.achieved).toBe(false)
    expect(r.batches).toBe(3)
    expect(r.reason).toContain('最大批数')
    expect((brain as any).run).toHaveBeenCalledTimes(3)
  })

  it('D. 预算耗尽 → 立即停，不超支', async () => {
    completeMock.mockResolvedValue(verdict(false, '继续'))
    const brain = fakeBrain([{ content: 'x', totalTokens: 600 }])
    const r = await new GoalRunner(brain).run({ goal: 'g', maxTotalTokens: 1000 })

    expect(r.achieved).toBe(false)
    expect(r.reason).toContain('预算')
    // 第一批就烧到 600，第二批下发 400 的剩余额度
    expect(r.batches).toBeGreaterThanOrEqual(1)
  })

  it('E. 判定模型不可用 → 按未达成处理，不猜成功', async () => {
    completeMock.mockResolvedValue({ ok: false, content: '', error: 'no model' })
    const brain = fakeBrain([{ content: 'x' }])
    const r = await new GoalRunner(brain).run({ goal: 'g', maxBatches: 2 })

    expect(r.achieved).toBe(false)
    expect((brain as any).run).toHaveBeenCalledTimes(2)
  })

  it('E2. 判定输出无法解析 → 同样按未达成', async () => {
    completeMock.mockResolvedValue({ ok: true, content: '我觉得差不多了', model: 'm', durationMs: 1 })
    const brain = fakeBrain([{ content: 'x' }])
    const r = await new GoalRunner(brain).run({ goal: 'g', maxBatches: 2 })
    expect(r.achieved).toBe(false)
  })

  it('F. token 跨批正确累计', async () => {
    completeMock
      .mockResolvedValueOnce(verdict(false, '继续'))
      .mockResolvedValueOnce(verdict(true, 'ok'))
    const brain = fakeBrain([
      { content: 'a', totalTokens: 300 },
      { content: 'b', totalTokens: 200 },
    ])
    const r = await new GoalRunner(brain).run({ goal: 'g' })
    expect(r.totalTokens).toBe(500)
  })

  it('G. 单批抛错 → 如实返回失败原因，不假装完成', async () => {
    const brain = fakeBrain([new Error('模型 500')])
    const r = await new GoalRunner(brain).run({ goal: 'g' })
    expect(r.achieved).toBe(false)
    expect(r.reason).toContain('第 1 批执行失败')
  })

  it('H. 事件流按顺序发出（UI 依赖它显示"第 N 批"）', async () => {
    completeMock.mockResolvedValue(verdict(true, 'ok'))
    const brain = fakeBrain([{ content: 'done' }])
    const events: string[] = []
    await new GoalRunner(brain).run({
      goal: 'g',
      onEvent: (ev) => events.push(ev.type),
    })
    expect(events[0]).toBe('batch_start')
    expect(events).toContain('batch_done')
    expect(events).toContain('verdict')
    expect(events[events.length - 1]).toBe('goal_done')
  })

  it('I. 达成判定继承本批 provider/model/config，不回落到全局默认', async () => {
    completeMock.mockResolvedValue(verdict(true, 'ok'))
    const brain = fakeBrain([{ content: 'done' }])
    const config = {
      provider: 'openai-compatible' as const,
      apiKey: 'session-key',
      apiBaseUrl: 'http://127.0.0.1:11434/v1',
    }

    await new GoalRunner(brain).run({
      goal: 'g',
      provider: 'openai-compatible',
      model: 'session-model',
      config,
    })

    expect(completeMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        provider: 'openai-compatible',
        model: 'session-model',
        config,
      }),
    )
  })

  it('J. 用户画像段随 run opts 下发到每批', async () => {
    completeMock.mockResolvedValue(verdict(true, 'ok'))
    profileSectionMock.mockReturnValue('用户画像(自动归纳):\n- 常用模型: m1')
    const brain = fakeBrain([{ content: 'done' }])
    await new GoalRunner(brain).run({ goal: 'g' })
    const calls = (brain.run as unknown as { mock: { calls: Array<[string, Record<string, unknown>]> } }).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][1].userProfileContext).toBe('用户画像(自动归纳):\n- 常用模型: m1')
  })

  it('K. 用户画像归纳抛错 → 降级为空, 目标照常推进', async () => {
    completeMock.mockResolvedValue(verdict(true, 'ok'))
    profileSectionMock.mockImplementation(() => { throw new Error('账本损坏') })
    const brain = fakeBrain([{ content: 'done' }])
    const r = await new GoalRunner(brain).run({ goal: 'g' })
    expect(r.achieved).toBe(true)
    const calls = (brain.run as unknown as { mock: { calls: Array<[string, Record<string, unknown>]> } }).mock.calls
    expect(calls[0][1].userProfileContext).toBeUndefined()
  })
})
