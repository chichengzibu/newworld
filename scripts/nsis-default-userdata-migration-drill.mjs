#!/usr/bin/env node
/**
 * Final-package migration drill:
 * install NSIS -> seed legacy %APPDATA%\pipiclaw -> launch without
 * --user-data-dir -> verify the default profile moved into new-world.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'
import {
  getDrillTempRoot,
  installerEnvironment,
  sha256File,
} from './nsis-installer-lifecycle-drill.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const installer = process.env.NW_SOURCE_INSTALLER
  ? path.resolve(repoRoot, process.env.NW_SOURCE_INSTALLER)
  : path.join(repoRoot, 'release', 'NewWorld-4.5.0-alpha-Setup.exe')
const executableName = 'New World.exe'
const uninstallerName = 'Uninstall New World.exe'
const expectedVersion = '4.5.0-alpha'
const conversationId = 'conv_legacy_default_probe'
const skillId = 'legacy-default-probe'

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
    if (predicate()) return
    await sleep(250)
  }
  throw new Error(`timeout waiting for ${label}`)
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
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

function install(installDir) {
  const result = spawnSync(
    installer,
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
    `install failed (status=${result.status}): ${result.stderr || result.stdout || result.error || ''}`,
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

function seedLegacyProfile(legacyDir) {
  writeJson(path.join(legacyDir, 'config.json'), {
    schemaVersion: 2,
    app: {
      theme: 'light',
      language: 'zh-CN',
      startMinimized: false,
      autoLaunch: false,
    },
    gateway: { port: 18789, autoStart: true, logLevel: 'info' },
    firstRun: false,
  })

  writeJson(path.join(legacyDir, 'chat.json'), {
    version: '4.5.0-alpha',
    conversations: [{
      id: conversationId,
      title: 'legacy-default-migration-probe',
      messages: [{
        id: 'msg_legacy_default_probe',
        role: 'user',
        content: 'legacy conversation visible',
        timestamp: Date.now(),
      }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'active',
      pinned: false,
    }],
    settings: {
      temperature: 0.7,
      maxTokens: 4096,
      topP: 1,
      frequencyPenalty: 0,
      presencePenalty: 0,
    },
    lastProviderId: null,
    lastModelId: null,
    schemaVersion: 2,
  })

  writeJson(path.join(legacyDir, 'models.json'), {
    version: '1.0.0',
    providers: [{
      id: 'provider_legacy_default_probe',
      name: 'Legacy Default Probe',
      type: 'openai-compatible',
      enabled: false,
      baseUrl: 'https://example.invalid/v1',
      apiKey: '',
      models: [{
        id: 'legacy-default-probe-model',
        name: 'Legacy Default Probe Model',
        provider: 'provider_legacy_default_probe',
        capabilities: ['chat'],
        contextWindow: 8192,
      }],
      defaultModel: 'legacy-default-probe-model',
      timeout: 60000,
      maxRetries: 3,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  })

  const rules = [
    ['filesystem', 'all'],
    ['network', 'read'],
    ['process', 'execute'],
    ['system', 'all'],
    ['clipboard', 'all'],
    ['shell', 'all'],
    ['environment', 'read'],
  ].map(([category, level], index) => ({
    id: `legacy_default_rule_${index}`,
    category,
    name: category,
    description: category,
    level,
  }))
  writeJson(path.join(legacyDir, 'permissions.json'), {
    version: '4.5.0-alpha',
    permissionSets: [{
      id: 'preset_standard',
      name: 'Standard',
      template: 'standard',
      description: 'legacy default migration probe',
      rules,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
    activeSetId: 'preset_standard',
    activeSetOrigin: 'user',
    schemaVersion: 2,
  })

  fs.mkdirSync(path.join(legacyDir, 'hermes-memory'), { recursive: true })
  fs.writeFileSync(
    path.join(legacyDir, 'hermes-memory', 'MEMORY.md'),
    '# Experience\n\nlegacy-default-memory-probe\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(legacyDir, 'hermes-memory', 'USER.md'),
    '# User\n\nlegacy-default-user-memory-probe\n',
    'utf8',
  )

  const skillDir = path.join(legacyDir, 'skills', skillId)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    [
      '---',
      `name: ${skillId}`,
      'description: Legacy default migration probe',
      '---',
      '',
      '# Legacy default migration probe',
      '',
      '## Steps',
      '',
      '1. Confirm the migrated skill is visible.',
      '',
    ].join('\n'),
    'utf8',
  )
}

async function runProbe(installDir, isolatedRoot) {
  const appdata = path.join(isolatedRoot, 'appdata')
  const localappdata = path.join(isolatedRoot, 'localappdata')
  fs.mkdirSync(localappdata, { recursive: true })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE

  const electronApp = await electron.launch({
    executablePath: path.join(installDir, executableName),
    args: ['--no-sandbox'],
    cwd: installDir,
    env: {
      ...env,
      APPDATA: appdata,
      LOCALAPPDATA: localappdata,
      NW_E2E: '1',
      NW_E2E_APPDATA_DIR: appdata,
      NW_SKIP_SPLASH: '1',
      NW_SKIP_UPDATE_CHECK: '1',
      NW_SKIP_UPDATE_DIALOG: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 45_000,
  })

  try {
    const window = await electronApp.firstWindow({ timeout: 30_000 })
    await window.waitForLoadState('domcontentloaded', { timeout: 20_000 })
    await window.waitForSelector('#app', { timeout: 20_000 })
    await window.waitForFunction(() => Boolean(window.electronAPI?.config), null, {
      timeout: 30_000,
    })

    const runtime = await electronApp.evaluate(({ app }) => ({
      name: app.getName(),
      version: app.getVersion(),
      userData: app.getPath('userData'),
      appData: app.getPath('appData'),
    }))
    assert(runtime.name === 'new-world', `unexpected app name: ${runtime.name}`)
    assert(runtime.version === expectedVersion, `unexpected app version: ${runtime.version}`)

    const visible = await window.evaluate(async () => {
      const api = window.electronAPI
      return {
        config: await api.config.get('app.theme'),
        chat: await api.chat.conversations(),
        models: await api.models.list(),
        permissions: await api.permissions.active(),
        memory: await api.hermes.getMemories(),
        skills: await api.skills.list(),
      }
    })

    assert(visible.config?.success === true, `config IPC failed: ${JSON.stringify(visible.config)}`)
    assert(
      visible.config.data === 'light',
      `legacy config missing: ${JSON.stringify(visible.config)} (userData=${runtime.userData})`,
    )
    assert(visible.chat?.success === true, `chat IPC failed: ${JSON.stringify(visible.chat)}`)
    assert(
      visible.chat.data?.some((conversation) => conversation.id === conversationId),
      'legacy conversation missing',
    )
    assert(visible.models?.success === true, `models IPC failed: ${JSON.stringify(visible.models)}`)
    assert(
      visible.models.data?.some((provider) => provider.id === 'provider_legacy_default_probe'),
      'legacy model provider missing',
    )
    assert(
      visible.permissions?.success === true
        && visible.permissions.data?.id === 'preset_standard',
      `legacy permissions missing: ${JSON.stringify(visible.permissions)}`,
    )
    assert(visible.memory?.success === true, `memory IPC failed: ${JSON.stringify(visible.memory)}`)
    assert(
      JSON.stringify(visible.memory.data).includes('legacy-default-memory-probe'),
      'legacy memory missing',
    )
    assert(visible.skills?.success === true, `skills IPC failed: ${JSON.stringify(visible.skills)}`)
    assert(
      visible.skills.data?.some((skill) => skill.id === skillId),
      'legacy skill missing',
    )

    return {
      runtime,
      rendererReady: true,
      configVisible: true,
      conversationVisible: true,
      modelVisible: true,
      permissionVisible: true,
      memoryVisible: true,
      skillVisible: true,
    }
  } finally {
    try {
      await Promise.race([
        electronApp.evaluate(({ app }) => app.quit()),
        new Promise((resolve) => setTimeout(resolve, 1_500)),
      ])
    } catch {
      // The process may terminate before Electron replies to the evaluate call.
    }
    try {
      await electronApp.close()
    } catch {
      electronApp.process().kill()
    }
  }
}

async function main() {
  assert(process.platform === 'win32', 'NSIS default userData migration drill only runs on Windows')
  assert(fs.existsSync(installer), `missing installer: ${installer}`)
  assertNoExistingInstall()

  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot, 'newworld-default-userdata-')))
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const appdata = path.join(root, 'appdata')
  const legacyDir = path.join(appdata, 'pipiclaw')
  const targetDir = path.join(appdata, 'new-world')
  const markerPath = path.join(targetDir, 'legacy-userdata-migration.json')
  let installed = false
  let failure = null
  let cleanupFailure = null

  try {
    install(installDir)
    installed = true
    seedLegacyProfile(legacyDir)

    const probe = await runProbe(installDir, root)
    assert(path.resolve(probe.runtime.userData) === path.resolve(targetDir), 'default userData path mismatch')
    assert(fs.existsSync(legacyDir), 'legacy profile was removed instead of retained')
    assert(fs.existsSync(markerPath), 'legacy migration marker missing')
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    assert(marker.status === 'complete', `migration marker incomplete: ${JSON.stringify(marker)}`)
    assert(path.resolve(marker.sourceDir) === path.resolve(legacyDir), 'migration source mismatch')
    assert(path.resolve(marker.targetDir) === path.resolve(targetDir), 'migration target mismatch')

    uninstall(installDir)
    installed = false
    await waitForCondition(
      () => !fs.existsSync(installDir),
      60_000,
      'install directory removal after uninstall',
    )
    assert(fs.existsSync(path.join(targetDir, 'config.json')), 'migrated config removed on uninstall')
    assert(!findRegisteredInstall(), 'uninstall registration remains')

    const result = {
      installer,
      installerSha256: sha256File(installer),
      installerBytes: fs.statSync(installer).size,
      installDir,
      legacyDir,
      targetDir,
      marker: {
        status: marker.status,
        copiedFiles: marker.copiedFiles,
        copiedBytes: marker.copiedBytes,
        sourceDir: marker.sourceDir,
        targetDir: marker.targetDir,
      },
      probe,
      uninstall: {
        installDirectoryRemoved: true,
        registrationRemoved: true,
        migratedDataPreserved: true,
        legacyDataPreserved: true,
      },
      status: 'passed',
      finishedAt: new Date().toISOString(),
    }
    const logDir = path.join(repoRoot, '.tmp-build-logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'nsis-default-userdata-migration.json')
    fs.writeFileSync(logPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify({ ...result, logPath }, null, 2))
  } catch (error) {
    failure = error
  } finally {
    try {
      if (installed && fs.existsSync(path.join(installDir, uninstallerName))) {
        uninstall(installDir)
      }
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
  console.error(`[nsis-default-userdata-drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  process.exitCode = 1
})
