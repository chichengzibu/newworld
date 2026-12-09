/**
 * New World - useBackupManager 单测(自 Settings.vue 抽出)
 *
 * 备份簇此前只有 Playwright e2e(backup-restore.spec.ts)覆盖真实应用,
 * 本文件补主进程桥接层的直接单测:列表刷新容错 / 创建(含 includeApiKeys 透传)/
 * 恢复确认门(取消即零副作用)/ 导入选文件 / 导出另存为与 copy / 打开目录,
 * 以及 busy 状态收口。electronAPI 全替身, 不触真实磁盘。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  confirmMode: 'ok' as 'ok' | 'cancel',
  success: [] as string[],
  errors: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
  },
}))

const api = {
  backup: { list: vi.fn(), create: vi.fn(), restore: vi.fn(), copy: vi.fn(), openFolder: vi.fn() },
  dialog: { openFile: vi.fn(), saveFile: vi.fn() },
  file: { showInFolder: vi.fn() },
}
;(globalThis as any).window = (globalThis as any).window || {}
;(globalThis as any).window.electronAPI = api

import { useBackupManager } from '../../src/composables/useBackupManager'

/** t 替身: 带 error 命名参数时把错误文本拼进 key, 便于断言降级文案 */
const t = (key: string, named?: Record<string, unknown>) =>
  named && typeof named.error === 'string' ? `${key}:${named.error}` : key

function setup() {
  return useBackupManager({ t })
}

beforeEach(() => {
  ui.confirmMode = 'ok'
  ui.success = []
  ui.errors = []
  for (const fn of Object.values(api.backup)) fn.mockReset()
  for (const fn of Object.values(api.dialog)) fn.mockReset()
  for (const fn of Object.values(api.file)) fn.mockReset()
})

describe('useBackupManager: 格式化', () => {
  it('formatBackupSize 边界口径', () => {
    const { formatBackupSize } = setup()
    expect(formatBackupSize(0)).toBe('0 B')
    expect(formatBackupSize(-5)).toBe('0 B')
    expect(formatBackupSize(Number.NaN)).toBe('0 B')
    expect(formatBackupSize(512)).toBe('512 B')
    expect(formatBackupSize(2048)).toBe('2.0 KB')
    expect(formatBackupSize(5 * 1024 * 1024)).toBe('5.0 MB')
  })

  it('formatBackupTime 异常输入降级为字符串', () => {
    const { formatBackupTime } = setup()
    expect(typeof formatBackupTime(1700000000000)).toBe('string')
    expect(formatBackupTime(Number.NaN)).toBe('Invalid Date')
  })
})

describe('useBackupManager: 列表刷新', () => {
  it('成功时写入列表, 失败或非法结构时清空', async () => {
    const m = setup()
    api.backup.list.mockResolvedValue({ success: true, data: [{ filePath: 'a.zip' }] })
    await m.refreshBackupList()
    expect(m.backupList.value).toEqual([{ filePath: 'a.zip' }])

    api.backup.list.mockResolvedValue({ success: false })
    await m.refreshBackupList()
    expect(m.backupList.value).toEqual([])

    api.backup.list.mockRejectedValue(new Error('bridge down'))
    await m.refreshBackupList()
    expect(m.backupList.value).toEqual([])
  })
})

describe('useBackupManager: 创建备份', () => {
  it('includeApiKeys 透传, 成功后刷新列表并回报, busy 收口', async () => {
    const m = setup()
    api.backup.create.mockResolvedValue({ success: true })
    api.backup.list.mockResolvedValue({ success: true, data: [] })
    await m.handleBackupCreate()
    expect(api.backup.create).toHaveBeenCalledWith({ includeApiKeys: false })
    expect(api.backup.list).toHaveBeenCalled()
    expect(ui.success).toContain('settings.backupCreateOk')
    expect(m.backupBusy.value).toBe(false)

    m.backupIncludeKeys.value = true
    await m.handleBackupCreate()
    expect(api.backup.create).toHaveBeenLastCalledWith({ includeApiKeys: true })
  })

  it('主进程回报失败时错误文案带原始 error', async () => {
    const m = setup()
    api.backup.create.mockResolvedValue({ success: false, error: 'disk full' })
    await m.handleBackupCreate()
    expect(ui.errors).toContain('settings.backupCreateFail:disk full')
    expect(m.backupBusy.value).toBe(false)
  })
})

describe('useBackupManager: 恢复备份', () => {
  it('确认门放行 → 恢复并刷新列表', async () => {
    const m = setup()
    ui.confirmMode = 'ok'
    api.backup.restore.mockResolvedValue({ success: true })
    api.backup.list.mockResolvedValue({ success: true, data: [] })
    await m.handleBackupRestore('x.zip')
    expect(api.backup.restore).toHaveBeenCalledWith('x.zip')
    expect(ui.success).toContain('settings.backupRestoreOk')
    expect(m.backupBusy.value).toBe(false)
  })

  it('确认门取消 → 零副作用(不恢复不提示)', async () => {
    const m = setup()
    ui.confirmMode = 'cancel'
    await m.handleBackupRestore('x.zip')
    expect(api.backup.restore).not.toHaveBeenCalled()
    expect(ui.success).toHaveLength(0)
    expect(ui.errors).toHaveLength(0)
    expect(m.backupBusy.value).toBe(false)
  })
})

describe('useBackupManager: 导入与导出', () => {
  it('导入: 选中 zip 后走恢复流程, 取消选文件零动作', async () => {
    const m = setup()
    api.dialog.openFile.mockResolvedValue({ filePaths: ['C:/backups/x.zip'] })
    api.backup.restore.mockResolvedValue({ success: true })
    api.backup.list.mockResolvedValue({ success: true, data: [] })
    await m.handleBackupImport()
    expect(api.backup.restore).toHaveBeenCalledWith('C:/backups/x.zip')

    ui.success = []
    api.dialog.openFile.mockResolvedValue(undefined)
    await m.handleBackupImport()
    expect(api.backup.restore).toHaveBeenCalledTimes(1)
  })

  it('导出: 另存为后 copy, 取消另存为零动作', async () => {
    const m = setup()
    api.dialog.saveFile.mockResolvedValue({ canceled: true })
    await m.handleBackupExport('C:/backups/x.zip')
    expect(api.backup.copy).not.toHaveBeenCalled()

    api.dialog.saveFile.mockResolvedValue({ filePath: 'C:/out/x.zip' })
    api.backup.copy.mockResolvedValue({ success: true })
    await m.handleBackupExport('C:/backups/x.zip')
    expect(api.backup.copy).toHaveBeenCalledWith('C:/backups/x.zip', 'C:/out/x.zip')
    expect(ui.success).toContain('C:/out/x.zip')
  })

  it('导出 copy 失败时如实报错', async () => {
    const m = setup()
    api.dialog.saveFile.mockResolvedValue({ filePath: 'C:/out/x.zip' })
    api.backup.copy.mockResolvedValue({ success: false, error: 'locked' })
    await m.handleBackupExport('C:/backups/x.zip')
    expect(ui.errors).toContain('locked')
  })
})

describe('useBackupManager: 打开目录', () => {
  it('showInFolder 失败时回报原始错误', async () => {
    const m = setup()
    api.file.showInFolder.mockResolvedValue({ success: false, error: 'nope' })
    await m.handleBackupShow('C:/backups/x.zip')
    expect(api.file.showInFolder).toHaveBeenCalledWith('C:/backups/x.zip')
    expect(ui.errors).toContain('nope')
  })

  it('openFolder 失败时给默认文案', async () => {
    const m = setup()
    api.backup.openFolder.mockResolvedValue({ success: false })
    await m.handleBackupOpenFolder()
    expect(ui.errors).toContain('open folder failed')
  })
})