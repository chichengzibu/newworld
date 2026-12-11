import { test, expect, shouldRunElectronE2E, gotoBySideNav } from './helpers/electron-app'

/**
 * VERIFICATION —— 空态 composer 溢出回归(inc-205)
 * ═══════════════════════════════════════════════════════════════════════
 * 空态卡片(max-width 768)内宽远小于会话内全宽卡片, 工具栏旧实现是 nowrap + 固定宽 pill:
 * 窗口一窄, 发送键就被推出卡片外(用户验收截图的「排版有问题」)。
 * 现: 右组整体包进 .toolbar-right 沉行右对齐, 两个下拉弹性宽, 任意宽度不产生水平溢出。
 *
 * 【断的是什么】发送键右缘 ≤ 输入卡右缘, 且工具栏 scrollWidth 不超过 clientWidth。
 * 窄窗等比缩放(setZoomFactor)是主进程职责, 见 verification-small-screen.spec.ts; 本 spec 只守渲染层自身。
 */

test.describe('VERIFICATION · 空态 composer 溢出回归', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('空态 composer: 默认与窄窗两档, 发送键不逃逸卡片且工具栏无水平溢出', async ({ electronApp, window }) => {
    await gotoBySideNav(window, '/chat')
    await window.waitForTimeout(600)

    const measure = () =>
      window.evaluate(() => {
        const card = document.querySelector('.input-area') as HTMLElement | null
        const bar = document.querySelector('.input-toolbar') as HTMLElement | null
        const send = document.querySelector('.input-toolbar .send-btn') as HTMLElement | null
        if (!card || !bar || !send) return null
        const c = card.getBoundingClientRect()
        const s = send.getBoundingClientRect()
        return {
          cardRight: Math.round(c.right),
          sendRight: Math.round(s.right),
          toolbarOverflow: bar.scrollWidth - bar.clientWidth,
        }
      })

    let info = await measure()
    expect(info, '空态 composer 没渲染出来').not.toBeNull()
    expect(info!.sendRight, '发送键右缘超出输入卡').toBeLessThanOrEqual(info!.cardRight)
    expect(info!.toolbarOverflow, '工具栏水平溢出').toBeLessThanOrEqual(1)

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1000, 800)
    })
    await window.waitForTimeout(900)
    info = await measure()
    expect(info).not.toBeNull()
    expect(info!.sendRight, '窄窗后发送键右缘超出输入卡').toBeLessThanOrEqual(info!.cardRight)
    expect(info!.toolbarOverflow, '窄窗后工具栏水平溢出').toBeLessThanOrEqual(1)
  })
})