/**
 * CdpBrowserSession — 通过 CDP 接管用户系统 Chrome 的浏览器会话
 * ═══════════════════════════════════════════════════════════════
 * 与 BrowserSession（内置 WebContentsView 后端）**同签名**，
 * 由 BrowserSessionRouter 按当前后端路由。DOM 脚本/ref 语义完全共享
 * （browserScripts.ts），保证两后端行为零漂移。
 *
 * 【接管的边界 —— 必须如实说清】
 *   · 只连本机 127.0.0.1 的调试端点，绝不连远端（SSRF 防护）。
 *   · Chrome 136+ 要求 --remote-debugging-port 搭配非默认 --user-data-dir，
 *     所以"接管用户日常登录态的 Chrome"在新版上默认做不到 —— 用户需
 *     用独立调试 profile 启动。这不是本模块的缺陷，是 Chrome 安全策略。
 *   · close() 只 detach，**绝不关掉用户的标签页**。
 *   · clearCookies() 作用于用户真实 Chrome，高危，恒定拒绝（fail-safe，与连接状态无关）。
 */
import { CdpClient, normalizeCdpEndpoint, probeCdpEndpoint, type CdpFrame } from './CdpClient'
import {
  TAG_SCRIPT, CHECK_REF_SCRIPT, FIND_BY_REF_SCRIPT, REF_FAIL_HINT, parseRef, fillScript,
} from './browserScripts'
import type {
  BrowserActionResult, BrowserCondition, BrowserPanelRect, PageSnapshot, DomElement,
} from './BrowserSession'
import { BROWSER_PANEL_NAVIGATED, BROWSER_PANEL_SHOW, BROWSER_PANEL_HIDE } from './BrowserSession'
import { LogManager } from '../core/LogManager'
import { WindowManager } from '../core/WindowManager'

const MAX_FRAMES = 30
const MAX_ELEMENTS_PER_FRAME = 120
const MAX_TEXT_CHARS = 200_000
const DEFAULT_WAIT_MS = 5_000
const MAX_WAIT_MS = 30_000
const POLL_INTERVAL_MS = 200

function isAllowedUrl(raw: string): boolean {
  try { return new Set(['http:', 'https:']).has(new URL(raw).protocol) } catch { return false }
}

export class CdpBrowserSession {
  private static instance: CdpBrowserSession
  private log = LogManager.getInstance()
  private client = new CdpClient()
  private frames: CdpFrame[] = []
  private snapshotGeneration = 0
  private endpoint = ''
  private title = ''
  private url = ''
  private navigatedUnsub: (() => void) | null = null

  private constructor() {}

  static getInstance(): CdpBrowserSession {
    if (!CdpBrowserSession.instance) CdpBrowserSession.instance = new CdpBrowserSession()
    return CdpBrowserSession.instance
  }

  private emitToRenderer(channel: string, payload?: unknown): void {
    try {
      const main = WindowManager.getInstance().getMainWindow()
      if (main && !main.isDestroyed()) main.webContents.send(channel, payload)
    } catch (e) {
      this.log.warn('CdpBrowserSession.emitToRenderer 失败', e)
    }
  }

  private emitNavigated(): void {
    this.emitToRenderer(BROWSER_PANEL_NAVIGATED, { url: this.url, title: this.title })
  }

  /** 连接本机调试端点并接管一个 page target */
  async connect(input: string): Promise<BrowserActionResult> {
    const norm = normalizeCdpEndpoint(input)
    if (!norm.ok) return { ok: false, action: 'connect_cdp', error: norm.error }
    const probe = await probeCdpEndpoint(norm.base)
    if (!probe.ok) {
      return {
        ok: false, action: 'connect_cdp',
        error: `无法连接 CDP 端点 ${norm.base}：${probe.error}。请确认 Chrome 已用 --remote-debugging-port 与独立 --user-data-dir 启动。`,
      }
    }
    try {
      this.client.disconnect()
      await this.client.connectBrowser(norm.base, (reason) => {
        this.frames = []
        this.snapshotGeneration = 0
        this.log.warn(`[CDP] 连接断开：${reason}`)
        this.emitToRenderer(BROWSER_PANEL_HIDE)
      })
      const targets = await this.client.listTargets()
      if (targets.length === 0) {
        this.client.disconnect()
        return { ok: false, action: 'connect_cdp', error: 'CDP 端点可连，但没有可接管的 http/https 标签页。请先在 Chrome 里打开一个网页。' }
      }
      const target = targets[0]
      await this.client.attach(target.id)
      this.endpoint = norm.base
      this.url = target.url
      this.title = target.title
      await this.enablePageEvents()
      this.emitToRenderer(BROWSER_PANEL_SHOW)
      this.emitNavigated()
      return {
        ok: true, action: 'connect_cdp',
        message: `已接管 ${probe.browser || 'Chrome'} 标签页：${target.title || target.url}（${targets.length} 个可接管页面）`,
      }
    } catch (e) {
      return { ok: false, action: 'connect_cdp', error: (e as Error).message }
    }
  }

  private async enablePageEvents(): Promise<void> {
    await this.client.call('Page.enable')
    await this.client.call('Runtime.enable')
    this.navigatedUnsub?.()
    this.navigatedUnsub = this.client.on('Page.loadEventFired', () => {
      void this.syncLocation().then(() => this.emitNavigated())
    })
  }

  private async syncLocation(): Promise<void> {
    try {
      const res = await this.evaluateInFrame(this.frames[0], 'JSON.stringify({url:location.href,title:document.title})')
      const parsed = JSON.parse(String(res ?? '{}')) as { url?: string; title?: string }
      this.url = parsed.url ?? this.url
      this.title = parsed.title ?? this.title
    } catch { /* 导航中拿不到就算了，下次 snapshot 会补 */ }
  }

  isOpen(): boolean { return this.client.isConnected() }

  setPanelBounds(_rect: BrowserPanelRect): BrowserActionResult {
    // CDP 接管的是用户系统 Chrome 窗口，不由 NW 面板定位；占位 div 会显示接管提示。
    return { ok: true, action: 'set_bounds', message: 'CDP 模式无需定位面板' }
  }

  getPanelState(): { open: boolean; url: string; title: string } {
    return { open: this.client.isConnected(), url: this.url, title: this.title }
  }

  async navigateFromUser(rawUrl: string): Promise<BrowserActionResult> { return this.navigate(rawUrl) }

  async navigate(rawUrl: string): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'navigate', error: 'CDP 未连接，请先 connect_cdp' }
    let url: URL
    try { url = new URL(rawUrl) } catch {
      return { ok: false, action: 'navigate', error: `URL 格式无效: ${String(rawUrl).slice(0, 200)}` }
    }
    if (!isAllowedUrl(url.protocol)) return { ok: false, action: 'navigate', error: `仅支持 http/https，收到 ${url.protocol}` }
    try {
      // Page.navigate 到目标 target；等 loadEventFired 由事件回调同步 url/title。
      await this.client.call('Page.navigate', { url: url.toString() })
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3_000)
        const un = this.client.on('Page.loadEventFired', () => { clearTimeout(timer); un(); resolve() })
      })
      await this.syncLocation()
      this.emitNavigated()
      const snap = await this.snapshot({ withScreenshot: false })
      return { ok: true, action: 'navigate', snapshot: snap.ok ? snap.snapshot : undefined, message: `已打开 ${url.toString()}` }
    } catch (e) {
      return { ok: false, action: 'navigate', error: (e as Error).message }
    }
  }

  /** 用 Page.getFrameTree 取稳定顺序的帧列表，并为每帧建 isolated world 拿 contextId */
  private async collectFrames(): Promise<CdpFrame[]> {
    const res = await this.client.call<{ frameTree: { frame: { id: string; url: string } }; childFrames?: unknown[] }>(
      'Page.getFrameTree', {},
    )
    const out: CdpFrame[] = []
    const walk = (node: { frame: { id: string; url: string }; childFrames?: unknown[] }, parentId?: string) => {
      if (out.length >= MAX_FRAMES) return
      out.push({ frameId: node.frame.id, url: node.frame.url, parentId })
      for (const child of (node.childFrames ?? []) as Array<typeof node>) walk(child, node.frame.id)
    }
    walk(res.frameTree)
    // 为每个 frame 建 isolated world；跨源 iframe 也能在各自上下文执行脚本。
    for (const f of out) {
      try {
        const world = await this.client.call<{ executionContextId: number }>(
          'Page.createIsolatedWorld', { frameId: f.frameId, worldName: 'nw-agent' },
        )
        f.contextId = world.executionContextId
      } catch (e) {
        this.log.warn(`[CDP] frame ${f.frameId} 建 isolated world 失败`, e)
      }
    }
    return out
  }

  /** Runtime.evaluate 执行脚本；returnByValue 让结果真正回到主进程 */
  private async evaluateInFrame(frame: CdpFrame | undefined, script: string): Promise<unknown> {
    if (!frame) throw new Error('目标 frame 已失效，请重新 snapshot')
    const res = await this.client.call<{ result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } }>(
      'Runtime.evaluate', {
        expression: script,
        returnByValue: true,
        awaitPromise: true,
        ...(frame.contextId !== undefined ? { contextId: frame.contextId } : {}),
      },
    )
    if (res.exceptionDetails) throw new Error(`页面脚本异常: ${res.exceptionDetails.text ?? 'unknown'}`)
    return res.result?.value
  }

  async snapshot(opts: { withScreenshot?: boolean } = {}): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'snapshot', error: 'CDP 未连接' }
    try {
      const gen = ++this.snapshotGeneration
      const frames = await this.collectFrames()
      this.frames = frames
      const elements: DomElement[] = []
      const texts: string[] = []
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i]
        try {
          const raw = await this.evaluateInFrame(frame, `${TAG_SCRIPT}(${JSON.stringify({ gen, max: MAX_ELEMENTS_PER_FRAME })})`)
          if (Array.isArray(raw)) {
            for (const el of raw as DomElement[]) elements.push({ ...el, ref: `f${i}-${el.ref}`, frameUrl: frame.url })
          }
          const frameText = await this.evaluateInFrame(frame, 'document.body ? document.body.innerText : ""')
          if (frameText) texts.push(String(frameText))
        } catch (e) {
          this.log.warn(`[CDP] frame ${i} 读取失败`, e)
        }
      }
      await this.syncLocation()
      const rawText = texts.join('\n')
      const truncated = rawText.length > MAX_TEXT_CHARS
      let screenshotDataUrl: string | undefined
      if (opts.withScreenshot !== false) {
        try {
          const shot = await this.client.call<{ data: string }>('Page.captureScreenshot', { format: 'png' })
          screenshotDataUrl = `data:image/png;base64,${shot.data}`
        } catch (e) {
          this.log.warn('[CDP] 截屏失败', e)
        }
      }
      const snapshot: PageSnapshot = {
        url: this.url, title: this.title,
        text: truncated ? rawText.slice(0, MAX_TEXT_CHARS) : rawText,
        elements, screenshotDataUrl, truncated,
      }
      return { ok: true, action: 'snapshot', snapshot, message: `已读取 ${this.url}（${elements.length} 个元素 / ${frames.length} 个 frame）` }
    } catch (e) {
      return { ok: false, action: 'snapshot', error: `读取页面失败: ${(e as Error).message}` }
    }
  }

  private async guardRef(ref: string): Promise<{ frame: CdpFrame; innerRef: string } | string> {
    const parsed = parseRef(ref)
    if (!parsed) return `STALE_REF: ref 格式无效（${ref}）。请重新 snapshot 获取最新 ref。`
    const frame = this.frames[parsed.frameIdx]
    if (!frame) return `STALE_REF: ref 所属 frame 已不存在（${ref}）。请重新 snapshot。`
    const cfg = JSON.stringify({ ref: parsed.innerRef, gen: String(this.snapshotGeneration) })
    let res: unknown
    try {
      res = await this.evaluateInFrame(frame, `${CHECK_REF_SCRIPT}(${cfg})`)
    } catch (e) {
      return `STALE_REF: 无法访问 ref 所属 frame（${ref}）：${(e as Error).message}`
    }
    if (res && (res as { ok?: boolean }).ok) return { frame, innerRef: parsed.innerRef }
    const reason = String((res as { reason?: string } | null)?.reason ?? 'UNKNOWN')
    const hint = REF_FAIL_HINT[reason] ?? 'ref 不可用'
    return `STALE_REF: ${hint}（ref=${ref}）。请重新 snapshot 后再操作${reason === 'OUT_OF_VIEWPORT' ? '，必要时先 scroll' : ''}。`
  }

  async click(ref: string): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'click', error: 'CDP 未连接' }
    try {
      const guarded = await this.guardRef(ref)
      if (typeof guarded === 'string') return { ok: false, action: 'click', error: guarded }
      const ok = await this.evaluateInFrame(guarded.frame,
        `(() => { const el = (${FIND_BY_REF_SCRIPT})(${JSON.stringify(guarded.innerRef)}); if (!el) return false; el.click(); return true; })()`)
      if (!ok) return { ok: false, action: 'click', error: `STALE_REF: 点击时元素已消失（ref=${ref}），请重新 snapshot` }
      return { ok: true, action: 'click', message: `已点击 ${ref}` }
    } catch (e) {
      return { ok: false, action: 'click', error: (e as Error).message }
    }
  }

  async fill(ref: string, text: string): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'fill', error: 'CDP 未连接' }
    try {
      const guarded = await this.guardRef(ref)
      if (typeof guarded === 'string') return { ok: false, action: 'fill', error: guarded }
      const ok = await this.evaluateInFrame(guarded.frame, fillScript(guarded.innerRef, text))
      if (!ok) return { ok: false, action: 'fill', error: `STALE_REF: 填写时元素已消失（ref=${ref}），请重新 snapshot` }
      return { ok: true, action: 'fill', message: `已向 ${ref} 输入 ${text.length} 字符` }
    } catch (e) {
      return { ok: false, action: 'fill', error: (e as Error).message }
    }
  }

  private async conditionMet(condition: BrowserCondition, value: string): Promise<boolean> {
    if (condition === 'element' && !parseRef(value)) throw new Error('element 条件只接受 snapshot 返回的 ref（如 f0-nw3）')
    const v = JSON.stringify(value)
    let script: string
    if (condition === 'text') script = `!!(document.body && document.body.innerText.includes(${v}))`
    else if (condition === 'url') script = `location.href.includes(${v})`
    else {
      const parsed = parseRef(value)!
      script = `!!document.querySelector('[data-nw-ref=' + ${JSON.stringify(parsed.innerRef)} + ']')`
    }
    const frame = condition === 'element' ? this.frames[parseRef(value)!.frameIdx] : this.frames[0]
    return Boolean(await this.evaluateInFrame(frame, script))
  }

  async waitFor(condition: BrowserCondition, value: string, timeoutMs = DEFAULT_WAIT_MS): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'wait', error: 'CDP 未连接' }
    if (!['text', 'url', 'element'].includes(condition)) return { ok: false, action: 'wait', error: `未知条件: ${condition}` }
    const parsed = Number(timeoutMs)
    const timeout = Math.max(0, Math.min(MAX_WAIT_MS, Number.isFinite(parsed) ? parsed : DEFAULT_WAIT_MS))
    const start = Date.now()
    try {
      for (;;) {
        if (await this.conditionMet(condition, value)) return { ok: true, action: 'wait', message: `条件已满足：${condition}=${value}` }
        if (Date.now() - start >= timeout) return { ok: false, action: 'wait', error: `等待 ${timeout}ms 后条件仍未满足：${condition}=${value}` }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }
    } catch (e) { return { ok: false, action: 'wait', error: (e as Error).message } }
  }

  async assertState(condition: BrowserCondition, value: string): Promise<BrowserActionResult> {
    const res = await this.waitFor(condition, value, 0)
    return res.ok
      ? { ok: true, action: 'assert', message: res.message }
      : { ok: false, action: 'assert', error: res.error.replace(/^等待 0ms 后/, '断言失败：') }
  }

  async scroll(deltaY: number): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'scroll', error: 'CDP 未连接' }
    try {
      await this.evaluateInFrame(this.frames[0], `window.scrollBy(0, ${JSON.stringify(deltaY)})`)
      return { ok: true, action: 'scroll', message: `已滚动 ${deltaY}px` }
    } catch (e) { return { ok: false, action: 'scroll', error: (e as Error).message } }
  }

  /** 只 detach，绝不关用户的标签页 */
  close(): BrowserActionResult {
    if (this.isOpen()) {
      this.navigatedUnsub?.()
      this.navigatedUnsub = null
      this.client.disconnect()
    }
    this.frames = []
    this.snapshotGeneration = 0
    this.endpoint = ''
    this.emitToRenderer(BROWSER_PANEL_HIDE)
    return { ok: true, action: 'close', message: '已断开 CDP 接管（用户 Chrome 标签页未关闭）' }
  }

  /**
   * CDP 下清 cookie 会抹掉用户真实 Chrome 的登录态 —— 高危，**恒定拒绝**。
   * 拒绝判定前置到连接检查之前（fail-safe）：无论是否接管成功，都不给调用方
   * "可以清"的暗示，也不泄露连接状态。
   */
  async clearCookies(): Promise<BrowserActionResult> {
    return {
      ok: false, action: 'clear_cookies',
      error: 'CDP 模式下拒绝清空 cookie：这会清除你真实 Chrome 的登录态。请在 Chrome 设置里手动清除，或切换到内置浏览器面板后操作。',
    }
  }

  getEndpoint(): string { return this.endpoint }
}
