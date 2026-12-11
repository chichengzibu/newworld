/**
 * P1 失败归因纯函数测试：信号收集、固定优先级、有界样本与限制诚实输出。
 * 归因是相关性证据，测试盯的是证据边界本身。
 */
import { describe, expect, it } from 'vitest'
import { attributeFailures } from '../../electron/insight/FailureAttribution'
import type { AgentRunRecord } from '../../electron/insight/AgentRunMetrics'

function makeRun(overrides: Partial<AgentRunRecord> & { startedAt: number }): AgentRunRecord {
  return {
    id: `id-${overrides.startedAt}-${Math.random().toString(36).slice(2, 8)}`,
    runId: 'run-x',
    source: 'ui',
    conversationId: 'conv-x',
    status: 'failed',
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
  }
}

const BASE = 1_000_000

describe('attributeFailures', () => {
  it('只统计 failed run，成功/取消/未完成不进归因', () => {
    const result = attributeFailures([
      makeRun({ startedAt: BASE, status: 'failed' }),
      makeRun({ startedAt: BASE + 1, status: 'success' }),
      makeRun({ startedAt: BASE + 2, status: 'cancelled' }),
      makeRun({ startedAt: BASE + 3, status: 'unknown' }),
    ])
    expect(result.totalFailures).toBe(1)
    expect(result.attributed).toBe(0)
    expect(result.buckets).toEqual([
      expect.objectContaining({ category: 'unknown', count: 1 }),
    ])
  })

  it('识别检查点守卫与失败关闭码', () => {
    const result = attributeFailures([
      makeRun({ startedAt: BASE, errorCode: 'CHECKPOINT_RECOVERY_BLOCKED' }),
      makeRun({ startedAt: BASE + 1, errorCode: 'agent_fail_closed' }),
      makeRun({ startedAt: BASE + 2, errorCode: 'agent_stub' }),
    ])
    const byCat = Object.fromEntries(result.buckets.map((b) => [b.category, b.count]))
    expect(byCat.checkpoint).toBe(1)
    expect(byCat['fail-closed']).toBe(2)
    expect(result.attributed).toBe(3)
  })

  it('审批受阻与工具失败按计数信号识别', () => {
    const result = attributeFailures([
      makeRun({ startedAt: BASE, approvalDenied: 1 }),
      makeRun({ startedAt: BASE + 1, approvalTimedOut: 2 }),
      makeRun({ startedAt: BASE + 2, toolFailureCount: 3, toolCallCount: 5 }),
    ])
    const byCat = Object.fromEntries(result.buckets.map((b) => [b.category, b.count]))
    expect(byCat.approval).toBe(2)
    expect(byCat.tool).toBe(1)
  })

  it('主类别按固定优先级输出', () => {
    const result = attributeFailures([
      makeRun({ startedAt: BASE, errorCode: 'CHECKPOINT_RECOVERY_BLOCKED', toolFailureCount: 2, approvalDenied: 1 }),
      makeRun({ startedAt: BASE + 1, errorCode: 'agent_fail_closed', approvalDenied: 1 }),
      makeRun({ startedAt: BASE + 2, approvalDenied: 1, toolFailureCount: 1 }),
      makeRun({ startedAt: BASE + 3, toolFailureCount: 1, errorCode: 'agent_exception' }),
      makeRun({ startedAt: BASE + 4, errorCode: 'agent_exception' }),
      makeRun({ startedAt: BASE + 5, errorCode: 'agent_run_error' }),
    ])
    const byCat = Object.fromEntries(result.buckets.map((b) => [b.category, b.count]))
    expect(byCat.checkpoint).toBe(1)
    expect(byCat['fail-closed']).toBe(1)
    expect(byCat.approval).toBe(1)
    expect(byCat.tool).toBe(1)
    expect(byCat.exception).toBe(1)
    expect(byCat['run-error']).toBe(1)
    expect(result.totalFailures).toBe(6)
    expect(result.attributed).toBe(6)
  })

  it('比例、降序排序与样本上限诚实有界', () => {
    const runs: AgentRunRecord[] = []
    for (let i = 0; i < 8; i += 1) {
      runs.push(makeRun({ startedAt: BASE + i, runId: `tool-${i}`, toolFailureCount: 1 }))
    }
    for (let i = 0; i < 2; i += 1) {
      runs.push(makeRun({ startedAt: BASE + 100 + i, runId: `exc-${i}`, errorCode: 'agent_exception' }))
    }
    const result = attributeFailures(runs)
    expect(result.buckets[0].category).toBe('tool')
    expect(result.buckets[0].count).toBe(8)
    expect(result.buckets[0].rate).toBeCloseTo(0.8)
    expect(result.buckets[0].samples).toHaveLength(5)
    expect(result.buckets[1].category).toBe('exception')
    expect(result.buckets[1].rate).toBeCloseTo(0.2)
  })

  it('无失败时返回空结构，限制说明始终输出', () => {
    const result = attributeFailures([])
    expect(result.totalFailures).toBe(0)
    expect(result.buckets).toEqual([])
    expect(result.limitations.length).toBeGreaterThan(0)
  })
})
