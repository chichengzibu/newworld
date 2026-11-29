/**
 * 应用内浏览器面板 IPC（v4.16）
 * ═══════════════════════════════════════════════════════════════
 * 独立注册，避免 IpcServer.ts 继续膨胀。handler 全部直接调 BrowserSession 单例。
 * 渲染端只负责：显示占位 div → 测 rect → setBounds；地址栏 go/state/close。
 */
import { ipcMain } from 'electron'
import { BrowserSession } from './BrowserSession'
import { LogManager } from '../core/LogManager'

const CH = {
  SET_BOUNDS: 'browser:panel:set-bounds',
  STATE: 'browser:panel:state',
  GO: 'browser:panel:go',
  CLOSE: 'browser:panel:close',
} as const

let registered = false

export function registerBrowserPanelIpc(): void {
  if (registered) return
  registered = true
  const log = LogManager.getInstance()
  const session = BrowserSession.getInstance()

  ipcMain.handle(CH.SET_BOUNDS, async (_e, rect) => {
    try { return session.setPanelBounds(rect) }
    catch (e) { return { ok: false, action: 'set_bounds', error: (e as Error).message } }
  })

  ipcMain.handle(CH.STATE, async () => session.getPanelState())

  ipcMain.handle(CH.GO, async (_e, url: string) => {
    try { return await session.navigateFromUser(String(url ?? '')) }
    catch (e) { return { ok: false, action: 'go', error: (e as Error).message } }
  })

  ipcMain.handle(CH.CLOSE, async () => {
    log.info('browser panel closed by user')
    return session.close()
  })
}
