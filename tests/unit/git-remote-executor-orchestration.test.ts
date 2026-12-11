import { beforeEach, describe, expect, it, vi } from 'vitest'

const remoteMocks = vi.hoisted(() => ({
  clone: vi.fn(),
  fetch: vi.fn(),
  pull: vi.fn(),
  push: vi.fn(),
  prune: vi.fn(),
}))

vi.mock('../../electron/sandbox/gitRuntimeRemote', () => {
  class GitRemoteError extends Error {
    constructor(message: string, readonly exitCode = 1) {
      super(message)
    }
  }
  return {
    GitRemoteError,
    commandRemoteClone: remoteMocks.clone,
    commandRemoteFetch: remoteMocks.fetch,
    commandRemotePrune: remoteMocks.prune,
    commandRemotePull: remoteMocks.pull,
    commandRemotePush: remoteMocks.push,
  }
})

import { executeGitRemoteInMainProcess } from '../../electron/git/GitRemoteExecutor'
import { GitRemoteError } from '../../electron/sandbox/gitRuntimeRemote'

const emptyStore = {
  reloadFromDisk: vi.fn(),
  list: () => [],
  findById: () => undefined,
} as never
const creator = {
  id: 'git_testcredential',
  origin: 'https://git.example.test',
  pathPrefix: '/team/repo.git',
  username: 'x-access-token',
  secret: 'top-secret-pat',
  createdAt: 1,
  updatedAt: 1,
}
const credentialStore = {
  reloadFromDisk: vi.fn(),
  list: () => [{ ...creator }],
  findById: () => ({ ...creator }),
} as never

describe('executeGitRemoteInMainProcess', () => {
  beforeEach(() => {
    remoteMocks.clone.mockReset()
    remoteMocks.fetch.mockReset()
    remoteMocks.pull.mockReset()
    remoteMocks.push.mockReset()
    remoteMocks.prune.mockReset()
  })

  it.each([
    ['clone', remoteMocks.clone, ['clone', 'https://example.test/repo.git']],
    ['fetch', remoteMocks.fetch, ['fetch', 'origin', 'main']],
    ['pull', remoteMocks.pull, ['pull', 'origin', 'main']],
    ['push', remoteMocks.push, ['push', 'origin', 'main']],
    ['prune', remoteMocks.prune, ['remote', 'prune', 'origin']],
  ] as const)('routes %s through the main-process executor', async (command, mock, args) => {
    mock.mockResolvedValue(`${command}-ok\n`)
    const result = await executeGitRemoteInMainProcess({
      cwd: process.cwd(),
      args: [...args],
      timeoutMs: 1000,
      store: emptyStore,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    })
    expect(result).toEqual({
      ok: true,
      stdout: `${command}-ok\n`,
      stderr: '',
      exitCode: 0,
      timedOut: false,
    })
    expect(mock).toHaveBeenCalledOnce()
  })

  it('rejects local-only operations and maps Git exit codes', async () => {
    await expect(executeGitRemoteInMainProcess({
      cwd: process.cwd(),
      args: ['status'],
      timeoutMs: 1000,
    })).resolves.toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: 'unsupported main-process Git operation',
    })
    await expect(executeGitRemoteInMainProcess({
      cwd: process.cwd(),
      args: ['remote', 'show', 'origin'],
      timeoutMs: 1000,
    })).resolves.toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: 'unsupported main-process Git operation',
    })

    remoteMocks.fetch.mockRejectedValue(new GitRemoteError('remote failed', 128))
    const failed = await executeGitRemoteInMainProcess({
      cwd: process.cwd(),
      args: ['fetch'],
      timeoutMs: 1000,
      store: emptyStore,
    })
    expect(failed).toMatchObject({
      ok: false,
      exitCode: 128,
      stderr: 'remote failed\n',
      timedOut: false,
    })
  })

  it('propagates timeout and abort state without exposing credentials', async () => {
    remoteMocks.fetch.mockImplementation(async (_cwd, _args, http) => {
      await http.request({
        url: 'https://git.example.test/team/repo.git/info/refs',
      })
      return 'unreachable'
    })
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted without secret top-secret-pat'))
        }, { once: true })
      }))
    const result = await executeGitRemoteInMainProcess({
      cwd: process.cwd(),
      args: ['fetch'],
      timeoutMs: 20,
      store: credentialStore,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    expect(result.ok).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.exitCode).not.toBe(0)
    expect(JSON.stringify(result)).not.toContain('top-secret-pat')
  })
})
