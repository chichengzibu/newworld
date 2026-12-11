import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tasks: [] as any[],
  history: [] as any[],
  executeTask: vi.fn(),
  cancelTask: vi.fn(),
  completeTask: vi.fn(),
  sets: [] as Array<[string, unknown]>,
}))

vi.mock('electron', () => ({
  Notification: class {
    static isSupported() { return false }
    show() {}
  },
}))

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: {
    getInstance: () => ({
      get: (key: string) => {
        if (key === 'schedule.tasks') return state.tasks
        if (key === 'schedule.history') return state.history
        return undefined
      },
      set: (key: string, value: unknown) => {
        state.sets.push([key, value])
        if (key === 'schedule.tasks') state.tasks = value as any[]
        if (key === 'schedule.history') state.history = value as any[]
      },
    }),
  },
}))

vi.mock('../../electron/task/TaskExecutor', () => ({
  TaskExecutor: {
    getInstance: () => ({ executeTask: state.executeTask }),
  },
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  },
}))

vi.mock('../../electron/task/TaskLog', () => ({
  TaskLog: {
    getInstance: () => ({
      startTask: () => 'log_1',
      updateStep: vi.fn(),
      completeTask: state.completeTask,
      cancelTask: state.cancelTask,
      logs: new Map(),
    }),
  },
}))

vi.mock('../../electron/permissions/PermissionManager', () => ({
  PermissionManager: {
    getInstance: () => ({ checkPermission: () => ({ allowed: true }) }),
  },
}))

vi.mock('../../electron/task/ScheduledTaskPlanner', () => ({
  planScheduledInstruction: vi.fn().mockResolvedValue([
    {
      id: 'step_1',
      order: 1,
      type: 'read_file',
      description: '读取文件',
      params: { path: 'A:/ok.txt' },
      status: 'pending',
    },
  ]),
  permissionForScheduledStep: () => ({}),
}))

import { ScheduleTaskManager } from '../../electron/task/ScheduleTask'

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task_due',
    name: '错过的任务',
    instruction: '读取文件',
    scheduleType: 'daily',
    scheduleValue: '09:00',
    enabled: true,
    maxRetries: 0,
    createdAt: Date.now() - 10_000,
    updatedAt: Date.now() - 10_000,
    nextRunTime: Date.now() - 5_000,
    ...overrides,
  }
}

describe('ScheduleTaskManager persistence and catch-up', () => {
  let manager: ScheduleTaskManager | null

  beforeEach(() => {
    vi.clearAllMocks()
    state.tasks = []
    state.history = []
    state.sets = []
    state.executeTask.mockResolvedValue({ success: true, summary: 'ok', result: { steps: [] }, duration: 5 })
    ;(ScheduleTaskManager as any).instance = undefined
    manager = null
  })

  afterEach(() => {
    manager?.destroy()
    ;(ScheduleTaskManager as any).instance = undefined
  })

  it('启动时只补跑一次过期计划并持久化下一次时间', async () => {
    state.tasks = [task()]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      const persisted = state.tasks[0]
      expect(persisted.nextRunTime).toBeGreaterThan(Date.now())
      expect(persisted.lastStatus).toBe('success')
    }, { timeout: 2_000 })
  })

  it('单次任务补跑成功后自动停用，不会持续触发', async () => {
    state.tasks = [task({
      id: 'task_once',
      scheduleType: 'once',
      scheduleValue: new Date(Date.now() - 60_000).toISOString(),
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      expect(state.tasks[0].enabled).toBe(false)
      expect(state.tasks[0].nextRunTime).toBeUndefined()
    }, { timeout: 2_000 })

    await new Promise(resolve => setTimeout(resolve, 1_200))
    expect(state.executeTask).toHaveBeenCalledTimes(1)
  })

  it('用户取消:执行器报告 cancelled → 落 CANCELLED、不重试、不计失败', async () => {
    state.tasks = [task({ maxRetries: 2 })]
    state.executeTask.mockResolvedValue({
      success: false,
      summary: '任务已取消',
      result: { steps: [{ status: 'cancelled', error: 'Task cancelled by user' }] },
      duration: 5,
      cancelled: true,
    })
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      expect(state.cancelTask).toHaveBeenCalledWith('log_1', '用户取消')
      expect(state.completeTask).not.toHaveBeenCalled()
      expect(state.tasks[0].lastStatus).toBe('cancelled')
    }, { timeout: 2_000 })
  })
})
