#!/usr/bin/env node
/**
 * Real NSIS lifecycle drill:
 * install A -> persist user data -> silently overwrite-install B -> verify data
 * -> silently uninstall -> verify user data survives and install residues are gone.
 *
 * The script intentionally refuses to run when an existing New World
 * registration or shortcut is present, so a developer machine cannot lose a
 * normal installation as a side effect of the drill.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import { DRILL_B_INSTALLER, DRILL_B_VERSION } from './build-installer-drill-b.mjs'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const sourceInstaller = process.env.NW_SOURCE_INSTALLER
  ? path.resolve(repoRoot, process.env.NW_SOURCE_INSTALLER)
  : path.join(repoRoot, 'release', 'NewWorld-4.5.0-alpha-Setup.exe')
export const targetInstaller = DRILL_B_INSTALLER
export const sourceVersion = '4.5.0-alpha'
export const targetVersion = DRILL_B_VERSION
export const executableName = 'New World.exe'
export const uninstallerName = 'Uninstall New World.exe'

export function assert(condition, message) {
  if (!condition) throw new Error(message)
}

export function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase()
}

export function isUnder(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function assertFiles() {
  assert(process.platform === 'win32', 'NSIS lifecycle drill only runs on Windows')
  assert(fs.existsSync(sourceInstaller), `missing source installer: ${sourceInstaller}`)
  assert(fs.existsSync(targetInstaller), `missing target installer: ${targetInstaller}`)
}

export function findNewWorldShortcuts() {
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

export function findRegisteredInstall() {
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

export function assertNoExistingInstall() {
  const shortcuts = findNewWorldShortcuts()
  assert(!findRegisteredInstall(), 'existing New World uninstall registration found; refusing destructive drill')
  assert(shortcuts.length === 0, `existing New World shortcuts found: ${shortcuts.join(', ')}`)
}

export function waitFor(predicate, timeoutMs, label) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
  }
  throw new Error(`timeout waiting for ${label}`)
}

export function getDrillTempRoot() {
  const root = process.env.NW_DRILL_TEMP_ROOT
    ? path.resolve(process.env.NW_DRILL_TEMP_ROOT)
    : os.tmpdir()
  fs.mkdirSync(root, { recursive: true })
  return fs.realpathSync.native(root)
}

export function installerEnvironment(installDir) {
  const tempDir = path.join(path.dirname(installDir), 'installer-temp')
  fs.mkdirSync(tempDir, { recursive: true })
  return {
    ...process.env,
    TEMP: tempDir,
    TMP: tempDir,
  }
}

export function runInstaller(label, installerPath, installDir) {
  const logPath = path.join(
    os.tmpdir(),
    `newworld-install-${Date.now()}-${Math.random().toString(16).slice(2)}.log`,
  )
  const args = [
    '/S',
    '--currentuser',
    '--no-desktop-shortcut',
    `/LOG=${logPath}`,
    `/D=${installDir}`,
  ]
  const result = spawnSync(installerPath, args, {
    cwd: repoRoot,
    env: installerEnvironment(installDir),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 240_000,
  })
  assert(
    result.status === 0,
    `${label} failed (status=${result.status}): ` +
      `${result.stderr || result.stdout || result.error || ''}` +
      (fs.existsSync(logPath)
        ? `\ninstaller log:\n${fs.readFileSync(logPath, 'utf8').slice(-12_000)}`
        : ''),
  )
  waitFor(
    () => fs.existsSync(path.join(installDir, executableName)),
    60_000,
    `${label} executable`,
  )
}

export async function launch(executablePath, userDataDir) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE
  const app = await electron.launch({
    executablePath,
    args: ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: path.dirname(executablePath),
    env: {
      ...env,
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 45_000,
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForSelector('#app', { timeout: 20_000 })
  await window.waitForFunction(() => Boolean(window.electronAPI?.app), null, { timeout: 20_000 })
  return { app, window }
}

export async function readVersion(app) {
  return app.evaluate(({ app: electronApp }) => electronApp.getVersion())
}

export async function readUserDataPath(app) {
  return app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
}

async function seedUserData(window) {
  return window.evaluate(async () => {
    const api = window.electronAPI
    const config = await api.config.set('installerDrill.marker', 'survives-nsis-upgrade')
    const conversation = await api.chat.createConversation({
      title: 'NSIS upgrade drill conversation',
    })
    const backup = await api.backup.create({ includeApiKeys: false })
    return { config, conversation, backup }
  })
}

async function verifyUserData(window) {
  return window.evaluate(async () => {
    const api = window.electronAPI
    const marker = await api.config.get('installerDrill.marker')
    const conversations = await api.chat.conversations()
    const backups = await api.backup.list()
    return { marker, conversations, backups }
  })
}

export function uninstall(installDir, { requireDirectoryRemoval = true } = {}) {
  const uninstaller = path.join(installDir, uninstallerName)
  assert(fs.existsSync(uninstaller), `missing uninstaller: ${uninstaller}`)
  const installedFiles = listFiles(installDir)
  assert(installedFiles.length > 0, `install directory has no files before uninstall: ${installDir}`)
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
  if (requireDirectoryRemoval) {
    try {
      waitFor(() => !fs.existsSync(installDir), 60_000, 'install directory removal')
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; remaining entries: ${describePath(installDir)}`,
      )
    }
  }
  waitFor(() => !findRegisteredInstall(), 60_000, 'uninstall registration removal')
  waitFor(() => findNewWorldShortcuts().length === 0, 30_000, 'shortcut removal')

  const remainingFiles = installedFiles.filter((filePath) => fs.existsSync(filePath))
  assert(
    remainingFiles.length === 0,
    `installed files remain after uninstall: ${remainingFiles.join(', ')}`,
  )
  return { installedFileCount: installedFiles.length }
}

export function describePath(targetPath) {
  if (!fs.existsSync(targetPath)) return '<missing>'
  const entries = listFiles(targetPath)
  return entries.length === 0
    ? '<empty directory>'
    : entries.map((entry) => path.relative(targetPath, entry)).join(', ')
}

export function listFiles(root) {
  const files = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(fullPath)
      else files.push(fullPath)
    }
  }
  visit(root)
  return files
}

async function main() {
  assertFiles()
  assertNoExistingInstall()

  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot, 'newworld-nsis-drill-')))
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const userDataDir = path.join(root, 'user-data')
  const result = {
    startedAt: new Date().toISOString(),
    sourceInstaller,
    targetInstaller,
    sourceInstallerSha256: sha256File(sourceInstaller),
    sourceInstallerBytes: fs.statSync(sourceInstaller).size,
    targetInstallerSha256: sha256File(targetInstaller),
    targetInstallerBytes: fs.statSync(targetInstaller).size,
    sourceVersion,
    targetVersion,
    installDir,
    userDataDir,
  }
  let installed = false
  let sourceApp = null
  let targetApp = null

  try {
    runInstaller('install A', sourceInstaller, installDir)
    installed = true

    const source = await launch(path.join(installDir, executableName), userDataDir)
    sourceApp = source.app
    assert((await readVersion(sourceApp)) === sourceVersion, 'installed A version mismatch')
    assert(path.resolve(await readUserDataPath(sourceApp)) === path.resolve(userDataDir), 'A userData path mismatch')
    const seeded = await seedUserData(source.window)
    assert(seeded.config?.success === true, `config seed failed: ${JSON.stringify(seeded.config)}`)
    assert(seeded.conversation?.success === true, `conversation seed failed: ${JSON.stringify(seeded.conversation)}`)
    assert(seeded.backup?.success === true, `backup seed failed: ${JSON.stringify(seeded.backup)}`)
    const seededBackupPath = seeded.backup.data?.filePath
    assert(typeof seededBackupPath === 'string' && fs.existsSync(seededBackupPath), 'backup file missing')
    await sourceApp.close()
    sourceApp = null

    runInstaller('overwrite install B', targetInstaller, installDir)
    const target = await launch(path.join(installDir, executableName), userDataDir)
    targetApp = target.app
    assert((await readVersion(targetApp)) === targetVersion, 'upgraded B version mismatch')
    assert(path.resolve(await readUserDataPath(targetApp)) === path.resolve(userDataDir), 'B userData path mismatch')

    const preserved = await verifyUserData(target.window)
    assert(preserved.marker?.success === true, `marker read failed: ${JSON.stringify(preserved.marker)}`)
    assert(preserved.marker.data === 'survives-nsis-upgrade', 'config marker was not preserved')
    const conversations = preserved.conversations?.data
    assert(Array.isArray(conversations), `conversation list invalid: ${JSON.stringify(preserved.conversations)}`)
    assert(
      conversations.some((conversation) => conversation.title === 'NSIS upgrade drill conversation'),
      'conversation was not preserved',
    )
    const backups = preserved.backups?.data
    assert(Array.isArray(backups), `backup list invalid: ${JSON.stringify(preserved.backups)}`)
    assert(
      backups.some((backup) => backup.filePath === seededBackupPath),
      `backup was not preserved: ${JSON.stringify({ seededBackupPath, backups })}`,
    )

    result.preserved = {
      configMarker: preserved.marker.data,
      conversationCount: conversations.length,
      backupCount: backups.length,
      backupPath: seededBackupPath,
    }
    await targetApp.close()
    targetApp = null

    const uninstallResult = uninstall(installDir)
    installed = false

    assert(!fs.existsSync(installDir), 'install directory remains after uninstall')
    assert(fs.existsSync(path.join(userDataDir, 'config.json')), 'config.json removed by uninstall')
    assert(fs.existsSync(seededBackupPath), 'backup removed by uninstall')
    assert(!findRegisteredInstall(), 'uninstall registration remains after uninstall')
    assert(findNewWorldShortcuts().length === 0, 'shortcut remains after uninstall')

    result.uninstall = {
      installDirectoryRemoved: true,
      installedFileCount: uninstallResult.installedFileCount,
      installedFilesRemoved: true,
      userDataPreserved: true,
      backupPreserved: true,
      registrationRemoved: true,
      shortcutsRemoved: true,
    }
    result.status = 'passed'
    result.finishedAt = new Date().toISOString()

    const logDir = path.join(repoRoot, '.tmp-build-logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'nsis-installer-lifecycle.json')
    fs.writeFileSync(logPath, JSON.stringify(result, null, 2), 'utf8')
    console.log(JSON.stringify({ ...result, logPath }, null, 2))
  } finally {
    await sourceApp?.close().catch(() => {})
    await targetApp?.close().catch(() => {})
    if (installed && fs.existsSync(path.join(installDir, uninstallerName))) {
      try {
        uninstall(installDir, { requireDirectoryRemoval: false })
      } catch (error) {
        console.error(`[nsis-drill] cleanup uninstall failed: ${String(error)}`)
      }
    }
    assert(isUnder(tempRoot, root), `refusing to clean unsafe path: ${root}`)
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`[nsis-drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
    process.exitCode = 1
  })
}
