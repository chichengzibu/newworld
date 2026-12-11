import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UpdateRecoveryManager } from '../../electron/core/UpdateRecoveryManager'

const repoRoot = path.resolve(__dirname, '..', '..')
const sourceVersion = '4.5.0-alpha'
const targetVersion = process.env.NW_UPDATE_DRILL_TARGET_VERSION ?? '4.5.1-drill.1'
const sourceUnpacked = path.join(repoRoot, 'release', 'win-unpacked')
const targetUnpacked = path.join(repoRoot, 'release-drill-b', 'win-unpacked')
const executableName = 'New World.exe'

interface UpdateStateForDrill {
  pending: unknown
  lastHealthyVersion: string | null
  suppressedVersions: string[]
  autoRollbackAttemptedTarget: string | null
}

function readUpdateState(statePath: string): UpdateStateForDrill | null {
  try {
    return JSON.parse(readFileSync(statePath, 'utf8')) as UpdateStateForDrill
  } catch {
    return null
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`等待超时：${label}`)
}

function launchPackagedApp(userDataDir: string, installDir: string): Promise<ElectronApplication> {
  const env = { ...process.env } as Record<string, string | undefined>
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE
  return electron.launch({
    executablePath: path.join(installDir, executableName),
    args: ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: installDir,
    env: {
      ...env,
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 45_000,
  })
}

function spawnPackagedApp(userDataDir: string, installDir: string): void {
  const env = { ...process.env } as Record<string, string | undefined>
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE
  const child = spawn(
    path.join(installDir, executableName),
    ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    {
      cwd: installDir,
      env: {
        ...env,
        NW_E2E: '1',
        NW_SKIP_SPLASH: '1',
        NW_SKIP_UPDATE_CHECK: '1',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  )
  child.unref()
}

function cleanupDrillProcesses(root: string): void {
  if (process.platform !== 'win32') return
  const quotedRoot = JSON.stringify(root)
  const script = [
    `$root = ${quotedRoot}`,
    '$root = (Get-Item -LiteralPath $root).FullName',
    "Get-CimInstance Win32_Process -Filter \"Name='New World.exe'\" |",
    '  ForEach-Object {',
    '    $processPath = if ($_.ExecutablePath) { (Get-Item -LiteralPath $_.ExecutablePath -ErrorAction SilentlyContinue).FullName }',
    '    if ($processPath -and $processPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue',
    '    }',
    '  }',
  ].join('\n')
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      stdio: 'ignore',
      timeout: 15_000,
      windowsHide: true,
    })
  } catch (error) {
    console.warn(`[update-drill cleanup] retrying after: ${String(error)}`)
  }
}

async function removeDrillRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      cleanupDrillProcesses(root)
      await new Promise((resolve) => setTimeout(resolve, 500))
      rmSync(root, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 29) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

test('real packaged A -> B upgrade auto-rolls back to A after a crash loop', async () => {
  test.skip(process.env.NW_UPDATE_DRILL !== '1', 'requires NW_UPDATE_DRILL=1')
  test.skip(process.platform !== 'win32', 'Windows packaged upgrade drill only')
  test.skip(
    !existsSync(path.join(sourceUnpacked, executableName)) ||
      !existsSync(path.join(targetUnpacked, executableName)),
    'requires release/win-unpacked and release-drill-b/win-unpacked',
  )
  test.setTimeout(240_000)

  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'newworld-update-drill-')))
  const installDir = path.join(root, 'install')
  const userDataDir = path.join(root, 'user-data')
  const updateStatePath = path.join(userDataDir, 'update-recovery', 'state.json')
  const startupStatePath = path.join(userDataDir, 'startup-recovery.json')
  let currentApp: ElectronApplication | null = null

  try {
    cpSync(sourceUnpacked, installDir, { recursive: true, force: true })

    currentApp = await launchPackagedApp(userDataDir, installDir)
    await currentApp.firstWindow()
    expect(await currentApp.evaluate(({ app }) => app.getVersion())).toBe(sourceVersion)
    await currentApp.close()
    currentApp = null

    const recovery = new UpdateRecoveryManager({
      baseDir: path.join(userDataDir, 'update-recovery'),
      userDataDir,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    })
    recovery.prepareUpdateSnapshot({
      fromVersion: sourceVersion,
      toVersion: targetVersion,
      installDir,
      executableName,
    })

    cpSync(targetUnpacked, installDir, { recursive: true, force: true })

    currentApp = await launchPackagedApp(userDataDir, installDir)
    const upgradedWindow = await currentApp.firstWindow()
    expect(await currentApp.evaluate(({ app }) => app.getVersion())).toBe(targetVersion)
    const upgradedRuntime = await upgradedWindow.evaluate(async () => {
      return (window as any).electronAPI.app.getRuntimeInfo()
    })
    expect(upgradedRuntime?.success).toBe(true)
    expect(upgradedRuntime.data.updateRecovery).toMatchObject({
      updatePending: true,
      currentVersion: targetVersion,
      rollbackAvailable: true,
      rollbackTargetVersion: sourceVersion,
      pendingTargetVersion: targetVersion,
    })
    await currentApp.close()
    currentApp = null

    writeFileSync(startupStatePath, JSON.stringify({
      schemaVersion: 1,
      bootInProgress: true,
      consecutiveUncleanStarts: 1,
      lastBootStartedAt: Date.now() - 10_000,
      lastHealthyAt: null,
      lastFailureAt: Date.now() - 5_000,
      lastFailureReason: 'simulated update crash loop',
      safeModeRequested: false,
      safeModeRequestReason: null,
    }), 'utf8')

    spawnPackagedApp(userDataDir, installDir)

    await waitForCondition(() => {
      const state = readUpdateState(updateStatePath)
      return (
        state?.pending === null &&
        state.lastHealthyVersion === sourceVersion &&
        state.suppressedVersions.includes(targetVersion) &&
        state.autoRollbackAttemptedTarget === targetVersion
      )
    }, 120_000, '旧版恢复启动并抑制失败版本')

    expect(readUpdateState(updateStatePath)).toMatchObject({
      pending: null,
      lastHealthyVersion: sourceVersion,
      suppressedVersions: expect.arrayContaining([targetVersion]),
      autoRollbackAttemptedTarget: targetVersion,
    })
  } finally {
    await currentApp?.close().catch(() => {})
    await removeDrillRoot(root)
  }
})
