import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ipcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitCredentialStore } from '../../electron/git/GitCredentialStore'
import { registerGitCredentialIpc } from '../../electron/ipc/git'

describe('Git credential IPC', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function register() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-ipc-'))
    roots.push(root)
    const store = new GitCredentialStore(path.join(root, 'git-credentials.json.enc'))
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }
    registerGitCredentialIpc(
      { log, novaBoot: null } as never,
      { store },
    )
    const invoke = (channel: string, ...args: unknown[]): unknown => {
      const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
      if (!call) throw new Error(`missing IPC handler: ${channel}`)
      return (call[1] as (event: unknown, ...args: unknown[]) => unknown)({}, ...args)
    }
    return { invoke, log }
  }

  it('returns redacted views and never logs the submitted secret', async () => {
    const { invoke, log } = register()
    const saved = await invoke(
      'git:credentials:save',
      {
        origin: 'https://github.com',
        pathPrefix: '/team/repo',
        username: 'x-access-token',
        secret: 'ghp_ipc-secret-never-log',
        label: 'Private repository',
      },
    ) as { success: boolean; data: Record<string, unknown> }

    expect(saved.success).toBe(true)
    expect(saved.data).toMatchObject({
      origin: 'https://github.com',
      pathPrefix: '/team/repo',
      username: 'x-access-token',
      hasSecret: true,
    })
    expect(saved.data).not.toHaveProperty('secret')
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('ghp_ipc-secret-never-log')

    const listed = await invoke('git:credentials:list') as { data: Array<Record<string, unknown>> }
    expect(listed.data).toHaveLength(1)
    expect(listed.data[0]).not.toHaveProperty('secret')

    const status = await invoke('git:credentials:status') as {
      data: { encryptionAvailable: boolean; count: number; maxCredentials: number }
    }
    expect(status.data).toMatchObject({
      encryptionAvailable: true,
      count: 1,
      maxCredentials: 32,
    })
  })

  it('returns validation errors without echoing the secret and supports revoke', async () => {
    const { invoke, log } = register()
    const failed = await invoke(
      'git:credentials:save',
      {
        origin: 'http://github.com',
        username: 'token',
        secret: 'must-not-appear-in-errors',
      },
    ) as { success: boolean; error: string }
    expect(failed.success).toBe(false)
    expect(failed.error).toMatch(/HTTPS/)
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('must-not-appear-in-errors')

    const saved = await invoke(
      'git:credentials:save',
      {
        origin: 'https://git.example.test',
        username: 'oauth2',
        secret: 'remove-me',
      },
    ) as { data: { id: string } }
    const removed = await invoke(
      'git:credentials:remove',
      saved.data.id,
    ) as { success: boolean; data: { removed: boolean } }
    expect(removed).toMatchObject({
      success: true,
      data: { removed: true },
    })
  })
})
