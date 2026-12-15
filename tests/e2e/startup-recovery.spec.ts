import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')

test('crash-loop opens a real safe-mode workspace and preserves user data', async () => {
  test.skip(!process.env.E2E_ELECTRON, 'requires E2E_ELECTRON=1')
  test.setTimeout(120_000)

  const userDataDir = mkdtempSync(path.join(tmpdir(), 'newworld-safe-mode-e2e-'))
  const electronVersion = JSON.parse(
    readFileSync(path.join(repoRoot, 'node_modules', 'electron', 'package.json'), 'utf8'),
  ).version as string
  const sentinelPath = path.join(userDataDir, 'recovery-sentinel.txt')
  const updateRecoveryDir = path.join(userDataDir, 'update-recovery')
  const snapshotDir = path.join(updateRecoveryDir, 'snapshots', 'v-4.4.0-alpha')
  const snapshotAppDir = path.join(snapshotDir, 'app')
  mkdirSync(snapshotAppDir, { recursive: true })
  writeFileSync(path.join(snapshotAppDir, 'New World.exe'), 'retained previous version', 'utf8')
  writeFileSync(
    path.join(snapshotDir, 'snapshot.json'),
    JSON.stringify({
      schemaVersion: 1,
      version: '4.4.0-alpha',
      executableRelativePath: 'app/New World.exe',
      createdAt: Date.now() - 30_000,
    }),
    'utf8',
  )
  writeFileSync(
    path.join(updateRecoveryDir, 'state.json'),
    JSON.stringify({
      schemaVersion: 1,
      pending: {
        fromVersion: '4.4.0-alpha',
        toVersion: electronVersion,
        snapshotDir,
        executableRelativePath: 'app/New World.exe',
        createdAt: Date.now() - 20_000,
      },
      lastHealthyVersion: '4.4.0-alpha',
      lastHealthyAt: Date.now() - 60_000,
      lastRollbackAt: null,
      lastRollbackFromVersion: null,
      lastRollbackToVersion: null,
      autoRollbackAttemptedTarget: electronVersion,
      suppressedVersions: [],
    }),
    'utf8',
  )
  writeFileSync(sentinelPath, 'user data must survive', 'utf8')
  writeFileSync(
    path.join(userDataDir, 'startup-recovery.json'),
    JSON.stringify({
      // 【inc-405】StartupRecovery ledger schema v2(inc-203): v1 ledger 会被
      // normalizeState 归一为干净链(崩溃计数清零), 种 v1 永远触发不了 crash-loop
      // 安全模式 —— run 49454266332 ubuntu e2e safe-mode-banner 10s 不可见根因。
      // 注意 snapshot.json 仍用 v1(UpdateRecoveryManager STATE_SCHEMA_VERSION=1), 勿一并改。
      schemaVersion: 2,
      bootInProgress: true,
      consecutiveUncleanStarts: 1,
      lastBootStartedAt: Date.now() - 10_000,
      lastHealthyAt: null,
      lastFailureAt: Date.now() - 5_000,
      lastFailureReason: 'simulated previous startup failure',
      safeModeRequested: false,
      safeModeRequestReason: null,
    }),
    'utf8',
  )

  const env = {
    ...process.env,
    NW_E2E: '1',
    NW_SKIP_SPLASH: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  } as Record<string, string | undefined>
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE

  let app: ElectronApplication | null = null
  try {
    app = await electron.launch({
      args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
      cwd: repoRoot,
      env,
      timeout: 30_000,
    })

    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('#app', { timeout: 15_000 })
    await expect(page.locator('[data-testid="safe-mode-banner"]')).toBeVisible()

    const runtime = await page.evaluate(async () => {
      return (window as any).electronAPI.app.getRuntimeInfo()
    })
    expect(runtime?.success).toBe(true)
    expect(runtime.data).toMatchObject({
      safeMode: true,
      reason: 'crash-loop',
      consecutiveUncleanStarts: 2,
    })
    expect(runtime.data.skipped).toEqual(expect.arrayContaining([
      'gateway',
      'mcp-auto-start',
      'im-channels',
      'user-skills',
    ]))
    expect(runtime.data.updateRecovery).toMatchObject({
      updatePending: true,
      rollbackAvailable: true,
      rollbackTargetVersion: '4.4.0-alpha',
      pendingTargetVersion: electronVersion,
    })
    await expect(page.locator('[data-testid="rollback-update-button"]')).toContainText('4.4.0-alpha')

    const gateway = await page.evaluate(async () => {
      return (window as any).electronAPI.gateway.status()
    })
    expect(gateway?.success).toBe(true)
    expect(gateway.data.state).toBe('stopped')

    expect(existsSync(sentinelPath)).toBe(true)
    expect(readFileSync(sentinelPath, 'utf8')).toBe('user data must survive')
  } finally {
    await app?.close().catch(() => {})
    rmSync(userDataDir, { recursive: true, force: true })
  }
})
