import { describe, it, expect, vi, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { safeStorage } from 'electron'
import {
  readSecureJson,
  writeSecureJson,
  healthForSecureRead,
  isSecureStorageAvailable,
  SECURE_STORE_SCHEMA_VERSION,
} from '../../electron/core/secureJsonStore'

const SCHEMA = SECURE_STORE_SCHEMA_VERSION

function makeTmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secjson-'))
  return path.join(dir, 'store.json.enc')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('secureJsonStore', () => {
  it('reports secure storage availability from safeStorage', () => {
    expect(isSecureStorageAvailable()).toBe(true)
  })

  it('returns missing for a file that does not exist', () => {
    const result = readSecureJson(makeTmpFile(), SCHEMA, 'items')
    expect(result).toEqual({ kind: 'missing' })
  })

  it('round-trips items through encrypted write and read', () => {
    const file = makeTmpFile()
    const items = [{ id: 'a', token: 'secret-token' }, { id: 'b' }]
    writeSecureJson(file, SCHEMA, 'items', items)

    const raw = fs.readFileSync(file)
    expect(raw.toString('utf-8')).not.toContain('secret-token')

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('loaded')
    expect(result.value).toEqual(items)
    expect(result.sourceSchemaVersion).toBe(SCHEMA)
    expect(result.preservedPath).toBeUndefined()
  })

  it('migrates an unencrypted legacy payload when decryption fails', () => {
    const file = makeTmpFile()
    // Plaintext JSON on disk with a safeStorage decrypt failure (older builds
    // could write plaintext when OS secure storage was unavailable). The
    // reader must fall back to plaintext migration instead of discarding it.
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: SCHEMA, items: [{ id: 'x' }] }), 'utf-8')
    vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => {
      throw new Error('The operation failed or the data is corrupt.')
    })

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('plaintext-legacy')
    expect(result.value).toEqual([{ id: 'x' }])
  })

  it('treats a decryptable legacy array as schema v1 legacy', () => {
    const file = makeTmpFile()
    fs.writeFileSync(file, 'opaque', 'utf-8')
    vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => JSON.stringify([{ id: 'v1' }]))

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('legacy')
    expect(result.sourceSchemaVersion).toBe(1)
    expect(result.value).toEqual([{ id: 'v1' }])
  })

  it('flags future schema data as protected and preserves the original', () => {
    const file = makeTmpFile()
    fs.writeFileSync(file, 'opaque', 'utf-8')
    vi.spyOn(safeStorage, 'decryptString').mockImplementation(() =>
      JSON.stringify({ schemaVersion: SCHEMA + 7, items: [{ id: 'future' }] }),
    )

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('future-schema')
    expect(result.sourceSchemaVersion).toBe(SCHEMA + 7)
    expect(result.preservedPath).toBeDefined()
    expect(fs.existsSync(result.preservedPath as string)).toBe(true)
    expect(fs.existsSync(file)).toBe(true)

    const health = healthForSecureRead(file, SCHEMA, result)
    expect(health.status).toBe('protected')
  })

  it('preserves and reports corrupt data that parses as neither ciphertext nor JSON', () => {
    const file = makeTmpFile()
    fs.writeFileSync(file, Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]))

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('corrupt')
    expect(result.preservedPath).toBeDefined()
    expect(fs.existsSync(result.preservedPath as string)).toBe(true)
    // Corrupt preservation copies rather than moves, so the original stays.
    expect(fs.existsSync(file)).toBe(true)

    const health = healthForSecureRead(file, SCHEMA, result)
    expect(health.status).toBe('recovered')
  })

  it('rejects an illegal schemaVersion as corrupt', () => {
    const file = makeTmpFile()
    fs.writeFileSync(file, 'opaque', 'utf-8')
    vi.spyOn(safeStorage, 'decryptString').mockImplementation(() =>
      JSON.stringify({ schemaVersion: 'two', items: [] }),
    )
    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('corrupt')
  })

  it('writes plaintext when secure storage is unavailable and reads it back', () => {
    const file = makeTmpFile()
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false)

    writeSecureJson(file, SCHEMA, 'items', [{ id: 'plain' }])
    const raw = fs.readFileSync(file, 'utf-8')
    expect(raw).toContain('"schemaVersion"')

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('plaintext-legacy')
    expect(result.value).toEqual([{ id: 'plain' }])
  })

  it('reports unreadable plaintext when secure storage is unavailable and content is garbage', () => {
    const file = makeTmpFile()
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false)
    fs.writeFileSync(file, 'not json at all', 'utf-8')

    const result = readSecureJson(file, SCHEMA, 'items')
    expect(result.kind).toBe('unreadable')
    const health = healthForSecureRead(file, SCHEMA, result)
    expect(health.status).toBe('protected')
  })

  it('maps health statuses for healthy and migrated reads', () => {
    const file = makeTmpFile()
    writeSecureJson(file, SCHEMA, 'items', [{ id: 'h' }])
    const healthy = healthForSecureRead(file, SCHEMA, readSecureJson(file, SCHEMA, 'items'))
    expect(healthy.status).toBe('healthy')

    const legacyFile = makeTmpFile()
    fs.writeFileSync(legacyFile, 'opaque', 'utf-8')
    vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => JSON.stringify([{ id: 'l' }]))
    const migrated = healthForSecureRead(legacyFile, SCHEMA, readSecureJson(legacyFile, SCHEMA, 'items'))
    expect(migrated.status).toBe('migrated')
  })
})