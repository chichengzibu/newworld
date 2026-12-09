import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'
import { AgentRunMetrics } from '../../electron/insight/AgentRunMetrics'

function resetMetrics(): void {
  AgentRunMetrics.destroy()
}

describe('AgentRunMetrics', () => {
  beforeEach(() => {
    resetMetrics()
  })

  afterEach(() => {
    resetMetrics()
  })

  it('记录成功运行的耗时、工具、token、成本和技能', () => {
    const metrics = AgentRunMetrics.getInstance()
    const started = metrics.start({
      runId: 'run-success',
      source: 'ui',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    metrics.finish(started, {
      status: 'success',
      endedAt: started.startedAt + 1_250,
      iterations: 3,
      toolCalls: [
        { name: 'Read', ok: true },
        { name: 'Bash', ok: false },
        { name: 'Write', ok: true },
      ],
      approvalRequested: 1,
      approvalApproved: 1,
      promptTokens: 1_000,
      completionTokens: 200,
      totalTokens: 1_200,
      costUsd: 0.00027,
      costStatus: 'known',
      appliedSkills: ['skill-a'],
    })

    const report = metrics.getReport()
    expect(report.summary.sampleSize).toBe(1)
    expect(report.summary.successRate).toBe(1)
    expect(report.summary.completionTime).toMatchObject({
      sampleSize: 1,
      p50Ms: 1_250,
      p95Ms: 1_250,
    })
    expect(report.summary.toolCalls).toBe(3)
    expect(report.summary.toolFailures).toBe(1)
    expect(report.summary.byToolCategory).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'file', calls: 2, failures: 0 }),
      expect.objectContaining({ category: 'shell', calls: 1, failures: 1 }),
    ]))
    expect(report.summary.cost).toMatchObject({
      totalTokens: 1_200,
      totalCostUsd: 0.00027,
      knownCostRuns: 1,
      unpricedRuns: 0,
      coverageRate: 1,
    })
    expect(report.recent[0].appliedSkills).toEqual(['skill-a'])
  })

  it('getBreakdown 委托纯函数:按 model 维度分桶且与账本一致', () => {
    const metrics = AgentRunMetrics.getInstance()
    const a = metrics.start({ runId: 'run-a', source: 'ui', conversationId: 'conv-1', provider: 'openai', model: 'gpt-4o-mini' })
    metrics.finish(a, { status: 'success' })
    const b = metrics.start({ runId: 'run-b', source: 'ui', conversationId: 'conv-1', provider: 'openai', model: 'gpt-4o-mini' })
    metrics.finish(b, { status: 'failed' })
    const c = metrics.start({ runId: 'run-c', source: 'scheduler', conversationId: 'conv-2' })
    metrics.finish(c, { status: 'cancelled' })

    const result = metrics.getBreakdown({ dimension: 'model' })
    expect(result.dimension).toBe('model')
    expect(result.distinctCount).toBe(2)
    const bucket = result.buckets.find((item) => item.key === 'openai/gpt-4o-mini')
    expect(bucket?.sampleSize).toBe(2)
    expect(bucket?.terminal).toBe(2)
    expect(bucket?.successRate).toBe(0.5)
    expect(result.buckets.find((item) => item.key === '(unknown)')?.sampleSize).toBe(1)
  })

  it('区分失败、取消、审批拒绝和未完成运行', () => {
    const metrics = AgentRunMetrics.getInstance()
    const success = metrics.start({
      runId: 'run-ok',
      source: 'ui',
      conversationId: 'conv',
    })
    metrics.finish(success, {
      status: 'success',
      endedAt: success.startedAt + 100,
      approvalRequested: 2,
      approvalApproved: 1,
      approvalDenied: 0,
      approvalTimedOut: 1,
    })
    const failed = metrics.start({
      runId: 'run-failed',
      source: 'scheduler',
      conversationId: 'conv',
    })
    metrics.finish(failed, {
      status: 'failed',
      endedAt: failed.startedAt + 200,
      errorCode: 'agent_fail_closed',
    })
    const cancelled = metrics.start({
      runId: 'run-cancelled',
      source: 'im_inbound',
      conversationId: 'conv',
    })
    metrics.finish(cancelled, {
      status: 'cancelled',
      endedAt: cancelled.startedAt + 300,
    })
    metrics.start({
      runId: 'run-incomplete',
      source: 'headless',
      conversationId: 'conv',
    })

    const report = metrics.getReport()
    expect(report.summary).toMatchObject({
      sampleSize: 4,
      completedRuns: 3,
      failedRuns: 1,
      cancelledRuns: 1,
      incompleteRuns: 1,
      successRate: 1 / 3,
      failureRate: 1 / 3,
      cancellationRate: 1 / 3,
      sampleSufficient: false,
    })
    expect(report.summary.approval).toMatchObject({
      runsWithRequest: 1,
      requested: 2,
      approved: 1,
      denied: 0,
      timedOut: 1,
      rejectionRate: 0.5,
    })
    expect(report.summary.bySource.map((entry) => entry.source)).toEqual([
      'ui', 'scheduler', 'im_inbound', 'headless',
    ])
  })

  it('并发运行的启动和完成顺序互不覆盖', () => {
    const metrics = AgentRunMetrics.getInstance()
    const first = metrics.start({
      runId: 'run-first',
      source: 'ui',
      conversationId: 'conv-a',
    })
    const second = metrics.start({
      runId: 'run-second',
      source: 'headless',
      conversationId: 'conv-b',
    })

    metrics.finish(second, {
      status: 'success',
      endedAt: second.startedAt + 50,
    })
    metrics.finish(first, {
      status: 'failed',
      endedAt: first.startedAt + 80,
      errorCode: 'agent_exception',
    })

    const recent = metrics.listRecent(10)
    expect(recent.map((entry) => [entry.runId, entry.status])).toEqual([
      ['run-second', 'success'],
      ['run-first', 'failed'],
    ])
    expect(metrics.getReport().summary.completedRuns).toBe(2)
  })

  it('容量有界，且不落盘提示词或额外敏感字段', () => {
    const metrics = AgentRunMetrics.getInstance()
    ;(metrics as unknown as { maxRuns: number }).maxRuns = 2

    for (let index = 0; index < 4; index += 1) {
      const handle = metrics.start({
        runId: `run-${index}`,
        source: 'ui',
        conversationId: 'conv',
        prompt: 'SECRET_PROMPT',
        token: 'SECRET_TOKEN',
      } as never)
      metrics.finish(handle, {
        status: 'success',
        endedAt: handle.startedAt + index,
      })
    }

    const storePath = (metrics as unknown as { storePath: string }).storePath
    const raw = fs.readFileSync(storePath, 'utf-8')
    expect(raw).not.toContain('SECRET_PROMPT')
    expect(raw).not.toContain('SECRET_TOKEN')
    expect(metrics.listRecent(10).map((entry) => entry.runId)).toEqual(['run-3', 'run-2'])
  })

  it('损坏文件被隔离后重建，原数据不阻塞任务', () => {
    const storePath = path.join(TEST_USER_DATA, 'insight', 'agent-runs.json')
    fs.mkdirSync(path.dirname(storePath), { recursive: true })
    fs.writeFileSync(storePath, '{broken', 'utf-8')

    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({
      runId: 'run-after-corruption',
      source: 'ui',
      conversationId: 'conv',
    })
    metrics.finish(handle, {
      status: 'success',
      endedAt: handle.startedAt + 10,
    })

    expect(metrics.getPersistenceHealth()?.status).toBe('recovered')
    expect(fs.readdirSync(path.dirname(storePath)).some((name) => name.includes('corrupt'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(storePath, 'utf-8')).schemaVersion).toBe(1)
  })

  it('未来 schema 只读保护，不覆盖原文件', () => {
    const storePath = path.join(TEST_USER_DATA, 'insight', 'agent-runs.json')
    fs.mkdirSync(path.dirname(storePath), { recursive: true })
    const future = JSON.stringify({
      schemaVersion: 99,
      runs: [],
      futureOnly: true,
    }, null, 2)
    fs.writeFileSync(storePath, future, 'utf-8')
    const before = fs.readFileSync(storePath)

    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({
      runId: 'run-future',
      source: 'ui',
      conversationId: 'conv',
    })
    metrics.finish(handle, {
      status: 'success',
      endedAt: handle.startedAt + 10,
    })

    expect(metrics.getPersistenceHealth()?.status).toBe('protected')
    expect(fs.readFileSync(storePath)).toEqual(before)
  })

  it('记录 provider 配置 id（inc-88）:启动写入、完成可覆盖、无配置 id 时不带该字段', () => {
    const metrics = AgentRunMetrics.getInstance()
    const a = metrics.start({
      runId: 'run-pid-a',
      source: 'ui',
      conversationId: 'conv-1',
      provider: 'openai',
      providerId: 'p-config-1',
      model: 'gpt-4o-mini',
    })
    metrics.finish(a, { status: 'success', endedAt: a.startedAt + 100 })

    const b = metrics.start({
      runId: 'run-pid-b',
      source: 'ui',
      conversationId: 'conv-1',
      provider: 'openai',
      providerId: 'p-config-1',
      model: 'gpt-4o-mini',
    })
    metrics.finish(b, { status: 'failed', endedAt: b.startedAt + 100, providerId: 'p-config-2' })

    const c = metrics.start({
      runId: 'run-pid-c',
      source: 'ui',
      conversationId: 'conv-2',
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    metrics.finish(c, { status: 'success', endedAt: c.startedAt + 100 })

    const recent = metrics.getReport().recent
    expect(recent.find((run) => run.runId === 'run-pid-a')?.providerId).toBe('p-config-1')
    expect(recent.find((run) => run.runId === 'run-pid-b')?.providerId).toBe('p-config-2')
    expect('providerId' in (recent.find((run) => run.runId === 'run-pid-c') ?? {})).toBe(false)
  })

  it('getRoutingEvidence 委托纯函数:按 providerId 聚合,无配置 id 的 run 如实计为无归属', () => {
    const metrics = AgentRunMetrics.getInstance()
    for (let i = 0; i < 5; i += 1) {
      const handle = metrics.start({
        runId: `run-ev-${i}`,
        source: 'ui',
        conversationId: 'conv-1',
        provider: 'openai',
        providerId: 'p-config-1',
        model: 'gpt-4o-mini',
      })
      metrics.finish(handle, {
        status: i < 4 ? 'success' : 'failed',
        endedAt: handle.startedAt + 1000,
      })
    }
    const orphan = metrics.start({
      runId: 'run-ev-orphan',
      source: 'ui',
      conversationId: 'conv-2',
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    metrics.finish(orphan, { status: 'success', endedAt: orphan.startedAt + 1000 })

    const result = metrics.getRoutingEvidence()
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({
      providerId: 'p-config-1',
      samples: 5,
      successes: 4,
      failures: 1,
      successRate: 0.8,
      avgDurationMs: 1000,
    })
    expect(result.attributedRuns).toBe(5)
    expect(result.unattributedRuns).toBe(1)
  })

  it('getRoutingEvidenceModels 委托纯函数:按 (providerId, model) 聚合,缺 model 的归属 run 如实计数', () => {
    const metrics = AgentRunMetrics.getInstance()
    for (let i = 0; i < 5; i += 1) {
      const handle = metrics.start({
        runId: `run-mev-a-${i}`,
        source: 'ui',
        conversationId: 'conv-1',
        provider: 'openai',
        providerId: 'p-config-1',
        model: 'model-a',
      })
      metrics.finish(handle, {
        status: i < 4 ? 'success' : 'failed',
        endedAt: handle.startedAt + 1000,
      })
    }
    for (let i = 0; i < 5; i += 1) {
      const handle = metrics.start({
        runId: `run-mev-b-${i}`,
        source: 'ui',
        conversationId: 'conv-1',
        provider: 'openai',
        providerId: 'p-config-1',
        model: 'model-b',
      })
      metrics.finish(handle, { status: 'success', endedAt: handle.startedAt + 1000 })
    }
    const noModel = metrics.start({
      runId: 'run-mev-nomodel',
      source: 'ui',
      conversationId: 'conv-2',
      provider: 'openai',
      providerId: 'p-config-1',
    })
    metrics.finish(noModel, { status: 'success', endedAt: noModel.startedAt + 1000 })

    const result = metrics.getRoutingEvidenceModels()
    expect(result.entries.map((entry) => entry.model)).toEqual(['model-a', 'model-b'])
    expect(result.entries[0]).toMatchObject({
      providerId: 'p-config-1',
      model: 'model-a',
      samples: 5,
      successes: 4,
      failures: 1,
      successRate: 0.8,
    })
    expect(result.entries[1]).toMatchObject({
      providerId: 'p-config-1',
      model: 'model-b',
      samples: 5,
      successes: 5,
      failures: 0,
      successRate: 1,
    })
    expect(result.attributedRuns).toBe(11)
    expect(result.unattributedModelRuns).toBe(1)
    expect(result.unattributedRuns).toBe(0)
  })
})
