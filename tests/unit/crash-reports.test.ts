/**
 * New World - useCrashReports 单测(inc-167,崩溃详情不可达收口)
 *
 * 反馈弹窗崩溃报告浏览簇接线:
 * 计数回读(成功/API 缺失静默落 0/异常落账不中断)/
 * 列表回读(成功同步 count 并清理失效展开项/API 缺失显式警告/失败信封与异常显式提示)/
 * 详情展开收起(同 id 切换)/
 * 清除(confirm 取消不调 IPC/成功重置状态并提示清除数/失败信封显式提示不重置/API 缺失不弹 confirm)。
 * ElMessage/ElMessageBox 替身 + window.electronAPI defineProperty 注入(同 inc-165/166 接线单测模式)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
  messageWarning: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (...args: any[]) => holder.messageSuccess(...args),
    error: (...args: any[]) => holder.messageError(...args),
    warning: (...args: any[]) => holder.messageWarning(...args),
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: (...args: any[]) => holder.confirm(...args),
  },
}))

import { useCrashReports } from '../../src/composables/useCrashReports'

const report = (id: string) => ({
  id,
  data: {
    timestamp: '2026-12-10T12:00:00.000Z',
    type: 'uncaughtException',
    error: { name: 'Error', message: 'boom', stack: 'Error: boom\n    at x' },
    appVersion: '4.7.0',
    platform: 'win32',
    arch: 'x64',
    nodeVersion: 'v22.0.0',
    uptimeMs: 65000,
  },
})

function mockTaskApi(task: Record<string, unknown>) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { task },
  })
}

function setup() {
  return useCrashReports()
}

beforeEach(() => {
  holder.messageSuccess.mockReset()
  holder.messageError.mockReset()
  holder.messageWarning.mockReset()
  holder.confirm.mockReset()
  mockTaskApi({})
})

describe('useCrashReports - 计数回读', () => {
  it('成功信封 → count 更新', async () => {
    mockTaskApi({ crashCount: vi.fn().mockResolvedValue({ success: true, data: { count: 3 } }) })
    const { count, refreshCrashCount } = setup()
    await refreshCrashCount()
    expect(count.value).toBe(3)
  })

  it('API 缺失 → 静默落 0(徽章缺失不阻塞反馈表单,保留既有宽容口径)', async () => {
    const { count, refreshCrashCount } = setup()
    await refreshCrashCount()
    expect(count.value).toBe(0)
    expect(holder.messageError).not.toHaveBeenCalled()
    expect(holder.messageWarning).not.toHaveBeenCalled()
  })

  it('异常 → 落账并落 0,不中断', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockTaskApi({ crashCount: vi.fn().mockRejectedValue(new Error('boom')) })
    const { count, refreshCrashCount } = setup()
    await refreshCrashCount()
    expect(count.value).toBe(0)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('useCrashReports - 列表回读', () => {
  it('成功 → reports 更新且 count 同步为列表长度', async () => {
    mockTaskApi({ crashList: vi.fn().mockResolvedValue({ success: true, data: [report('a'), report('b')] }) })
    const { reports, count, loadReports } = setup()
    await loadReports()
    expect(reports.value.map((r) => r.id)).toEqual(['a', 'b'])
    expect(count.value).toBe(2)
  })

  it('成功 → 清理失效 expandedId(报告已被清除)', async () => {
    mockTaskApi({ crashList: vi.fn().mockResolvedValue({ success: true, data: [report('a')] }) })
    const { expandedId, loadReports, toggleDetail } = setup()
    toggleDetail('gone')
    await loadReports()
    expect(expandedId.value).toBeNull()
  })

  it('API 缺失 → 显式不可用警告', async () => {
    const { reports, loadReports } = setup()
    await loadReports()
    expect(reports.value).toEqual([])
    expect(holder.messageWarning).toHaveBeenCalled()
  })

  it('失败信封 → 显式 error 提示(带主进程 error 文案)', async () => {
    mockTaskApi({ crashList: vi.fn().mockResolvedValue({ success: false, error: '读取失败' }) })
    const { loadReports } = setup()
    await loadReports()
    expect(holder.messageError).toHaveBeenCalledWith('读取失败')
  })

  it('异常 → 显式 error 提示并落账', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockTaskApi({ crashList: vi.fn().mockRejectedValue(new Error('ipc down')) })
    const { loadReports } = setup()
    await loadReports()
    expect(holder.messageError).toHaveBeenCalled()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('useCrashReports - 详情展开收起', () => {
  it('同 id 展开后收起,异 id 切换', () => {
    const { expandedId, toggleDetail } = setup()
    toggleDetail('a')
    expect(expandedId.value).toBe('a')
    toggleDetail('b')
    expect(expandedId.value).toBe('b')
    toggleDetail('b')
    expect(expandedId.value).toBeNull()
  })
})

describe('useCrashReports - 清除', () => {
  it('confirm 取消 → 不调 IPC', async () => {
    const crashClear = vi.fn()
    holder.confirm.mockRejectedValue('cancel')
    mockTaskApi({ crashClear })
    const { clearReports } = setup()
    await clearReports()
    expect(crashClear).not.toHaveBeenCalled()
  })

  it('成功 → 重置状态并提示清除数', async () => {
    holder.confirm.mockResolvedValue('confirm')
    mockTaskApi({
      crashList: vi.fn().mockResolvedValue({ success: true, data: [report('a')] }),
      crashClear: vi.fn().mockResolvedValue({ success: true, data: { cleared: 1 } }),
    })
    const { reports, count, expandedId, loadReports, toggleDetail, clearReports } = setup()
    await loadReports()
    toggleDetail('a')
    expect(reports.value).toHaveLength(1)
    await clearReports()
    expect(reports.value).toEqual([])
    expect(count.value).toBe(0)
    expect(expandedId.value).toBeNull()
    expect(holder.messageSuccess).toHaveBeenCalledWith('已清除 1 份崩溃报告')
  })

  it('失败信封 → 显式 error 提示,不重置状态', async () => {
    holder.confirm.mockResolvedValue('confirm')
    mockTaskApi({
      crashList: vi.fn().mockResolvedValue({ success: true, data: [report('a')] }),
      crashClear: vi.fn().mockResolvedValue({ success: false, error: '被占用' }),
    })
    const { reports, loadReports, clearReports } = setup()
    await loadReports()
    await clearReports()
    expect(reports.value).toHaveLength(1)
    expect(holder.messageError).toHaveBeenCalledWith('被占用')
  })

  it('API 缺失 → 显式不可用警告,不弹 confirm', async () => {
    const { clearReports } = setup()
    await clearReports()
    expect(holder.confirm).not.toHaveBeenCalled()
    expect(holder.messageWarning).toHaveBeenCalled()
  })
})
