#!/usr/bin/env node
/**
 * Real NSIS cross-schema drill:
 * install A -> create real user data -> downgrade it to the v1 file shape
 * -> silently overwrite-install B -> verify migration, v1 backup restore,
 * future-schema write protection, and uninstall data preservation.
 *
 * This is intentionally separate from the lifecycle drill: it proves the
 * installer upgrade path handles persisted data, not just that files survive.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import {
  assert,
  assertFiles,
  assertNoExistingInstall,
  executableName,
  getDrillTempRoot,
  isUnder,
  launch,
  readUserDataPath,
  readVersion,
  repoRoot,
  runInstaller,
  sha256File,
  sourceInstaller,
  sourceVersion,
  targetInstaller,
  targetVersion,
  uninstall,
  uninstallerName,
} from './nsis-installer-lifecycle-drill.mjs'

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

function stripSchemaVersion(filePath) {
  const value = readJson(filePath)
  delete value.schemaVersion
  return value
}

/**
 * Turn A's current files into the shape a v1 installation could leave behind.
 * This keeps real user content while exercising each store's legacy branch.
 */
function seedLegacySchema(userDataDir) {
  const configPath = path.join(userDataDir, 'config.json')
  const permissionsPath = path.join(userDataDir, 'permissions.json')
  const chatPath = path.join(userDataDir, 'chat.json')
  const encryptedLlmPath = path.join(userDataDir, 'llm-config.json.enc')
  const legacyLlmPath = path.join(userDataDir, 'llm-config.json')

  const config = stripSchemaVersion(configPath)
  config.app = { ...(config.app ?? {}), theme: 'light' }
  writeJson(configPath, config)

  const permissions = stripSchemaVersion(permissionsPath)
  permissions.version = '4.4.0'
  writeJson(permissionsPath, permissions)

  const chat = stripSchemaVersion(chatPath)
  writeJson(chatPath, chat)

  if (fs.existsSync(encryptedLlmPath)) fs.rmSync(encryptedLlmPath, { force: true })
  writeJson(legacyLlmPath, [{
    provider: 'openai',
    apiKey: 'sk-legacy-schema-drill',
    enabled: true,
    defaultModel: 'gpt-4o-mini',
    updatedAt: Date.now(),
  }])

  return {
    configPath,
    permissionsPath,
    chatPath,
    encryptedLlmPath,
    legacyLlmPath,
  }
}

async function createLegacyBackup(targetPath) {
  const zip = new JSZip()
  zip.file('manifest.json', JSON.stringify({
    format: 'nw-local-backup',
    version: 1,
    createdAt: Date.now(),
    appVersion: '4.4.0',
    includes: ['config'],
    apiKeysIncluded: false,
    skillCount: 0,
  }, null, 2))
  zip.file('config.json', JSON.stringify({
    app: { theme: 'light' },
    legacyBackup: { marker: 'restored-from-v1-installer-drill' },
  }, null, 2))
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  fs.writeFileSync(targetPath, await zip.generateAsync({ type: 'nodebuffer' }))
}

async function seedCurrentData(window) {
  return window.evaluate(async () => {
    const api = window.electronAPI
    const config = await api.config.set('schemaDrill.currentMarker', 'created-under-a')
    const permissions = await api.permissions.setActive('preset_standard')
    const conversation = await api.chat.createConversation({
      title: 'cross-schema installer drill conversation',
    })
    const llm = await api.llmConfig.upsert({
      provider: 'openai',
      apiKey: 'sk-current-drill',
      defaultModel: 'gpt-4o-mini',
      enabled: true,
    })
    return { config, permissions, conversation, llm }
  })
}

async function verifyMigrationAndRestore(window, legacyBackupPath) {
  return window.evaluate(async (backupPath) => {
    const api = window.electronAPI
    const runtime = await api.app.getRuntimeInfo()
    const marker = await api.config.get('schemaDrill.currentMarker')
    const theme = await api.config.get('app.theme')
    const activePermissions = await api.permissions.active()
    const conversations = await api.chat.conversations()
    const llm = await api.llmConfig.list()
    const restore = await api.backup.restore(backupPath)
    const restoredMarker = await api.config.get('legacyBackup.marker')

    return {
      persistence: runtime?.data?.persistence,
      marker: marker?.data,
      theme: theme?.data,
      activePermissionId: activePermissions?.data?.id,
      conversationTitles: (conversations?.data ?? []).map((item) => item.title),
      llmProviders: (llm?.data ?? []).map((item) => item.provider),
      restore,
      restoredMarker: restoredMarker?.data,
    }
  }, legacyBackupPath)
}

async function verifyFutureSchemaProtection(window) {
  return window.evaluate(async () => {
    const api = window.electronAPI
    const runtime = await api.app.getRuntimeInfo()
    const write = await api.config.set('app.theme', 'downgrade-attempt')
    return {
      status: runtime?.data?.persistence?.config?.status,
      sourceSchemaVersion: runtime?.data?.persistence?.config?.sourceSchemaVersion,
      write,
    }
  })
}

async function main() {
  assertFiles()
  assertNoExistingInstall()

  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(tempRoot, 'newworld-nsis-schema-')),
  )
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const userDataDir = path.join(root, 'user-data')
  const legacyBackupPath = path.join(root, 'legacy-v1-backup.zip')
  const result = {
    startedAt: new Date().toISOString(),
    sourceInstaller,
    targetInstaller,
    sourceInstallerSha256: sha256File(sourceInstaller),
    targetInstallerSha256: sha256File(targetInstaller),
    sourceVersion,
    targetVersion,
    installDir,
    userDataDir,
  }

  let installed = false
  let app = null

  try {
    await createLegacyBackup(legacyBackupPath)
    runInstaller('install A', sourceInstaller, installDir)
    installed = true

    let launched = await launch(path.join(installDir, executableName), userDataDir)
    app = launched.app
    assert((await readVersion(app)) === sourceVersion, 'installed A version mismatch')
    assert(
      path.resolve(await readUserDataPath(app)) === path.resolve(userDataDir),
      'A userData path mismatch',
    )
    const seeded = await seedCurrentData(launched.window)
    assert(seeded.config?.success === true, `config seed failed: ${JSON.stringify(seeded.config)}`)
    assert(seeded.permissions?.success === true, `permission seed failed: ${JSON.stringify(seeded.permissions)}`)
    assert(seeded.conversation?.success === true, `conversation seed failed: ${JSON.stringify(seeded.conversation)}`)
    assert(seeded.llm?.success === true, `llm seed failed: ${JSON.stringify(seeded.llm)}`)
    await app.close()
    app = null

    const legacyFiles = seedLegacySchema(userDataDir)

    runInstaller('overwrite install B', targetInstaller, installDir)
    launched = await launch(path.join(installDir, executableName), userDataDir)
    app = launched.app
    assert((await readVersion(app)) === targetVersion, 'upgraded B version mismatch')
    assert(
      path.resolve(await readUserDataPath(app)) === path.resolve(userDataDir),
      'B userData path mismatch',
    )

    const verified = await verifyMigrationAndRestore(launched.window, legacyBackupPath)
    assert(verified.persistence?.config?.status === 'migrated', 'config was not migrated')
    assert(verified.persistence?.permissions?.status === 'migrated', 'permissions were not migrated')
    assert(verified.persistence?.chat?.status === 'migrated', 'chat config was not migrated')
    assert(verified.persistence?.llm?.status === 'migrated', 'LLM config migration status is not observable')
    assert(verified.marker === 'created-under-a', 'current config content was lost')
    assert(verified.theme === 'light', 'legacy config theme was not restored')
    assert(
      verified.activePermissionId === 'preset_standard',
      `permission selection was not preserved: ${JSON.stringify(verified.activePermissionId)}`,
    )
    assert(
      verified.conversationTitles.includes('cross-schema installer drill conversation'),
      'conversation was not preserved across schema migration',
    )
    assert(verified.llmProviders.includes('openai'), 'legacy LLM config was not migrated')
    assert(verified.restore?.success === true, `v1 backup restore failed: ${JSON.stringify(verified.restore)}`)
    assert(verified.restore?.data?.manifest?.version === 1, 'v1 backup version mismatch')
    assert(
      verified.restoredMarker === 'restored-from-v1-installer-drill',
      'v1 backup content was not restored',
    )
    assert(
      typeof verified.restore?.data?.safetyBackupPath === 'string' &&
        fs.existsSync(verified.restore.data.safetyBackupPath),
      'restore safety backup is missing',
    )

    const migratedConfig = readJson(legacyFiles.configPath)
    const migratedPermissions = readJson(legacyFiles.permissionsPath)
    const migratedChat = readJson(legacyFiles.chatPath)
    assert(migratedConfig.schemaVersion === 2, 'config schemaVersion was not written')
    assert(migratedPermissions.schemaVersion === 2, 'permissions schemaVersion was not written')
    assert(migratedChat.schemaVersion === 2, 'chat schemaVersion was not written')
    assert(fs.existsSync(legacyFiles.encryptedLlmPath), 'legacy LLM plaintext was not encrypted')
    assert(!fs.existsSync(legacyFiles.legacyLlmPath), 'legacy LLM plaintext was not removed')

    await app.close()
    app = null

    const futureConfig = {
      schemaVersion: 99,
      app: { theme: 'future-theme' },
      futureOnly: { marker: 'must-not-be-downgraded' },
    }
    writeJson(legacyFiles.configPath, futureConfig)
    const futureOriginal = fs.readFileSync(legacyFiles.configPath)

    launched = await launch(path.join(installDir, executableName), userDataDir)
    app = launched.app
    const protectedResult = await verifyFutureSchemaProtection(launched.window)
    assert(protectedResult.status === 'protected', 'future schema was not protected')
    assert(protectedResult.sourceSchemaVersion === 99, 'future schema version was not reported')
    assert(protectedResult.write?.success === false, 'future schema write was not rejected')
    assert(
      String(protectedResult.write?.error ?? '').includes('更高版本'),
      `future schema rejection reason missing: ${JSON.stringify(protectedResult.write)}`,
    )
    assert(
      fs.readFileSync(legacyFiles.configPath).equals(futureOriginal),
      'future schema file was overwritten',
    )

    await app.close()
    app = null

    const uninstallResult = uninstall(installDir)
    installed = false
    assert(!fs.existsSync(installDir), 'install directory remains after uninstall')
    assert(fs.existsSync(legacyFiles.configPath), 'config removed by uninstall')
    assert(fs.existsSync(legacyFiles.encryptedLlmPath), 'encrypted LLM config removed by uninstall')
    assert(fs.existsSync(verified.restore.data.safetyBackupPath), 'backup removed by uninstall')

    result.migration = {
      sourceSchema: 1,
      targetSchema: 2,
      configStatus: verified.persistence.config.status,
      permissionsStatus: verified.persistence.permissions.status,
      chatStatus: verified.persistence.chat.status,
      llmStatus: verified.persistence.llm.status,
      configContentPreserved: verified.marker === 'created-under-a',
      permissionSelectionPreserved: verified.activePermissionId === 'preset_standard',
      conversationPreserved: true,
      llmMigratedToEncryptedStore: true,
    }
    result.backupRestore = {
      backupVersion: verified.restore.data.manifest.version,
      restoredMarker: verified.restoredMarker,
      safetyBackupPath: verified.restore.data.safetyBackupPath,
    }
    result.futureSchema = {
      status: protectedResult.status,
      sourceSchemaVersion: protectedResult.sourceSchemaVersion,
      writeRejected: protectedResult.write.success === false,
      fileUnchanged: true,
    }
    result.uninstall = {
      installDirectoryRemoved: true,
      installedFileCount: uninstallResult.installedFileCount,
      userDataPreserved: true,
      backupPreserved: true,
    }
    result.status = 'passed'
    result.finishedAt = new Date().toISOString()

    const logDir = path.join(repoRoot, '.tmp-build-logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'nsis-cross-schema-drill.json')
    fs.writeFileSync(logPath, JSON.stringify(result, null, 2), 'utf8')
    console.log(JSON.stringify({ ...result, logPath }, null, 2))
  } finally {
    await app?.close().catch(() => {})
    if (installed && fs.existsSync(path.join(installDir, uninstallerName))) {
      try {
        uninstall(installDir, { requireDirectoryRemoval: false })
      } catch (error) {
        console.error(`[nsis-schema-drill] cleanup uninstall failed: ${String(error)}`)
      }
    }
    assert(isUnder(tempRoot, root), `refusing to clean unsafe path: ${root}`)
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`[nsis-schema-drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  process.exitCode = 1
})
