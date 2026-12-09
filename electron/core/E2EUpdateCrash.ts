import * as fs from 'node:fs'
import * as path from 'node:path'

export const E2E_UPDATE_CRASH_MARKER = 'e2e-update-crash.json'

interface E2EUpdateCrashMarker {
  targetVersion: string
}

export interface E2EUpdateCrashOptions {
  enabled: boolean
  currentVersion: string
  userDataDir: string
}

/**
 * Test-only crash injection for the packaged update rollback drill.
 * It requires both NW_E2E=1 and a marker inside the active user-data dir.
 */
export function shouldInjectE2EUpdateCrash(options: E2EUpdateCrashOptions): boolean {
  if (!options.enabled || !options.currentVersion || !options.userDataDir) return false
  try {
    const markerPath = path.join(options.userDataDir, E2E_UPDATE_CRASH_MARKER)
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<E2EUpdateCrashMarker>
    const targetVersion = typeof parsed.targetVersion === 'string'
      ? parsed.targetVersion.trim()
      : ''
    return Boolean(targetVersion && targetVersion === options.currentVersion)
  } catch {
    return false
  }
}
