/**
 * [inc-372] app:recovery:cancel-safe-mode handler 单测 —— 安全模式请求取消面。
 * 循 nova handler 测试模式: handleMock 记录 ipcMain.handle 登记;
 * 账本以 tmpdir 真实文件构造 + setActive; 账本缺位失败关闭(循 request 面口径)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { ipcMain } from 'electron'
import { registerAppConfigIpc } from '../../electron/ipc/app-config'
import { LogManager } from '../../electron/core/LogManager'
import { StartupRecoveryLedger } from '../../electron/core/StartupRecovery'

const handleMock = ipcMain.handle as unknown as ReturnType<typeof vi.fn>

const tempDirs: string[] = []

beforeEach(() => {
  handleMock.mockClear()
})

afterEach(() => {
  StartupRecoveryLedger.setActive(null)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createLedger(requested: boolean): StartupRecoveryLedger {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'nw-cancel-safe-mode-'))
  tempDirs.push(dir)
  const ledger = new StartupRecoveryLedger({
    filePath: path.join(dir, 'startup-recovery.json'),
    now: () => 1000,
  })
  if (requested) ledger.requestSafeMode('user-requested safe mode restart (settings)')
  StartupRecoveryLedger.setActive(ledger)
  return ledger
}

interface CancelResult {
  success: boolean
  data?: { canceled: boolean }
  error?: string
}

function invokeCancelHandler(): CancelResult {
  registerAppConfigIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'app:recovery:cancel-safe-mode')
  if (!call) throw new Error('app:recovery:cancel-safe-mode handler not registered')
  const handler = call[1] as (...args: unknown[]) => CancelResult
  return handler({})
}

describe('[inc-372] app:recovery:cancel-safe-mode handler', () => {
  it('cancels a pending request and honestly reports data.canceled=true', () => {
    const ledger = createLedger(true)
    const res = invokeCancelHandler()
    expect(res.success).toBe(true)
    expect(res.data?.canceled).toBe(true)
    expect(ledger.cancelSafeModeRequest()).toBe(false)
  })

  it('reports data.canceled=false when no request is pending', () => {
    createLedger(false)
    const res = invokeCancelHandler()
    expect(res.success).toBe(true)
    expect(res.data?.canceled).toBe(false)
  })

  it('fails closed when the startup recovery ledger is not initialized', () => {
    StartupRecoveryLedger.setActive(null)
    const res = invokeCancelHandler()
    expect(res.success).toBe(false)
    expect(typeof res.error).toBe('string')
  })
})