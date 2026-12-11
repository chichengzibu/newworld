/**
 * New World - RunRecoveryCoordinator 聚焦单测 (P1-10 ChatManager 拆分)
 *
 * run-checkpoint 恢复簇自 ChatManager 拆出后, 本文件独立覆盖协调器的读写边界:
 * checkpoint 目录解析与降级、活跃 run 判定 (含 agent 后置注册)、checkpoint 钩子
 * (lazy sweep + 后续 append)、可恢复查询、可恢复快照、resumed/abandoned 状态写入。
 * 事件流读写走真实 RunCheckpointManager + 临时目录 (append-only 纪律同 run-checkpoint)。
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

const testState = vi.hoisted(() => ({
  userData: '' as string,
  failGetPath: false,
}))

vi.mock('electron', () => ({
  app: {
    getPath: (_key: string) => {
      if (testState.failGetPath) throw new Error('getPath unavailable')
      return testState.userData
    },
  },
}))

import { RunRecoveryCoordinator } from '../../electron/chat/RunRecoveryCoordinator'
import {
  RUN_CHECKPOINTS_DIRNAME,
  appendEvent,
  readEvents,
} from '../../electron/agent/RunCheckpointManager'
import type { RunCheckpointEvent } from '../../electron/agent/LlmAgentBrain'
import type { LogManager } from '../../electron/core/LogManager'
import type { AgentBrain } from '../../electron/contracts/types'

const warns: unknown[][] = []
const logStub = {
  warn: (...args: unknown[]) => { warns.push(args) },
} as unknown as LogManager

/** agent 后置注册面: 测试内可变, 协调器必须经 getter 每次重读 */
let agent: AgentBrain | null = null
const coordinator = new RunRecoveryCoordinator({
  log: logStub,
  getRegisteredAgent: () => agent,
})

let tmpBase = ''
const dir = (): string => path.join(testState.userData, RUN_CHECKPOINTS_DIRNAME)

function fakeAgent(activeRunIds?: string[]): AgentBrain {
  return {
    listActiveRuns: activeRunIds ? () => [...activeRunIds] : undefined,
  } as unknown as AgentBrain
}

function snapshotEv(runId: string, conversationId = 'conv-1'): RunCheckpointEvent {
  return {
    type: 'run.snapshot',
    runId,
    conversationId,
    status: 'running',
    iteration: 1,
    messages: [{ role: 'user', content: 'hello' }],
    toolState: [],
  }
}

function statusEv(
  runId: string,
  conversationId: string,
  status: 'running' | 'interrupted' | 'finalized' | 'abandoned',
  reason?: string,
): RunCheckpointEvent {
  return { type: 'run.status', runId, conversationId, status, ...(reason ? { reason } : {}) }
}

beforeAll(() => {
  tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'run-recovery-coordinator-'))
})

beforeEach(() => {
  // 每用例隔离事件流: 协调器经 app.getPath 现解析目录, 换 userData 即换流
  testState.userData = fs.mkdtempSync(path.join(tmpBase, 'case-'))
  testState.failGetPath = false
  warns.length = 0
  agent = null
})

describe('RunRecoveryCoordinator: checkpoint 目录解析', () => {
  it('userData 可用时返回 run-checkpoints 目录', () => {
    expect(coordinator.getCheckpointDir()).toBe(dir())
  })

  it('getPath 抛错时降级 null 并按 ChatManager 同口径告警', () => {
    testState.failGetPath = true
    try {
      expect(coordinator.getCheckpointDir()).toBeNull()
    } finally {
      testState.failGetPath = false
    }
    expect(
      warns.some((w) => typeof w[0] === 'string' && w[0].includes('[ChatManager] checkpoint 目录不可用')),
    ).toBe(true)
  })
})

describe('RunRecoveryCoordinator: isRunLive', () => {
  it('agent 未注册时为 false', () => {
    agent = null
    expect(coordinator.isRunLive('run-1')).toBe(false)
  })

  it('已注册 agent 持有活跃 run 时为 true', () => {
    agent = fakeAgent(['run-live'])
    expect(coordinator.isRunLive('run-live')).toBe(true)
    expect(coordinator.isRunLive('run-other')).toBe(false)
  })

  it('agent 无 listActiveRuns 能力时视为无活跃 run', () => {
    agent = fakeAgent()
    expect(coordinator.isRunLive('run-x')).toBe(false)
  })

  it('listActiveRuns 抛错被吞掉, 视为无活跃 run', () => {
    agent = { listActiveRuns: () => { throw new Error('boom') } } as unknown as AgentBrain
    expect(coordinator.isRunLive('run-x')).toBe(false)
  })

  it('agent getter 每次调用重读 (后置注册立即生效)', () => {
    agent = null
    expect(coordinator.isRunLive('run-late')).toBe(false)
    agent = fakeAgent(['run-late'])
    expect(coordinator.isRunLive('run-late')).toBe(true)
  })
})

describe('RunRecoveryCoordinator: createCheckpointHook', () => {
  it('首条事件走 lazy sweep: 旧 running run 被标 interrupted, 本事件被追加', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-old', 'conv-1'))
    agent = null
    const hook = coordinator.createCheckpointHook(d, 'run-new')
    hook(snapshotEv('run-new', 'conv-2'))
    const { events } = readEvents(d)
    const oldStatuses = events.filter(
      (e) => e.runId === 'run-old' && e.type === 'run.status',
    ) as Array<{ status: string }>
    expect(oldStatuses).toHaveLength(1)
    expect(oldStatuses[0].status).toBe('interrupted')
    expect(events.some((e) => e.runId === 'run-new' && e.type === 'run.snapshot')).toBe(true)
  })

  it('后续事件直接 append, 不重复 sweep', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-old2', 'conv-1'))
    agent = null
    const hook = coordinator.createCheckpointHook(d, 'run-new2')
    hook(snapshotEv('run-new2', 'conv-1'))
    const before = readEvents(d).events.length
    hook(statusEv('run-new2', 'conv-1', 'running'))
    const after = readEvents(d).events
    expect(after.length).toBe(before + 1)
    const swept = after.filter(
      (e) => e.runId === 'run-old2' && e.type === 'run.status' && (e as { status: string }).status === 'interrupted',
    )
    expect(swept).toHaveLength(1)
  })

  it('已注册活跃 run 不被 lazyCheckpoint 清扫', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-live', 'conv-1'))
    agent = fakeAgent(['run-live'])
    const hook = coordinator.createCheckpointHook(d, 'run-cur')
    hook(snapshotEv('run-cur', 'conv-1'))
    const { events } = readEvents(d)
    expect(events.some((e) => e.runId === 'run-live' && e.type === 'run.status')).toBe(false)
  })
})

describe('RunRecoveryCoordinator: listRecoverableRuns / findLatestRecoverable', () => {
  it('按会话过滤, 排除活跃与 finalized run', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-a', 'conv-1'))
    appendEvent(d, snapshotEv('run-b', 'conv-1'))
    appendEvent(d, snapshotEv('run-c', 'conv-2'))
    appendEvent(d, snapshotEv('run-live', 'conv-1'))
    appendEvent(d, statusEv('run-live', 'conv-1', 'running'))
    appendEvent(d, snapshotEv('run-final', 'conv-1'))
    appendEvent(d, statusEv('run-final', 'conv-1', 'finalized', 'done'))
    agent = fakeAgent(['run-live'])
    expect(coordinator.listRecoverableRuns().map((r) => r.runId)).toEqual(['run-a', 'run-b', 'run-c'])
    expect(coordinator.listRecoverableRuns('conv-1').map((r) => r.runId)).toEqual(['run-a', 'run-b'])
  })

  it('无快照时 findLatestRecoverable 返回 null', () => {
    agent = null
    expect(coordinator.findLatestRecoverable('conv-empty')).toBeNull()
  })

  it('findLatestRecoverable 返回该会话最新可恢复 run', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-old3', 'conv-3'))
    appendEvent(d, snapshotEv('run-new3', 'conv-3'))
    agent = null
    expect(coordinator.findLatestRecoverable('conv-3')?.runId).toBe('run-new3')
  })
})

describe('RunRecoveryCoordinator: getRestorableSnapshot', () => {
  it('会话匹配且未 finalized 且非活跃时返回快照', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-r1', 'conv-4'))
    agent = null
    const snap = coordinator.getRestorableSnapshot('conv-4', 'run-r1')
    expect(snap?.runId).toBe('run-r1')
    expect(snap?.conversationId).toBe('conv-4')
  })

  it('会话不匹配 / finalized / 活跃 / 不存在的 run 均返回 null', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-r2', 'conv-5'))
    appendEvent(d, snapshotEv('run-r3', 'conv-5'))
    appendEvent(d, statusEv('run-r3', 'conv-5', 'finalized', 'done'))
    appendEvent(d, snapshotEv('run-r4', 'conv-5'))
    agent = fakeAgent(['run-r4'])
    expect(coordinator.getRestorableSnapshot('conv-other', 'run-r2')).toBeNull()
    expect(coordinator.getRestorableSnapshot('conv-5', 'run-r3')).toBeNull()
    expect(coordinator.getRestorableSnapshot('conv-5', 'run-r4')).toBeNull()
    expect(coordinator.getRestorableSnapshot('conv-5', 'run-missing')).toBeNull()
  })
})

describe('RunRecoveryCoordinator: markCheckpointResumed', () => {
  it('写入 finalized 状态后该 run 不再出现在可恢复候选', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-m1', 'conv-6'))
    agent = null
    expect(coordinator.listRecoverableRuns('conv-6').map((r) => r.runId)).toEqual(['run-m1'])
    coordinator.markCheckpointResumed(d, 'conv-6', 'run-m1', 'test-user')
    const { events } = readEvents(d)
    const last = events[events.length - 1] as { type: string; status?: string; reason?: string }
    expect(last.type).toBe('run.status')
    expect(last.status).toBe('finalized')
    expect(last.reason).toBe('resumed-by:test-user')
    expect(coordinator.listRecoverableRuns('conv-6')).toHaveLength(0)
  })
})

describe('RunRecoveryCoordinator: abandonRecoverableRun', () => {
  it('活跃 run 拒绝放弃', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-ab-live', 'conv-7'))
    agent = fakeAgent(['run-ab-live'])
    expect(coordinator.abandonRecoverableRun('conv-7', 'run-ab-live')).toBe(false)
  })

  it('run 不存在或会话不匹配返回 false', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-ab2', 'conv-8'))
    agent = null
    expect(coordinator.abandonRecoverableRun('conv-8', 'run-missing')).toBe(false)
    expect(coordinator.abandonRecoverableRun('conv-other', 'run-ab2')).toBe(false)
  })

  it('已 finalized 的 run 返回 false', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-ab-fin', 'conv-8b'))
    appendEvent(d, statusEv('run-ab-fin', 'conv-8b', 'finalized', 'done'))
    agent = null
    expect(coordinator.abandonRecoverableRun('conv-8b', 'run-ab-fin')).toBe(false)
  })

  it('成功放弃后写入 abandoned, 不再是可恢复候选', () => {
    const d = dir()
    appendEvent(d, snapshotEv('run-ab3', 'conv-9'))
    agent = null
    expect(coordinator.abandonRecoverableRun('conv-9', 'run-ab3')).toBe(true)
    expect(coordinator.listRecoverableRuns('conv-9')).toHaveLength(0)
    const { events } = readEvents(d)
    const last = events[events.length - 1] as { type: string; status?: string; reason?: string }
    expect(last.type).toBe('run.status')
    expect(last.status).toBe('abandoned')
    expect(last.reason).toBe('acknowledged-by-user')
  })
})