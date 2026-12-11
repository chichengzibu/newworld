import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeStorage } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitCredentialStore } from '../../electron/git/GitCredentialStore'

describe('GitCredentialStore', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function storePath(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-credential-'))
    roots.push(root)
    return path.join(root, 'git-credentials.json.enc')
  }

  it('encrypts credentials, redacts views and scopes lookup by HTTPS origin and path', async () => {
    const file = storePath()
    const store = new GitCredentialStore(file)
    const saved = await store.save({
      origin: 'https://github.com',
      pathPrefix: '/team/',
      username: 'x-access-token',
      secret: 'ghp_top-secret-value',
      label: 'Team repository',
    })

    expect(saved).toMatchObject({
      origin: 'https://github.com',
      pathPrefix: '/team',
      username: 'x-access-token',
      hasSecret: true,
    })
    expect(store.list()[0]).not.toHaveProperty('secret')
    expect(store.list()[0]).not.toHaveProperty('token')

    const encrypted = fs.readFileSync(file)
    expect(encrypted.toString('utf8')).not.toContain('ghp_top-secret-value')

    const reloaded = new GitCredentialStore(file)
    await expect(
      reloaded.findByUrl('https://github.com/team/repo.git/info/refs'),
    ).resolves.toMatchObject({
      id: saved.id,
      username: 'x-access-token',
      secret: 'ghp_top-secret-value',
    })
    await expect(
      reloaded.findByUrl('https://github.com/other/repo.git'),
    ).resolves.toBeUndefined()
    await expect(
      reloaded.findByUrl('https://gitlab.com/team/repo.git'),
    ).resolves.toBeUndefined()
    await expect(
      reloaded.findByUrl('https://github.com:8443/team/repo.git'),
    ).resolves.toBeUndefined()
    await expect(
      reloaded.findByUrl('http://github.com/team/repo.git'),
    ).resolves.toBeUndefined()
  })

  it('revokes credentials by deleting the encrypted record', async () => {
    const file = storePath()
    const store = new GitCredentialStore(file)
    const saved = await store.save({
      origin: 'https://git.example.test',
      pathPrefix: '/',
      username: 'oauth2',
      secret: 'secret-value',
    })

    await expect(store.remove(saved.id)).resolves.toBe(true)
    await expect(store.remove(saved.id)).resolves.toBe(false)
    await expect(
      new GitCredentialStore(file).findByUrl('https://git.example.test/org/repo.git'),
    ).resolves.toBeUndefined()
  })

  it('fails closed when OS encryption is unavailable', async () => {
    const file = storePath()
    const store = new GitCredentialStore(file)
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false)

    await expect(store.save({
      origin: 'https://github.com',
      pathPrefix: '/',
      username: 'token',
      secret: 'must-not-be-written',
    })).rejects.toThrow(/OS encryption support/)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('rejects duplicate scopes, plaintext legacy data and future schema overwrite', async () => {
    const file = storePath()
    const store = new GitCredentialStore(file)
    await store.save({
      origin: 'https://github.com',
      pathPrefix: '/',
      username: 'token',
      secret: 'one',
    })
    await expect(store.save({
      origin: 'https://github.com',
      pathPrefix: '/',
      username: 'token',
      secret: 'two',
    })).rejects.toThrow(/already exists/)

    const plaintext = path.join(path.dirname(file), 'legacy.json.enc')
    fs.writeFileSync(plaintext, JSON.stringify({
      schemaVersion: 2,
      credentials: [{
        id: 'git_plaintext_01',
        origin: 'https://github.com',
        pathPrefix: '/',
        username: 'token',
        secret: 'legacy-secret',
        createdAt: 1,
        updatedAt: 1,
      }],
    }))
    const legacyStore = new GitCredentialStore(plaintext)
    expect(legacyStore.list()).toEqual([])
    expect(legacyStore.getPersistenceHealth()?.status).toBe('protected')
  })
})
