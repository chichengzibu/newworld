#!/usr/bin/env node
/**
 * Packaged update drill:
 * install A -> local generic feed -> electron-updater downloads/installs B
 * -> B crashes repeatedly -> automatic side-by-side rollback to A
 * -> verify B suppression -> uninstall B and verify no installed residue.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import {
  buildInstallerDrillB,
  DRILL_B_DIR,
  DRILL_B_INSTALLER,
  DRILL_B_VERSION,
} from './build-installer-drill-b.mjs'
import {
  getDrillTempRoot,
  installerEnvironment,
  sha256File,
} from './nsis-installer-lifecycle-drill.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceInstaller = process.env.NW_SOURCE_INSTALLER
  ? path.resolve(repoRoot, process.env.NW_SOURCE_INSTALLER)
  : path.join(repoRoot, 'release', 'NewWorld-4.5.0-alpha-Setup.exe')
const targetDir = DRILL_B_DIR
const targetInstaller = DRILL_B_INSTALLER
const sourceVersion = '4.5.0-alpha'
const targetVersion = DRILL_B_VERSION
const executableName = 'New World.exe'
const uninstallerName = 'Uninstall New World.exe'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function isUnder(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForCondition(predicate, timeoutMs, label) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return
    await sleep(500)
  }
  throw new Error(`timeout waiting for ${label}`)
}

function findNewWorldShortcuts() {
  const roots = [
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : '',
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : '',
  ].filter(Boolean)
  const found = []
  const visit = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(fullPath)
      if (entry.isFile() && /new world.*\.lnk$/i.test(entry.name)) found.push(fullPath)
    }
  }
  for (const root of roots) visit(root)
  return found
}

function findRegisteredInstall() {
  const result = spawnSync(
    'reg.exe',
    [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      '/s',
      '/f',
      'New World',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 },
  )
  return result.status === 0 && /New World/i.test(result.stdout)
}

function assertNoExistingInstall() {
  const shortcuts = findNewWorldShortcuts()
  assert(!findRegisteredInstall(), 'existing New World uninstall registration found; refusing drill')
  assert(shortcuts.length === 0, `existing New World shortcuts found: ${shortcuts.join(', ')}`)
}

function installSource(installDir) {
  const result = spawnSync(
    sourceInstaller,
    ['/S', '--currentuser', '--no-desktop-shortcut', `/D=${installDir}`],
    {
      cwd: repoRoot,
      env: installerEnvironment(installDir),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 240_000,
    },
  )
  assert(
    result.status === 0,
    `install A failed (status=${result.status}): ${result.stderr || result.stdout || result.error || ''}`,
  )
}

function uninstall(installDir) {
  const uninstaller = path.join(installDir, uninstallerName)
  assert(fs.existsSync(uninstaller), `missing uninstaller: ${uninstaller}`)
  const result = spawnSync(uninstaller, ['/S', `_?=${installDir}`], {
    cwd: path.dirname(installDir),
    env: installerEnvironment(installDir),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  })
  assert(
    result.status === 0,
    `uninstall failed (status=${result.status}): ${result.stderr || result.stdout || result.error || ''}`,
  )
}

function readFileVersion(executablePath) {
  const escaped = executablePath.replace(/'/g, "''")
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `(Get-Item -LiteralPath '${escaped}' -ErrorAction Stop).VersionInfo.FileVersion`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 },
  )
  return result.status === 0 ? String(result.stdout || '').trim() : ''
}

function listProcessIdsUnder(root) {
  const quotedRoot = JSON.stringify(root)
  const script = [
    `$root = ${quotedRoot}`,
    '$root = (Get-Item -LiteralPath $root).FullName.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)',
    '$ids = Get-CimInstance Win32_Process |',
    '  ForEach-Object {',
    '    if ($_.ProcessId -eq $PID) { return }',
    '    $processPath = if ($_.ExecutablePath) { (Get-Item -LiteralPath $_.ExecutablePath -ErrorAction SilentlyContinue).FullName }',
    '    $pathMatches = $processPath -and $processPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)',
    '    $commandMatches = $_.CommandLine -and $_.CommandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0',
    '    if ($pathMatches -or $commandMatches) { $_.ProcessId }',
    '  }',
    '$ids | ConvertTo-Json -Compress',
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  })
  if (result.status !== 0 || !String(result.stdout || '').trim()) return []
  try {
    const parsed = JSON.parse(result.stdout)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

function describeProcessesUnder(root) {
  const quotedRoot = JSON.stringify(root)
  const script = [
    `$root = ${quotedRoot}`,
    '$root = (Get-Item -LiteralPath $root -ErrorAction SilentlyContinue).FullName',
    'if (-not $root) { "[]"; exit 0 }',
    '$root = $root.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)',
    '$items = Get-CimInstance Win32_Process |',
    '  ForEach-Object {',
    '    if ($_.ProcessId -eq $PID) { return }',
    '    $processPath = if ($_.ExecutablePath) { (Get-Item -LiteralPath $_.ExecutablePath -ErrorAction SilentlyContinue).FullName }',
    '    $pathMatches = $processPath -and $processPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)',
    '    $commandMatches = $_.CommandLine -and $_.CommandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0',
    '    if ($pathMatches -or $commandMatches) {',
    '      [pscustomobject]@{ pid = $_.ProcessId; name = $_.Name; path = $processPath; commandLine = $_.CommandLine }',
    '    }',
    '  }',
    '$items | ConvertTo-Json -Compress -Depth 4',
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  })
  if (result.status !== 0) return { error: String(result.stderr || result.error || 'process query failed') }
  try {
    const parsed = JSON.parse(String(result.stdout || '[]'))
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return { raw: String(result.stdout || '') }
  }
}

function killProcessesUnder(root) {
  const ids = listProcessIdsUnder(root)
  for (const pid of ids) {
    if (pid === process.pid) continue
    spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 15_000,
    })
  }
}

function startUpdateServer(rootDir) {
  const requests = []
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1')
    const relative = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '')
    const filePath = path.resolve(rootDir, relative)
    requests.push(relative)
    if (!relative || !isUnder(rootDir, filePath) || !fs.existsSync(filePath)) {
      response.writeHead(404)
      response.end('not found')
      return
    }
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) {
      response.writeHead(404)
      response.end('not found')
      return
    }

    const range = request.headers.range
    const headers = {
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Content-Type': relative.endsWith('.yml') ? 'text/yaml; charset=utf-8' : 'application/octet-stream',
    }
    if (!range) {
      response.writeHead(200, { ...headers, 'Content-Length': stat.size })
      if (request.method === 'HEAD') response.end()
      else fs.createReadStream(filePath).pipe(response)
      return
    }

    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    if (!match) {
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` })
      response.end()
      return
    }
    const start = Number(match[1])
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
    if (start > end || start >= stat.size) {
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` })
      response.end()
      return
    }
    response.writeHead(206, {
      ...headers,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
    })
    if (request.method === 'HEAD') response.end()
    else fs.createReadStream(filePath, { start, end }).pipe(response)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('failed to bind update server'))
        return
      }
      resolve({
        server,
        requests,
        url: `http://127.0.0.1:${address.port}/`,
      })
    })
  })
}

function launchSource(installDir, userDataDir, feedUrl) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE
  const appDataDir = path.dirname(userDataDir)
  const localAppData = path.join(appDataDir, 'localappdata')
  fs.mkdirSync(localAppData, { recursive: true })
  return electron.launch({
    executablePath: path.join(installDir, executableName),
    args: ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: installDir,
    env: {
      ...env,
      NW_E2E_APPDATA_DIR: appDataDir,
      NW_E2E_INSTALLER_USER_DATA_DIR: userDataDir,
      LOCALAPPDATA: localAppData,
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      NW_SKIP_UPDATE_DIALOG: '1',
      NW_UPDATE_FEED_URL: feedUrl,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 45_000,
  })
}

function spawnInstalled(installDir, userDataDir) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE
  const appDataDir = path.dirname(userDataDir)
  const localAppData = path.join(appDataDir, 'localappdata')
  fs.mkdirSync(localAppData, { recursive: true })
  const child = spawn(
    path.join(installDir, executableName),
    ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    {
      cwd: installDir,
      env: {
        ...env,
        NW_E2E_APPDATA_DIR: appDataDir,
        NW_E2E_INSTALLER_USER_DATA_DIR: userDataDir,
        LOCALAPPDATA: localAppData,
        NW_E2E: '1',
        NW_SKIP_SPLASH: '1',
        NW_SKIP_UPDATE_CHECK: '1',
        NW_SKIP_UPDATE_DIALOG: '1',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  )
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('timed out waiting for injected target crash'))
    }, 45_000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })
}

function waitForAppExit(app) {
  const child = app.process()
  if (child.exitCode !== null) return Promise.resolve(child.exitCode)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for updater app exit')), 60_000)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

function readUpdateState(userDataDir) {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(userDataDir, 'update-recovery', 'state.json'), 'utf8'),
    )
  } catch {
    return null
  }
}

function readRecentAppLogs(userDataDir) {
  const logDir = path.join(userDataDir, 'logs')
  if (!fs.existsSync(logDir)) return ''
  return fs
    .readdirSync(logDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(logDir, entry.name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    .slice(0, 2)
    .map((file) => `${path.basename(file)}:\n${fs.readFileSync(file, 'utf8').slice(-12_000)}`)
    .join('\n\n')
}

function collectDrillDiagnostics(installDir, userDataDir, crashMarkerPath) {
  return {
    capturedAt: new Date().toISOString(),
    installedVersion: readFileVersion(path.join(installDir, executableName)),
    installDirectoryExists: fs.existsSync(installDir),
    processes: describeProcessesUnder(installDir),
    updateState: readUpdateState(userDataDir),
    startupState: (() => {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(userDataDir, 'startup-recovery.json'), 'utf8'),
        )
      } catch {
        return null
      }
    })(),
    crashMarkerExists: fs.existsSync(crashMarkerPath),
    recentLogs: readRecentAppLogs(userDataDir),
  }
}

async function main() {
  assert(process.platform === 'win32', 'NSIS update rollback drill only runs on Windows')
  assert(fs.existsSync(sourceInstaller), `missing source installer: ${sourceInstaller}`)
  console.log('[nsis-update-drill] rebuilding test-only B installer from current source')
  const builtTarget = buildInstallerDrillB()
  assert(
    path.resolve(builtTarget.installer) === path.resolve(targetInstaller),
    `unexpected B installer path: ${builtTarget.installer}`,
  )
  assert(fs.existsSync(targetInstaller), `missing target installer: ${targetInstaller}`)
  const sourceInstallerSha256 = sha256File(sourceInstaller)
  const targetInstallerSha256 = sha256File(targetInstaller)
  assertNoExistingInstall()

  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot, 'newworld-nsis-update-')))
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const appDataDir = path.join(root, 'appdata')
  const userDataDir = path.join(appDataDir, 'new-world')
  const crashMarkerPath = path.join(userDataDir, 'e2e-update-crash.json')
  const result = {
    startedAt: new Date().toISOString(),
    sourceInstaller,
    targetInstaller,
    sourceInstallerSha256,
    sourceInstallerBytes: fs.statSync(sourceInstaller).size,
    targetInstallerSha256,
    targetInstallerBytes: fs.statSync(targetInstaller).size,
    targetBuild: builtTarget,
    sourceVersion,
    targetVersion,
    installDir,
    userDataDir,
  }
  let updateServer = null
  let sourceApp = null
  let installed = false
  let failure = null
  let cleanupFailure = null

  try {
    installSource(installDir)
    installed = true
    updateServer = await startUpdateServer(targetDir)

    fs.mkdirSync(userDataDir, { recursive: true })
    fs.writeFileSync(crashMarkerPath, JSON.stringify({ targetVersion }), 'utf8')

    sourceApp = await launchSource(installDir, userDataDir, updateServer.url)
    const sourceWindow = await sourceApp.firstWindow()
    sourceWindow.setDefaultTimeout(180_000)
    await sourceWindow.waitForLoadState('domcontentloaded')
    await sourceWindow.waitForFunction(() => Boolean(window.electronAPI?.autoUpdater), null, {
      timeout: 30_000,
    })
    assert(await sourceApp.evaluate(({ app }) => app.getVersion()) === sourceVersion, 'source version mismatch')

    const seeded = await sourceWindow.evaluate(async () => {
      const api = window.electronAPI
      const config = await api.config.set('updateDrill.marker', 'survives-installer-update')
      const backup = await api.backup.create({ includeApiKeys: false })
      return { config, backup }
    })
    assert(seeded.config?.success === true, `config seed failed: ${JSON.stringify(seeded.config)}`)
    assert(seeded.backup?.success === true, `backup seed failed: ${JSON.stringify(seeded.backup)}`)
    const seededBackupPath = seeded.backup.data?.filePath
    assert(typeof seededBackupPath === 'string' && fs.existsSync(seededBackupPath), 'backup file missing')

    const checked = await sourceWindow.evaluate(() => window.electronAPI.autoUpdater.check())
    assert(checked?.success === true, `update check failed: ${JSON.stringify(checked)}`)
    assert(checked.data?.version === targetVersion, `unexpected update version: ${JSON.stringify(checked)}`)

    const downloaded = await sourceWindow.evaluate(() => window.electronAPI.autoUpdater.download())
    assert(downloaded?.success === true, `update download failed: ${JSON.stringify(downloaded)}`)
    assert(
      updateServer.requests.some((request) => /latest\.ya?ml$/i.test(request)),
      'update feed metadata was not requested',
    )
    assert(
      updateServer.requests.some((request) => request.endsWith('.exe')),
      'target installer was not downloaded',
    )

    const sourceExit = waitForAppExit(sourceApp)
    let installError = ''
    try {
      const installResult = await sourceWindow.evaluate(() => window.electronAPI.autoUpdater.install())
      if (installResult?.success !== true) {
        installError = installResult?.error || 'install IPC returned failure'
      }
    } catch (error) {
      installError = error instanceof Error ? error.message : String(error)
    }
    try {
      await waitForCondition(
        () => readUpdateState(userDataDir)?.pending?.toVersion === targetVersion,
        30_000,
        `pre-install update snapshot state${installError ? ` (${installError})` : ''}`,
      )
    } catch (error) {
      const recentLogs = readRecentAppLogs(userDataDir)
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}${recentLogs ? `\n\n${recentLogs}` : ''}`,
      )
    }
    await sourceExit
    sourceApp = null

    await waitForCondition(
      () => readFileVersion(path.join(installDir, executableName)) === targetVersion,
      180_000,
      'NSIS installer to replace A with B',
    )
    try {
      await waitForCondition(
        () => listProcessIdsUnder(installDir).length === 0,
        90_000,
        'installer-launched B process to crash',
      )
    } catch (error) {
      const diagnostics = {
        processes: describeProcessesUnder(installDir),
        updateState: readUpdateState(userDataDir),
        crashMarkerExists: fs.existsSync(crashMarkerPath),
        installedVersion: readFileVersion(path.join(installDir, executableName)),
        recentLogs: readRecentAppLogs(userDataDir),
      }
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n\n` +
        JSON.stringify(diagnostics, null, 2),
      )
    }

    const crashExitCodes = []
    for (let attempt = 0; attempt < 5; attempt++) {
      const state = readUpdateState(userDataDir)
      if (
        state?.pending === null &&
        state?.lastHealthyVersion === sourceVersion &&
        state?.suppressedVersions?.includes(targetVersion)
      ) {
        break
      }
      if (state?.autoRollbackAttemptedTarget === targetVersion) {
        break
      }
      const exit = await spawnInstalled(installDir, userDataDir)
      crashExitCodes.push(exit.code)
      await sleep(1_500)
    }

    try {
      await waitForCondition(() => {
        const state = readUpdateState(userDataDir)
        return (
          state?.pending === null &&
          state?.lastHealthyVersion === sourceVersion &&
          state?.suppressedVersions?.includes(targetVersion) &&
          state?.autoRollbackAttemptedTarget === targetVersion
        )
      }, 120_000, 'automatic rollback to A and B suppression')
    } catch (error) {
      const diagnostics = collectDrillDiagnostics(
        installDir,
        userDataDir,
        crashMarkerPath,
      )
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n\n` +
        JSON.stringify(diagnostics, null, 2),
      )
    }

    const finalState = readUpdateState(userDataDir)
    assert(finalState?.lastRollbackToVersion === sourceVersion, 'rollback target version mismatch')
    assert(fs.existsSync(path.join(userDataDir, 'config.json')), 'config store missing after rollback')
    assert(
      fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8').includes('survives-installer-update'),
      'config marker was not preserved through update and rollback',
    )
    assert(fs.existsSync(seededBackupPath), 'backup missing after update and rollback')

    fs.rmSync(crashMarkerPath, { force: true })
    killProcessesUnder(root)
    await sleep(1_000)
    uninstall(installDir)
    installed = false
    await waitForCondition(
      () => !fs.existsSync(installDir),
      60_000,
      'install directory removal after update drill',
    )
    assert(fs.existsSync(path.join(userDataDir, 'config.json')), 'config removed by uninstall')
    assert(fs.existsSync(seededBackupPath), 'backup removed by uninstall')
    assert(!findRegisteredInstall(), 'uninstall registration remains')
    assert(findNewWorldShortcuts().length === 0, 'shortcut remains after uninstall')

    result.update = {
      downloadedVersion: targetVersion,
      requests: updateServer.requests,
      crashExitCodes,
      rolledBackTo: finalState.lastRollbackToVersion,
      suppressedVersions: finalState.suppressedVersions,
      userDataPreserved: true,
      backupPreserved: true,
    }
    result.uninstall = {
      installDirectoryRemoved: true,
      registrationRemoved: true,
      shortcutsRemoved: true,
    }
    result.status = 'passed'
    result.finishedAt = new Date().toISOString()

    const logDir = path.join(repoRoot, '.tmp-build-logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'nsis-update-auto-rollback.json')
    fs.writeFileSync(logPath, JSON.stringify(result, null, 2), 'utf8')
    console.log(JSON.stringify({ ...result, logPath }, null, 2))
  } catch (error) {
    failure = error
    try {
      const logDir = path.join(repoRoot, '.tmp-build-logs')
      fs.mkdirSync(logDir, { recursive: true })
      const logPath = path.join(logDir, 'nsis-update-auto-rollback.json')
      const failureResult = {
        ...result,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: error instanceof Error ? error.stack || error.message : String(error),
        diagnostics:
          installed && fs.existsSync(installDir)
            ? collectDrillDiagnostics(installDir, userDataDir, crashMarkerPath)
            : null,
      }
      fs.writeFileSync(logPath, JSON.stringify(failureResult, null, 2), 'utf8')
      console.error(`[nsis-update-drill] failure evidence: ${logPath}`)
    } catch (diagnosticError) {
      console.error(
        '[nsis-update-drill] failed to write failure evidence:',
        diagnosticError,
      )
    }
  } finally {
    try {
      await sourceApp?.close().catch(() => {})
      killProcessesUnder(root)
      await sleep(1_500)
      killProcessesUnder(root)
      if (installed && fs.existsSync(path.join(installDir, uninstallerName))) {
        uninstall(installDir)
      }
      await new Promise((resolve) => updateServer?.server.close(resolve))
      assert(isUnder(tempRoot, root), `refusing to clean unsafe path: ${root}`)
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    } catch (error) {
      cleanupFailure = error
    }
  }

  if (failure && cleanupFailure) {
    throw new AggregateError([failure, cleanupFailure], 'drill and cleanup both failed')
  }
  if (failure) throw failure
  if (cleanupFailure) throw cleanupFailure
}

main().catch((error) => {
  console.error(`[nsis-update-drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  process.exitCode = 1
})
