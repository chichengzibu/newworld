// @vitest-environment node

import { beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'
import { ConfigStore } from '../../electron/core/ConfigStore'
import { McpConfigStore } from '../../electron/mcp/McpConfigStore'

const STORE_PATH = path.join(TEST_USER_DATA, 'mcp-config.json.enc')
const CONFIG_PATH = path.join(TEST_USER_DATA, 'config.json')

function resetSingletons(): void {
  ;(ConfigStore as unknown as { instance: ConfigStore | null }).instance = null
  ;(McpConfigStore as unknown as { instance: McpConfigStore | null }).instance = null
}

beforeEach(() => {
  resetSingletons()
  fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
  fs.mkdirSync(TEST_USER_DATA, { recursive: true })
})

describe('McpConfigStore', () => {
  it('encrypts HTTP headers on disk and survives restart', () => {
    const store = McpConfigStore.getInstance()
    store.add({
      name: 'remote',
      transport: 'http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer mcp-secret-token' },
      enabled: true,
    })

    expect(fs.existsSync(STORE_PATH)).toBe(true)
    const raw = fs.readFileSync(STORE_PATH).toString('utf-8')
    expect(raw).not.toContain('mcp-secret-token')
    expect(raw).not.toContain('Authorization')

    resetSingletons()
    const reloaded = McpConfigStore.getInstance()
    expect(reloaded.list()).toHaveLength(1)
    expect(reloaded.list()[0].headers?.Authorization).toBe('Bearer mcp-secret-token')
  })

  it('migrates legacy plaintext config only after encrypted write', () => {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      mcp: {
        servers: [{
          name: 'legacy',
          transport: 'stdio',
          command: 'node',
          args: ['server.mjs'],
          enabled: true,
        }],
      },
    }, null, 2))
    resetSingletons()

    const migrated = McpConfigStore.getInstance()
    expect(migrated.list().map(server => server.name)).toEqual(['legacy'])
    expect(migrated.getPersistenceHealth()?.status).toBe('migrated')
    expect(migrated.getPersistenceHealth()?.sourceSchemaVersion).toBe(1)
    expect(fs.existsSync(STORE_PATH)).toBe(true)

    const plain = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
    expect(plain.mcp?.servers).toBeUndefined()
  })

  it('invalid plaintext config is protected instead of crashing or overwriting', () => {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      mcp: {
        servers: [{ name: 'broken', transport: 'bogus' }],
      },
    }, null, 2))
    resetSingletons()

    const store = McpConfigStore.getInstance()
    expect(store.list()).toEqual([])
    expect(store.getPersistenceHealth()?.status).toBe('protected')
    expect(() => store.add({
      name: 'replacement',
      transport: 'stdio',
      command: 'node',
      enabled: true,
    })).toThrow('保护')

    const plain = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
    expect(plain.mcp?.servers).toEqual([{ name: 'broken', transport: 'bogus' }])
  })

  it('quarantines one invalid server while keeping healthy siblings available', () => {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      mcp: {
        servers: [
          {
            name: 'healthy',
            transport: 'stdio',
            command: process.execPath,
            args: ['healthy.mjs'],
            enabled: true,
          },
          { name: 'broken', transport: 'bogus' },
          { name: 'also-healthy', transport: 'http', url: 'https://example.test/mcp' },
        ],
      },
    }, null, 2))
    resetSingletons()

    const store = McpConfigStore.getInstance()
    expect(store.list().map(server => server.name)).toEqual(['healthy', 'also-healthy'])
    expect(store.getPersistenceHealth()).toMatchObject({
      status: 'protected',
      error: expect.stringContaining('broken'),
    })
    expect(fs.existsSync(STORE_PATH)).toBe(false)

    const plain = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
    expect(plain.mcp?.servers).toHaveLength(3)
    expect(() => store.add({
      name: 'blocked-write',
      transport: 'stdio',
      command: 'node',
      enabled: true,
    })).toThrow('保护')
  })

  it('updates, toggles, and removes servers durably', () => {
    const store = McpConfigStore.getInstance()
    store.add({ name: 'local', transport: 'stdio', command: 'node', enabled: false })
    store.update('local', { args: ['--version'] })
    store.setEnabled('local', true)

    resetSingletons()
    const reloaded = McpConfigStore.getInstance()
    expect(reloaded.list()[0]).toMatchObject({
      name: 'local',
      args: ['--version'],
      enabled: true,
    })
    expect(reloaded.remove('local')).toBe(true)
    expect(reloaded.list()).toEqual([])
  })
})
