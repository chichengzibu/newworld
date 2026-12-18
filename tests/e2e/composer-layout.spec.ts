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

  /**
   * 【inc-419→inc-420】工具栏行数结构回归。
   * inc-419: 旧实现所有控件平铺在一个 flex-wrap 容器里, 行数随卡片宽度与自动路由
   * 模式漂移(首页 720 卡三行 / 会话 844 卡一行差 1px 塞下), 用户报障「小功能栏
   * 挤在一起甚至排第二行、缩小/全屏排布混乱」。当时以「能力组 nowrap + 运行态组
   * 恒占独立行」钉成两行。
   * inc-420: 供应商/模型合并为单一选择器 + 上下文仪表上移 .chat-top 后, 宽度预算
   * 单行放得下 —— 用户要求「功能按键整个排成一行」。本测试随契约翻转为 rows=1,
   * 行数测量方法(垂直区间聚类)不变: align-items:center 下同行不同高度元素
   * offsetTop 本就不同, 按 top 计数会假阳性。
   */
  test('工具栏恒一行: 1920/1280/1000 三档 rows=1 且无水平溢出', async ({ electronApp, window }) => {
    await gotoBySideNav(window, '/chat')
    await window.waitForTimeout(600)

    const measureRows = () =>
      window.evaluate(() => {
        const bar = document.querySelector('.input-toolbar') as HTMLElement | null
        if (!bar) return null
        const ranges = Array.from(bar.children)
          .filter((c) => getComputedStyle(c as HTMLElement).display !== 'none')
          .map((c) => {
            const el = c as HTMLElement
            return { top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight }
          })
        ranges.sort((a, b) => a.top - b.top)
        let rows = 0
        let clusterBottom = -1
        for (const r of ranges) {
          if (r.top > clusterBottom + 2) rows++
          clusterBottom = Math.max(clusterBottom, r.bottom)
        }
        return { rows, overflow: bar.scrollWidth - bar.clientWidth }
      })

    for (const [w, h] of [
      [1920, 1080],
      [1280, 800],
      [1000, 700],
    ] as const) {
      await electronApp.evaluate(({ BrowserWindow }, { w, h }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(w, h)
      }, { w, h })
      await window.waitForTimeout(800)
      const m = await measureRows()
      expect(m, 'composer 没渲染出来').not.toBeNull()
      expect(m!.rows, `${w} 宽下工具栏行数漂移`).toBe(1)
      expect(m!.overflow, `${w} 宽下工具栏水平溢出`).toBeLessThanOrEqual(1)
    }
  })
})
