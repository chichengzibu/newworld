// @vitest-environment node
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  E2E_UPDATE_CRASH_MARKER,
  shouldInjectE2EUpdateCrash,
} from '../../electron/core/E2EUpdateCrash'

describe('shouldInjectE2EUpdateCrash', () => {
  let root: string | null = null

  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
  })

  function userDataWithMarker(value: unknown): string {
    root = fs.mkdtempSync(path.join(tmpdir(), 'nw-e2e-update-crash-'))
    fs.writeFileSync(path.join(root, E2E_UPDATE_CRASH_MARKER), JSON.stringify(value))
    return root
  }

  it('injects only when E2E is enabled and the target version matches', () => {
    const userDataDir = userDataWithMarker({ targetVersion: '4.5.1-drill.2' })

    expect(shouldInjectE2EUpdateCrash({
      enabled: true,
      currentVersion: '4.5.1-drill.2',
      userDataDir,
    })).toBe(true)
    expect(shouldInjectE2EUpdateCrash({
      enabled: false,
      currentVersion: '4.5.1-drill.2',
      userDataDir,
    })).toBe(false)
    expect(shouldInjectE2EUpdateCrash({
      enabled: true,
      currentVersion: '4.5.0-alpha',
      userDataDir,
    })).toBe(false)
  })

  it('ignores missing or malformed markers', () => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'nw-e2e-update-crash-'))
    expect(shouldInjectE2EUpdateCrash({
      enabled: true,
      currentVersion: '4.5.1-drill.2',
      userDataDir: root,
    })).toBe(false)

    fs.writeFileSync(path.join(root, E2E_UPDATE_CRASH_MARKER), '{')
    expect(shouldInjectE2EUpdateCrash({
      enabled: true,
      currentVersion: '4.5.1-drill.2',
      userDataDir: root,
    })).toBe(false)
  })
})
