/**
 * New World - ScheduleTask 有效期三态模型单测 (inc-429「调度产品化三件套」之一)
 *
 * 行为级证据:
 *   · date 型:now > at 且任务启用中 → 启动即停用(enabled=false、nextRunTime=undefined)
 *     + 一次性 expire 通知;到期任务不参与错过补跑(违背有效期语义)。
 *   · 一次性:重启后(expireNotifiedAt 已持久化)不重发 expire(停用照常);
 *     updateTask 变更 expires → 重置标记(新有效期可再次提醒);未携带 expires 的更新不动标记。
 *   · runs 型:runCount >= maxRuns → 停用;未满 → 不停用;本次执行后满额 → 执行尾停用。
 *   · runCount 每次调度触发 +1(成功/失败/取消都计)。
 *   · 非法 at/maxRuns fail-closed 到「不过期」(坏配置不误停任务)。
 * 通知器全程 mock(断言调用参数);执行器/规划器 mock 沿用 schedule-task-manager.test.ts 口径。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tasks: [] as any[],
  history: [] as any[],
  executeTask: vi.fn(),
  cancelTask: vi.fn(),
  completeTask: vi.fn(),
  notify: vi.fn(),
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

vi.mock('../../electron/task/ScheduleNotifier', () => ({
  ScheduleNotifier: {
    getInstance: () => ({
      notify: state.notify,
      listIntents: () => [],
      clearIntents: vi.fn(),
      // inc-429 保真修正:constructor 注入持久运行历史 provider(角标/横幅计数源),mock 须同签名。
      setHistoryProvider: vi.fn(),
    }),
  },
}))

import { ScheduleTaskManager } from '../../electron/task/ScheduleTask'

/** 默认 nextRunTime 在未来:不触发错过补跑(补跑相关用例单独覆写)。 */
function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task_exp',
    name: '有效期试验',
    instruction: '读取文件',
    scheduleType: 'daily',
    scheduleValue: '09:00',
    enabled: true,
    maxRetries: 0,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    nextRunTime: Date.now() + 60 * 60 * 1000,
    ...overrides,
  }
}

function expireNotifyCalls(): Array<unknown[]> {
  return state.notify.mock.calls.filter((c) => c[0] === 'expire')
}

describe('ScheduleTaskManager: date 型有效期与一次性标记', () => {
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

  it('date 已过 + 启用中 → 启动停用 + 一次性 expire 通知;不参与错过补跑', async () => {
    state.tasks = [task({
      nextRunTime: Date.now() - 5_000,
      expires: { kind: 'date', at: Date.now() - 1_000 },
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.tasks[0].enabled).toBe(false)
      expect(state.tasks[0].nextRunTime).toBeUndefined()
      expect(typeof state.tasks[0].expireNotifiedAt).toBe('number')
    }, { timeout: 2_000 })
    expect(state.executeTask).not.toHaveBeenCalled()
    const calls = expireNotifyCalls()
    expect(calls).toHaveLength(1)
    expect((calls[0][1] as any).id).toBe('task_exp')
  })

  it('date 未到 → 不停用,错过补跑照常', async () => {
    state.tasks = [task({
      nextRunTime: Date.now() - 5_000,
      expires: { kind: 'date', at: Date.now() + 60_000 },
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
    }, { timeout: 2_000 })
    expect(state.tasks[0].enabled).toBe(true)
    expect(expireNotifyCalls()).toHaveLength(0)
  })

  it('一次性:重启后标记已在 → 停用照常但不重发 expire', async () => {
    state.tasks = [task({
      expires: { kind: 'date', at: Date.now() - 1_000 },
      expireNotifiedAt: Date.now() - 500,
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.tasks[0].enabled).toBe(false)
    }, { timeout: 2_000 })
    expect(expireNotifyCalls()).toHaveLength(0)
  })

  it('updateTask:改 expires 重置标记;改名(未携带 expires)不动标记', async () => {
    state.tasks = [task({
      expires: { kind: 'date', at: Date.now() + 60_000 },
      expireNotifiedAt: 123,
    })]
    manager = ScheduleTaskManager.getInstance()
    await new Promise((resolve) => setTimeout(resolve, 50))

    manager!.updateTask('task_exp', { name: '改名' })
    expect(state.tasks[0].expireNotifiedAt).toBe(123)

    manager!.updateTask('task_exp', { expires: { kind: 'date', at: Date.now() + 120_000 } })
    expect(state.tasks[0].expireNotifiedAt).toBeUndefined()
  })

  it('非法 at/maxRuns fail-closed 到「不过期」(坏配置不误停任务)', async () => {
    state.tasks = [
      task({ id: 'bad_date', nextRunTime: Date.now() - 5_000, expires: { kind: 'date', at: 'yesterday' } }),
      task({ id: 'bad_runs', expires: { kind: 'runs', maxRuns: 0 } }),
    ]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      // bad_date 不被判到期 → 错过补跑照常执行(恰为「不过期」的行为证据)
      expect(state.executeTask).toHaveBeenCalledTimes(1)
    }, { timeout: 2_000 })
    expect(state.tasks[0].enabled).toBe(true)
    expect(state.tasks[1].enabled).toBe(true)
  })
})

describe('ScheduleTaskManager: runs 型有效期与 runCount', () => {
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

  it('runCount 已满 maxRuns → 启动停用 + expire 通知;不补跑', async () => {
    state.tasks = [task({
      nextRunTime: Date.now() - 5_000,
      expires: { kind: 'runs', maxRuns: 2 },
      runCount: 2,
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.tasks[0].enabled).toBe(false)
      expect(typeof state.tasks[0].expireNotifiedAt).toBe('number')
    }, { timeout: 2_000 })
    expect(state.executeTask).not.toHaveBeenCalled()
    expect(expireNotifyCalls()).toHaveLength(1)
  })

  it('runCount 未满 maxRuns → 不停用', async () => {
    state.tasks = [task({
      expires: { kind: 'runs', maxRuns: 3 },
      runCount: 1,
    })]
    manager = ScheduleTaskManager.getInstance()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.tasks[0].enabled).toBe(true)
    expect(expireNotifyCalls()).toHaveLength(0)
  })

  it('本次执行后满额 → runCount +1、执行尾停用 + expire 通知', async () => {
    state.tasks = [task({
      nextRunTime: Date.now() - 5_000,
      expires: { kind: 'runs', maxRuns: 1 },
      runCount: 0,
    })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      expect(state.tasks[0].runCount).toBe(1)
      expect(state.tasks[0].enabled).toBe(false)
    }, { timeout: 2_000 })
    expect(expireNotifyCalls()).toHaveLength(1)
  })

  it('每次触发 +1:失败也计数,并走 fail 语义', async () => {
    state.executeTask.mockResolvedValue({
      success: false,
      summary: '执行失败',
      result: { steps: [{ status: 'failed', error: 'boom' }] },
      duration: 5,
    })
    state.tasks = [task({ nextRunTime: Date.now() - 5_000 })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      expect(state.tasks[0].runCount).toBe(1)
      expect(state.tasks[0].lastStatus).toBe('failed')
    }, { timeout: 2_000 })
    expect(state.notify.mock.calls.some((c) => c[0] === 'fail')).toBe(true)
  })

  it('每次触发 +1:取消也计数,并走 cancel 语义', async () => {
    state.executeTask.mockResolvedValue({
      success: false,
      summary: '任务已取消',
      result: { steps: [{ status: 'cancelled', error: 'Task cancelled by user' }] },
      duration: 5,
      cancelled: true,
    })
    state.tasks = [task({ nextRunTime: Date.now() - 5_000 })]
    manager = ScheduleTaskManager.getInstance()

    await vi.waitFor(() => {
      expect(state.executeTask).toHaveBeenCalledTimes(1)
      expect(state.tasks[0].runCount).toBe(1)
      expect(state.tasks[0].lastStatus).toBe('cancelled')
    }, { timeout: 2_000 })
    expect(state.notify.mock.calls.some((c) => c[0] === 'cancel')).toBe(true)
  })
})
