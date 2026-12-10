/**
 * New World - useTaskLogs 单测 (inc-175)
 *
 * task:log:* 域渲染端消费面的直接单测:get/query/delete/export/stats/retry 六通道。
 * 覆盖:列表加载(过滤传导/API 缺失静默降级/success:false 与异常降级)/ 统计 /
 * refresh 并行 / 详情(即时呈现+补查,失败保留不谎报)/ 重试(确认门+真实调用+失败)/
 * 删除(确认门)/ 导出预览(内容+空内容提示+格式切换)/ 复制(有/无 clipboard)。
 * electronAPI.task 全替身,ElMessage/ElMessageBox 深路径桩,t 用 key 透传便于断言。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  warnings: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
    warning: (m: string) => { ui.warnings.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
  },
}))

const taskApi = vi.hoisted(() => ({
  queryLogs: vi.fn(),
  getStats: vi.fn(),
  getLog: vi.fn(),
  deleteLog: vi.fn(),
  exportLog: vi.fn(),
  retry: vi.fn(),
  cancelExecution: vi.fn(),
  cancel: vi.fn(),
}))

import { useTaskLogs } from '../../src/composables/useTaskLogs'

const t = (key: string) => key

function setup() {
  return useTaskLogs({ t })
}

const ENTRY = {
  id: 'task-1',
  conversationId: 'system_schedule',
  instruction: 'do cleanup',
  mode: 'safe',
  status: 'failed',
  steps: [
    { order: 1, operation: 'filesystem', description: 'delete tmp', params: {}, status: 'failed', error: 'perm denied' },
  ],
  summary: '',
  error: 'step failed',
  duration: 1500,
  createdAt: 1700000000000,
  retryCount: 0,
}

const STATS = { total: 3, success: 1, failed: 1, cancelled: 1, byMode: { safe: 2, craft: 1 } }

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.warnings = []
  ui.confirmMode = 'ok'
  for (const fn of Object.values(taskApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { task: taskApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useTaskLogs: 初始状态与列表加载', () => {
  it('初始状态为空列表、supported=true、无加载', () => {
    const m = setup()
    expect(m.logs.value).toEqual([])
    expect(m.stats.value).toBeNull()
    expect(m.supported.value).toBe(true)
    expect(m.loading.value).toBe(false)
    expect(m.filterStatus.value).toBe('')
    expect(m.keyword.value).toBe('')
  })

  it('loadLogs 成功 → 写入列表,无过滤时查询体为空对象', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [ENTRY] })
    const m = setup()
    await m.loadLogs()
    expect(taskApi.queryLogs).toHaveBeenCalledTimes(1)
    expect(taskApi.queryLogs).toHaveBeenCalledWith({})
    expect(m.logs.value).toEqual([ENTRY])
    expect(m.loading.value).toBe(false)
    expect(ui.errors).toEqual([])
  })

  it('loadLogs 过滤传导:状态+关键字(去空格)进入查询体', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    m.filterStatus.value = 'failed'
    m.keyword.value = '  cleanup  '
    await m.loadLogs()
    expect(taskApi.queryLogs).toHaveBeenCalledWith({ status: 'failed', keyword: 'cleanup' })
  })

  it('loadLogs API 缺失 → supported=false 静默降级(不弹 toast、不动列表)', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const m = setup()
    await m.loadLogs()
    expect(m.supported.value).toBe(false)
    expect(m.logs.value).toEqual([])
    expect(ui.errors).toEqual([])
    expect(ui.warnings).toEqual([])
  })

  it('loadLogs success:false → 用后端 error 提示', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.loadLogs()
    expect(ui.errors).toContain('boom')
  })

  it('loadLogs success:false 无 error → 用 loadFailed 文案', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: false })
    const m = setup()
    await m.loadLogs()
    expect(ui.errors).toContain('taskHistory.loadFailed')
  })

  it('loadLogs 调用异常 → loadFailed 提示且不抛出', async () => {
    taskApi.queryLogs.mockRejectedValue(new Error('network'))
    const m = setup()
    await m.loadLogs()
    expect(ui.errors).toContain('taskHistory.loadFailed')
    expect(m.loading.value).toBe(false)
  })
})

describe('useTaskLogs: 统计与刷新', () => {
  it('loadStats 成功 → 写入统计', async () => {
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.loadStats()
    expect(m.stats.value).toEqual(STATS)
  })

  it('loadStats API 缺失 → supported=false 不抛出', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const m = setup()
    await m.loadStats()
    expect(m.supported.value).toBe(false)
    expect(m.stats.value).toBeNull()
  })

  it('refresh 并行加载列表与统计', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [ENTRY] })
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.refresh()
    expect(taskApi.queryLogs).toHaveBeenCalledTimes(1)
    expect(taskApi.getStats).toHaveBeenCalledTimes(1)
    expect(m.logs.value).toEqual([ENTRY])
    expect(m.stats.value).toEqual(STATS)
  })
})

describe('useTaskLogs: 详情', () => {
  it('openDetail 即时呈现列表项并按 id 补查最新记录', async () => {
    const fresh = { ...ENTRY, status: 'success', summary: 'done' }
    taskApi.getLog.mockResolvedValue({ success: true, data: fresh })
    const m = setup()
    await m.openDetail(ENTRY as any)
    expect(m.detailVisible.value).toBe(true)
    expect(taskApi.getLog).toHaveBeenCalledWith('task-1')
    expect(m.detail.value).toEqual(fresh)
  })

  it('openDetail getLog 失败 → 保留列表项(不谎报、不清空)', async () => {
    taskApi.getLog.mockResolvedValue({ success: false, error: 'gone' })
    const m = setup()
    await m.openDetail(ENTRY as any)
    expect(m.detail.value).toEqual(ENTRY)
  })

  it('openDetail getLog 调用异常 → 保留列表项', async () => {
    taskApi.getLog.mockRejectedValue(new Error('x'))
    const m = setup()
    await m.openDetail(ENTRY as any)
    expect(m.detail.value).toEqual(ENTRY)
    expect(m.detailVisible.value).toBe(true)
  })

  it('closeDetail 关闭详情', async () => {
    const m = setup()
    m.detailVisible.value = true
    m.closeDetail()
    expect(m.detailVisible.value).toBe(false)
  })
})

describe('useTaskLogs: 重试(真实重执行,确认门先行)', () => {
  it('确认 → retry(id) 被调用,成功提示并刷新', async () => {
    taskApi.retry.mockResolvedValue({ success: true, data: { status: 'success' } })
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [] })
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.handleRetry(ENTRY as any)
    expect(taskApi.retry).toHaveBeenCalledTimes(1)
    expect(taskApi.retry).toHaveBeenCalledWith('task-1')
    expect(ui.success).toContain('taskHistory.retrySuccess')
    // refresh 被触发(列表+统计各重读一次)
    expect(taskApi.queryLogs).toHaveBeenCalledTimes(1)
    expect(taskApi.getStats).toHaveBeenCalledTimes(1)
  })

  it('取消确认 → 不调用 retry', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleRetry(ENTRY as any)
    expect(taskApi.retry).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('API 缺失 → notSupported 提示,不调用 retry', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const m = setup()
    await m.handleRetry(ENTRY as any)
    expect(ui.warnings).toContain('taskHistory.notSupported')
    expect(taskApi.retry).not.toHaveBeenCalled()
  })

  it('retry success:false → 用后端 error 提示', async () => {
    taskApi.retry.mockResolvedValue({ success: false, error: 'no plan' })
    const m = setup()
    await m.handleRetry(ENTRY as any)
    expect(ui.errors).toContain('no plan')
    expect(ui.success).toEqual([])
  })

  it('retry 调用异常 → retryFailed 提示', async () => {
    taskApi.retry.mockRejectedValue(new Error('crash'))
    const m = setup()
    await m.handleRetry(ENTRY as any)
    expect(ui.errors).toContain('taskHistory.retryFailed')
  })

  it('防重入:pending 期间再次调用直接返回', async () => {
    let resolveRetry: (v: any) => void
    taskApi.retry.mockReturnValue(new Promise((res) => { resolveRetry = res }))
    const m = setup()
    const first = m.handleRetry(ENTRY as any)
    await Promise.resolve() // 让确认门通过
    expect(m.actionPending.value['retry_task-1']).toBe(true)
    await m.handleRetry(ENTRY as any) // 重入应被拦截
    expect(taskApi.retry).toHaveBeenCalledTimes(1)
    resolveRetry!({ success: true, data: {} })
    await first
  })
})

describe('useTaskLogs: 删除(确认门先行)', () => {
  it('确认 → deleteLog(id) 被调用,成功提示并刷新', async () => {
    taskApi.deleteLog.mockResolvedValue({ success: true, data: true })
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [] })
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.handleDelete(ENTRY as any)
    expect(taskApi.deleteLog).toHaveBeenCalledTimes(1)
    expect(taskApi.deleteLog).toHaveBeenCalledWith('task-1')
    expect(ui.success).toContain('taskHistory.deleteSuccess')
  })

  it('取消确认 → 不调用 deleteLog', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleDelete(ENTRY as any)
    expect(taskApi.deleteLog).not.toHaveBeenCalled()
  })

  it('deleteLog success:false → 用后端 error 提示', async () => {
    taskApi.deleteLog.mockResolvedValue({ success: false, error: 'locked' })
    const m = setup()
    await m.handleDelete(ENTRY as any)
    expect(ui.errors).toContain('locked')
  })
})

describe('useTaskLogs: 导出预览(应用内,不落盘)', () => {
  it('openExport → exportLog(id, json) 被调用,内容写入预览,对话框打开', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: '{"id":"task-1"}' })
    const m = setup()
    await m.openExport(ENTRY as any)
    expect(taskApi.exportLog).toHaveBeenCalledWith('task-1', 'json')
    expect(m.exportVisible.value).toBe(true)
    expect(m.exportContent.value).toBe('{"id":"task-1"}')
    expect(m.exportFormat.value).toBe('json')
  })

  it('openExport 指定 txt 格式', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'text log' })
    const m = setup()
    await m.openExport(ENTRY as any, 'txt')
    expect(taskApi.exportLog).toHaveBeenCalledWith('task-1', 'txt')
    expect(m.exportFormat.value).toBe('txt')
  })

  it('导出内容为空(记录不存在)→ exportEmpty 提示', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: '' })
    const m = setup()
    await m.openExport(ENTRY as any)
    expect(ui.warnings).toContain('taskHistory.exportEmpty')
    expect(m.exportContent.value).toBe('')
  })

  it('exportLog success:false → exportFailed 提示', async () => {
    taskApi.exportLog.mockResolvedValue({ success: false, error: 'io' })
    const m = setup()
    await m.openExport(ENTRY as any)
    expect(ui.errors).toContain('io')
    expect(m.exportContent.value).toBe('')
  })

  it('setExportFormat 切换格式并重取内容', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'x' })
    const m = setup()
    await m.openExport(ENTRY as any)
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'text version' })
    await m.setExportFormat('txt')
    expect(m.exportFormat.value).toBe('txt')
    expect(taskApi.exportLog).toHaveBeenLastCalledWith('task-1', 'txt')
    expect(m.exportContent.value).toBe('text version')
  })

  it('setExportFormat 同格式 → 不重取', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'x' })
    const m = setup()
    await m.openExport(ENTRY as any)
    const calls = taskApi.exportLog.mock.calls.length
    await m.setExportFormat('json')
    expect(taskApi.exportLog.mock.calls.length).toBe(calls)
  })

  it('closeExport 重置预览状态', async () => {
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'x' })
    const m = setup()
    await m.openExport(ENTRY as any)
    m.closeExport()
    expect(m.exportVisible.value).toBe(false)
    expect(m.exportContent.value).toBe('')
    expect(m.exportTaskId.value).toBe('')
  })
})

describe('useTaskLogs: 复制导出内容', () => {
  it('有 clipboard → 写入并成功提示', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    ;(globalThis as any).navigator = { ...(globalThis as any).navigator, clipboard: { writeText } }
    const m = setup()
    m.exportContent.value = 'payload'
    await m.copyExport()
    expect(writeText).toHaveBeenCalledWith('payload')
    expect(ui.success).toContain('taskHistory.copySuccess')
  })

  it('无 clipboard → copyFailed 提示(不静默)', async () => {
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: undefined, configurable: true })
    const m = setup()
    m.exportContent.value = 'payload'
    await m.copyExport()
    expect(ui.warnings).toContain('taskHistory.copyFailed')
    expect(ui.success).toEqual([])
  })

  it('clipboard 写入异常 → copyFailed 提示', async () => {
    ;(globalThis as any).navigator = { ...(globalThis as any).navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } }
    const m = setup()
    m.exportContent.value = 'payload'
    await m.copyExport()
    expect(ui.warnings).toContain('taskHistory.copyFailed')
  })
})

describe('useTaskLogs: 取消运行中任务(inc-181 真实取消管线)', () => {
  const RUNNING = { ...ENTRY, id: 'task-run', status: 'running' }

  beforeEach(() => {
    taskApi.cancelExecution.mockResolvedValue({ success: true, data: true })
    taskApi.cancel.mockResolvedValue({ success: true, data: true })
  })

  it('确认门取消 → 不调用取消通道', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(taskApi.cancelExecution).not.toHaveBeenCalled()
    expect(taskApi.cancel).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('真实中止:cancelExecution → data:true → 成功提示并刷新', async () => {
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [] })
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(taskApi.cancelExecution).toHaveBeenCalledTimes(1)
    expect(taskApi.cancelExecution).toHaveBeenCalledWith('task-run')
    expect(taskApi.cancel).not.toHaveBeenCalled()
    expect(ui.success).toContain('taskHistory.cancelSuccess')
    expect(taskApi.queryLogs).toHaveBeenCalledTimes(1)
  })

  it('残留运行态:cancelExecution → data:false → 降级 task:log:cancel 如实标记', async () => {
    taskApi.cancelExecution.mockResolvedValue({ success: true, data: false })
    taskApi.queryLogs.mockResolvedValue({ success: true, data: [] })
    taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(taskApi.cancelExecution).toHaveBeenCalledWith('task-run')
    expect(taskApi.cancel).toHaveBeenCalledWith('task-run')
    expect(ui.success).toContain('taskHistory.cancelStale')
  })

  it('残留标记失败 → 显式报错不谎报', async () => {
    taskApi.cancelExecution.mockResolvedValue({ success: true, data: false })
    taskApi.cancel.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(ui.errors).toContain('boom')
    expect(ui.success).toEqual([])
  })

  it('cancelExecution success:false → 报错且不降级标记', async () => {
    taskApi.cancelExecution.mockResolvedValue({ success: false, error: 'ipc down' })
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(taskApi.cancel).not.toHaveBeenCalled()
    expect(ui.errors).toContain('ipc down')
  })

  it('调用异常 → 显式报错', async () => {
    taskApi.cancelExecution.mockRejectedValue(new Error('x'))
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(ui.errors).toContain('taskHistory.cancelFailed')
  })

  it('task 命名空间缺取消方法 → warning 不支持,不调用', async () => {
    ;(globalThis as any).window.electronAPI = { task: { queryLogs: vi.fn(), getStats: vi.fn() } }
    const m = setup()
    await m.handleCancel(RUNNING as any)
    expect(ui.warnings).toContain('taskHistory.notSupported')
    expect(taskApi.cancelExecution).not.toHaveBeenCalled()
  })
})