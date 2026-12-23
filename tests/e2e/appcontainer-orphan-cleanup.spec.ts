import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  cleanupWindowsAppContainer,
  deriveAppContainerName,
  resolveWindowsJobRunnerPath,
  wrapWithWindowsJobObject,
} from '../../electron/sandbox/WindowsJobObject'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')
const storageRoot =
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'

function registryHasProfile(name: string): boolean {
  const result = spawnSync(
    'reg.exe',
    ['query', storageRoot, '/f', name, '/s'],
    { encoding: 'utf8', windowsHide: true },
  )
  return result.status === 0
}

function runContainerProfile(name: string, workspace: string, cachePath: string): void {
  const runner = resolveWindowsJobRunnerPath().path
  if (!runner) throw new Error('win-job-runner.exe is unavailable')
  const wrapped = wrapWithWindowsJobObject(
    process.execPath,
    ['-e', 'process.stdout.write("profile-ready")'],
    { maxMemoryMB: 512, maxProcesses: 8 },
    runner,
    { workspace, name },
  )
  const result = spawnSync(wrapped.command, wrapped.args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
  })
  if (result.status !== 0 || !result.stdout.includes('profile-ready')) {
    throw new Error(`failed to create AppContainer profile: ${result.stderr || result.stdout}`)
  }
}

test.describe('AppContainer crash residue cleanup', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')
  test.skip(process.platform !== 'win32', 'Windows AppContainer only')

  test('startup removes dead-owner profiles and preserves a live concurrent owner', async () => {
    test.setTimeout(90_000)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-appcontainer-orphan-e2e-'))
    const userDataDir = path.join(root, 'profile')
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(workspace, { recursive: true })

    const liveName = deriveAppContainerName('MCP', `live-e2e-owner-${process.pid}`)
    const deadPid = 2147483646
    const deadStartedAt = Date.now() - 86_400_000
    // Hand-built names respect the 50-char CreateAppContainerProfile limit
    // (inc-433): digest filler shrinks 24 -> 16 hex chars; only the
    // owner-token tail (dead pid / reused pid + stale start) carries meaning.
    const deadName =
      `NewWorld.MCP.${'b'.repeat(16)}.` +
      `${deadPid.toString(36)}.${deadStartedAt.toString(36)}`
    const reusedPidName =
      `NewWorld.MCP.${'d'.repeat(16)}.` +
      `${process.pid.toString(36)}.${deadStartedAt.toString(36)}`

    let app: ElectronApplication | null = null
    try {
      runContainerProfile(deadName, workspace, cachePath)
      runContainerProfile(reusedPidName, workspace, cachePath)
      runContainerProfile(liveName, workspace, cachePath)
      expect(registryHasProfile(deadName)).toBe(true)
      expect(registryHasProfile(reusedPidName)).toBe(true)
      expect(registryHasProfile(liveName)).toBe(true)

      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
        ),
      ) as Record<string, string>
      app = await electron.launch({
        args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
        cwd: repoRoot,
        env: {
          ...env,
          NW_E2E: '1',
          NW_SKIP_SPLASH: '1',
          NW_APPCONTAINER_CACHE: cachePath,
          ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
        },
        timeout: 30_000,
      })
      await app.firstWindow()

      await expect.poll(() => registryHasProfile(deadName), { timeout: 20_000 }).toBe(false)
      await expect.poll(() => registryHasProfile(reusedPidName), { timeout: 20_000 }).toBe(false)
      expect(registryHasProfile(liveName)).toBe(true)
    } finally {
      if (app) await app.close().catch(() => {})
      const runner = resolveWindowsJobRunnerPath().path
      if (runner) {
        cleanupWindowsAppContainer(liveName, runner)
        cleanupWindowsAppContainer(deadName, runner)
        cleanupWindowsAppContainer(reusedPidName, runner)
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
