#!/usr/bin/env node
/**
 * Build the test-only B installer used by update/rollback drills.
 *
 * The production installer remains untouched. B differs only by:
 * - extraMetadata version 4.5.1-drill.2
 * - a test-only NSIS include that propagates the drill userData directory
 *
 * Rebuilding here prevents a stale B artifact from silently invalidating the
 * rollback evidence.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileWindowsJobRunner } from './build-win-job-runner.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DRILL_B_VERSION = '4.5.1-drill.2'
export const DRILL_B_DIR = process.env.NW_INSTALLER_DRILL_B_DIR
  ? path.resolve(ROOT, process.env.NW_INSTALLER_DRILL_B_DIR)
  : path.join(ROOT, 'release-installer-drill-b')
export const DRILL_B_INSTALLER = path.join(
  DRILL_B_DIR,
  `NewWorld-${DRILL_B_VERSION}-Setup.exe`,
)

export function buildInstallerDrillB(options = {}) {
  const {
    platform = process.platform,
    timeoutMs = 600_000,
  } = options
  if (platform !== 'win32') {
    throw new Error('The B installer drill is Windows-only')
  }
  const runner = path.join(ROOT, 'resources', 'win-job-runner.exe')
  if (!fs.existsSync(runner)) compileWindowsJobRunner()
  const cli = path.join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  const include = path.join(ROOT, 'scripts', 'nsis-installer-e2e.nsh')
  if (!fs.existsSync(cli)) throw new Error(`electron-builder CLI missing: ${cli}`)
  if (!fs.existsSync(include)) throw new Error(`drill NSIS include missing: ${include}`)

  const result = spawnSync(
    process.execPath,
    [
      cli,
      '--win',
      'nsis',
      '--x64',
      '--publish=never',
      `-c.directories.output=${DRILL_B_DIR}`,
      `-c.extraMetadata.version=${DRILL_B_VERSION}`,
      `-c.nsis.include=${include}`,
      `-c.electronDist=${path.join(ROOT, 'node_modules', 'electron', 'dist')}`,
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `electron-builder B failed (${result.status}): ` +
      `${(result.stderr || result.stdout || '').slice(-8000)}`,
    )
  }
  if (!fs.existsSync(DRILL_B_INSTALLER)) {
    throw new Error(`B installer was not created: ${DRILL_B_INSTALLER}`)
  }
  return {
    installer: DRILL_B_INSTALLER,
    bytes: fs.statSync(DRILL_B_INSTALLER).size,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const built = buildInstallerDrillB()
    console.log(JSON.stringify({
      ...built,
      installer: path.relative(ROOT, built.installer),
    }))
  } catch (error) {
    console.error(`[build-drill-b] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
