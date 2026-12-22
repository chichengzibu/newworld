import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'

/**
 * inc-413: 用户级生命周期 Hooks 端到端
 *
 * 真实链路:设置 → 插件页签 → HookPanel 渲染;规则经 hooks IPC 落盘
 * (userData/hooks.json),「试运行」走真实 spawnHookCommand 执行 echo 命令
 * —— 证明 renderer↔main↔存储↔子进程 全链接通,而不只是单测替身。
 *
 * 纪律(沿 settings-full-crud 模式):
 *   · 数据注入走 IPC(表单填写 flaky),UI 断言走真实渲染;
 *   · IPC 注入后 UI 不自动刷新(无推送通道,与 models provider 同款)→ reload 落地;
 *   · 每条规则自建自删(matcher 前缀 e2e-hooks- 隔离,finally 清理),用例互不依赖。
 */

const TEST_MATCHER_PREFIX = 'e2e-hooks-'

async function gotoPluginsTab(window: any): Promise<void> {
  await window.evaluate(() => { window.location.hash = '/settings?tab=plugins' })
  await window.waitForSelector('#settings-tab-plugins', { timeout: 15_000 })
  // query.tab 深链失效时点 nav 兜底(v-show 面板不可见 = 页签未激活)
  const panel = window.locator('[data-testid="hook-panel"]')
  const visible = await panel.isVisible().catch(() => false)
  if (!visible) {
    await window.locator('#settings-tab-plugins').click()
  }
  await window.waitForSelector('[data-testid="hook-panel"]', { state: 'visible', timeout: 15_000 })
}

async function addE2eRule(window: any, command: string, matcherSuffix: string): Promise<string> {
  const id = await window.evaluate(async (args: { command: string; matcher: string }) => {
    const r = await (window as any).electronAPI.hooks.add({
      event: 'PreToolUse',
      matcher: args.matcher,
      command: args.command,
      timeoutMs: 5000,
    })
    if (!r?.success) throw new Error(r?.error ?? 'add failed')
    const rule = r.data.rules.find((x: any) => x.matcher === args.matcher)
    return rule?.id ?? ''
  }, { command, matcher: TEST_MATCHER_PREFIX + matcherSuffix })
  if (!id) throw new Error('注入的 hook 规则未在快照中找到')
  return id
}

async function cleanupE2eRules(window: any): Promise<void> {
  await window.evaluate(async (prefix: string) => {
    const api = (window as any).electronAPI
    const list = await api.hooks.list()
    const doomed = (list?.data?.rules ?? []).filter((r: any) => r.matcher.startsWith(prefix))
    for (const rule of doomed) await api.hooks.remove(rule.id)
  }, TEST_MATCHER_PREFIX)
}

test.describe('inc-413 设置 hooks 端到端', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('HK1: 插件页签渲染 HookPanel(空态如实)', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await gotoPluginsTab(window)
    await window.waitForTimeout(500)
    await expect(window.locator('[data-testid="hook-panel"]')).toBeVisible()
    await expect(window.locator('text=生命周期 Hooks')).toBeVisible()
    // 信任模型如实呈现:无沙箱 + 审计路径必须在场
    const note = await window.locator('.hook-panel__note').innerText()
    expect(note).toContain('无沙箱隔离')
    // inc-428: 审计并入统一账本(与命令决策/MCP/网络归因同文件)
    expect(note).toContain('openclaw.audit.jsonl')
    await window.screenshot({ path: 'test-results/e2e-hooks-empty.png' })
  })

  test('HK2: 注入规则 → reload 后卡片渲染', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    let id = ''
    try {
      id = await addE2eRule(window, 'echo nw-hooks-e2e', 'render')
      await window.reload()
      await gotoPluginsTab(window)
      await window.waitForTimeout(500)
      const card = window.locator(`[data-testid="hook-card-${id}"]`)
      await expect(card).toBeVisible({ timeout: 10_000 })
      await expect(card.locator('code.hook-card__matcher')).toContainText(TEST_MATCHER_PREFIX + 'render')
      await expect(card).toContainText('执行前拦截')
      await window.screenshot({ path: 'test-results/e2e-hooks-card.png' })
    } finally {
      await cleanupE2eRules(window)
    }
  })

  test('HK3: 试运行按钮 → 真实执行 echo → 放行裁决内联展示', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    try {
      const id = await addE2eRule(window, 'echo nw-hooks-e2e', 'testrun')
      await window.reload()
      await gotoPluginsTab(window)
      await window.waitForTimeout(500)
      const testBtn = window.locator(`[data-testid="hook-test-btn-${id}"]`)
      await expect(testBtn).toBeVisible({ timeout: 10_000 })
      await testBtn.click()
      const result = window.locator(`[data-testid="hook-test-result-${id}"]`)
      await expect(result).toBeVisible({ timeout: 15_000 })
      await expect(result).toContainText('试运行')
      await expect(result).toContainText('放行')
      // 真实子进程执行的证据:echo 的输出出现在结果里
      await expect(result).toContainText('nw-hooks-e2e')
      await window.screenshot({ path: 'test-results/e2e-hooks-testrun.png' })
    } finally {
      await cleanupE2eRules(window)
    }
  })

  test('HK4: 总开关停用 → 卡片标停用 → 恢复 → 删除回空态', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    try {
      const id = await addE2eRule(window, 'echo nw-hooks-e2e', 'master')
      // 总开关停用
      await window.evaluate(async () => {
        const r = await (window as any).electronAPI.hooks.setEnabled(false)
        if (!r?.success) throw new Error(r?.error ?? 'setEnabled failed')
      })
      await window.reload()
      await gotoPluginsTab(window)
      await window.waitForTimeout(500)
      await expect(window.locator(`[data-testid="hook-card-${id}"]`)).toContainText('总开关已停用')
      // 恢复
      await window.evaluate(async () => {
        const r = await (window as any).electronAPI.hooks.setEnabled(true)
        if (!r?.success) throw new Error(r?.error ?? 'setEnabled failed')
      })
      await window.reload()
      await gotoPluginsTab(window)
      await window.waitForTimeout(500)
      await expect(window.locator(`[data-testid="hook-card-${id}"]`)).toBeVisible()
      await expect(window.locator(`[data-testid="hook-card-${id}"]`)).not.toContainText('总开关已停用')
      // 删除 → 回空态
      await window.evaluate(async (ruleId: string) => {
        const r = await (window as any).electronAPI.hooks.remove(ruleId)
        if (!r?.success) throw new Error(r?.error ?? 'remove failed')
      }, id)
      await window.reload()
      await gotoPluginsTab(window)
      await window.waitForTimeout(500)
      await expect(window.locator('[data-testid="hook-empty"]')).toBeVisible({ timeout: 10_000 })
    } finally {
      await cleanupE2eRules(window)
    }
  })
})
