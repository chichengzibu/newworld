#!/usr/bin/env node
/**
 * Official historical-package upgrade drill.
 *
 * Installs the real PiPiClaw 4.3.0 NSIS package, creates representative data
 * through its own renderer IPC, stages that profile in the historical default
 * userData directory, then overwrite-installs the current New World package.
 *
 * The drill verifies:
 * - the shared NSIS identity replaces the old executable and uninstaller;
 * - configuration, conversation, model, permission, memory, and skill survive;
 * - the legacy directory is retained as a recovery copy;
 * - migration failure falls back to the legacy profile instead of empty data;
 * - uninstall removes application files and registration but preserves data.
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import {
  getDrillTempRoot,
  installerEnvironment,
} from './nsis-installer-lifecycle-drill.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const currentVersion = String(packageJson.version)
const officialInstaller = path.resolve(
  process.env.NW_OFFICIAL_V430_INSTALLER
    || path.join(repoRoot, '.tmp-real-upgrade', 'v4.3.0', 'PiPiClaw-4.3.0-Setup.exe'),
)
const currentInstaller = path.resolve(
  process.env.NW_CURRENT_INSTALLER
    || path.join(repoRoot, 'release', `NewWorld-${currentVersion}-Setup.exe`),
)

const OFFICIAL_VERSION = '4.3.0'
const OFFICIAL_EXECUTABLE = 'PiPiClaw.exe'
const OFFICIAL_UNINSTALLER = 'Uninstall PiPiClaw.exe'
const OFFICIAL_SHA256 = '2EFDB6539DEC0741B3BBAABAE63F42902433BEBCF30F8E3935453067386D00DD'
const CURRENT_EXECUTABLE = 'New World.exe'
const CURRENT_UNINSTALLER = 'Uninstall New World.exe'
const REGISTRY_GUID = 'eb1586ad-eda6-53b3-85c2-279d3680a81a'
const UNINSTALL_ROOT = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const REGISTRY_KEY = `${UNINSTALL_ROOT}\\${REGISTRY_GUID}`

const MARKERS = {
  config: 'created-by-official-pipiclaw-4.3.0',
  conversation: 'official-v430-conversation',
  message: 'official-v430-message-marker',
  modelName: 'Official V430 Model Provider',
  modelId: 'official-v430-model',
  permissionName: 'Official V430 Permission Set',
  memory: 'official-v430-memory-marker',
  skillName: 'Official V430 Skill Probe',
  skillDescription: 'Official v4.3.0 upgrade skill probe',
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function isUnder(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function waitFor(predicate, timeoutMs, label) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
  }
  throw new Error(`timeout waiting for ${label}`)
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase()
}

function assertInstallerInputs() {
  assert(process.platform === 'win32', 'Official v4.3.0 upgrade drill only runs on Windows')
  assert(fs.existsSync(officialInstaller), `missing official v4.3.0 installer: ${officialInstaller}`)
  assert(fs.existsSync(currentInstaller), `missing current installer: ${currentInstaller}`)
  assert(sha256(officialInstaller) === OFFICIAL_SHA256, 'official v4.3.0 installer hash mismatch')
}

function findApplicationShortcuts() {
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
      if (entry.isDirectory()) {
        visit(fullPath)
      } else if (entry.isFile() && /(?:pipiclaw|new world).*\.lnk$/i.test(entry.name)) {
        found.push(fullPath)
      }
    }
  }
  for (const root of roots) visit(root)
  return found
}

function readRegistrations() {
  const result = spawnSync('reg.exe', ['query', UNINSTALL_ROOT, '/s'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  })
  if (result.status !== 0 && !result.stdout) return []

  const registrations = []
  let current = null
  for (const rawLine of String(result.stdout || '').split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (line.startsWith('HKEY_')) {
      current = { key: line.trim(), values: {} }
      registrations.push(current)
      continue
    }
    if (!current) continue
    const match = line.match(/^\s{4}([^\s]+)\s+REG_\w+\s+(.*)$/)
    if (match) current.values[match[1]] = match[2]
  }
  return registrations.filter((entry) => (
    /^(?:PiPiClaw|New World)\b/i.test(entry.values.DisplayName || '')
  ))
}

function assertCleanHost() {
  const registrations = readRegistrations()
  const shortcuts = findApplicationShortcuts()
  assert(
    registrations.length === 0,
    `existing PiPiClaw/New World registration found: ${JSON.stringify(registrations)}`,
  )
  assert(
    shortcuts.length === 0,
    `existing PiPiClaw/New World shortcut found: ${shortcuts.join(', ')}`,
  )
}

function runInstaller(installerPath, installDir, executableName, label) {
  const result = spawnSync(
    installerPath,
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
    `${label} failed (status=${result.status}): ${result.stderr || result.stdout || result.error || ''}`,
  )
  waitFor(
    () => fs.existsSync(path.join(installDir, executableName)),
    60_000,
    `${label} executable`,
  )
}

function listFiles(root) {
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

function uninstallApplication(installDir, uninstallerName, label) {
  const uninstaller = path.join(installDir, uninstallerName)
  assert(fs.existsSync(uninstaller), `missing ${label} uninstaller: ${uninstaller}`)
  const installedFiles = listFiles(installDir)
  const result = spawnSync(uninstaller, ['/S', `_?=${installDir}`], {
    cwd: path.dirname(installDir),
    env: installerEnvironment(installDir),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  })
  assert(
    result.status === 0,
    `${label} uninstall failed (status=${result.status}): ${result.stderr || result.stdout || result.error || ''}`,
  )
  waitFor(() => !fs.existsSync(installDir), 60_000, `${label} install directory removal`)
  waitFor(() => readRegistrations().length === 0, 60_000, `${label} registration removal`)
  waitFor(() => findApplicationShortcuts().length === 0, 30_000, `${label} shortcut removal`)
  const remainingFiles = installedFiles.filter((filePath) => fs.existsSync(filePath))
  assert(
    remainingFiles.length === 0,
    `${label} installed files remain after uninstall: ${remainingFiles.join(', ')}`,
  )
  return { installedFileCount: installedFiles.length }
}

function copyProfile(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true })
  const transient = new Set([
    'SingletonLock',
    'SingletonCookie',
    'SingletonSocket',
    'DevToolsActivePort',
    'lockfile',
  ])
  const copyTree = (source, target) => {
    const stat = fs.lstatSync(source)
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      fs.mkdirSync(target, { recursive: true })
      for (const name of fs.readdirSync(source)) {
        if (transient.has(name) || name.endsWith('.lock')) continue
        copyTree(path.join(source, name), path.join(target, name))
      }
      return
    }
    if (stat.isFile()) {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
    }
  }
  copyTree(sourceDir, targetDir)
}

async function closeElectronApp(app) {
  if (!app) return
  try {
    await Promise.race([
      app.evaluate(({ app: electronApp }) => electronApp.quit()),
      new Promise((resolve) => setTimeout(resolve, 1_500)),
    ])
  } catch {
    // The process can exit before Electron replies.
  }
  try {
    await app.close()
  } catch {
    app.process().kill()
  }
}

async function launchApp(executablePath, args, env) {
  const childEnv = { ...process.env, ...env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  delete childEnv.NW_SAFE_MODE
  const app = await electron.launch({
    executablePath,
    args,
    cwd: path.dirname(executablePath),
    env: childEnv,
    timeout: 45_000,
  })
  try {
    const window = await app.firstWindow({ timeout: 30_000 })
    await window.waitForLoadState('domcontentloaded', { timeout: 20_000 })
    await window.waitForSelector('#app', { timeout: 20_000 })
    await window.waitForFunction(() => Boolean(window.electronAPI?.config), null, {
      timeout: 30_000,
    })
    const runtime = await app.evaluate(({ app: electronApp }) => ({
      name: electronApp.getName(),
      version: electronApp.getVersion(),
      userData: electronApp.getPath('userData'),
      appData: electronApp.getPath('appData'),
    }))
    return { app, window, runtime }
  } catch (error) {
    await closeElectronApp(app)
    throw error
  }
}

async function seedOfficialProfile(executablePath, userDataDir, fixtureDir) {
  const skillSource = path.join(fixtureDir, 'official-v430-skill.md')
  fs.mkdirSync(fixtureDir, { recursive: true })
  fs.writeFileSync(
    skillSource,
    [
      '# Official V430 Skill Probe',
      '',
      '## Description',
      MARKERS.skillDescription,
      '',
      '## Trigger Keywords',
      '- official-v430-skill',
      '',
      '## Steps',
      '1. Confirm the official v4.3.0 skill survived the upgrade.',
      '',
    ].join('\n'),
    'utf8',
  )

  const launched = await launchApp(
    executablePath,
    ['--no-sandbox', `--user-data-dir=${userDataDir}`],
    {
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
  )
  try {
    assert(launched.runtime.name === 'pipiclaw', `unexpected historical app name: ${launched.runtime.name}`)
    assert(launched.runtime.version === OFFICIAL_VERSION, `unexpected historical version: ${launched.runtime.version}`)
    const seeded = await launched.window.evaluate(async ({ markers, skillSource }) => {
      const api = window.electronAPI
      const config = await api.config.set('officialUpgrade.marker', markers.config)
      const conversation = await api.chat.createConversation({
        title: markers.conversation,
        messages: [{
          role: 'user',
          content: markers.message,
          timestamp: Date.now(),
        }],
      })
      const model = await api.models.add({
        name: markers.modelName,
        type: 'custom',
        enabled: false,
        baseUrl: 'https://example.invalid/v1',
        apiKey: '',
        models: [{
          id: markers.modelId,
          name: 'Official V430 Model',
          capabilities: ['chat'],
          contextWindow: 8192,
        }],
        defaultModel: markers.modelId,
        timeout: 30_000,
        maxRetries: 1,
      })
      const permission = await api.permissions.create({
        name: markers.permissionName,
        template: 'standard',
        description: 'Official v4.3.0 upgrade drill',
      })
      const active = permission?.data?.id
        ? await api.permissions.setActive(permission.data.id)
        : null
      const memory = await api.hermes.saveCoreMemory(
        `# User Core Memory\n\n${markers.memory}\n`,
      )
      const skill = await api.skills.importFile(skillSource)
      return { config, conversation, model, permission, active, memory, skill }
    }, { markers: MARKERS, skillSource })

    assert(seeded.config?.success === true, `historical config seed failed: ${JSON.stringify(seeded.config)}`)
    assert(seeded.conversation?.success === true, `historical conversation seed failed: ${JSON.stringify(seeded.conversation)}`)
    assert(seeded.model?.success === true, `historical model seed failed: ${JSON.stringify(seeded.model)}`)
    assert(seeded.permission?.success === true, `historical permission seed failed: ${JSON.stringify(seeded.permission)}`)
    assert(seeded.active?.success === true, `historical active permission seed failed: ${JSON.stringify(seeded.active)}`)
    assert(seeded.memory?.success === true, `historical memory seed failed: ${JSON.stringify(seeded.memory)}`)
    assert(seeded.skill?.success === true, `historical skill seed failed: ${JSON.stringify(seeded.skill)}`)

    return {
      runtime: launched.runtime,
      conversationId: seeded.conversation.data.id,
      providerId: seeded.model.data.id,
      permissionSetId: seeded.permission.data.id,
      skillId: seeded.skill.skillId,
    }
  } finally {
    await closeElectronApp(launched.app)
  }
}

function assertSeededFiles(userDataDir) {
  const required = [
    'config.json',
    'chat.json',
    'models.json',
    'permissions.json',
    path.join('hermes-memory', 'USER.md'),
  ]
  for (const relativePath of required) {
    assert(
      fs.existsSync(path.join(userDataDir, relativePath)),
      `historical profile is missing ${relativePath}`,
    )
  }
  const skillDirs = fs.existsSync(path.join(userDataDir, 'skills'))
    ? fs.readdirSync(path.join(userDataDir, 'skills'), { withFileTypes: true })
    : []
  assert(skillDirs.some((entry) => entry.isDirectory()), 'historical profile has no skill directory')
}

async function readCurrentData(executablePath, appDataDir) {
  const localAppDataDir = path.join(path.dirname(appDataDir), 'localappdata')
  fs.mkdirSync(localAppDataDir, { recursive: true })
  const launched = await launchApp(
    executablePath,
    ['--no-sandbox'],
    {
      APPDATA: appDataDir,
      LOCALAPPDATA: localAppDataDir,
      NW_E2E: '1',
      NW_E2E_APPDATA_DIR: appDataDir,
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      NW_SKIP_UPDATE_DIALOG: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
  )
  try {
    const visible = await launched.window.evaluate(async () => {
      const api = window.electronAPI
      return {
        config: await api.config.get('officialUpgrade.marker'),
        chat: await api.chat.conversations(),
        models: await api.models.list(),
        permissions: await api.permissions.active(),
        memory: await api.hermes.getMemories(),
        skills: await api.skills.list(),
      }
    })
    return { runtime: launched.runtime, visible }
  } finally {
    await closeElectronApp(launched.app)
  }
}

function assertVisibleData(visible, seeded) {
  assert(visible.config?.success === true, `config read failed: ${JSON.stringify(visible.config)}`)
  assert(visible.config.data === MARKERS.config, `config marker missing: ${JSON.stringify(visible.config)}`)
  assert(visible.chat?.success === true, `conversation read failed: ${JSON.stringify(visible.chat)}`)
  assert(
    visible.chat.data?.some((conversation) => (
      conversation.id === seeded.conversationId
      && conversation.title === MARKERS.conversation
      && JSON.stringify(conversation.messages).includes(MARKERS.message)
    )),
    'historical conversation missing',
  )
  assert(visible.models?.success === true, `model read failed: ${JSON.stringify(visible.models)}`)
  assert(
    visible.models.data?.some((provider) => (
      provider.id === seeded.providerId && provider.name === MARKERS.modelName
    )),
    'historical model provider missing',
  )
  assert(visible.permissions?.success === true, `permission read failed: ${JSON.stringify(visible.permissions)}`)
  assert(
    visible.permissions.data?.id === seeded.permissionSetId
    && visible.permissions.data?.name === MARKERS.permissionName,
    `historical active permission missing: ${JSON.stringify(visible.permissions)}`,
  )
  assert(visible.memory?.success === true, `memory read failed: ${JSON.stringify(visible.memory)}`)
  assert(JSON.stringify(visible.memory.data).includes(MARKERS.memory), 'historical memory missing')
  assert(visible.skills?.success === true, `skill read failed: ${JSON.stringify(visible.skills)}`)
  assert(
    visible.skills.data?.some((skill) => (
      skill.id === seeded.skillId && skill.name === MARKERS.skillName
    )),
    'historical skill missing',
  )
  return {
    configVisible: true,
    conversationVisible: true,
    modelVisible: true,
    permissionVisible: true,
    memoryVisible: true,
    skillVisible: true,
  }
}

function registrationSummary() {
  return readRegistrations().map((entry) => ({
    key: entry.key,
    displayName: entry.values.DisplayName || '',
    uninstallString: entry.values.UninstallString || '',
    displayIcon: entry.values.DisplayIcon || '',
  }))
}

function assertOfficialRegistration() {
  const registrations = registrationSummary()
  assert(registrations.length === 1, `expected one historical registration: ${JSON.stringify(registrations)}`)
  const registration = registrations[0]
  assert(
    registration.displayName === `PiPiClaw ${OFFICIAL_VERSION}`,
    `unexpected historical registration: ${JSON.stringify(registration)}`,
  )
  assert(
    registration.uninstallString.includes(OFFICIAL_UNINSTALLER),
    `historical uninstall string not replaced: ${JSON.stringify(registration)}`,
  )
  return registration
}

function assertCurrentRegistration() {
  const registrations = registrationSummary()
  assert(registrations.length === 1, `expected one current registration: ${JSON.stringify(registrations)}`)
  const registration = registrations[0]
  assert(
    registration.displayName === `New World ${currentVersion}`,
    `unexpected current registration: ${JSON.stringify(registration)}`,
  )
  assert(
    registration.uninstallString.includes(CURRENT_UNINSTALLER),
    `current uninstall string mismatch: ${JSON.stringify(registration)}`,
  )
  const registeredIdentity = `${registration.uninstallString} ${registration.displayIcon}`
  assert(
    !/(?:^|[\\/])(?:PiPiClaw\.exe|Uninstall PiPiClaw\.exe)(?:["\s,]|$)/i.test(
      registeredIdentity,
    ),
    `historical install identity remains: ${JSON.stringify(registration)}`,
  )
  return registration
}

function assertInstallIdentity(installDir) {
  assert(fs.existsSync(path.join(installDir, CURRENT_EXECUTABLE)), 'current executable missing')
  assert(!fs.existsSync(path.join(installDir, OFFICIAL_EXECUTABLE)), 'historical executable remains')
  assert(!fs.existsSync(path.join(installDir, OFFICIAL_UNINSTALLER)), 'historical uninstaller remains')
  const files = listFiles(installDir)
  assert(!files.some((filePath) => /(?:pipiclaw|uninstall pipiclaw)/i.test(path.basename(filePath))), (
    `historical installation file remains: ${files.join(', ')}`
  ))
  assert(
    !findApplicationShortcuts().some((shortcut) => /pipiclaw/i.test(path.basename(shortcut))),
    'historical shortcut remains',
  )
  return {
    currentExecutablePresent: true,
    historicalExecutableAbsent: true,
    historicalUninstallerAbsent: true,
    historicalShortcutAbsent: true,
  }
}

async function main() {
  assertInstallerInputs()
  assertCleanHost()

  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot, 'newworld-v430-upgrade-')))
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const historicalUserData = path.join(root, 'historical-user-data')
  const successAppData = path.join(root, 'success-appdata')
  const fallbackAppData = path.join(root, 'fallback-appdata')
  const successLegacyDir = path.join(successAppData, 'pipiclaw')
  const successTargetDir = path.join(successAppData, 'new-world')
  const fallbackLegacyDir = path.join(fallbackAppData, 'pipiclaw')
  const fallbackTargetBlocker = path.join(fallbackAppData, 'new-world')
  const result = {
    startedAt: new Date().toISOString(),
    officialInstaller,
    officialInstallerSha256: sha256(officialInstaller),
    currentInstaller,
    currentInstallerSha256: sha256(currentInstaller),
    currentVersion,
    installDir,
  }
  let installedFamily = null
  let failure = null
  let cleanupFailure = null

  try {
    runInstaller(officialInstaller, installDir, OFFICIAL_EXECUTABLE, 'official v4.3.0 install')
    installedFamily = 'official'
    result.officialRegistration = assertOfficialRegistration()

    const seeded = await seedOfficialProfile(
      path.join(installDir, OFFICIAL_EXECUTABLE),
      historicalUserData,
      path.join(root, 'fixtures'),
    )
    result.seeded = seeded
    assertSeededFiles(historicalUserData)

    copyProfile(historicalUserData, successLegacyDir)
    copyProfile(historicalUserData, fallbackLegacyDir)

    runInstaller(currentInstaller, installDir, CURRENT_EXECUTABLE, 'current overwrite install')
    installedFamily = 'current'
    result.currentRegistration = assertCurrentRegistration()
    result.installIdentity = assertInstallIdentity(installDir)

    const success = await readCurrentData(
      path.join(installDir, CURRENT_EXECUTABLE),
      successAppData,
    )
    assert(success.runtime.name === 'new-world', `unexpected current app name: ${success.runtime.name}`)
    assert(success.runtime.version === currentVersion, `unexpected current version: ${success.runtime.version}`)
    assert(
      path.resolve(success.runtime.userData) === path.resolve(successTargetDir),
      `default userData migration path mismatch: ${success.runtime.userData}`,
    )
    result.visible = assertVisibleData(success.visible, seeded)
    result.successRuntime = success.runtime

    const markerPath = path.join(successTargetDir, 'legacy-userdata-migration.json')
    assert(fs.existsSync(markerPath), 'legacy migration marker missing')
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    assert(marker.status === 'complete', `legacy migration incomplete: ${JSON.stringify(marker)}`)
    assert(
      path.resolve(marker.sourceDir) === path.resolve(successLegacyDir),
      'legacy migration source mismatch',
    )
    assert(
      path.resolve(marker.targetDir) === path.resolve(successTargetDir),
      'legacy migration target mismatch',
    )
    assert(fs.existsSync(successLegacyDir), 'legacy recovery profile was removed')
    const retainedLegacyConfig = JSON.parse(
      fs.readFileSync(path.join(successLegacyDir, 'config.json'), 'utf8'),
    )
    assert(
      retainedLegacyConfig?.officialUpgrade?.marker === MARKERS.config,
      'legacy recovery profile content changed',
    )
    result.migration = {
      status: marker.status,
      sourceDir: marker.sourceDir,
      targetDir: marker.targetDir,
      copiedFiles: marker.copiedFiles,
      copiedBytes: marker.copiedBytes,
      legacyRetained: true,
    }

    fs.mkdirSync(fallbackAppData, { recursive: true })
    fs.writeFileSync(fallbackTargetBlocker, 'forces new-world userData path to be a file', 'utf8')
    const fallback = await readCurrentData(
      path.join(installDir, CURRENT_EXECUTABLE),
      fallbackAppData,
    )
    assert(
      path.resolve(fallback.runtime.userData) === path.resolve(fallbackLegacyDir),
      `migration failure did not fall back to legacy profile: ${fallback.runtime.userData}`,
    )
    assert(fs.statSync(fallbackTargetBlocker).isFile(), 'fallback blocker was overwritten')
    assert(fs.existsSync(fallbackLegacyDir), 'fallback legacy profile missing')
    result.fallback = {
      ...assertVisibleData(fallback.visible, seeded),
      userData: fallback.runtime.userData,
      targetBlockerPreserved: true,
    }

    const uninstallResult = uninstallApplication(
      installDir,
      CURRENT_UNINSTALLER,
      'current package',
    )
    installedFamily = null
    assert(fs.existsSync(path.join(successTargetDir, 'config.json')), 'migrated data removed on uninstall')
    assert(fs.existsSync(path.join(successLegacyDir, 'config.json')), 'legacy recovery data removed on uninstall')
    assert(fs.existsSync(path.join(fallbackLegacyDir, 'config.json')), 'fallback data removed on uninstall')
    result.uninstall = {
      ...uninstallResult,
      installDirectoryRemoved: true,
      registrationRemoved: true,
      shortcutsRemoved: true,
      migratedDataPreserved: true,
      legacyRecoveryPreserved: true,
      fallbackDataPreserved: true,
    }
    result.status = 'passed'
    result.finishedAt = new Date().toISOString()

    const logDir = path.join(repoRoot, '.tmp-build-logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'nsis-official-v430-upgrade.json')
    fs.writeFileSync(logPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify({ ...result, logPath }, null, 2))
  } catch (error) {
    failure = error
  } finally {
    try {
      if (installedFamily && fs.existsSync(installDir)) {
        const uninstallerName = installedFamily === 'official'
          ? OFFICIAL_UNINSTALLER
          : CURRENT_UNINSTALLER
        uninstallApplication(installDir, uninstallerName, `${installedFamily} cleanup`)
      }
      if (process.env.NW_KEEP_DRILL_ARTIFACTS === '1') {
        console.log(`[official-v430-drill] kept artifacts: ${root}`)
      } else {
        assert(isUnder(tempRoot, root), `refusing to clean unsafe path: ${root}`)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
      }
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
  console.error(`[official-v430-drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  process.exitCode = 1
})
