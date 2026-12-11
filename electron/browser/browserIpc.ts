/**
 * 浏览器面板 IPC（v4.16 内置面板 + v4.17 CDP 接管双后端）
 * ═══════════════════════════════════════════════════════════════
 * 独立注册，避免 IpcServer.ts 继续膨胀。handler 全部走 BrowserSessionRouter，
 * 由 router 按当前后端（webcontents / cdp）路由到对应实现。
 * 渲染端只负责：显示占位 div → 测 rect → setBounds；地址栏 go/state/close；
 * CDP 模式额外提供 connect / disconnect / status。
 * 【P1-10】channel 字符串收拢到 ../ipc/channelRegistry 的 browserChannels(inc-138),
 *   原本地 CH 常量表删除(与 preload channels.ts 的 BROWSER_PANEL_* 重复),
 *   本文件 handler 一律引用 registry 常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain } from 'electron'
import { BrowserSessionRouter } from './BrowserSessionRouter'
import { LogManager } from '../core/LogManager'
import { browserChannels } from '../ipc/channelRegistry'

let registered = false

export function registerBrowserPanelIpc(): void {
  if (registered) return
  registered = true
  const log = LogManager.getInstance()
  const session = BrowserSessionRouter.getInstance()

  ipcMain.handle(browserChannels.setBounds, async (_e, rect) => {
    try { return session.setPanelBounds(rect) }
    catch (e) { return { ok: false, action: 'set_bounds', error: (e as Error).message } }
  })

  ipcMain.handle(browserChannels.state, async () => session.getPanelState())

  ipcMain.handle(browserChannels.go, async (_e, url: string) => {
    try { return await session.navigateFromUser(String(url ?? '')) }
    catch (e) { return { ok: false, action: 'go', error: (e as Error).message } }
  })

  ipcMain.handle(browserChannels.close, async () => {
    log.info('browser panel closed by user')
    return session.close()
  })

  ipcMain.handle(browserChannels.connectCdp, async (_e, endpoint: string) => {
    try {
      const res = await session.connectCdp(String(endpoint ?? ''))
      if (res.ok) log.info('[browser] CDP 接管已建立')
      return res
    } catch (e) { return { ok: false, action: 'connect_cdp', error: (e as Error).message } }
  })

  ipcMain.handle(browserChannels.disconnectCdp, async () => {
    log.info('[browser] CDP 接管已断开')
    return session.disconnectCdp()
  })
}
