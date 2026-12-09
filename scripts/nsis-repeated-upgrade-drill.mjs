#!/usr/bin/env node
/**
 * Repeated NSIS upgrade drill:
 * install A -> for each round: verify B -> install A -> repeat -> uninstall.
 *
 * This is intentionally separate from the one-round lifecycle drill. A public
 * beta needs evidence that the same profile survives repeated upgrade and
 * downgrade transitions, not just one A -> B -> uninstall pass.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  executableName,
  findNewWorldShortcuts,
  findRegisteredInstall,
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
  assert,
  assertFiles,
  assertNoExistingInstall,
} from './nsis-installer-lifecycle-drill.mjs'

const DEFAULT_ROUNDS = 3
const MIN_ROUNDS = 1
const MAX_ROUNDS = 5
const outputPath = path.join(repoRoot, '.tmp-build-logs', 'nsis-repeated-upgrade.json')

function parseRounds() {
  const raw = process.env.NW_DRILL_ROUNDS ?? String(DEFAULT_ROUNDS)
  const rounds = Number(raw)
  assert(
    Number.isInteger(rounds) && rounds >= MIN_ROUNDS && rounds <= MAX_ROUNDS,
    `NW_DRILL_ROUNDS must be an integer between ${MIN_ROUNDS} and ${MAX_ROUNDS}`,
  )
  return rounds
}

export function buildTransitionSequence(rounds) {
  assert(Number.isInteger(rounds) && rounds >= MIN_ROUNDS, 'rounds must be a positive integer')
  return Array.from({ length: rounds }, (_, index) => [
    { round: index + 1, version: targetVersion, installer: targetInstaller },
    { round: index + 1, version: sourceVersion, installer: sourceInstaller },
  ]).flat()
}

async function seedStage(window, stageId, { createBackup = false } = {}) {
  return window.evaluate(async ({ stageId: id, createBackup: shouldCreateBackup }) => {
    const api = window.electronAPI
    const marker = await api.config.set(`installerRepeat.${id}`, 'survives-repeated-upgrade')
    const conversation = await api.chat.createConversation({
      title: `Repeated upgrade ${id}`,
    })
    const backup = shouldCreateBackup
      ? await api.backup.create({ includeApiKeys: false })
      : null
    const backups = await api.backup.list()
    return { marker, conversation, backup, backups }
  }, { stageId, createBackup })
}

async function verifyProfile(window, expectedStages) {
  return window.evaluate(async ({ expectedStages: stages }) => {
    const api = window.electronAPI
    const markers = {}
    for (const stage of stages) {
      markers[stage] = await api.config.get(`installerRepeat.${stage}`)
    }
    const conversations = await api.chat.conversations()
    const backups = await api.backup.list()
    return { markers, conversations, backups }
  }, { expectedStages })
}

function assertProfileIntegrity(profile, expectedStages, backupPath, label) {
  for (const stage of expectedStages) {
    const marker = profile.markers[stage]
    assert(marker?.success === true, `${label}: marker ${stage} read failed: ${JSON.stringify(marker)}`)
    assert(marker.data === 'survives-repeated-upgrade', `${label}: marker ${stage} was lost`)
  }

  const conversations = profile.conversations?.data
  assert(Array.isArray(conversations), `${label}: conversation list is invalid`)
  for (const stage of expectedStages) {
    assert(
      conversations.some((conversation) => conversation.title === `Repeated upgrade ${stage}`),
      `${label}: conversation for ${stage} was lost`,
    )
  }

  const backups = profile.backups?.data
  assert(Array.isArray(backups), `${label}: backup list is invalid`)
  if (backupPath) {
    assert(
      backups.some((backup) => backup.filePath === backupPath),
      `${label}: original backup was lost`,
    )
    assert(fs.existsSync(backupPath), `${label}: original backup file no longer exists`)
  }
}

async function launchAndVerify(executablePath, userDataDir, expectedVersion, expectedStages, backupPath, label) {
  const startedAt = Date.now()
  const running = await launch(executablePath, userDataDir)
  try {
    const version = await readVersion(running.app)
    assert(version === expectedVersion, `${label}: expected ${expectedVersion}, got ${version}`)
    const actualUserData = path.resolve(await readUserDataPath(running.app))
    assert(actualUserData === path.resolve(userDataDir), `${label}: userData path mismatch`)
    const profile = await verifyProfile(running.window, expectedStages)
    assertProfileIntegrity(profile, expectedStages, backupPath, label)
    return {
      version,
      userDataDir: actualUserData,
      verifiedStages: [...expectedStages],
      conversationCount: profile.conversations.data.length,
      backupCount: profile.backups.data.length,
      durationMs: Date.now() - startedAt,
      window: running.window,
      app: running.app,
    }
  } catch (error) {
    await running.app.close().catch(() => {})
    throw error
  }
}

function writeEvidence(result) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2), 'utf8')
}

function removeTreeWithRetry(targetPath, timeoutMs = 60_000) {
  const startedAt = Date.now()
  let lastError
  while (Date.now() - startedAt < timeoutMs) {
    try {
      fs.rmSync(targetPath, { recursive: true, force: true })
      return
    } catch (error) {
      lastError = error
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error?.code)) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    }
  }
  throw lastError
}

async function main() {
  assertFiles()
  assertNoExistingInstall()
  const rounds = parseRounds()
  const transitions = buildTransitionSequence(rounds)
  const tempRoot = getDrillTempRoot()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot, 'newworld-nsis-repeat-')))
  assert(isUnder(tempRoot, root), `unsafe drill root: ${root}`)

  const installDir = path.join(root, 'install')
  const userDataDir = path.join(root, 'user-data')
  const result = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    sourceInstaller,
    targetInstaller,
    sourceInstallerSha256: sha256File(sourceInstaller),
    targetInstallerSha256: sha256File(targetInstaller),
    sourceVersion,
    targetVersion,
    rounds,
    installDir,
    userDataDir,
    transitions: [],
    launches: [],
    status: 'running',
  }
  let installed = false
  let running = null
  let backupPath = null

  try {
    runInstaller('install initial A', sourceInstaller, installDir)
    installed = true

    const initial = await launchAndVerify(
      path.join(installDir, executableName),
      userDataDir,
      sourceVersion,
      [],
      '',
      'initial A',
    )
    running = initial.app
    const seeded = await seedStage(initial.window, 'round0-initial', { createBackup: true })
    assert(seeded.marker?.success === true, `initial marker seed failed: ${JSON.stringify(seeded.marker)}`)
    assert(seeded.conversation?.success === true, `initial conversation seed failed: ${JSON.stringify(seeded.conversation)}`)
    assert(seeded.backup?.success === true, `initial backup create failed: ${JSON.stringify(seeded.backup)}`)
    assert(Array.isArray(seeded.backups?.data), 'initial backup list is invalid')
    assert(seeded.backups.data.length > 0, 'initial profile has no backup')
    backupPath = seeded.backups.data[0].filePath
    assert(typeof backupPath === 'string' && fs.existsSync(backupPath), 'initial backup file missing')
    result.launches.push({
      label: 'initial A',
      version: initial.version,
      durationMs: initial.durationMs,
      verifiedStages: 0,
    })
    await running.close()
    running = null

    const expectedStages = ['round0-initial']
    for (const [index, transition] of transitions.entries()) {
      const label = `round ${transition.round} ${transition.version === sourceVersion ? 'A' : 'B'}`
      const transitionStartedAt = Date.now()
      runInstaller(`overwrite ${label}`, transition.installer, installDir)
      const current = await launchAndVerify(
        path.join(installDir, executableName),
        userDataDir,
        transition.version,
        expectedStages,
        backupPath,
        label,
      )
      running = current.app

      const stageId = `round${transition.round}-${transition.version === sourceVersion ? 'a' : 'b'}`
      const seededStage = await seedStage(current.window, stageId)
      assert(seededStage.marker?.success === true, `${label}: stage marker seed failed`)
      assert(seededStage.conversation?.success === true, `${label}: stage conversation seed failed`)
      expectedStages.push(stageId)

      result.transitions.push({
        index: index + 1,
        round: transition.round,
        fromVersion: index === 0 ? sourceVersion : transitions[index - 1].version,
        toVersion: transition.version,
        installer: transition.installer,
        verifiedStages: [...expectedStages],
        conversationCount: current.conversationCount,
        backupCount: current.backupCount,
        durationMs: Date.now() - transitionStartedAt,
        status: 'passed',
      })
      result.launches.push({
        label,
        version: current.version,
        durationMs: current.durationMs,
        verifiedStages: expectedStages.length,
      })
      await running.close()
      running = null

      const afterClose = await launchAndVerify(
        path.join(installDir, executableName),
        userDataDir,
        transition.version,
        expectedStages,
        backupPath,
        `${label} restart`,
      )
      running = afterClose.app
      await running.close()
      running = null
    }

    const uninstallResult = uninstall(installDir)
    installed = false
    assert(!fs.existsSync(installDir), 'install directory remains after repeated upgrade drill')
    assert(fs.existsSync(path.join(userDataDir, 'config.json')), 'config removed by uninstall')
    assert(fs.existsSync(backupPath), 'backup removed by uninstall')
    assert(!findRegisteredInstall(), 'uninstall registration remains')
    assert(findNewWorldShortcuts().length === 0, 'shortcut remains after uninstall')

    result.uninstall = {
      installedFileCount: uninstallResult.installedFileCount,
      installDirectoryRemoved: true,
      userDataPreserved: true,
      backupPreserved: true,
      registrationRemoved: true,
      shortcutsRemoved: true,
    }
    result.summary = {
      rounds,
      transitions: result.transitions.length,
      verifiedStages: expectedStages.length,
      failedTransitions: 0,
      dataLosses: 0,
    }
    result.status = 'passed'
  } catch (error) {
    result.status = 'failed'
    result.failure = error instanceof Error ? error.stack ?? error.message : String(error)
  } finally {
    await running?.close().catch(() => {})
    if (installed && fs.existsSync(path.join(installDir, 'Uninstall New World.exe'))) {
      try {
        uninstall(installDir, { requireDirectoryRemoval: false })
      } catch (error) {
        result.cleanupFailure = String(error)
      }
    }
    result.finishedAt = new Date().toISOString()
    writeEvidence(result)
    assert(isUnder(tempRoot, root), `refusing to clean unsafe path: ${root}`)
    try {
      removeTreeWithRetry(root)
    } catch (error) {
      result.cleanupFailure = [result.cleanupFailure, String(error)].filter(Boolean).join('; ')
      writeEvidence(result)
    }
  }

  console.log(JSON.stringify({ ...result, evidence: outputPath }, null, 2))
  assert(result.status === 'passed', result.failure ?? 'repeated upgrade drill failed')
}

main().catch((error) => {
  console.error(`[nsis-repeat] FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  process.exitCode = 1
})
