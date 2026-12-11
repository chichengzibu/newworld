import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

describe('EmbeddingConfigStore', () => {
  it('migrates a legacy plaintext key into safeStorage and scrubs config.json', async () => {
    const { ConfigStore } = await import('../../electron/core/ConfigStore')
    ;(ConfigStore as unknown as { instance: unknown }).instance = undefined
    const config = ConfigStore.getInstance()
    config.set('hermes.embedding', {
      provider: 'openai',
      apiKey: 'sk-legacy-embedding-secret',
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-v1',
    })

    const legacyRaw = fs.readFileSync(path.join(TEST_USER_DATA, 'config.json'), 'utf-8')
    expect(legacyRaw).toContain('sk-legacy-embedding-secret')

    const { EmbeddingConfigStore } = await import('../../electron/hermes/EmbeddingConfigStore')
    ;(EmbeddingConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = EmbeddingConfigStore.getInstance()

    expect(store.get()).toEqual({
      provider: 'openai',
      apiKey: 'sk-legacy-embedding-secret',
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-v1',
    })

    const encryptedPath = path.join(TEST_USER_DATA, 'embedding-config.json.enc')
    expect(fs.existsSync(encryptedPath)).toBe(true)
    expect(fs.readFileSync(encryptedPath, 'utf-8')).not.toContain('sk-legacy-embedding-secret')

    const scrubbedRaw = fs.readFileSync(path.join(TEST_USER_DATA, 'config.json'), 'utf-8')
    expect(scrubbedRaw).not.toContain('sk-legacy-embedding-secret')
    expect(config.get('hermes.embedding')).toEqual({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-v1',
    })
  })
})
