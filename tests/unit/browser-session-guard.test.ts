/**
 * BrowserSession ref 守卫 + wait/assert + iframe 单测（v4.16）
 * mock electron WebContentsView / WindowManager，锁住红线：
 *   ① 每次 snapshot 递增代次且遍历所有 frame，ref 带 f<idx> 前缀；
 *   ② click/fill 前置校验失败返回 STALE_REF，绝不执行写入脚本；
 *   ③ wait/assert 超时如实失败；
 *   ④ 跨源 iframe 用 WebFrameMain.executeJavaScript 在各自上下文执行。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const ec = vi.hoisted(() => ({
  executeJavaScript: vi.fn(),
  capturePage: vi.fn(),
  loadURL: vi.fn(async () => {}),
  on: vi.fn(),
  off: vi.fn(),
  once: vi.fn(),
  setWindowOpenHandler: vi.fn(),
  getZoomFactor: vi.fn(() => 1),
  getTitle: vi.fn(() => '标题'),
  getURL: vi.fn(() => 'https://example.com'),
  isDestroyed: vi.fn(() => false),
  setBounds: vi.fn(),
  addChildView: vi.fn(),
  removeChildView: vi.fn(),
}))

vi.mock('electron', () => ({
  WebContentsView: vi.fn(() => ({
    setBounds: ec.setBounds,
    webContents: {
      executeJavaScript: ec.executeJavaScript,
      capturePage: ec.capturePage,
      getTitle: ec.getTitle,
      getURL: ec.getURL,
      loadURL: ec.loadURL,
      on: ec.on,
      off: ec.off,
      once: ec.once,
      setWindowOpenHandler: ec.setWindowOpenHandler,
      isDestroyed: ec.isDestroyed,
    },
  })),
  session: { fromPartition: () => ({ clearStorageData: vi.fn(async () => {}) }) },
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: { getInstance: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}))

vi.mock('../../electron/core/WindowManager', () => ({
  WindowManager: {
    getInstance: () => ({
      getMainWindow: () => ({
        isDestroyed: () => false,
        contentView: { addChildView: ec.addChildView, removeChildView: ec.removeChildView },
        webContents: {
          getZoomFactor: ec.getZoomFactor,
          send: vi.fn(),
        },
      }),
    }),
  },
}))

import { BrowserSession } from '../../electron/browser/BrowserSession'

let session: BrowserSession & { view: unknown; frames: unknown[]; snapshotGeneration: number }

/** 假 frame：各自持有 executeJavaScript，便于断言"在哪个 frame 执行" */
function fakeFrame(exec: ReturnType<typeof vi.fn>, url = 'https://example.com') {
  return { executeJavaScript: exec, url, frames: [] }
}

const mainExec = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  session = BrowserSession.getInstance() as typeof session
  const wc = {
    executeJavaScript: ec.executeJavaScript,
    capturePage: ec.capturePage,
    getTitle: ec.getTitle,
    getURL: ec.getURL,
    loadURL: ec.loadURL,
    on: ec.on,
    off: ec.off,
    once: ec.once,
    setWindowOpenHandler: ec.setWindowOpenHandler,
    isDestroyed: ec.isDestroyed,
    mainFrame: fakeFrame(mainExec),
  }
  ;(session as any).view = { setBounds: ec.setBounds, webContents: wc }
  ;(session as any).frames = [wc.mainFrame]
  ;(session as any).snapshotGeneration = 0
  ec.executeJavaScript.mockResolvedValue(false)
  mainExec.mockResolvedValue(false)
  ec.isDestroyed.mockReturnValue(false)
})

describe('① snapshot 代次 + iframe', () => {
  it('每次 snapshot 递增 generation 并给 ref 加 f0- 前缀', async () => {
    mainExec
      .mockResolvedValueOnce([{ ref: 'nw0', tag: 'button', visible: true }])
      .mockResolvedValueOnce('正文')

    const r = await session.snapshot({ withScreenshot: false })
    expect(r.ok).toBe(true)
    const tagScript = String(mainExec.mock.calls[0][0])
    expect(tagScript).toContain('data-nw-ref-gen')
    expect(tagScript).toContain('shadowRoot')
    expect(session.snapshotGeneration).toBe(1)
    expect(r.snapshot?.elements[0]?.ref).toBe('f0-nw0')
    expect(r.snapshot?.elements[0]?.frameUrl).toBe('https://example.com')
  })

  it('遍历子 frame，ref 带 f1-/f2- 前缀', async () => {
    const childExec = vi.fn()
    const grandExec = vi.fn()
    const child = fakeFrame(childExec, 'https://iframe-a.test')
    const grand = fakeFrame(grandExec, 'https://iframe-b.test')
    child.frames = [grand]
    ;(session as any).view.webContents.mainFrame.frames = [child]
    mainExec.mockResolvedValue([])
    childExec
      .mockResolvedValueOnce([{ ref: 'nw0', tag: 'input', visible: true }])
      .mockResolvedValueOnce('iframe正文')
    grandExec
      .mockResolvedValueOnce([{ ref: 'nw0', tag: 'button', visible: true }])
      .mockResolvedValueOnce('深层正文')

    const r = await session.snapshot({ withScreenshot: false })
    expect(r.ok).toBe(true)
    const refs = (r.snapshot?.elements ?? []).map((e) => e.ref)
    expect(refs).toContain('f1-nw0')
    expect(refs).toContain('f2-nw0')
    expect(childExec).toHaveBeenCalled()
    expect(grandExec).toHaveBeenCalled()
  })
})

describe('② ref 前置校验', () => {
  it('代次过期返回 STALE_REF，且不执行点击脚本', async () => {
    mainExec.mockResolvedValueOnce({ ok: false, reason: 'STALE' })
    const r = await session.click('f0-nw3')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('STALE_REF')
    expect(r.error).toContain('snapshot')
    expect(mainExec).toHaveBeenCalledTimes(1)
    const guardScript = String(mainExec.mock.calls[0][0])
    expect(guardScript).toContain('data-nw-ref-gen')
    expect(guardScript).toContain('OUT_OF_VIEWPORT')
    expect(guardScript).toContain('OBSCURED')
  })

  it('目标 frame 不存在时明确拒绝', async () => {
    const r = await session.click('f9-nw1')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('frame 已不存在')
    expect(mainExec).not.toHaveBeenCalled()
  })

  it('非法 ref 格式拒绝', async () => {
    const r = await session.click('button:nth-child(2)')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('格式无效')
  })

  it('被遮挡时说明原因，不伪造成功', async () => {
    mainExec.mockResolvedValueOnce({ ok: false, reason: 'OBSCURED' })
    const r = await session.click('f0-nw1')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('遮挡')
    expect(mainExec).toHaveBeenCalledTimes(1)
  })

  it('视口外时提示先 scroll', async () => {
    mainExec.mockResolvedValueOnce({ ok: false, reason: 'OUT_OF_VIEWPORT' })
    const r = await session.click('f0-nw7')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('scroll')
  })

  it('禁用元素时 fill 拒绝且不注入文本', async () => {
    mainExec.mockResolvedValueOnce({ ok: false, reason: 'DISABLED' })
    const r = await session.fill('f0-nw2', 'secret')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('禁用')
    expect(mainExec).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(r)).not.toContain('secret')
  })

  it('校验通过后在目标 iframe 的 frame 上执行点击', async () => {
    const childExec = vi.fn()
    const child = fakeFrame(childExec, 'https://iframe-a.test')
    // 直接注入 snapshot 后的 frames（f0=主帧，f1=子 iframe）
    ;(session as any).frames = [wc_main(), child]
    ;(session as any).snapshotGeneration = 3
    childExec.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(true)

    const r = await session.click('f1-nw0')
    expect(r.ok).toBe(true)
    expect(childExec).toHaveBeenCalledTimes(2)
    expect(String(childExec.mock.calls[0][0])).toContain('data-nw-ref-gen')
    expect(String(childExec.mock.calls[1][0])).toContain('.click()')
  })

  it('浏览器未打开时直接拒绝', async () => {
    ;(session as any).view = null
    const r = await session.click('f0-nw0')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未打开')
    expect(mainExec).not.toHaveBeenCalled()
  })
})

function wc_main() {
  return { executeJavaScript: mainExec, url: 'https://example.com', frames: [] }
}

describe('③ wait / assert', () => {
  it('条件满足时 wait 成功（在主帧执行）', async () => {
    mainExec.mockResolvedValue(true)
    const r = await session.waitFor('text', '提交成功', 100)
    expect(r.ok).toBe(true)
    const script = String(mainExec.mock.calls[0][0])
    expect(script).toContain('innerText.includes')
  })

  it('超时如实返回 ok:false', async () => {
    mainExec.mockResolvedValue(false)
    const r = await session.waitFor('url', '/dashboard', 0)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('仍未满足')
  })

  it('assert 是零等待检查，命中 ref 时成功', async () => {
    mainExec.mockResolvedValue(true)
    const r = await session.assertState('element', 'f0-nw3')
    expect(r.ok).toBe(true)
    expect(String(mainExec.mock.calls[0][0])).toContain('data-nw-ref')
  })

  it('element 条件拒绝非 ref 值，防选择器注入', async () => {
    const r = await session.waitFor('element', 'button; alert(1)', 100)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('只接受')
    expect(mainExec).not.toHaveBeenCalled()
  })

  it('未知条件类型明确拒绝', async () => {
    const r = await session.waitFor('cookie' as never, 'x', 100)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未知条件类型')
  })
})

describe('④ 面板 bounds', () => {
  it('setPanelBounds 把 CSS rect 换算后交给 WebContentsView', () => {
    ec.getZoomFactor.mockReturnValue(0.8)
    const r = session.setPanelBounds({ x: 100, y: 50, width: 500, height: 400 })
    expect(r.ok).toBe(true)
    expect(ec.setBounds).toHaveBeenCalledWith({ x: 80, y: 40, width: 400, height: 320 })
  })
})
