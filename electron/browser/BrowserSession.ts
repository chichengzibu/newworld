/**
 * BrowserSession — 应用内可见浏览器面板（v4.16）
 * ═══════════════════════════════════════════════════════════════
 * 【定位】Agent 平台内按需打开浏览器。v4.14 用隐藏 BrowserWindow 做 DOM 操作，
 * v4.16 改为 Electron 30 的 WebContentsView 嵌入主窗口的可见面板 ——
 * 用户能亲眼看页面、手动登录 / 过验证码 / 切页，Agent 与用户共用同一会话与 DOM。
 *
 * 【为什么不用 Playwright】
 *   · 安装包现状 ~98MB，Playwright 自带 Chromium 再 +150MB，首发转化杀手。
 *   · Electron 自身就是 Chromium：WebContentsView + webContents 已具备导航、
 *     DOM 执行、输入事件、capturePage 截屏全部能力，零新增依赖。
 *   · 持久化 partition `persist:nw-browser` 复用登录态；用户手动登录后 Agent 立即可用。
 *
 * 【为什么不是用户桌面上已开的 Chrome】
 *   WebContentsView 是嵌在 NW 主窗口里的独立 webContents，用的是 NW 自带 Chromium
 *   和持久 partition，不是系统 Chrome 的窗口。国内站点 “Chrome 兼容” 问题多半不是
 *   内核差异（同为 Chromium），而是登录态 / 反爬 / 人机验证 —— 可见面板让用户介入解决。
 *
 * 【iframe / Shadow DOM】
 *   ref 格式 `f<frameIdx>-nw<n>`：frameIdx 是 snapshot 时的帧序号（0=主帧）。
 *   跨源 iframe 用 WebFrameMain.executeJavaScript 在各自 frame 上下文执行，
 *   不受主帧同源策略限制。shadowRoot 递归遍历（closed 无法从外部访问，诚实跳过）。
 *   frame 列表随导航失效 → 旧 ref 返回 STALE_REF，逼模型重新 snapshot。
 *
 * 【与 ActionExecutor（跨进程桌面点击）的边界】
 *   ActionExecutor 只作用本应用窗口，做不了真实桌面自动化。
 *   本模块操作的是自己 view 里的网页 DOM（data-nw-ref），不依赖屏幕坐标。
 *   浏览器操作 ✅，跨进程桌面点击 ❌，对外表述分开。
 *
 * 【安全】
 *   · 仅 http/https；拒绝 file:/data: 等本地协议。
 *   · DOM 注入用 executeJavaScript，脚本模板固定、参数 JSON 序列化注入（防注入）。
 *   · view 不挂 preload —— 外部网页绝不能拿到 NW 的 electronAPI。
 *   · 弹窗（OAuth/登录）在自身 view 内导航，不外抛到系统浏览器（否则登录态丢失）。
 *   · 正文/HTML 上限 200KB；页面文字按不可信外部内容包装。
 */
import { WebContentsView, session, type WebContents, type WebFrameMain } from 'electron'
import { LogManager } from '../core/LogManager'
import { WindowManager } from '../core/WindowManager'

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])
const MAX_TEXT_CHARS = 200_000
const MAX_FRAMES = 30
const MAX_ELEMENTS_PER_FRAME = 120
const NAV_TIMEOUT_MS = 25_000

/** 主→渲染：面板显隐 / 导航状态（channel 与 preload.ts 保持一致） */
export const BROWSER_PANEL_SHOW = 'browser:panel:show'
export const BROWSER_PANEL_HIDE = 'browser:panel:hide'
export const BROWSER_PANEL_NAVIGATED = 'browser:panel:navigated'

export interface DomElement {
  ref: string
  tag: string
  text?: string
  placeholder?: string
  href?: string
  type?: string
  value?: string
  /** 所在 frame 的 URL，便于模型判断跨源 iframe */
  frameUrl?: string
}

export interface PageSnapshot {
  url: string
  title: string
  text: string
  elements: DomElement[]
  /** 可见区域截屏 dataUrl（供视觉模型） */
  screenshotDataUrl?: string
  truncated: boolean
}

export interface BrowserPanelRect {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserActionResult =
  | { ok: true; action: string; snapshot?: PageSnapshot; message: string }
  | { ok: false; action: string; error: string }

/**
 * 给【单个 frame】里的元素打 data-nw-ref 标记的脚本。
 * 脚本在每个 frame 各自的上下文执行（WebFrameMain.executeJavaScript），
 * ref 在主进程侧统一加 `f<idx>-` 前缀。
 *
 * 【v4.15 · ref 代次】每次 snapshot 递增 generation 并写入 data-nw-ref-gen。
 * 代次不匹配即判定 STALE_REF，逼模型重新 snapshot。
 * 【v4.16 · Shadow DOM】递归遍历 open shadowRoot（closed 无法从外部访问，诚实跳过）。
 */
const TAG_SCRIPT = `((cfg) => {
  const sel = 'a,button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"],h1,h2,h3';
  const out = [];
  const walker = (root) => {
    const els = Array.from(root.querySelectorAll(sel));
    for (const el of els) {
      if (out.length >= cfg.max) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const ref = 'nw' + out.length;
      el.setAttribute('data-nw-ref', ref);
      el.setAttribute('data-nw-ref-gen', String(cfg.gen));
      out.push({
        ref, tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.textContent || '').trim().slice(0, 120),
        placeholder: el.getAttribute('placeholder') || '',
        href: el.getAttribute('href') || '',
        type: el.getAttribute('type') || '',
        visible: true
      });
      if (el.shadowRoot) walker(el.shadowRoot);
    }
    // 独立挂载的 shadow host（不在 sel 里的元素也可能带 open shadowRoot）
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (out.length >= cfg.max) break;
      if (host.shadowRoot && !els.includes(host)) walker(host.shadowRoot);
    }
  };
  walker(document);
  return out;
})`

/**
 * 操作前校验 ref：存在 / 代次匹配 / 可见 / 未禁用 / 视口内 / 未被遮挡。
 * 在目标 frame 上下文执行；shadow DOM 内命中需展开 shadowRoot 再比。
 */
const CHECK_REF_SCRIPT = `((cfg) => {
  const byRef = (root) => {
    const hit = root.querySelector('[data-nw-ref=' + JSON.stringify(cfg.ref) + ']');
    if (hit) return hit;
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (host.shadowRoot) { const inner = byRef(host.shadowRoot); if (inner) return inner; }
    }
    return null;
  };
  const el = byRef(document);
  if (!el) return { ok: false, reason: 'NOT_FOUND' };
  if (el.getAttribute('data-nw-ref-gen') !== cfg.gen) return { ok: false, reason: 'STALE' };
  const st = window.getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return { ok: false, reason: 'HIDDEN' };
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return { ok: false, reason: 'DISABLED' };
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return { ok: false, reason: 'HIDDEN' };
  const vw = window.innerWidth, vh = window.innerHeight;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return { ok: false, reason: 'OUT_OF_VIEWPORT' };
  const x = Math.min(Math.max(r.left + r.width / 2, 0), Math.max(vw - 1, 0));
  const y = Math.min(Math.max(r.top + r.height / 2, 0), Math.max(vh - 1, 0));
  let hit = document.elementFromPoint(x, y);
  if (hit && hit.shadowRoot) hit = hit.shadowRoot.elementFromPoint(x, y) || hit;
  if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return { ok: false, reason: 'OBSCURED' };
  return { ok: true };
})`

/** 在 shadow DOM 里按 ref 找元素（click/fill 共用） */
const FIND_BY_REF_SCRIPT = `((ref) => {
  const byRef = (root) => {
    const hit = root.querySelector('[data-nw-ref=' + JSON.stringify(ref) + ']');
    if (hit) return hit;
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (host.shadowRoot) { const inner = byRef(host.shadowRoot); if (inner) return inner; }
    }
    return null;
  };
  return byRef(document);
})`

const REF_FAIL_HINT: Record<string, string> = {
  NOT_FOUND: '元素不存在',
  STALE: 'ref 代次已过期（页面在快照后发生了变化）',
  HIDDEN: '元素不可见',
  DISABLED: '元素被禁用',
  OUT_OF_VIEWPORT: '元素在视口外，请先 scroll',
  OBSCURED: '元素被其它元素遮挡（如弹窗 / cookie 提示条）',
}

export type BrowserCondition = 'text' | 'url' | 'element'
const MAX_WAIT_MS = 30_000
const DEFAULT_WAIT_MS = 5_000
const POLL_INTERVAL_MS = 200

/** `f<idx>-nw<n>` → { frameIdx, innerRef }；裸 `nw<n>` 视作主帧 */
function parseRef(ref: string): { frameIdx: number; innerRef: string } | null {
  const m = /^f(\d+)-(nw\d+)$/.exec(ref)
  if (m) return { frameIdx: Number(m[1]), innerRef: m[2] }
  if (/^nw\d+$/.test(ref)) return { frameIdx: 0, innerRef: ref }
  return null
}

export class BrowserSession {
  private static instance: BrowserSession
  private log = LogManager.getInstance()
  private view: WebContentsView | null = null
  private partition = 'persist:nw-browser'
  /** 最近一次 snapshot 的 frame 列表，索引即 ref 的 f<idx> */
  private frames: WebFrameMain[] = []
  /** 每次 snapshot 递增；与 data-nw-ref-gen 配对判定 ref 是否过期 */
  private snapshotGeneration = 0

  private constructor() {}

  public static getInstance(): BrowserSession {
    if (!BrowserSession.instance) BrowserSession.instance = new BrowserSession()
    return BrowserSession.instance
  }

  private getContents(): WebContents | null {
    return this.view?.webContents ?? null
  }

  /** 通知渲染端面板显隐 / 导航状态 */
  private emitToRenderer(channel: string, payload?: unknown): void {
    try {
      const main = WindowManager.getInstance().getMainWindow()
      if (main && !main.isDestroyed()) main.webContents.send(channel, payload)
    } catch (e) {
      this.log.warn('BrowserSession.emitToRenderer 失败', e)
    }
  }

  private emitNavigated(): void {
    const wc = this.getContents()
    this.emitToRenderer(BROWSER_PANEL_NAVIGATED, {
      url: wc?.getURL() ?? '',
      title: wc?.getTitle() ?? '',
    })
  }

  /**
   * 懒创建 view 并嵌入主窗口 contentView。
   * 不挂 preload（外部网页绝不能拿到 electronAPI）；初始 0 尺寸，
   * 等渲染端测到占位 div 的 bounds 后由 setPanelBounds 定位。
   */
  private ensureView(): WebContentsView {
    if (this.view) return this.view
    const main = WindowManager.getInstance().getMainWindow()
    if (!main || main.isDestroyed()) throw new Error('主窗口尚未就绪，无法打开浏览器面板')
    const view = new WebContentsView({
      webPreferences: {
        partition: this.partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    })
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    main.contentView.addChildView(view)

    // 弹窗（OAuth/登录）在自身 view 内导航 —— 外抛系统浏览器会丢登录态
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void view.webContents.loadURL(url)
      return { action: 'deny' }
    })
    view.webContents.on('did-navigate', () => this.emitNavigated())
    view.webContents.on('did-navigate-in-page', () => this.emitNavigated())
    view.webContents.on('page-title-updated', () => this.emitNavigated())

    this.view = view
    this.emitToRenderer(BROWSER_PANEL_SHOW)
    return view
  }

  isOpen(): boolean {
    const wc = this.getContents()
    return !!wc && !wc.isDestroyed()
  }

  /**
   * 渲染端把占位 div 的 CSS 像素 rect 回传；主窗有 setZoomFactor(scale)，
   * 这里乘回 zoom 换算成 contentView 的 DIP 坐标。
   */
  setPanelBounds(rect: BrowserPanelRect): BrowserActionResult {
    if (!this.view) return { ok: false, action: 'set_bounds', error: '浏览器面板未打开' }
    try {
      let zoom = 1
      try {
        const main = WindowManager.getInstance().getMainWindow()
        if (main && !main.isDestroyed()) zoom = main.webContents.getZoomFactor() || 1
      } catch { /* 主窗不可用时按 1 处理 */ }
      const n = (v: number) => Math.max(0, Math.round(Number(v) * zoom))
      this.view.setBounds({
        x: n(rect.x), y: n(rect.y),
        width: Math.max(1, n(rect.width)),
        height: Math.max(1, n(rect.height)),
      })
      return { ok: true, action: 'set_bounds', message: '面板位置已更新' }
    } catch (e) {
      return { ok: false, action: 'set_bounds', error: (e as Error).message }
    }
  }

  /** 面板底栏的当前状态，供渲染端标题栏显示 */
  getPanelState(): { open: boolean; url: string; title: string } {
    const wc = this.getContents()
    return { open: !!wc && !wc.isDestroyed(), url: wc?.getURL() ?? '', title: wc?.getTitle() ?? '' }
  }

  /** 用户在面板地址栏手动导航 */
  async navigateFromUser(rawUrl: string): Promise<BrowserActionResult> {
    return this.navigate(rawUrl)
  }

  /** 导航到 URL，等待 did-finish-load（或超时） */
  async navigate(rawUrl: string): Promise<BrowserActionResult> {
    let url: URL
    try { url = new URL(rawUrl) } catch {
      return { ok: false, action: 'navigate', error: `URL 格式无效: ${String(rawUrl).slice(0, 200)}` }
    }
    if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
      return { ok: false, action: 'navigate', error: `仅支持 http/https，收到 ${url.protocol}` }
    }
    let wc: WebContents
    try { wc = this.ensureView().webContents } catch (e) {
      return { ok: false, action: 'navigate', error: (e as Error).message }
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error(`导航超时 ${NAV_TIMEOUT_MS / 1000}s`)) }, NAV_TIMEOUT_MS)
        const done = () => { cleanup(); resolve() }
        // Electron did-fail-load 签名: (event, errorCode, errorDescription, validatedURL, isMainFrame)
        const fail = (_event: Electron.Event, _code: number, errText: string, _url: string, isMainFrame: boolean) => {
          if (!isMainFrame) return
          cleanup()
          reject(new Error(`导航失败: ${errText.slice(0, 120)}`))
        }
        const cleanup = () => {
          clearTimeout(timer)
          wc.off('did-finish-load', done)
          wc.off('did-fail-load', fail)
        }
        wc.once('did-finish-load', done)
        wc.on('did-fail-load', fail)
        void wc.loadURL(url.toString())
      })
      this.emitNavigated()
      const snap = await this.snapshot({ withScreenshot: false })
      return { ok: true, action: 'navigate', snapshot: snap.ok ? snap.snapshot : undefined, message: `已打开 ${url.toString()}` }
    } catch (e) {
      return { ok: false, action: 'navigate', error: (e as Error).message }
    }
  }

  /** 收集当前所有 frame（主帧 + 递归子帧），上限 MAX_FRAMES */
  private collectFrames(wc: WebContents): WebFrameMain[] {
    const out: WebFrameMain[] = []
    const walk = (frame: WebFrameMain) => {
      if (out.length >= MAX_FRAMES) return
      out.push(frame)
      for (const child of frame.frames || []) walk(child)
    }
    try {
      if (wc.mainFrame) walk(wc.mainFrame)
    } catch { /* 导航中 mainFrame 可能不可用 */ }
    return out
  }

  private async execInFrame(frame: WebFrameMain | undefined, script: string): Promise<unknown> {
    if (!frame) throw new Error('目标 frame 已失效，请重新 snapshot')
    return frame.executeJavaScript(script, true)
  }

  /** 读取当前页：所有 frame 的正文 + 元素 ref + 可选截屏 */
  async snapshot(opts: { withScreenshot?: boolean } = {}): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'snapshot', error: '浏览器未打开，请先 navigate' }
    const wc = this.getContents()!
    try {
      const gen = ++this.snapshotGeneration
      const frames = this.collectFrames(wc)
      this.frames = frames
      const elements: DomElement[] = []
      const texts: string[] = []
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i]
        let frameUrl = ''
        try { frameUrl = frame.url } catch { /* ignore */ }
        try {
          const raw = await this.execInFrame(frame, `${TAG_SCRIPT}(${JSON.stringify({ gen, max: MAX_ELEMENTS_PER_FRAME })})`)
          if (Array.isArray(raw)) {
            for (const el of raw as DomElement[]) {
              elements.push({ ...el, ref: `f${i}-${el.ref}`, frameUrl })
            }
          }
          const frameText = await this.execInFrame(frame, 'document.body ? document.body.innerText : ""')
          if (frameText) texts.push(String(frameText))
        } catch (e) {
          this.log.warn(`BrowserSession.snapshot: frame ${i} 读取失败`, e)
        }
      }
      const rawText = texts.join('\n')
      const truncated = rawText.length > MAX_TEXT_CHARS
      const title = wc.getTitle()
      const url = wc.getURL()
      let screenshotDataUrl: string | undefined
      if (opts.withScreenshot !== false) {
        try {
          const img = await wc.capturePage()
          screenshotDataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`
        } catch (e) {
          this.log.warn('BrowserSession.snapshot: 截屏失败', e)
        }
      }
      const snapshot: PageSnapshot = {
        url, title,
        text: truncated ? rawText.slice(0, MAX_TEXT_CHARS) : rawText,
        elements,
        screenshotDataUrl,
        truncated,
      }
      return { ok: true, action: 'snapshot', snapshot, message: `已读取 ${url}（${elements.length} 个元素 / ${frames.length} 个 frame）` }
    } catch (e) {
      return { ok: false, action: 'snapshot', error: `读取页面失败: ${(e as Error).message}` }
    }
  }

  /** 解析 ref 到目标 frame；顺带做代次校验 */
  private async guardRef(ref: string): Promise<{ frame: WebFrameMain; innerRef: string } | string> {
    const parsed = parseRef(ref)
    if (!parsed) return `STALE_REF: ref 格式无效（${ref}）。请重新 snapshot 获取最新 ref。`
    const frame = this.frames[parsed.frameIdx]
    if (!frame) return `STALE_REF: ref 所属 frame 已不存在（${ref}）。请重新 snapshot。`
    const cfg = JSON.stringify({ ref: parsed.innerRef, gen: String(this.snapshotGeneration) })
    let res: unknown
    try {
      res = await this.execInFrame(frame, `${CHECK_REF_SCRIPT}(${cfg})`)
    } catch (e) {
      return `STALE_REF: 无法访问 ref 所属 frame（${ref}）：${(e as Error).message}`
    }
    if (res && (res as { ok?: boolean }).ok) return { frame, innerRef: parsed.innerRef }
    const reason = String((res as { reason?: string } | null)?.reason ?? 'UNKNOWN')
    const hint = REF_FAIL_HINT[reason] ?? 'ref 不可用'
    return `STALE_REF: ${hint}（ref=${ref}）。请重新 snapshot 获取最新 ref 后再操作${reason === 'OUT_OF_VIEWPORT' ? '，必要时先 scroll' : ''}。`
  }

  /** 点击带 data-nw-ref 的元素（前置校验存在/代次/可见/未禁用/视口/遮挡） */
  async click(ref: string): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'click', error: '浏览器未打开' }
    try {
      const guarded = await this.guardRef(ref)
      if (typeof guarded === 'string') return { ok: false, action: 'click', error: guarded }
      const ok = await this.execInFrame(
        guarded.frame,
        `(() => { const el = (${FIND_BY_REF_SCRIPT})(${JSON.stringify(guarded.innerRef)}); if (!el) return false; el.click(); return true; })()`,
      )
      if (!ok) return { ok: false, action: 'click', error: `STALE_REF: 点击时元素已消失（ref=${ref}），请重新 snapshot` }
      return { ok: true, action: 'click', message: `已点击 ${ref}` }
    } catch (e) {
      return { ok: false, action: 'click', error: (e as Error).message }
    }
  }

  /** 给 input/textarea/select 填值并触发 input/change 事件 */
  async fill(ref: string, text: string): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'fill', error: '浏览器未打开' }
    const t = JSON.stringify(text)
    try {
      const guarded = await this.guardRef(ref)
      if (typeof guarded === 'string') return { ok: false, action: 'fill', error: guarded }
      const ok = await this.execInFrame(
        guarded.frame,
        `(() => {
          const el = (${FIND_BY_REF_SCRIPT})(${JSON.stringify(guarded.innerRef)});
          if (!el) return false;
          const tag = el.tagName.toLowerCase();
          const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype
            : tag === 'select' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter?.call(el, ${t});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`,
      )
      if (!ok) return { ok: false, action: 'fill', error: `STALE_REF: 填写时元素已消失（ref=${ref}），请重新 snapshot` }
      // 只回字符数，不回明文 —— 该结果会进 LLM 上下文
      return { ok: true, action: 'fill', message: `已向 ${ref} 输入 ${text.length} 字符` }
    } catch (e) {
      return { ok: false, action: 'fill', error: (e as Error).message }
    }
  }

  /** 条件脚本：只接受白名单 condition，value 用 JSON 序列化注入防注入 */
  private async conditionMet(condition: BrowserCondition, value: string): Promise<boolean> {
    if (condition === 'element' && !parseRef(value)) {
      throw new Error('element 条件只接受 snapshot 返回的 ref（如 f0-nw3）')
    }
    const v = JSON.stringify(value)
    let script: string
    if (condition === 'text') {
      script = `!!(document.body && document.body.innerText.includes(${v}))`
    } else if (condition === 'url') {
      script = `location.href.includes(${v})`
    } else {
      const parsed = parseRef(value)!
      script = `!!document.querySelector('[data-nw-ref=' + ${JSON.stringify(parsed.innerRef)} + ']')`
    }
    const frame = condition === 'element'
      ? this.frames[parseRef(value)!.frameIdx]
      : this.frames[0]
    return Boolean(await this.execInFrame(frame, script))
  }

  /** 等待条件成立（轮询）。超时返回 ok:false，不伪造成功。 */
  async waitFor(condition: BrowserCondition, value: string, timeoutMs = DEFAULT_WAIT_MS): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'wait', error: '浏览器未打开' }
    if (!['text', 'url', 'element'].includes(condition)) {
      return { ok: false, action: 'wait', error: `未知条件类型: ${condition}（可选 text/url/element）` }
    }
    const parsed = Number(timeoutMs)
    const timeout = Math.max(0, Math.min(MAX_WAIT_MS, Number.isFinite(parsed) ? parsed : DEFAULT_WAIT_MS))
    const start = Date.now()
    try {
      for (;;) {
        if (await this.conditionMet(condition, value)) {
          return { ok: true, action: 'wait', message: `条件已满足：${condition} 包含/命中 ${value}` }
        }
        if (Date.now() - start >= timeout) {
          return { ok: false, action: 'wait', error: `等待 ${timeout}ms 后条件仍未满足：${condition}=${value}` }
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }
    } catch (e) {
      return { ok: false, action: 'wait', error: (e as Error).message }
    }
  }

  /** 立即断言条件（waitFor 的零等待版本），给"操作→断言"闭环用 */
  async assertState(condition: BrowserCondition, value: string): Promise<BrowserActionResult> {
    const res = await this.waitFor(condition, value, 0)
    return res.ok
      ? { ok: true, action: 'assert', message: res.message }
      : { ok: false, action: 'assert', error: res.error.replace(/^等待 0ms 后/, '断言失败：') }
  }

  /** 滚动页面（主帧） */
  async scroll(deltaY: number): Promise<BrowserActionResult> {
    if (!this.isOpen()) return { ok: false, action: 'scroll', error: '浏览器未打开' }
    const d = JSON.stringify(deltaY)
    try {
      await this.execInFrame(this.frames[0] ?? this.getContents()!.mainFrame, `window.scrollBy(0, ${d})`)
      return { ok: true, action: 'scroll', message: `已滚动 ${deltaY}px` }
    } catch (e) {
      return { ok: false, action: 'scroll', error: (e as Error).message }
    }
  }

  /** 关闭面板：从 contentView 移除 view（登录态保留在 partition 中） */
  close(): BrowserActionResult {
    if (this.view) {
      try {
        const main = WindowManager.getInstance().getMainWindow()
        if (main && !main.isDestroyed()) main.contentView.removeChildView(this.view)
      } catch (e) {
        this.log.warn('BrowserSession.close: 移除 view 失败', e)
      }
      this.view = null
      this.frames = []
      this.snapshotGeneration = 0
    }
    this.emitToRenderer(BROWSER_PANEL_HIDE)
    return { ok: true, action: 'close', message: '浏览器面板已关闭（登录态保留）' }
  }

  /** 清空该 partition 的 cookie（隐私：用户可主动要求） */
  async clearCookies(): Promise<BrowserActionResult> {
    try {
      await session.fromPartition(this.partition).clearStorageData({ storages: ['cookies', 'localstorage'] })
      return { ok: true, action: 'clear_cookies', message: '已清除浏览器登录态' }
    } catch (e) {
      return { ok: false, action: 'clear_cookies', error: (e as Error).message }
    }
  }
}
