/**
 * [inc-374] config:clearDialogMemory handler 单测 —— 对话框记忆清除面。
 * 循 inc-372 handler 测试模式: handleMock 记录登记;
 * ConfigStore 单例以显式种子/删除双键保证用例间隔离。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ipcMain } from 'electron'
import { registerAppConfigIpc } from '../../electron/ipc/app-config'
import { LogManager } from '../../electron/core/LogManager'
import { ConfigStore } from '../../electron/core/ConfigStore'

const handleMock = ipcMain.handle as unknown as ReturnType<typeof vi.fn>

const EXPORT_KEY = 'nova.audio.cli.historyLastExportPath'
const IMPORT_KEY = 'nova.audio.cli.historyLastImportPath'

beforeEach(() => {
  handleMock.mockClear()
})

interface ClearResult {
  success: boolean
  data?: { cleared: { exportPath: boolean; importPath: boolean } }
  error?: string
}

function invokeClearHandler(): ClearResult {
  registerAppConfigIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'config:clearDialogMemory')
  if (!call) throw new Error('config:clearDialogMemory handler not registered')
  const handler = call[1] as (...args: unknown[]) => ClearResult
  return handler({})
}

function resetMemoryKeys(): void {
  const store = ConfigStore.getInstance()
  store.delete(EXPORT_KEY)
  store.delete(IMPORT_KEY)
}

describe('[inc-374] config:clearDialogMemory handler', () => {
  it('clears both keys and honestly reports cleared=true for each', () => {
    resetMemoryKeys()
    const store = ConfigStore.getInstance()
    store.set(EXPORT_KEY, 'C:/evidence/old.json')
    store.set(IMPORT_KEY, 'C:/exchange/old.json')

    const res = invokeClearHandler()
    expect(res.success).toBe(true)
    expect(res.data?.cleared).toEqual({ exportPath: true, importPath: true })
    expect(store.get(EXPORT_KEY)).toBeUndefined()
    expect(store.get(IMPORT_KEY)).toBeUndefined()
  })

  it('reports cleared=false for both keys when no memory exists', () => {
    resetMemoryKeys()
    const res = invokeClearHandler()
    expect(res.success).toBe(true)
    expect(res.data?.cleared).toEqual({ exportPath: false, importPath: false })
  })

  it('reports per-key honesty when only one key exists', () => {
    resetMemoryKeys()
    const store = ConfigStore.getInstance()
    store.set(EXPORT_KEY, 'C:/evidence/old.json')

    const res = invokeClearHandler()
    expect(res.success).toBe(true)
    expect(res.data?.cleared).toEqual({ exportPath: true, importPath: false })
    expect(store.get(EXPORT_KEY)).toBeUndefined()
  })
})