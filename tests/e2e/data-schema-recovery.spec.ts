import { test, expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { shouldRunElectronE2E } from './helpers/electron-app'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')

async function launch(userDataDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: repoRoot,
    env: {
      ...(() => {
        const { ELECTRON_RUN_AS_NODE: _drop, ...rest } = process.env
        return rest
      })(),
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 30_000,
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForSelector('#app', { timeout: 15_000 })
  await window.waitForTimeout(600)
  return { app, window }
}

test.describe('真实 Electron 数据损坏与未来版本保护', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')
  test.setTimeout(180_000)

  test('损坏 config 自动隔离恢复，未来 schema 不被降级覆盖', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schema-e2e-'))
    let app: ElectronApplication | null = null
    try {
      let launched = await launch(userDataDir)
      app = launched.app
      const setResult = await launched.window.evaluate(async () => {
        return (window as any).electronAPI.config.set('app.theme', 'light')
      })
      expect(setResult.success).toBe(true)
      await launched.window.waitForTimeout(300)
      await app.close()
      app = null

      const configPath = path.join(userDataDir, 'config.json')
      fs.writeFileSync(configPath, '{"app":', 'utf-8')

      launched = await launch(userDataDir)
      app = launched.app
      const recovered = await launched.window.evaluate(async () => {
        const api = (window as any).electronAPI
        const runtime = await api.app.getRuntimeInfo()
        const theme = await api.config.get('app.theme')
        return {
          status: runtime?.data?.persistence?.config?.status,
          theme: theme?.data,
        }
      })
      expect(recovered.status).toBe('recovered')
      expect(recovered.theme).toBe('dark')
      expect(fs.readdirSync(userDataDir).some(name => name.includes('config.json.corrupt'))).toBe(true)
      await app.close()
      app = null

      const future = {
        schemaVersion: 99,
        app: { theme: 'future-theme' },
        futureOnly: true,
      }
      fs.writeFileSync(configPath, JSON.stringify(future, null, 2), 'utf-8')
      const original = fs.readFileSync(configPath)

      launched = await launch(userDataDir)
      app = launched.app
      const protectedResult = await launched.window.evaluate(async () => {
        const api = (window as any).electronAPI
        const runtime = await api.app.getRuntimeInfo()
        const write = await api.config.set('app.theme', 'downgrade')
        return {
          status: runtime?.data?.persistence?.config?.status,
          write,
        }
      })
      expect(protectedResult.status).toBe('protected')
      expect(protectedResult.write.success).toBe(false)
      expect(protectedResult.write.error).toContain('更高版本')
      expect(fs.readFileSync(configPath)).toEqual(original)
    } finally {
      await app?.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})

