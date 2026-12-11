import { test, expect, shouldRunElectronE2E, gotoRoute } from './helpers/electron-app'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')

async function launch(userDataDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>
  const app = await electron.launch({
    args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: repoRoot,
    env: {
      ...env,
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      NW_APPCONTAINER_CACHE: path.join(userDataDir, 'appcontainer-grants-v1.txt'),
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 30_000,
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForSelector('#app', { timeout: 15_000 })
  await window.waitForTimeout(800)
  return { app, window }
}

test.describe('scheduled task persistence', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('creates a task through the UI and keeps nextRunTime after restart', async () => {
    test.setTimeout(90_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-restart-'))
    let first: ElectronApplication | null = null
    let second: ElectronApplication | null = null

    try {
      const app1 = await launch(userDataDir)
      first = app1.app
      await gotoRoute(app1.window, '/schedule')
      await app1.window.getByRole('button', { name: '新建任务' }).first().click()

      const dialog = app1.window.locator('.el-dialog').filter({ hasText: '新建任务' }).last()
      await dialog.locator('.el-form-item').filter({ hasText: '任务名称' }).locator('input').fill('每日持久化验证')
      await dialog.locator('.el-form-item').filter({ hasText: '执行指令' }).locator('textarea').fill('读取当前工作区')
      await dialog.getByRole('button', { name: '创建' }).click()
      await expect(app1.window.locator('.el-message--success')).toContainText('任务已创建', { timeout: 10_000 })

      const before = await app1.window.evaluate(async () => {
        const result = await (window as any).electronAPI.schedule.list()
        return result?.data ?? []
      })
      const created = before.find((item: any) => item.name === '每日持久化验证')
      expect(created).toBeTruthy()
      expect(created.scheduleValue).toBe('09:00')
      expect(created.nextRunTime).toBeGreaterThan(Date.now())

      await first.close()
      first = null

      const app2 = await launch(userDataDir)
      second = app2.app
      const after = await app2.window.evaluate(async () => {
        const result = await (window as any).electronAPI.schedule.list()
        return result?.data ?? []
      })
      const restored = after.find((item: any) => item.name === '每日持久化验证')
      expect(restored).toBeTruthy()
      expect(restored.nextRunTime).toBe(created.nextRunTime)

      await gotoRoute(app2.window, '/schedule')
      const row = app2.window.locator('.el-table__row').filter({ hasText: '每日持久化验证' })
      await expect(row).toContainText(new Date(created.nextRunTime).toLocaleString())
    } finally {
      if (first) await first.close().catch(() => {})
      if (second) await second.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('rejects an invalid cron expression through the production IPC', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-invalid-'))
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const result = await launched.window.evaluate(async () => {
        return (window as any).electronAPI.schedule.add({
          name: 'invalid-cron',
          instruction: '读取文件',
          scheduleType: 'cron',
          cron: '* * * *',
          retryCount: 0,
          enabled: true,
        })
      })
      expect(result.success).toBe(false)
      expect(String(result.error)).toContain('5 段')
    } finally {
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})
