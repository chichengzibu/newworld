import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'

/**
 * MCP 暴露面板(inc-474 起并入设置页「扩展与产出」页签)— inc-416 G3 生态三件套验收
 * 深链用旧键 ?tab=mcp,顺带钉住 v6 归一化契约:mcp→ext。
 *
 * 钉住:
 *   MX1: 面板存在,开关默认关闭(fail-closed 披露可见)
 *   MX2: 开启后接入片段渲染(桥脚本路径 + 网关端口);关闭后披露回来
 *   MX3: 全程无 console error
 *
 * 开关状态会落 ConfigStore —— 测试结尾恢复关闭,不污染后续 e2e。
 */
test.describe('MCP 暴露面板', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('MX1-MX3: 面板默认关闭,开启出片段,关闭恢复', async ({ window }) => {
    const errors: string[] = []
    window.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

    await window.evaluate(() => { window.location.hash = '/settings?tab=mcp' })
    await window.waitForURL(/#\/settings/, { timeout: 10_000 })
    // inc-474 归一化钉:旧键 ?tab=mcp 应落到「扩展与产出」面板(ext)
    await expect(window.locator('#settings-panel-ext')).toBeVisible({ timeout: 10_000 })
    const panel = window.locator('.nw-mcp-panel')
    await expect(panel).toBeVisible({ timeout: 15_000 })
    await expect(panel).toContainText('将 NW 暴露为 MCP Server')

    // MX1: 默认关闭 → fail-closed 披露在
    await expect(panel).toContainText('fail-closed')
    const toggle = panel.locator('.el-switch')
    await expect(toggle).not.toHaveClass(/is-checked/)

    // MX2: 开启 → 接入片段(桥脚本 + 端口)
    await toggle.click()
    await expect(panel.locator('.nw-mcp-snippet')).toBeVisible({ timeout: 10_000 })
    await expect(panel.locator('.nw-mcp-snippet')).toContainText('nw-mcp-server.mjs')
    await expect(panel.locator('.nw-mcp-snippet')).toContainText('NW_MCP_GATEWAY_URL')
    await expect(panel).toContainText('信任披露')

    // 恢复关闭(开关状态落 ConfigStore,不留污染)
    await toggle.click()
    await expect(toggle).not.toHaveClass(/is-checked/, { timeout: 10_000 })

    // MX3: 无 console error
    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([])
  })
})
