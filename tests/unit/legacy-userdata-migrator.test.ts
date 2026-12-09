// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import {
  LEGACY_USER_DATA_DIR_NAME,
  USER_DATA_MIGRATION_MARKER,
  migrateLegacyUserData,
} from '../../electron/core/LegacyUserDataMigrator'

const roots: string[] = []

function fixture(now = new Date('2026-12-03T12:00:00.000Z')) {
  const appDataDir = fs.mkdtempSync(path.join(tmpdir(), 'nw-legacy-userdata-'))
  roots.push(appDataDir)
  const legacyDir = path.join(appDataDir, LEGACY_USER_DATA_DIR_NAME)
  const currentDir = path.join(appDataDir, 'new-world')
  fs.mkdirSync(legacyDir, { recursive: true })
  return {
    appDataDir,
    legacyDir,
    currentDir,
    run: (explicitUserDataDir = false) => migrateLegacyUserData({
      appDataDir,
      currentUserDataDir: currentDir,
      explicitUserDataDir,
      now: () => now,
    }),
  }
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8')
}

function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()
    if (root) fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('LegacyUserDataMigrator', () => {
  it('keeps the historical NSIS upgrade GUID while using the new application id', () => {
    const builderConfig = fs.readFileSync(
      path.join(process.cwd(), 'electron-builder.json5'),
      'utf-8',
    )

    expect(builderConfig).toContain('"appId": "com.newworld.nw"')
    expect(builderConfig).toContain('"guid": "eb1586ad-eda6-53b3-85c2-279d3680a81a"')
  })

  it('copies a legacy-only profile before the new app initializes', () => {
    const ctx = fixture()
    writeJson(path.join(ctx.legacyDir, 'config.json'), { marker: 'legacy', firstRun: false })
    writeJson(path.join(ctx.legacyDir, 'chat.json'), {
      conversations: [{ id: 'legacy-chat', title: 'Old session' }],
    })
    fs.mkdirSync(path.join(ctx.legacyDir, 'hermes-learning'), { recursive: true })
    fs.writeFileSync(path.join(ctx.legacyDir, 'hermes-learning', 'observations.json'), '[]\n')

    const result = ctx.run()

    expect(result.status).toBe('migrated')
    expect(readJson(path.join(ctx.currentDir, 'config.json')).marker).toBe('legacy')
    expect(readJson(path.join(ctx.currentDir, 'chat.json')).conversations).toHaveLength(1)
    expect(fs.existsSync(path.join(ctx.currentDir, 'hermes-learning', 'observations.json'))).toBe(true)
    expect(fs.existsSync(path.join(ctx.legacyDir, 'config.json'))).toBe(true)
    expect(readJson(path.join(ctx.currentDir, USER_DATA_MIGRATION_MARKER)).status).toBe('complete')
  })

  it('keeps current files, copies missing data, and preserves legacy conflicts', () => {
    const ctx = fixture()
    writeJson(path.join(ctx.legacyDir, 'config.json'), { marker: 'legacy', oldOnly: true })
    writeJson(path.join(ctx.legacyDir, 'models.json'), { models: [{ id: 'legacy-model' }] })
    writeJson(path.join(ctx.currentDir, 'config.json'), { marker: 'current' })

    const result = ctx.run()

    expect(result.status).toBe('merged')
    const currentConfig = readJson(path.join(ctx.currentDir, 'config.json'))
    expect(currentConfig.marker).toBe('current')
    expect(currentConfig.oldOnly).toBe(true)
    expect(fs.existsSync(path.join(ctx.currentDir, 'models.json'))).toBe(true)
    const conflicts = readJson(path.join(result.backupDir!, 'conflicts.json'))
    expect(conflicts.conflicts).toContain('config.json')
    expect(fs.existsSync(path.join(result.backupDir!, 'target', 'config.json'))).toBe(true)
  })

  it('merges legacy conversations into an existing profile without duplicates', () => {
    const ctx = fixture()
    writeJson(path.join(ctx.legacyDir, 'chat.json'), {
      version: 2,
      settings: { temperature: 0.2, theme: 'legacy' },
      conversations: [
        { id: 'same', title: 'Old copy' },
        { id: 'legacy-only', title: 'Legacy session' },
      ],
    })
    writeJson(path.join(ctx.currentDir, 'chat.json'), {
      version: 3,
      schemaVersion: 2,
      settings: { theme: 'current' },
      conversations: [
        { id: 'same', title: 'Current copy' },
        { id: 'current-only', title: 'Current session' },
      ],
    })

    const result = ctx.run()
    const merged = readJson(path.join(ctx.currentDir, 'chat.json'))
    const conversations = merged.conversations as Array<{ id: string; title: string }>

    expect(result.status).toBe('merged')
    expect(conversations.map(item => item.id)).toEqual([
      'same',
      'current-only',
      'legacy-only',
    ])
    expect(conversations[0].title).toBe('Current copy')
    expect(merged.settings).toMatchObject({ theme: 'current', temperature: 0.2 })
  })

  it('is idempotent and does not recopy after the completion marker exists', () => {
    const ctx = fixture()
    fs.writeFileSync(path.join(ctx.legacyDir, 'one.txt'), 'one')
    expect(ctx.run().status).toBe('migrated')
    fs.writeFileSync(path.join(ctx.legacyDir, 'two.txt'), 'two')

    const second = ctx.run()

    expect(second.status).toBe('already-migrated')
    expect(fs.existsSync(path.join(ctx.currentDir, 'two.txt'))).toBe(false)
  })

  it('does not touch explicit test profiles or skip excluded caches', () => {
    const ctx = fixture()
    fs.writeFileSync(path.join(ctx.legacyDir, 'config.json'), '{}\n')
    fs.mkdirSync(path.join(ctx.legacyDir, 'Cache'), { recursive: true })
    fs.writeFileSync(path.join(ctx.legacyDir, 'Cache', 'blob.bin'), 'cache')

    expect(ctx.run(true).status).toBe('skipped-explicit-user-data')
    expect(fs.existsSync(ctx.currentDir)).toBe(false)

    const result = ctx.run()
    expect(result.status).toBe('migrated')
    expect(fs.existsSync(path.join(ctx.currentDir, 'config.json'))).toBe(true)
    expect(fs.existsSync(path.join(ctx.currentDir, 'Cache'))).toBe(false)
  })

  it('falls back to the legacy profile when migration cannot complete', () => {
    const ctx = fixture()
    writeJson(path.join(ctx.legacyDir, 'config.json'), { marker: 'legacy' })
    const targetFile = path.join(ctx.appDataDir, 'new-world');
    fs.writeFileSync(targetFile, 'not a directory')

    const result = ctx.run()

    expect(result.status).toBe('failed')
    expect(result.fallbackUserDataDir).toBe(ctx.legacyDir)
    expect(fs.existsSync(path.join(ctx.legacyDir, 'config.json'))).toBe(true)
  })
})
