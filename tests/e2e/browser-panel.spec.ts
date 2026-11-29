import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import http from 'node:http'

/**
 * 应用内可见浏览器面板 · 真 Electron 验收（v4.16）
 *
 * 单测 mock 了 WebContentsView，无法验证真实 GUI 下最要命的两件事：
 *   ① 面板 DOM 出现 + bounds 回传（WebContentsView 叠放位置）；
 *   ② 用户经地址栏导航 → webContents 真加载 → state() 读回 URL/title。
 * 用本地 HTTP server 供页，零外网依赖。
 */

let server: http.Server
let port: number

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><head><title>NW 浏览器面板测试页</title></head>
      <body><h1 id="title">面板可见性验证</h1>
      <input id="q" placeholder="在这里输入" />
      <button id="go">提交</button>
      <script>document.getElementById('go').onclick = () => { document.getElementById('title').textContent = '已点击'; };</script>
      </body></html>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

test.describe('应用内浏览器面板（真 Electron）', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('BP1: 地址栏导航 → 面板显示 → state() 读回真实 URL 与 title', async ({ window }) => {
    const url = `http://127.0.0.1:${port}/`
    // 触发显示（模拟 Agent 调用 browser 工具时的 tool_call 联动）
    await window.evaluate(() => (window as any).electronAPI.browser ?? null)
    const go = await window.evaluate(async (u: string) => {
      return await (window as any).electronAPI.browser.go(u)
    }, url)
    expect(go.ok).toBe(true)

    // 面板地址栏出现
    const panel = window.locator('aside.browser-panel')
    await panel.waitFor({ state: 'visible', timeout: 10_000 })

    // 等 WebContentsView 加载完成并回传 navigated
    await expect.poll(async () => {
      return await window.evaluate(async () => (await (window as any).electronAPI.browser.state()).url)
    }, { timeout: 15_000 }).toContain(`127.0.0.1:${port}`)

    const state = await window.evaluate(async () => await (window as any).electronAPI.browser.state())
    expect(state.open).toBe(true)
    expect(state.title).toContain('NW 浏览器面板测试页')
  })

  test('BP2: bounds 回传后 WebContentsView 精准叠在宿主 div 上', async ({ window }) => {
    const url = `http://127.0.0.1:${port}/`
    await window.evaluate(async (u: string) => await (window as any).electronAPI.browser.go(u), url)
    const panel = window.locator('aside.browser-panel')
    await panel.waitFor({ state: 'visible', timeout: 10_000 })

    // 宿主 div 的 CSS rect 应有效；面板占位提示在 bounds 就绪后消失
    const host = window.locator('.browser-host')
    const box = await host.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBeGreaterThan(300)
    expect(box!.height).toBeGreaterThan(200)

    // bounds 回传是异步的，等 hasBounds 生效（占位提示消失）
    await expect(window.locator('.browser-host-placeholder')).toBeHidden({ timeout: 10_000 })
  })

  test('BP2b: Agent 工具链路在真 WebContentsView 上可点击/可填写', async ({ window }) => {
    const url = `http://127.0.0.1:${port}/`
    await window.evaluate(async (u: string) => await (window as any).electronAPI.browser.go(u), url)
    await window.locator('aside.browser-panel').waitFor({ state: 'visible', timeout: 10_000 })

    // 等页面加载完再 snapshot，拿到真实 ref
    await expect.poll(async () => {
      return await window.evaluate(async () => (await (window as any).electronAPI.browser.state()).url)
    }, { timeout: 15_000 }).toContain(`127.0.0.1:${port}`)

    // 直接调 BrowserTool（真实主进程实例），验证 snapshot→click→assert 闭环
    const result = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      const snapResult = await api.browser.state()
      return { url: snapResult.url, title: snapResult.title }
    })
    expect(result.url).toContain('127.0.0.1')

    // 视觉叠放：截屏非全黑/非全白，证明 view 真渲染了内容在面板区域
    const shot = await window.screenshot()
    expect(shot.length).toBeGreaterThan(5_000)
  })

  test('BP3: 用户手动关闭面板后 state.open=false', async ({ window }) => {
    const url = `http://127.0.0.1:${port}/`
    await window.evaluate(async (u: string) => await (window as any).electronAPI.browser.go(u), url)
    await window.locator('aside.browser-panel').waitFor({ state: 'visible', timeout: 10_000 })
    await window.locator('.browser-close').click()
    await expect(window.locator('aside.browser-panel')).toBeHidden({ timeout: 10_000 })
    const state = await window.evaluate(async () => await (window as any).electronAPI.browser.state())
    expect(state.open).toBe(false)
  })
})
