/**
 * [inc-373] app:runtime-info 安全模式请求挂起态可见性 handler 单测。
 * 循 inc-372 handler 测试模式: handleMock 记录登记; 账本缺位时同形默认值兜底。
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

interface RuntimeInfoData {
  safeMode: boolean
  safeModeRequested: boolean
  safeModeRequestReason: string | null
}

function createLedger(requested: boolean): void {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'nw-runtime-info-visibility-'))
  tempDirs.push(dir)
  const ledger = new StartupRecoveryLedger({
    filePath: path.join(dir, 'startup-recovery.json'),
    now: () => 1000,
  })
  if (requested) ledger.requestSafeMode('user-requested safe mode restart (settings)')
  StartupRecoveryLedger.setActive(ledger)
}

function invokeRuntimeInfoHandler(): RuntimeInfoData {
  registerAppConfigIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'app:runtime-info')
  if (!call) throw new Error('app:runtime-info handler not registered')
  const handler = call[1] as (...args: unknown[]) => { success: boolean; data?: RuntimeInfoData }
  const res = handler({})
  if (!res.success || !res.data) throw new Error('runtime-info envelope not success')
  return res.data
}

describe('[inc-373] app:runtime-info safe-mode request visibility', () => {
  it('exposes the pending request through the active ledger', () => {
    createLedger(true)
    const data = invokeRuntimeInfoHandler()
    expect(data.safeModeRequested).toBe(true)
    expect(data.safeModeRequestReason).toBe('user-requested safe mode restart (settings)')
  })

  it('falls back to the same-shape default when no ledger is active', () => {
    StartupRecoveryLedger.setActive(null)
    const data = invokeRuntimeInfoHandler()
    expect(data.safeModeRequested).toBe(false)
    expect(data.safeModeRequestReason).toBeNull()
  })
})