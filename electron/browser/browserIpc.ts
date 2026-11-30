/**
 * 浏览器面板 IPC（v4.16 内置面板 + v4.17 CDP 接管双后端）
 * ═══════════════════════════════════════════════════════════════
 * 独立注册，避免 IpcServer.ts 继续膨胀。handler 全部走 BrowserSessionRouter，
 * 由 router 按当前后端（webcontents / cdp）路由到对应实现。
 * 渲染端只负责：显示占位 div → 测 rect → setBounds；地址栏 go/state/close；
 * CDP 模式额外提供 connect / disconnect / status。
 */
import { ipcMain } from 'electron'
import { BrowserSessionRouter } from './BrowserSessionRouter'
import { LogManager } from '../core/LogManager'

const CH = {
  SET_BOUNDS: 'browser:panel:set-bounds',
  STATE: 'browser:panel:state',
  GO: 'browser:panel:go',
  CLOSE: 'browser:panel:close',
  CONNECT_CDP: 'browser:panel:connect-cdp',
  DISCONNECT_CDP: 'browser:panel:disconnect-cdp',
} as const

let registered = false

export function registerBrowserPanelIpc(): void {
  if (registered) return
  registered = true
  const log = LogManager.getInstance()
  const session = BrowserSessionRouter.getInstance()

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

  ipcMain.handle(CH.CONNECT_CDP, async (_e, endpoint: string) => {
    try {
      const res = await session.connectCdp(String(endpoint ?? ''))
      if (res.ok) log.info('[browser] CDP 接管已建立')
      return res
    } catch (e) { return { ok: false, action: 'connect_cdp', error: (e as Error).message } }
  })

  ipcMain.handle(CH.DISCONNECT_CDP, async () => {
    log.info('[browser] CDP 接管已断开')
    return session.disconnectCdp()
  })
}
