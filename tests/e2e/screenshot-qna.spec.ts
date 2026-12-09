import { test, expect, gotoRoute } from './helpers/electron-app'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const SCREENSHOT_CAPTURED_CHANNEL = 'chat:screenshot:captured'

test.describe('D1 screenshot Q&A handoff', () => {
  test('global capture from another page reaches the chat composer and submits', async ({
    electronApp,
    window,
  }) => {
    await gotoRoute(window, '/settings')

    await electronApp.evaluate(({ BrowserWindow }, payload) => {
      const target = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
      target?.webContents.send(payload.channel, payload.data)
    }, {
      channel: SCREENSHOT_CAPTURED_CHANNEL,
      data: {
        success: true,
        dataUrl: TINY_PNG,
        width: 1,
        height: 1,
        sizeBytes: 68,
        ts: Date.now(),
      },
    })

    await window.waitForURL(/#\/chat/, { timeout: 15_000 })
    const attachment = window.locator('.file-preview-item').first()
    await expect(attachment).toBeVisible({ timeout: 15_000 })
    await expect(attachment).toContainText('屏幕截图')
    await expect(attachment.locator('img')).toHaveAttribute(
      'src',
      /^data:image\/png;base64,/,
    )

    await window.locator('.input-area textarea').fill('这个页面怎么保存？')
    const sendButton = window.locator('.send-btn').first()
    const sendButtonIsTopmost = await sendButton.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      )
      return hit === button || hit?.closest('.send-btn') === button
    })
    expect(sendButtonIsTopmost, '悬浮控件不应遮挡发送按钮').toBe(true)
    await sendButton.click()

    await expect(window.locator('.message.user .message-text').last()).toContainText(
      '[截图] 这个页面怎么保存？',
      { timeout: 15_000 },
    )
    await expect(window.locator('.message.assistant .message-text').last()).toContainText(
      /无法理解画面内容|视觉模型|截图理解未完成/,
      { timeout: 20_000 },
    )
    await expect(window.locator('.message.assistant').last()).toContainText(
      'no LLM provider configured',
    )
    await expect(window.locator('.message.assistant .message-error')).toHaveCount(0)
  })

  test('capture failure is visible instead of producing a fabricated attachment', async ({
    electronApp,
    window,
  }) => {
    await gotoRoute(window, '/settings')

    await electronApp.evaluate(({ BrowserWindow }, payload) => {
      const target = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
      target?.webContents.send(payload.channel, payload.data)
    }, {
      channel: SCREENSHOT_CAPTURED_CHANNEL,
      data: {
        success: false,
        error: 'E2E: 屏幕源不可用',
      },
    })

    await expect(window.locator('.el-message__content').last()).toContainText(
      'E2E: 屏幕源不可用',
      { timeout: 10_000 },
    )
    await expect(window.locator('.file-preview-item')).toHaveCount(0)
  })
})
