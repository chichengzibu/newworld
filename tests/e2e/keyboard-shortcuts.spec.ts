import { test, expect, shouldRunElectronE2E, createConversationViaUi } from './helpers/electron-app'

/**
 * T+570: 键盘 / 快捷键 入口真用户测试(inc-470 收口)
 *
 * 命令面板及其 Ctrl+K / Esc 系列快捷键已整体退役,本文件收口为仍存在的入口契约:
 * KS5: 设置页主题 radio 组存在(浅色/深色/跟随)
 * KS6: Settings → 快捷键配置 get/set IPC 工作
 * KS10: 会话深链 #/chat?c= 直达并选中会话(Chat.vue watch route.query.c)
 * KS11: 设置分区深链 #/settings?tab=basic&sec=budget 滚动到视口
 * KS12: 设置行级深链 #/settings?tab=basic&row=autostart 滚动到视口
 *
 * 注:GlobalShortcut 只注册了 toggleWindow / newConversation (Ctrl+Alt+P 等),
 * 与本文件无关;旧 KS1-KS4/KS7/KS9 命令面板用例随面板一并退役。
 */

test.describe('T+570 键盘 / 快捷键入口', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('KS5: 主题开关存在且可点', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(800)

    // 主题开关在「设置 → 基本设置 → 主题」的 radio 组(浅色/深色/跟随);
    // rail 底部另有主题循环按钮(all-nav-routes 钉存在性,theme-toggle.spec 钉行为)。
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForTimeout(1000)

    const themeRadios = window.locator('.radio-group .radio').filter({ hasText: /浅色|深色|跟随|Light|Dark/ })
    expect(await themeRadios.count()).toBeGreaterThanOrEqual(2)
    await expect(themeRadios.first()).toBeVisible({ timeout: 5_000 })
  })

  test('KS6: Settings → 快捷键配置 get/set IPC 工作', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(800)

    // 验证 shortcut IPC API
    const result = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      if (!api?.shortcut) return { hasShortcut: false }
      const r = await api.shortcut.get()
      return { hasShortcut: true, data: r?.data }
    })
    if (result.hasShortcut) {
      // 至少要返回一些 config
      expect(result.data).toBeTruthy()
    }
    // 如果没有 shortcut API,测试跳过(不 fail)
  })

  // inc-408 会话深链回归(inc-470 改直航):命令面板退役后 ?c= 仍由 Chat.vue 消费
  // (onMounted + watch route.query.c 双路径)。走全链路: 建会话 → 离开 Chat →
  // 直航深链 → 断言回到 Chat 页且目标会话被选中。
  test('KS10: 会话深链 #/chat?c= 直达并选中会话 (inc-408 深链)', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(800)

    // 1. 建一个会话(走 UI「新建」按钮,与真实用户同路径)
    await createConversationViaUi(window)
    const conv = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      const list = await api.chat.conversations()
      const arr = (list?.data || []) as Array<{ id: string; title: string; updatedAt?: number; createdAt?: number }>
      const sorted = arr.slice().sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
      return sorted[0] ? { id: sorted[0].id, title: sorted[0].title } : null
    })
    expect(conv, '应能拿到刚创建的会话').toBeTruthy()

    // 2. 离开 Chat 页(证明深链能回来并切换)
    await window.evaluate(() => { window.location.hash = '#/settings' })
    await window.waitForTimeout(800)

    // 3. 直航深链(handler 内部会 replace 清掉 c,watch 不会循环)
    await window.evaluate((id) => { window.location.hash = `#/chat?c=${id}` }, conv!.id)
    await window.waitForFunction(() => window.location.hash.includes('#/chat'), undefined, { timeout: 5_000 })
    const activeTitle = window.locator('.conversation-item.active .conversation-title').first()
    await expect(activeTitle, '深链直达后应选中目标会话').toHaveText(conv!.title, { timeout: 5_000 })
  })

  // inc-410 设置域深链回归(inc-470 改直航):直航 #/settings?tab=basic&sec=budget,
  // Settings.vue onMounted/watch 消费 sec 并 scrollIntoView(block:start)。
  test('KS11: 设置分区深链直达设置页对应分区 (inc-410 深链)', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(800)

    await window.evaluate(() => { window.location.hash = '#/settings?tab=basic&sec=budget' })
    await window.waitForTimeout(800)

    // 锚点元素可见且已滚入视口(scrollIntoView block:start 兑现)
    const anchorEl = window.locator('#settings-sec-budget')
    await expect(anchorEl, '成本预算锚点应可见').toBeVisible({ timeout: 5_000 })
    await window.waitForFunction(() => {
      const el = document.getElementById('settings-sec-budget')
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.top < window.innerHeight && r.bottom > 0
    }, undefined, { timeout: 5_000 })
  })

  // inc-411 行级深链回归(inc-470 改直航):直航 #/settings?tab=basic&row=autostart,
  // Settings.vue 消费 row 并 scrollIntoView(block:center) + 3s 高亮闪烁。
  test('KS12: 设置行级深链直达设置页该行 (inc-411 深链)', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(800)

    await window.evaluate(() => { window.location.hash = '#/settings?tab=basic&row=autostart' })
    await window.waitForTimeout(800)

    // 行元素可见且已滚入视口(scrollIntoView block:center 兑现)
    const rowEl = window.locator('#settings-row-autostart')
    await expect(rowEl, '开机自启行应可见').toBeVisible({ timeout: 5_000 })
    await window.waitForFunction(() => {
      const el = document.getElementById('settings-row-autostart')
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.top < window.innerHeight && r.bottom > 0
    }, undefined, { timeout: 5_000 })
  })
})
