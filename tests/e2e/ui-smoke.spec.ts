import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'

/**
 * New World UI 烟雾测试 - 模拟用户交互
 *
 * 用 E2E_ELECTRON=1 启动 Electron 真实进程,
 * 模拟用户导航、点击、输入等操作,验证 UI 完整性。
 */

test.describe('UI interaction smoke test', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('capture console + screenshot for diagnosis', async ({ window }) => {
    // 收集所有 console 消息
    const logs: string[] = []
    window.on('console', (msg) => {
      logs.push(`[${msg.type()}] ${msg.text()}`)
    })
    window.on('pageerror', (err) => {
      logs.push(`[pageerror] ${err.message}\n${err.stack ?? ''}`)
    })

    // 给 Vue 一些时间挂载
    await window.waitForTimeout(3000)

    // 截图
    await window.screenshot({ path: 'test-results/ui-smoke-screenshot.png', fullPage: true })

    // 打印所有 console
    console.log('=== Console logs from renderer ===')
    for (const log of logs) console.log(log)
    console.log('=== End console logs ===')
  })

  test('navigate through main pages', async ({ window }) => {
    // 【v5/inc-471 + v6/inc-474】rail 三段式:主组 5(对话/模型/技能/定时任务/设置) + 弹性 spacer +
    // 次组 2(语音朗读/私有仓库),共 7 个 a.nav-icon;分隔线退役,底部主题按钮是 button 不计入。
    // 设置内嵌路由收进设置页 8 个平铺条目,输入能力下沉到输入区 —— 与 nav-config.ts v6 一致。
    const navItems = window.locator('nav.sidenav a.nav-icon')
    await expect(navItems).toHaveCount(7, { timeout: 10_000 })

    const expectedPaths = ['#/chat', '#/models', '#/skills', '#/schedule', '#/voice', '#/clawhub', '#/settings']
    for (const p of expectedPaths) {
      const item = window.locator(`nav.sidenav a.nav-icon[href$="${p}"]`)
      await expect(item, `侧栏缺入口 ${p}`).toHaveCount(1)
      await expect(item).toBeVisible({ timeout: 5_000 })
      await expect(item).toHaveAttribute('aria-label', /\S+/)
    }

    // 设置内嵌路由不得平铺在 rail 上(模型管理 inc-471 起由 rail 主组承载,移出本清单)
    for (const p of ['#/im-management', '#/permissions']) {
      await expect(window.locator(`nav.sidenav a.nav-icon[href$="${p}"]`), `${p} 不该在 rail`).toHaveCount(0)
    }

    // 【v4.8/inc-405】「更多」抽屉已退役(触发器/面板一并移除),ClawHub 入口直接在
    // rail 上(上方 expectedPaths 已覆盖);模型对比/帮助中心 v4.9 已下线,不得回流。
    await expect(window.locator('[data-testid="nav-more-trigger"]')).toHaveCount(0)
    for (const p of ['#/model-compare', '#/help']) {
      await expect(window.locator(`nav.sidenav a.nav-icon[href$="${p}"]`), `${p} 不该在 rail`).toHaveCount(0)
    }

    await window.screenshot({ path: 'test-results/ui-smoke-sidenav.png' })

    // 【inc-474 v6】设置页 8 个平铺条目;「配置中心」块与分组结构退役;
    // 模型管理页签移出设置页(inc-471 起由 rail 主组 /models 承载,上方 expectedPaths 已覆盖)。
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/, { timeout: 5_000 })
    await expect(window.locator('.settings-page, [class*="settings-view"]').first()).toBeVisible({ timeout: 5_000 })
    const settingsTabKeys = ['basic', 'notifications', 'ext', 'conn', 'data', 'im', 'perm', 'about'] as const
    for (const key of settingsTabKeys) {
      await expect(window.locator(`#settings-tab-${key}`), `设置页缺平铺条目 ${key}`).toBeVisible({ timeout: 5_000 })
    }
    await expect(window.locator('button[id^="settings-tab-"]')).toHaveCount(settingsTabKeys.length)
    await expect(window.locator('[data-testid="settings-config-nav"]')).toHaveCount(0)
    await expect(window.locator('a.settings-link')).toHaveCount(0)
    await expect(window.locator('.settings-nav__group')).toHaveCount(0)
    await expect(window.locator('#settings-tab-models')).toHaveCount(0)

    // 回到 AI Chat,输入能力工具条应有联网开关 / 语音两个按钮
    await window.click('nav.sidenav a.nav-icon[href$="#/chat"]')
    await window.waitForURL(/#\/chat/, { timeout: 5_000 })
    await expect(window.locator('[data-testid="web-search-toggle"]')).toBeVisible({ timeout: 5_000 })
    await expect(window.locator('.input-tool-btn[data-path="/voice"]')).toBeVisible({ timeout: 5_000 })
  })

  test('chat flow: new conversation + type message', async ({ window }) => {
    // 通过 SideNav 导航到 /chat
    await window.click('nav.sidenav a.nav-icon[href$="#/chat"]')
    await window.waitForURL(/#\/chat/, { timeout: 5_000 })

    // 找到「新建」按钮并点击(实际按钮是 button.new-chat-btn,文案为「新建」;
    // 旧写法找 "New Chat" / "新建对话" 都匹配不到 → click 超时)
    const newChatBtn = window.locator('button.new-chat-btn').first()
    await expect(newChatBtn).toBeVisible({ timeout: 10_000 })
    await newChatBtn.click()
    await window.waitForTimeout(500)

    // 找到输入框
    const textarea = window.locator('.input-area textarea').first()
    await expect(textarea).toBeVisible({ timeout: 5_000 })

    // 模拟用户输入
    await textarea.fill('Hello, this is a UI smoke test message')

    // 验证输入框内容
    await expect(textarea).toHaveValue('Hello, this is a UI smoke test message')

    // 截图存档
    await window.screenshot({ path: 'test-results/ui-smoke-chat.png', fullPage: true })
  })

  test('language switcher in SideNav works', async ({ window }) => {
    // 【v4.4 起】语言切换器**不在侧栏了** —— 侧栏是 icon-only rail,
    // 语言选择挪到了「设置 → 基本设置 → 界面语言」的 radio 组。
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForTimeout(1000)

    const langSwitcher = window.locator('.radio-group .radio').filter({ hasText: /English|中文/ }).first()
    await expect(langSwitcher).toBeVisible({ timeout: 10_000 })

    // 截图切换前
    await window.screenshot({ path: 'test-results/ui-smoke-lang-zh.png' })

    // 切到 English
    await window.locator('.radio-group .radio:has-text("English")').first().click()
    await window.waitForTimeout(800)

    // 切完侧栏图标文案应变英文(icon-only 侧栏的 i18n 信号在 aria-label)
    await expect(window.locator('nav.sidenav a.nav-icon[aria-label="AI Chat"]')).toHaveCount(1)

    // 截图切换后
    await window.screenshot({ path: 'test-results/ui-smoke-lang-en.png' })
  })
})
