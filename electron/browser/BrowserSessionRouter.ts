/**
 * BrowserSessionRouter — 浏览器双后端路由
 * ═══════════════════════════════════════════════════════════════
 * 两个后端同签名：
 *   · webcontents（默认）：内置 WebContentsView 面板，零配置、自带 Chromium
 *   · cdp：接管用户系统 Chrome 的调试实例（独立 profile）
 *
 * 【为什么不合并成一个类】内置后端有 8 年演化出的 iframe/shadow/代次语义与
 * 一整套单测 + 真机 e2e；CDP 是新能力。保持两个独立类 + 路由，
 * 让内置基线零回归，CDP 出问题也只需切回 webcontents。
 *
 * 【单一后端状态机】两种后端不得同时激活：切到 cdp 时先 close 内置；
 * 切回 webcontents 时先断开 cdp。frames/generation 不跨后端复用。
 */
import { BrowserSession, type BrowserActionResult, type BrowserPanelRect, type BrowserCondition } from './BrowserSession'
import { CdpBrowserSession } from './CdpBrowserSession'
import { BROWSER_PANEL_SHOW, BROWSER_PANEL_HIDE } from './BrowserSession'
import { LogManager } from '../core/LogManager'
import { WindowManager } from '../core/WindowManager'

export type BrowserBackendKind = 'webcontents' | 'cdp'

type RoutedResult = BrowserActionResult

export class BrowserSessionRouter {
  private static instance: BrowserSessionRouter
  private log = LogManager.getInstance()
  private kind: BrowserBackendKind = 'webcontents'
  private web = BrowserSession.getInstance()
  private cdp = CdpBrowserSession.getInstance()

  static getInstance(): BrowserSessionRouter {
    if (!BrowserSessionRouter.instance) BrowserSessionRouter.instance = new BrowserSessionRouter()
    return BrowserSessionRouter.instance
  }

  getBackendKind(): BrowserBackendKind { return this.kind }

  private emitNavigated(): void {
    try {
      const main = WindowManager.getInstance().getMainWindow()
      const s = this.getPanelState()
      if (main && !main.isDestroyed()) main.webContents.send('browser:panel:navigated', { url: s.url, title: s.title })
    } catch { /* ignore */ }
  }

  /** 切换到 CDP 后端（先清理内置 view） */
  async connectCdp(endpoint: string): Promise<RoutedResult> {
    if (this.kind === 'webcontents' && this.web.isOpen()) this.web.close()
    const res = await this.cdp.connect(endpoint)
    if (res.ok) {
      this.kind = 'cdp'
      const main = WindowManager.getInstance().getMainWindow()
      if (main && !main.isDestroyed()) main.webContents.send(BROWSER_PANEL_SHOW)
      this.emitNavigated()
    }
    return res
  }

  /** 切回内置后端（先 detach CDP，不关用户标签页） */
  disconnectCdp(): RoutedResult {
    if (this.kind === 'cdp') {
      this.cdp.close()
      this.kind = 'webcontents'
      const main = WindowManager.getInstance().getMainWindow()
      if (main && !main.isDestroyed()) main.webContents.send(BROWSER_PANEL_HIDE)
    }
    return { ok: true, action: 'disconnect_cdp', message: '已切回内置浏览器面板' }
  }

  isOpen(): boolean { return this.kind === 'cdp' ? this.cdp.isOpen() : this.web.isOpen() }

  open(): RoutedResult {
    if (this.kind === 'cdp' && this.cdp.isOpen()) {
      return { ok: true, action: 'open', message: '浏览器面板已打开' }
    }
    if (this.kind === 'cdp') this.kind = 'webcontents'
    return this.web.open()
  }

  setPanelBounds(rect: BrowserPanelRect): RoutedResult {
    return this.kind === 'cdp' ? this.cdp.setPanelBounds(rect) : this.web.setPanelBounds(rect)
  }

  getPanelState(): { open: boolean; url: string; title: string; backend: BrowserBackendKind } {
    const s = this.kind === 'cdp' ? this.cdp.getPanelState() : this.web.getPanelState()
    return { ...s, backend: this.kind }
  }

  navigateFromUser(url: string): Promise<RoutedResult> { return this.navigate(url) }
  navigate(url: string): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.navigate(url) : this.web.navigate(url)
  }

  snapshot(opts: { withScreenshot?: boolean } = {}): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.snapshot(opts) : this.web.snapshot(opts)
  }

  click(ref: string): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.click(ref) : this.web.click(ref)
  }

  fill(ref: string, text: string): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.fill(ref, text) : this.web.fill(ref, text)
  }

  waitFor(condition: BrowserCondition, value: string, timeoutMs?: number): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.waitFor(condition, value, timeoutMs) : this.web.waitFor(condition, value, timeoutMs)
  }

  assertState(condition: BrowserCondition, value: string): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.assertState(condition, value) : this.web.assertState(condition, value)
  }

  scroll(dy: number): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.scroll(dy) : this.web.scroll(dy)
  }

  close(): RoutedResult {
    if (this.kind === 'cdp') return this.disconnectCdp()
    return this.web.close()
  }

  clearCookies(): Promise<RoutedResult> {
    return this.kind === 'cdp' ? this.cdp.clearCookies() : this.web.clearCookies()
  }
}
