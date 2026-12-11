/**
 * New World - ConfirmationCoordinator 聚焦单测 (P1-10 ChatManager 拆分)
 *
 * 确认门簇自 ChatManager 拆出后, 本文件独立覆盖协调器的确认边界:
 * 工具级确认(无可见窗口拒绝并上报 requested+denied / 广播 chat:onToolConfirm payload 契约 /
 * 回传兑现与未知 id 拒绝 / 超时按拒绝口径并上报 timeout / 超时后迟到回传幂等 /
 * onEvent 抛错不干扰决策 / rejectToolConfirmations 只拒谓词命中且其余仍可确认 /
 * 已销毁窗口过滤)/ 执行计划确认(无渲染窗口 fail-safe 拒绝 / riskLevel 三档 low/medium/high /
 * 计划广播 payload 契约 / 超时拒绝)/ resolveTaskConfirmation 共用回传(已知 planId 走计划表,
 * 未知回落工具确认表, 完全未知拒绝)/ broadcastTaskStep 单步广播。
 * BrowserWindow 经 vi.mock 替身, log 为 spy;真实计时器用短超时驱动。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const win = vi.hoisted(() => ({
  windows: [] as any[],
  getAllWindows: vi.fn(),
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => win.windows,
  },
}))

import { ConfirmationCoordinator } from '../../electron/chat/ConfirmationCoordinator'
import type { LogManager } from '../../electron/core/LogManager'

function makeWindow(destroyed = false) {
  return {
    isDestroyed: () => destroyed,
    webContents: { send: vi.fn() },
  }
}

const logStub = { warn: vi.fn(), info: vi.fn() } as unknown as LogManager

let coordinator: ConfirmationCoordinator

beforeEach(() => {
  vi.clearAllMocks()
  win.windows = []
  coordinator = new ConfirmationCoordinator({ log: logStub })
})

describe('ConfirmationCoordinator - 工具级确认', () => {
  it('无可见窗口: 直接拒绝并上报 requested+denied', async () => {
    const events: string[] = []
    const ok = await coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 1000, (e) => { events.push(e) })
    expect(ok).toBe(false)
    expect(events).toEqual(['requested', 'denied'])
    expect(logStub.warn).toHaveBeenCalled()
  })

  it('有窗口: 广播确认请求, 回传兑现且 settle 后同 id 拒绝', async () => {
    const w = makeWindow()
    win.windows = [w]
    const events: string[] = []
    const p = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'write file', 5000, (e) => { events.push(e) })
    expect(w.webContents.send).toHaveBeenCalledTimes(1)
    const [channel, payload] = (w.webContents.send as any).mock.calls[0]
    expect(channel).toBe('chat:onToolConfirm')
    expect(payload).toMatchObject({ conversationId: 'c1', runId: 'r1', toolName: 'Write', prompt: 'write file', timeoutMs: 5000 })
    expect(payload.requestId).toMatch(/^tool_/)
    expect(events).toEqual(['requested'])
    expect(coordinator.resolveToolConfirmation(payload.requestId, true)).toBe(true)
    await expect(p).resolves.toBe(true)
    expect(events).toContain('approved')
    expect(coordinator.resolveToolConfirmation(payload.requestId, true)).toBe(false)
  })

  it('未知 requestId: 一律拒绝', () => {
    expect(coordinator.resolveToolConfirmation('tool_never_existed', true)).toBe(false)
    expect(logStub.warn).toHaveBeenCalled()
  })

  it('超时: 按拒绝处理并上报 timeout', async () => {
    const w = makeWindow()
    win.windows = [w]
    const events: string[] = []
    const p = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 20, (e) => { events.push(e) })
    await expect(p).resolves.toBe(false)
    expect(events).toContain('timeout')
    expect(logStub.warn).toHaveBeenCalled()
  })

  it('超时后迟到回传: settle 幂等, 迟到回传按未知 id 拒绝', async () => {
    const w = makeWindow()
    win.windows = [w]
    const p = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 20)
    const id = (w.webContents.send as any).mock.calls[0][1].requestId
    await expect(p).resolves.toBe(false)
    expect(coordinator.resolveToolConfirmation(id, true)).toBe(false)
  })

  it('onEvent 抛错不干扰确认决策', async () => {
    const w = makeWindow()
    win.windows = [w]
    const p = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 5000, () => { throw new Error('metrics down') })
    const id = (w.webContents.send as any).mock.calls[0][1].requestId
    expect(coordinator.resolveToolConfirmation(id, true)).toBe(true)
    await expect(p).resolves.toBe(true)
  })

  it('rejectToolConfirmations: 只拒谓词命中项, 其余仍可确认', async () => {
    const w1 = makeWindow()
    const w2 = makeWindow()
    // 每次请求只广播给当时的可见窗口, 便于从各自窗口捕获 requestId
    win.windows = [w1]
    const p1 = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 5000)
    win.windows = [w2]
    const p2 = coordinator.requestToolConfirmationForRun('c2', 'r2', 'Edit', 'p', 5000)
    const id1 = (w1.webContents.send as any).mock.calls[0][1].requestId
    const id2 = (w2.webContents.send as any).mock.calls[0][1].requestId
    coordinator.rejectToolConfirmations((pending) => pending.runId === 'r1')
    await expect(p1).resolves.toBe(false)
    expect(coordinator.resolveToolConfirmation(id1, true)).toBe(false)
    expect(coordinator.resolveToolConfirmation(id2, true)).toBe(true)
    await expect(p2).resolves.toBe(true)
  })

  it('已销毁窗口被过滤, 不接收确认请求', async () => {
    const dead = makeWindow(true)
    const alive = makeWindow(false)
    win.windows = [dead, alive]
    const p = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 5000)
    expect(dead.webContents.send).not.toHaveBeenCalled()
    expect(alive.webContents.send).toHaveBeenCalledTimes(1)
    const id = (alive.webContents.send as any).mock.calls[0][1].requestId
    coordinator.resolveToolConfirmation(id, true)
    await expect(p).resolves.toBe(true)
  })
})

describe('ConfirmationCoordinator - 执行计划确认', () => {
  it('无渲染窗口: 拒绝执行(fail-safe), 不盲执行', async () => {
    const ok = await coordinator.requestPlanConfirmation('c1', '删除所有文件', [
      { order: 1, description: 'd', status: 'pending', params: {} },
    ])
    expect(ok).toBe(false)
    expect(logStub.warn).toHaveBeenCalled()
  })

  it('广播执行计划且 riskLevel 三档分档(≤2 low / 3-5 medium / >5 high)', async () => {
    const w = makeWindow()
    win.windows = [w]
    const p = coordinator.requestPlanConfirmation('c1', 'instruction', [
      { order: 1, description: 'a', status: 'pending', params: {} },
      { order: 2, description: 'b', status: 'pending', params: {} },
    ])
    expect(w.webContents.send).toHaveBeenCalledTimes(1)
    const [channel, payload] = (w.webContents.send as any).mock.calls[0]
    expect(channel).toBe('chat:onTaskPlan')
    expect(payload).toMatchObject({ conversationId: 'c1', instruction: 'instruction' })
    expect(payload.planId).toMatch(/^plan_/)
    expect(payload.riskLevel).toBe('low')
    coordinator.resolveTaskConfirmation(payload.planId, true)
    await expect(p).resolves.toBe(true)

    const w2 = makeWindow()
    win.windows = [w2]
    const steps4 = Array.from({ length: 4 }, (_, i) => ({ order: i + 1, description: `s${i}`, status: 'pending', params: {} }))
    const p2 = coordinator.requestPlanConfirmation('c2', 'x', steps4)
    const payload2 = (w2.webContents.send as any).mock.calls[0][1]
    expect(payload2.riskLevel).toBe('medium')
    coordinator.resolveTaskConfirmation(payload2.planId, false)
    await expect(p2).resolves.toBe(false)

    const w3 = makeWindow()
    win.windows = [w3]
    const steps6 = Array.from({ length: 6 }, (_, i) => ({ order: i + 1, description: `s${i}`, status: 'pending', params: {} }))
    const p3 = coordinator.requestPlanConfirmation('c3', 'x', steps6)
    const payload3 = (w3.webContents.send as any).mock.calls[0][1]
    expect(payload3.riskLevel).toBe('high')
    coordinator.resolveTaskConfirmation(payload3.planId, true)
    await expect(p3).resolves.toBe(true)
  })

  it('计划超时: 拒绝执行', async () => {
    const w = makeWindow()
    win.windows = [w]
    const p = coordinator.requestPlanConfirmation('c1', 'x', [
      { order: 1, description: 'd', status: 'pending', params: {} },
    ], 20)
    await expect(p).resolves.toBe(false)
    expect(logStub.warn).toHaveBeenCalled()
  })
})

describe('ConfirmationCoordinator - 共用回传与单步广播', () => {
  it('resolveTaskConfirmation: 已知 planId 走计划表, 未知回落工具确认表, 完全未知拒绝', async () => {
    const w = makeWindow()
    win.windows = [w]
    const toolP = coordinator.requestToolConfirmationForRun('c1', 'r1', 'Write', 'p', 5000)
    const toolId = (w.webContents.send as any).mock.calls[0][1].requestId
    const planP = coordinator.requestPlanConfirmation('c1', 'x', [
      { order: 1, description: 'd', status: 'pending', params: {} },
    ], 5000)
    const planId = (w.webContents.send as any).mock.calls[1][1].planId
    expect(coordinator.resolveTaskConfirmation(planId, true)).toBe(true)
    await expect(planP).resolves.toBe(true)
    expect(coordinator.resolveTaskConfirmation(toolId, true)).toBe(true)
    await expect(toolP).resolves.toBe(true)
    expect(coordinator.resolveTaskConfirmation('never_seen_999', true)).toBe(false)
  })

  it('broadcastTaskStep: 带会话前缀广播单步状态', () => {
    const w = makeWindow()
    win.windows = [w]
    coordinator.broadcastTaskStep('c9', { planId: 'plan_1', order: 2, status: 'running', description: 'd' })
    expect(w.webContents.send).toHaveBeenCalledWith('chat:onTaskStep', {
      conversationId: 'c9', planId: 'plan_1', order: 2, status: 'running', description: 'd',
    })
  })
})
