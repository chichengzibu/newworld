import {
  test,
  expect,
  shouldRunElectronE2E,
  addProviderAndReload,
  gotoRoute,
} from './helpers/electron-app'

test.describe('自动模型路由 UI', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('自动开关可达、禁用人工选择并跨刷新持久化', async ({ window }) => {
    await addProviderAndReload(window, {
      name: 'Routing E2E Provider',
      baseUrl: 'http://127.0.0.1:9/v1',
      models: [
        {
          id: 'routing-text',
          name: 'Routing Text',
          capabilities: ['chat', 'function'],
        },
        {
          id: 'routing-vision',
          name: 'Routing Vision',
          capabilities: ['chat', 'vision'],
        },
      ],
    })
    await gotoRoute(window, '/chat')

    const toggle = window.getByTestId('auto-model-toggle').first()
    await expect(toggle).toBeVisible({ timeout: 15_000 })
    await toggle.evaluate((element) => {
      if (element.classList.contains('is-on')) {
        (element as HTMLElement).click()
      }
    })
    await expect(toggle).toHaveText(/手动/)
    await toggle.click()
    await expect(toggle).toHaveText(/自动/)
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(window.locator('.provider-pill .el-select__wrapper').first()).toHaveClass(/is-disabled/)
    await expect(window.locator('.model-pill .el-select__wrapper').first()).toHaveClass(/is-disabled/)

    const stored = await window.evaluate(() => localStorage.getItem('nw:model-auto-routing'))
    expect(stored).toBe('true')

    await window.reload({ waitUntil: 'domcontentloaded' })
    await gotoRoute(window, '/chat')
    const persistedToggle = window.getByTestId('auto-model-toggle').first()
    await expect(persistedToggle).toHaveText(/自动/, { timeout: 15_000 })
    await expect(persistedToggle).toHaveAttribute('aria-pressed', 'true')
  })
})
