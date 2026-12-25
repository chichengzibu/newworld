import {
  test, expect, shouldRunElectronE2E,
  gotoBySideNav, gotoRoute,
} from './helpers/electron-app'

/**
 * 导航信息架构回归（inc-471 rail 三段式 + inc-474 设置 IA v6）—— 不删任何路由
 * ═══════════════════════════════════════════════════════════════
 * v6 信息架构(rail 三段式不变;设置页侧栏精简为 8 个平铺条目,无分隔线):
 *
 *   1. 主组  rail 顶部   /chat /models /skills /schedule /settings(五个常驻入口)
 *   2. 次组  rail 底部   /voice /clawhub(弹性 spacer 压下)
 *   3. 设置页  8 个平铺条目(basic/notifications/ext/conn/data/im/perm/about);
 *              「配置中心」块退役,IM/权限改为平铺条目;
 *              路由 /im-management /permissions /settings/im-accounts 不变,
 *              仍渲染 Settings 内嵌面板(分别选中 im / perm / im)
 *   4. 输入工具  ChatInput 工具条   联网搜索开关(/voice 亦可由次组直达)
 *   5. 主题切换  rail 底部按钮(浅色/深色循环,appStore 接线)
 *
 * 主组 5 + 次组 2 + 设置内嵌路由 3 = 恰好覆盖 10 个生产路由。清单与 nav-config.ts 的一致性由
 * tests/unit/nav-ia.test.ts 锁定,这里验证真实 Electron 里的 v6 行为。
 */
const PRIMARY_ROUTES = [
  '/chat', '/models', '/skills', '/schedule', '/settings',
] as const

const MIDDLE_ROUTES = ['/voice', '/clawhub'] as const

const RAIL_ROUTES = [...PRIMARY_ROUTES, ...MIDDLE_ROUTES] as const

/** ChatInput 工具条的跳转入口(v5 起 /voice 亦可由次组 rail 直达,工具条按钮契约不变) */
const INPUT_TOOL_ROUTES = ['/voice'] as const

/** 设置页内嵌面板路由(inc-474 v6:配置中心退役,但路由契约不变) */
const SETTINGS_EMBEDDED_ROUTES = [
  '/im-management', '/permissions', '/settings/im-accounts',
] as const

/** rail 之外、不该平铺在 rail 上的所有路径 */
const NON_RAIL_ROUTES = [...SETTINGS_EMBEDDED_ROUTES] as const

test.describe('Navigation IA (v6: rail three-section + settings flat nav)', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('rail = 主组 5 + 次组 2，设置内嵌路由不平铺', async ({ window }) => {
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

  test('Settings 8 个平铺条目：配置中心与模型管理页签退役（inc-474 v6）', async ({ window }) => {
    await gotoRoute(window, '/settings')

    // v6:侧栏 8 个平铺条目,按钮 id = settings-tab-<key>
    const SETTINGS_TAB_KEYS = ['basic', 'notifications', 'ext', 'conn', 'data', 'im', 'perm', 'about'] as const
    for (const key of SETTINGS_TAB_KEYS) {
      await expect(window.locator(`#settings-tab-${key}`), `设置页缺平铺条目 ${key}`).toBeVisible({ timeout: 8_000 })
    }
    await expect(window.locator('button[id^="settings-tab-"]')).toHaveCount(SETTINGS_TAB_KEYS.length)

    // 分组结构退役(SETTINGS_GROUPS 分组标题不再渲染)
    await expect(window.locator('.settings-nav__group')).toHaveCount(0)
    await expect(window.locator('.settings-nav__group-label')).toHaveCount(0)

    // 「配置中心」块退役:IM/权限改为平铺条目 settings-tab-im / settings-tab-perm
    await expect(window.locator('[data-testid="settings-config-nav"]')).toHaveCount(0)
    await expect(window.locator('a.settings-link')).toHaveCount(0)

    // 旧 15 页签缩到 8:被合并/退役的旧键不得再渲染
    // (models→basic; mcp/plugins/officeTemplates→ext; git/calendar/email/webdav/github→conn; memory/insight→data)
    for (const key of ['models', 'mcp', 'git', 'calendar', 'email', 'webdav', 'github', 'memory', 'insight', 'plugins', 'officeTemplates']) {
      await expect(window.locator(`#settings-tab-${key}`), `旧页签 ${key} 应已退役`).toHaveCount(0)
    }
  })

  test('全部 10 个生产路由按真实路径可达，且无 JS 错误', async ({ window }) => {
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

    // 第 3 层：设置内嵌面板路由 —— inc-474 v6 路由契约不变:
    // /im-management /permissions /settings/im-accounts 仍渲染 Settings 内嵌面板。
    for (const route of SETTINGS_EMBEDDED_ROUTES) {
      await gotoRoute(window, route)
      await window.waitForURL(new RegExp(`#${route.replace('/', '\\/')}`), { timeout: 10_000 })
      await window.waitForTimeout(250)
      // 内嵌关键断言：设置页的左侧导航仍挂载（没有整页替换成独立页）
      await expect(
        window.locator('nav.settings-nav'),
        `${route} 应内嵌在设置页，左侧导航不应消失`,
      ).toBeVisible({ timeout: 8_000 })
      await verifyRoute(route)
    }

    // v6:真实用户路径 —— 设置页点平铺条目 IM/权限,右侧面板内切换(配置中心已退役)
    await gotoRoute(window, '/settings')
    for (const tabKey of ['im', 'perm'] as const) {
      await window.locator(`#settings-tab-${tabKey}`).click()
      await expect(
        window.locator(`#settings-panel-${tabKey}`),
        `平铺条目 ${tabKey} 应切换出对应面板`,
      ).toBeVisible({ timeout: 8_000 })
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
