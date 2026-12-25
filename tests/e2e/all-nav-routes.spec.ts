import {
  test, expect, shouldRunElectronE2E,
  gotoBySideNav, gotoViaSettings, gotoRoute,
} from './helpers/electron-app'

/**
 * 导航信息架构 v5 回归（inc-471 rail 三段式）—— 不删任何路由
 * ═══════════════════════════════════════════════════════════════
 * v5 信息架构(对齐已审批原型,rail 三段式,无分隔线):
 *
 *   1. 主组  rail 顶部   /chat /models /skills /schedule /settings(五个常驻入口)
 *   2. 次组  rail 底部   /voice /clawhub(弹性 spacer 压下)
 *   3. 配置容器  Settings 配置中心 /im-management /permissions /settings/im-accounts
 *   4. 输入工具  ChatInput 工具条   联网搜索开关(/voice 亦可由次组直达)
 *   5. 主题切换  rail 底部按钮(浅色/深色循环,appStore 接线)
 *
 * 主组 5 + 次组 2 + 配置链接 3 = 恰好覆盖 10 个生产路由。清单与 nav-config.ts 的一致性由
 * tests/unit/nav-ia.test.ts 锁定,这里验证真实 Electron 里的 v5 行为。
 */
const PRIMARY_ROUTES = [
  '/chat', '/models', '/skills', '/schedule', '/settings',
] as const

const MIDDLE_ROUTES = ['/voice', '/clawhub'] as const

const RAIL_ROUTES = [...PRIMARY_ROUTES, ...MIDDLE_ROUTES] as const

/** ChatInput 工具条的跳转入口(v5 起 /voice 亦可由次组 rail 直达,工具条按钮契约不变) */
const INPUT_TOOL_ROUTES = ['/voice'] as const

const CONFIG_CENTER_ROUTES = [
  '/im-management', '/permissions', '/settings/im-accounts',
] as const

/** rail 之外、不该平铺在 rail 上的所有路径 */
const NON_RAIL_ROUTES = [...CONFIG_CENTER_ROUTES] as const

test.describe('Navigation IA (v5 rail three-section)', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('rail = 主组 5 + 次组 2，配置容器链接不平铺', async ({ window }) => {
    await window.waitForSelector('nav.sidenav a.nav-icon', { timeout: 10_000 })

    const hrefs = await window.locator('nav.sidenav a.nav-icon').evaluateAll((els) =>
      els.map((el) => el.getAttribute('href') ?? ''),
    )
    expect(hrefs, 'rail 上应恰好是主组 5 + 次组 2').toHaveLength(RAIL_ROUTES.length)
    for (const route of RAIL_ROUTES) {
      expect(hrefs.some((h) => h.endsWith(`#${route}`)), `rail 缺少 ${route}`).toBe(true)
    }
    for (const route of NON_RAIL_ROUTES) {
      expect(hrefs.some((h) => h.endsWith(`#${route}`)), `${route} 不应平铺在 rail 上`).toBe(false)
    }

    // v5:分隔线退役(三段式用 flex spacer);「更多」触发器也不应回流
    await expect(window.locator('nav.sidenav .nav-divider')).toHaveCount(0)
    await expect(window.locator('[data-testid="nav-more-trigger"]')).toHaveCount(0)
  })

  test('ChatInput：联网搜索是开关，语音是跳转入口', async ({ window }) => {
    await gotoRoute(window, '/chat')
    for (const route of INPUT_TOOL_ROUTES) {
      const tool = window.locator(`.input-tool-btn[data-path="${route}"]`)
      await expect(tool, `输入区缺工具 ${route}`).toBeVisible({ timeout: 8_000 })
      await expect(tool).toHaveAttribute('aria-label', /\S+/)
    }
    // v4.8：点搜索按钮只切开关，不跳走（搜索是给模型用的能力）
    const toggle = window.locator('[data-testid="web-search-toggle"]')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(new URL(window.url()).hash, '点搜索开关不应跳走').toContain('/chat')
    // 语音仍是跳转入口
    await window.locator('.input-tool-btn[data-path="/voice"]').click()
    await window.waitForURL(/#\/voice/, { timeout: 10_000 })
  })

  test('Settings 配置中心 3 个入口，模型管理不在配置中心重复列出', async ({ window }) => {
    await gotoRoute(window, '/settings')
    const configNav = window.locator('[data-testid="settings-config-nav"]')
    await expect(configNav).toBeVisible({ timeout: 8_000 })
    await expect(configNav.locator('a.settings-link')).toHaveCount(CONFIG_CENTER_ROUTES.length)
    for (const route of CONFIG_CENTER_ROUTES) {
      const link = configNav.locator(`a.settings-link[href$="#${route}"]`)
      await expect(link, `配置中心缺 ${route}`).toHaveCount(1)
      await expect(link.locator('.settings-link__title')).not.toHaveText(/^\s*$/)
    }
    // 去重钉：配置中心不得列 /models（inc-471 起由 rail 主组承载），否则左侧出现两个「模型管理」
    await expect(configNav.locator('a.settings-link[href$="#/models"]')).toHaveCount(0)
    // 模型管理仍作为设置页内建 tab 存在
    await expect(window.locator('.settings-nav__btn:has-text("模型管理"), .settings-nav__btn:has-text("Models")')).toHaveCount(1)
  })

  test('全部 10 个生产路由按 v5 真实路径可达，且无 JS 错误', async ({ window }) => {
    test.setTimeout(180_000)
    const errors: string[] = []
    window.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (text.includes('favicon') || text.includes('Autofill.enable')) return
      errors.push(text)
    })
    window.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`))

    async function verifyRoute(route: string): Promise<void> {
      expect(new URL(window.url()).hash, `${route} 未跳转成功`).toContain(route)
      await expect(window.locator('main.main-content')).toBeVisible({ timeout: 5_000 })
      const textLen = (await window.locator('body').textContent())?.length ?? 0
      expect(textLen, `${route} 不应是空白页`).toBeGreaterThan(20)
    }

    // 第 1 层：rail 直达（主组 5 + 次组 2,含 /models 与 /clawhub）
    for (const route of RAIL_ROUTES) {
      await gotoBySideNav(window, route)
      await window.waitForURL(new RegExp(`#${route.replace('/', '\\/')}`), { timeout: 10_000 })
      await window.waitForTimeout(250)
      await verifyRoute(route)
    }

    // 第 2 层：输入能力 —— /voice 亦可从 ChatInput 工具条跳转；联网搜索已收敛为
    // ChatInput 工具条开关（inc-439 独立搜索页退役，开关契约见上方钉扎用例）
    await gotoRoute(window, '/chat')
    await window.locator('.input-tool-btn[data-path="/voice"]').click()
    await window.waitForURL(/#\/voice/, { timeout: 10_000 })
    await window.waitForTimeout(250)
    await verifyRoute('/voice')

    // 第 3 层：配置容器 —— 通过 Settings 页配置中心（3 个独立入口）
    // v4.9：点配置入口不再整页跳走，而是留在设置页、右侧面板内切换。
    // 故除可达性外，还要钉住「左侧选栏还在」这一内嵌语义。
    for (const route of CONFIG_CENTER_ROUTES) {
      await gotoViaSettings(window, route)
      await window.waitForURL(new RegExp(`#${route.replace('/', '\\/')}`), { timeout: 10_000 })
      await window.waitForTimeout(250)
      // 内嵌关键断言：设置页的左侧选栏仍挂载（没有整页替换成独立页）
      await expect(
        window.locator('nav.settings-nav'),
        `${route} 应内嵌在设置页，左侧选栏不应消失`,
      ).toBeVisible({ timeout: 8_000 })
      await verifyRoute(route)
    }

    if (errors.length > 0) {
      throw new Error(`导航过程出现 console error:\n${errors.join('\n')}`)
    }
  })

  test('rail 底部主题按钮存在且有可访问文案（inc-471 v5 新契约）', async ({ window }) => {
    await window.waitForSelector('nav.sidenav', { timeout: 10_000 })
    const themeBtn = window.locator('nav.sidenav button.nav-icon')
    await expect(themeBtn).toHaveCount(1)
    await expect(themeBtn).toHaveAttribute('aria-label', /\S+/)
    await expect(themeBtn).toHaveAttribute('title', /\S+/)
  })
})
