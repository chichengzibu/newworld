/**
 * New World - UserProfile(长期用户模型 v1/v3)单测
 *
 * 覆盖三层: buildUserProfileStats 纯归纳(状态判定/成功率/耗时/时段/模型/技能/
 * v3 工具/审批/失败码/迭代/字段防御) / renderUserProfileSection 渲染门槛与维度跳行 /
 * currentUserProfileSection 接线(账本采样上限与降级)。
 * AgentRunMetrics 模块全替身, 不触真实账本。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const listRecent = vi.hoisted(() => vi.fn(() => [] as any[]))

vi.mock('../../electron/insight/AgentRunMetrics', () => ({
  AgentRunMetrics: {
    getInstance: () => ({ listRecent }),
  },
}))

import {
  buildUserProfileStats,
  renderUserProfileSection,
  currentUserProfileSection,
  USER_PROFILE_MIN_RUNS,
  USER_PROFILE_SAMPLE_LIMIT,
} from '../../electron/hermes/UserProfile'

const rec = (overrides: any = {}) => ({
  id: 'r1',
  runId: 'run-1',
  source: 'ui',
  conversationId: 'c1',
  startedAt: new Date(2026, 11, 8, 20, 30).getTime(),
  status: 'success',
  iterations: 1,
  toolCallCount: 0,
  toolFailureCount: 0,
  tools: [],
  approvalRequested: 0,
  approvalApproved: 0,
  approvalDenied: 0,
  approvalTimedOut: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  costStatus: 'no-usage',
  appliedSkills: [],
  ...overrides,
})

beforeEach(() => {
  listRecent.mockReset()
  listRecent.mockReturnValue([])
})

describe('UserProfile: 统计归纳', () => {
  it('空账本返回全零统计', () => {
    const stats = buildUserProfileStats([])
    expect(stats.totalRuns).toBe(0)
    expect(stats.successRate).toBeNull()
    expect(stats.avgDurationMs).toBeNull()
    expect(stats.periodStart).toBeNull()
    expect(stats.topModels).toEqual([])
    expect(stats.topTools).toEqual([])
    expect(stats.approvalStats).toBeNull()
    expect(stats.topErrorCodes).toEqual([])
    expect(stats.avgIterations).toBeNull()
  })

  it('成功率只统计已判定状态, unknown 不计入分母', () => {
    const stats = buildUserProfileStats([
      rec({ status: 'success' }),
      rec({ status: 'success' }),
      rec({ status: 'failed' }),
      rec({ status: 'cancelled' }),
      rec({ status: 'unknown' }),
    ])
    expect(stats.totalRuns).toBe(5)
    expect(stats.decidedRuns).toBe(4)
    expect(stats.successRuns).toBe(2)
    expect(stats.successRate).toBeCloseTo(0.5)
  })

  it('无已判定样本时 successRate 为 null', () => {
    const stats = buildUserProfileStats([rec({ status: 'unknown' }), rec({ status: 'unknown' }), rec({ status: 'unknown' })])
    expect(stats.decidedRuns).toBe(0)
    expect(stats.successRate).toBeNull()
  })

  it('平均耗时只取有限非负值, 全缺失为 null', () => {
    const withDuration = buildUserProfileStats([
      rec({ durationMs: 1000 }),
      rec({ durationMs: 3000 }),
      rec({ durationMs: Number.NaN }),
      rec({ durationMs: -5 }),
      rec(),
    ])
    expect(withDuration.avgDurationMs).toBe(2000)
    const noDuration = buildUserProfileStats([rec(), rec(), rec()])
    expect(noDuration.avgDurationMs).toBeNull()
  })

  it('时间窗取 startedAt 最小/最大值', () => {
    const early = new Date(2026, 10, 1, 9, 0).getTime()
    const late = new Date(2026, 11, 8, 21, 0).getTime()
    const stats = buildUserProfileStats([rec({ startedAt: late }), rec({ startedAt: early })])
    expect(stats.periodStart).toBe(early)
    expect(stats.periodEnd).toBe(late)
  })

  it('常用模型按次数降序且封顶 3 条, 平局按 provider/model 字典序', () => {
    const stats = buildUserProfileStats([
      rec({ provider: 'openai', model: 'gpt-4o' }),
      rec({ provider: 'openai', model: 'gpt-4o' }),
      rec({ provider: 'openai', model: 'gpt-4o' }),
      rec({ provider: 'deepseek', model: 'chat' }),
      rec({ provider: 'deepseek', model: 'chat' }),
      rec({ provider: 'anthropic', model: 'claude' }),
      rec({ provider: 'zzz', model: 'x' }),
      rec({ provider: 'openai' }),
      rec({ model: 'no-provider' }),
    ])
    expect(stats.topModels).toHaveLength(3)
    expect(stats.topModels[0]).toEqual({ provider: 'openai', model: 'gpt-4o', uses: 3 })
    expect(stats.topModels[1]).toEqual({ provider: 'deepseek', model: 'chat', uses: 2 })
    expect(stats.topModels[2]).toEqual({ provider: 'anthropic', model: 'claude', uses: 1 })
  })

  it('常用技能摊平计数并封顶 3 条, 忽略空串', () => {
    const stats = buildUserProfileStats([
      rec({ appliedSkills: ['docx-report', 'pdf-export'] }),
      rec({ appliedSkills: ['docx-report'] }),
      rec({ appliedSkills: ['ppt-master', 'web-research', ''] }),
      rec({ appliedSkills: 'not-an-array' as any }),
    ])
    expect(stats.topSkills).toEqual([
      { name: 'docx-report', uses: 2 },
      { name: 'pdf-export', uses: 1 },
      { name: 'ppt-master', uses: 1 },
    ])
  })

  it('活跃时段按次数降序、平局按小时升序, 封顶 3 条', () => {
    const h20 = new Date(2026, 11, 8, 20, 0).getTime()
    const h9 = new Date(2026, 11, 8, 9, 0).getTime()
    const h10 = new Date(2026, 11, 8, 10, 0).getTime()
    const h11 = new Date(2026, 11, 8, 11, 0).getTime()
    const stats = buildUserProfileStats([
      rec({ startedAt: h20 }),
      rec({ startedAt: h20 }),
      rec({ startedAt: h9 }),
      rec({ startedAt: h10 }),
      rec({ startedAt: h11 }),
    ])
    expect(stats.topHours[0]).toEqual({ hour: 20, runs: 2 })
    // 9/10/11 时各 1 次, 平局按小时升序, 取前 2
    expect(stats.topHours.slice(1)).toEqual([
      { hour: 9, runs: 1 },
      { hour: 10, runs: 1 },
    ])
  })

  it('字段异常(非数字 startedAt/缺失字段)不抛错并跳过对应维度', () => {
    const stats = buildUserProfileStats([
      rec({ startedAt: Number.NaN }),
      rec({ startedAt: 'x' as any }),
      rec({ startedAt: undefined as any, provider: 42 as any, model: null as any }),
    ])
    expect(stats.totalRuns).toBe(3)
    expect(stats.periodStart).toBeNull()
    expect(stats.topHours).toEqual([])
    expect(stats.topModels).toEqual([])
  })
})

describe('UserProfile: prompt 渲染', () => {
  it('样本低于门槛不渲染', () => {
    const stats = buildUserProfileStats([rec(), rec()])
    expect(stats.totalRuns).toBe(USER_PROFILE_MIN_RUNS - 1)
    expect(renderUserProfileSection(stats)).toBe('')
    expect(renderUserProfileSection(buildUserProfileStats([]))).toBe('')
  })

  it('完整画像渲染标题/样本/模型/技能/时段/迭代各行', () => {
    const early = new Date(2026, 9, 30, 9, 0).getTime()
    const stats = buildUserProfileStats([
      rec({ startedAt: early, status: 'success', durationMs: 45000, provider: 'openai', model: 'gpt-4o', appliedSkills: ['docx-report'] }),
      rec({ status: 'success', provider: 'openai', model: 'gpt-4o' }),
      rec({ status: 'failed', provider: 'deepseek', model: 'chat' }),
    ])
    const section = renderUserProfileSection(stats)
    expect(section).toContain('用户画像(系统从运行账本自动归纳的统计偏好, 非用户明示偏好):')
    expect(section).toContain(`- 样本: 3 次运行(2026-10-30 ~ 2026-12-08)`)
    expect(section).toContain('成功率 67%(2/3 次已判定)')
    expect(section).toContain('平均耗时 45s')
    expect(section).toContain('- 常用模型: openai/gpt-4o(2 次)、deepseek/chat(1 次)')
    expect(section).toContain('- 常用技能: docx-report(1 次)')
    expect(section).toContain('- 活跃高峰: 20 时')
    expect(section).toContain('- 平均迭代: 1 轮/次')
    expect(section.split('\n')).toHaveLength(6)
  })

  it('维度缺失时对应行整体跳过', () => {
    const stats = buildUserProfileStats([
      rec({ startedAt: undefined as any, provider: undefined, appliedSkills: [], status: 'unknown', iterations: undefined as any }),
      rec({ startedAt: undefined as any, provider: undefined, appliedSkills: [], status: 'unknown', iterations: undefined as any }),
      rec({ startedAt: undefined as any, provider: undefined, appliedSkills: [], status: 'unknown', iterations: undefined as any }),
    ])
    const section = renderUserProfileSection(stats)
    expect(section).toContain('- 样本: 3 次运行')
    expect(section).not.toContain('成功率')
    expect(section).not.toContain('平均耗时')
    expect(section).not.toContain('2026-')
    expect(section).not.toContain('常用模型')
    expect(section).not.toContain('常用技能')
    expect(section).not.toContain('活跃高峰')
    expect(section).not.toContain('常用工具')
    expect(section).not.toContain('审批行为')
    expect(section).not.toContain('常见失败类型')
    expect(section).not.toContain('平均迭代')
    expect(section.split('\n')).toHaveLength(2)
  })
})

describe('UserProfile v3: 行为维度', () => {
  it('topTools 跨 run 累计调用与失败, 封顶 3 条, 平局按名称字典序', () => {
    const stats = buildUserProfileStats([
      rec({ tools: [{ name: 'Bash', calls: 2, failures: 1 }, { name: 'Read', calls: 1 }] }),
      rec({ tools: [{ name: 'Bash', calls: 1, failures: 0 }] }),
      rec({ tools: [{ name: 'Edit', calls: 5, failures: 0 }, { name: 'Grep', calls: 5, failures: 2 }] }),
      rec({ tools: 'not-an-array' as any }),
      rec({ tools: [{ name: '', calls: 1 }, { calls: 2 } as any, { name: 'Bad', calls: 'x' as any }, { name: 'Neg', calls: -1 }] }),
    ])
    expect(stats.topTools).toHaveLength(3)
    expect(stats.topTools[0]).toEqual({ name: 'Edit', calls: 5, failures: 0 })
    expect(stats.topTools[1]).toEqual({ name: 'Grep', calls: 5, failures: 2 })
    expect(stats.topTools[2]).toEqual({ name: 'Bash', calls: 3, failures: 1 })
  })

  it('approvalStats 累计四个计数, 无审批事件为 null, 非数字跳过', () => {
    const zero = buildUserProfileStats([rec(), rec()])
    expect(zero.approvalStats).toBeNull()

    const stats = buildUserProfileStats([
      rec({ approvalRequested: 3, approvalApproved: 2, approvalDenied: 1, approvalTimedOut: 0 }),
      rec({ approvalRequested: 2, approvalApproved: 1, approvalDenied: 0, approvalTimedOut: 1 }),
      rec({ approvalRequested: 'x' as any, approvalApproved: null as any }),
    ])
    expect(stats.approvalStats).toEqual({ requested: 5, approved: 3, denied: 1, timedOut: 1 })
  })

  it('topErrorCodes 只统计 failed run 的 errorCode, 降序封顶 3 条', () => {
    const stats = buildUserProfileStats([
      rec({ status: 'failed', errorCode: 'timeout' }),
      rec({ status: 'failed', errorCode: 'timeout' }),
      rec({ status: 'failed', errorCode: 'permission' }),
      rec({ status: 'failed' }),
      rec({ status: 'success', errorCode: 'should-not-count' }),
      rec({ status: 'failed', errorCode: '' }),
    ])
    expect(stats.topErrorCodes).toEqual([
      { errorCode: 'timeout', runs: 2 },
      { errorCode: 'permission', runs: 1 },
    ])
  })

  it('avgIterations 取有限非负均值(一位小数), 全缺失为 null', () => {
    const stats = buildUserProfileStats([
      rec({ iterations: 2 }),
      rec({ iterations: 4 }),
      rec({ iterations: Number.NaN }),
      rec({ iterations: -1 }),
      rec({ iterations: undefined as any }),
    ])
    expect(stats.avgIterations).toBe(3)
    const none = buildUserProfileStats([rec({ iterations: undefined as any })])
    expect(none.avgIterations).toBeNull()
  })

  it('v3 渲染: 常用工具/审批行为/常见失败类型/平均迭代各行', () => {
    const stats = buildUserProfileStats([
      rec({ tools: [{ name: 'Bash', calls: 4, failures: 1 }], approvalRequested: 2, approvalApproved: 2, status: 'failed', errorCode: 'timeout', iterations: 3 }),
      rec({ tools: [{ name: 'Bash', calls: 1, failures: 0 }], approvalRequested: 1, approvalDenied: 1, status: 'success', iterations: 3 }),
      rec({ tools: [{ name: 'Read', calls: 1 }], status: 'failed', errorCode: 'timeout', iterations: 4 }),
    ])
    const section = renderUserProfileSection(stats)
    expect(section).toContain('- 常用工具: Bash(5 次, 1 失败)')
    expect(section).toContain('- 审批行为: 需审批操作 3 次(批准 2 / 拒绝 1 / 超时 0)')
    expect(section).toContain('- 常见失败类型: timeout(2 次)')
    expect(section).toContain('- 平均迭代: 3.3 轮/次')
  })
})

describe('UserProfile: 接线入口', () => {
  it('从账本采样渲染并透传采样上限', () => {
    listRecent.mockReturnValue([
      rec({ provider: 'openai', model: 'gpt-4o' }),
      rec({ provider: 'openai', model: 'gpt-4o' }),
      rec({ provider: 'openai', model: 'gpt-4o' }),
    ])
    const section = currentUserProfileSection()
    expect(listRecent).toHaveBeenCalledWith(USER_PROFILE_SAMPLE_LIMIT)
    expect(section).toContain('用户画像')
    expect(section).toContain('openai/gpt-4o(3 次)')
  })

  it('空账本渲染为空串', () => {
    expect(currentUserProfileSection()).toBe('')
  })
})