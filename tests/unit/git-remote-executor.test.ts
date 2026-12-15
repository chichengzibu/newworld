import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as git from 'isomorphic-git'
import { GitCredentialStore } from '../../electron/git/GitCredentialStore'
import {
  createMainProcessGitHttpClient,
  resolveGitRemoteInvocation,
} from '../../electron/git/GitRemoteExecutor'
import {
  commandRemoteFetch,
  commandRemotePrune,
  commandRemotePush,
} from '../../electron/sandbox/gitRuntimeRemote'

describe('GitRemoteExecutor transport', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  async function storeWithCredential(
    secret = 'top-secret-pat',
  ): Promise<GitCredentialStore> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-remote-executor-'))
    roots.push(root)
    const store = new GitCredentialStore(path.join(root, 'credentials.json.enc'))
    await store.save({
      origin: 'https://git.example.test',
      pathPrefix: '/team/repo.git',
      username: 'x-access-token',
      secret,
    })
    return store
  }

  it('resolves clone, fetch, pull and push while preserving bounded -C handling', () => {
    // 【inc-403】realpath: 同 git-credential-http-adversarial tempRoot —— macOS 符号链接
    // 基址下生产侧 cwd realpath 优先, 词法期望值永不相等; 无符号链接平台为无操作。
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-resolve-')))
    roots.push(cwd)
    fs.mkdirSync(path.join(cwd, 'subdir'))
    expect(resolveGitRemoteInvocation(cwd, ['--no-pager', 'fetch', 'origin', 'main']))
      .toEqual({ cwd: path.resolve(cwd), command: 'fetch', args: ['origin', 'main'] })
    expect(resolveGitRemoteInvocation(cwd, ['push', '-u', 'origin', 'main']))
      .toEqual({ cwd: path.resolve(cwd), command: 'push', args: ['-u', 'origin', 'main'] })
    expect(resolveGitRemoteInvocation(cwd, ['-C', 'subdir', 'clone', 'https://example.test/r.git']))
      .toMatchObject({
        cwd: path.join(path.resolve(cwd), 'subdir'),
        command: 'clone',
        args: ['https://example.test/r.git'],
      })
    expect(resolveGitRemoteInvocation(cwd, ['status'])).toBeNull()
    expect(() => resolveGitRemoteInvocation(cwd, ['-C', '..', 'pull']))
      .toThrow(/escapes the workspace/)
  })

  it('routes remote prune to the main process while other remote subcommands stay local', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-resolve-prune-'))
    roots.push(cwd)
    expect(resolveGitRemoteInvocation(cwd, ['remote', 'prune', 'origin']))
      .toEqual({ cwd: path.resolve(cwd), command: 'prune', args: ['origin'] })
    expect(resolveGitRemoteInvocation(cwd, ['remote', 'prune']))
      .toEqual({ cwd: path.resolve(cwd), command: 'prune', args: [] })
    expect(resolveGitRemoteInvocation(cwd, ['remote', 'prune', 'origin', '--dry-run']))
      .toEqual({ cwd: path.resolve(cwd), command: 'prune', args: ['origin', '--dry-run'] })
    expect(resolveGitRemoteInvocation(cwd, ['remote', 'show', 'origin'])).toBeNull()
    expect(resolveGitRemoteInvocation(cwd, ['remote', 'remove', 'origin'])).toBeNull()
    expect(resolveGitRemoteInvocation(cwd, ['remotes', 'prune', 'origin'])).toBeNull()
  })

  it('rejects -C junction escapes before entering the main-process executor', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-resolve-link-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-resolve-outside-'))
    roots.push(root, outside)
    fs.symlinkSync(outside, path.join(root, 'linked-outside'), process.platform === 'win32' ? 'junction' : 'dir')

    expect(() => resolveGitRemoteInvocation(root, ['-C', 'linked-outside', 'fetch']))
      .toThrow(/through a link/)
  })

  it('finds the repository root when fetch is invoked from a nested directory', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-nested-fetch-'))
    roots.push(root)
    await git.init({ fs, dir: root, defaultBranch: 'main' })
    await git.addRemote({
      fs,
      dir: root,
      remote: 'origin',
      url: 'https://git.example.test/team/repo.git',
    })
    const nested = path.join(root, 'src', 'nested')
    fs.mkdirSync(nested, { recursive: true })
    const http = {
      request: vi.fn(async () => {
        throw new Error('network-reached')
      }),
    }

    await expect(commandRemoteFetch(nested, ['origin'], http)).rejects.toThrow('network-reached')
    expect(http.request).toHaveBeenCalled()
  })

  it('pushes a committed branch through the supplied HTTP client', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-push-'))
    roots.push(root)
    fs.writeFileSync(path.join(root, 'README.md'), 'push test')
    await git.init({ fs, dir: root, defaultBranch: 'main' })
    await git.add({ fs, dir: root, filepath: 'README.md' })
    await git.commit({
      fs,
      dir: root,
      message: 'push test',
      author: { name: 'Push Test', email: 'push@example.test' },
    })
    await git.addRemote({
      fs,
      dir: root,
      remote: 'origin',
      url: 'https://git.example.test/team/repo.git',
    })
    const http = {
      request: vi.fn(async () => {
        throw new Error('network-reached')
      }),
    }

    await expect(commandRemotePush(root, ['origin', 'main'], http))
      .rejects.toThrow('network-reached')
    expect(http.request).toHaveBeenCalled()
  })

  it('rejects force pushes and push refspecs before network access', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-push-bounds-'))
    roots.push(root)
    await git.init({ fs, dir: root, defaultBranch: 'main' })
    const http = { request: vi.fn() }

    await expect(commandRemotePush(root, ['--force', 'origin', 'main'], http))
      .rejects.toThrow(/unsupported push option/)
    await expect(commandRemotePush(root, ['origin', 'HEAD:main'], http))
      .rejects.toThrow(/push refspecs are not enabled/)
    await expect(commandRemotePush(root, ['origin', 'main\ninjected'], http))
      .rejects.toThrow(/invalid branch name/)
    expect(http.request).not.toHaveBeenCalled()
  })

  it('injects a scoped PAT, strips child auth and drops Set-Cookie', async () => {
    const store = await storeWithCredential()
    const fetchImpl = vi.fn(async () => new Response('ok', {
      status: 200,
      headers: {
        'content-type': 'application/x-git-upload-pack-advertisement',
        'set-cookie': 'session=must-not-leak',
      },
    }))
    const client = createMainProcessGitHttpClient({
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const response = await client.request({
      url: 'https://git.example.test/team/repo.git/info/refs?service=git-upload-pack',
      method: 'GET',
      headers: {
        authorization: 'Basic child-must-not-control-this',
        cookie: 'child-cookie',
        accept: 'application/x-git-upload-pack-advertisement',
      },
    })

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const headers = init.headers as Headers
    expect(headers.get('authorization')).toBe(
      `Basic ${Buffer.from('x-access-token:top-secret-pat').toString('base64')}`,
    )
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('accept')).toBe('application/x-git-upload-pack-advertisement')
    expect(response.headers['set-cookie']).toBeUndefined()
    expect(JSON.stringify(response)).not.toContain('top-secret-pat')
  })

  it('keeps public requests unauthenticated and applies revocation immediately', async () => {
    const store = await storeWithCredential()
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }))
    const client = createMainProcessGitHttpClient({
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await client.request({ url: 'https://public.example.test/team/repo.git' })
    await client.request({ url: 'https://git.example.test/team/repo.git' })
    const publicHeaders = fetchImpl.mock.calls[0][1]?.headers as Headers
    const privateHeaders = fetchImpl.mock.calls[1][1]?.headers as Headers
    expect(publicHeaders.get('authorization')).toBeNull()
    expect(privateHeaders.get('authorization')).not.toBeNull()

    const saved = store.list()[0]
    await store.remove(saved.id)
    await client.request({ url: 'https://git.example.test/team/repo.git' })
    const revokedHeaders = fetchImpl.mock.calls[2][1]?.headers as Headers
    expect(revokedHeaders.get('authorization')).toBeNull()
  })

  it('fails closed when authenticated or public redirects change credential scope', async () => {
    const store = await storeWithCredential()
    const crossOrigin = createMainProcessGitHttpClient({
      store,
      fetchImpl: vi.fn(async () => new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.test/team/repo.git/info/refs' },
      })) as unknown as typeof fetch,
    })
    await expect(crossOrigin.request({
      url: 'https://git.example.test/team/repo.git/info/refs',
    })).rejects.toThrow(/credential scope/)

    const crossRepository = createMainProcessGitHttpClient({
      store,
      fetchImpl: vi.fn(async () => new Response(null, {
        status: 307,
        headers: { location: 'https://git.example.test/other/repo.git/info/refs' },
      })) as unknown as typeof fetch,
    })
    await expect(crossRepository.request({
      url: 'https://git.example.test/team/repo.git/info/refs',
    })).rejects.toThrow(/credential scope/)

    const publicIntoPrivate = createMainProcessGitHttpClient({
      store,
      fetchImpl: vi.fn(async () => new Response(null, {
        status: 302,
        headers: { location: 'https://git.example.test/team/repo.git/info/refs' },
      })) as unknown as typeof fetch,
    })
    await expect(publicIntoPrivate.request({
      url: 'https://git.example.test/public/repo.git/info/refs',
    })).rejects.toThrow(/entered a credential scope/)
  })

  it('allows a same-scope HTTPS redirect without leaking child authorization', async () => {
    const store = await storeWithCredential()
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/old/')) {
        return new Response(null, {
          status: 307,
          headers: { location: '/team/repo.git/info/refs' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    const client = createMainProcessGitHttpClient({
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const response = await client.request({
      url: 'https://git.example.test/team/repo.git/old/info/refs',
      headers: { authorization: 'Basic child-value' },
    })
    expect(response.statusCode).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>) {
      const headers = init.headers as Headers
      expect(headers.get('authorization')).not.toBe('Basic child-value')
    }
  })
})

describe('commandRemotePrune', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  async function pruneFixture(): Promise<string> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-prune-'))
    roots.push(root)
    fs.writeFileSync(path.join(root, 'README.md'), 'prune test')
    await git.init({ fs, dir: root, defaultBranch: 'main' })
    await git.add({ fs, dir: root, filepath: 'README.md' })
    await git.commit({
      fs,
      dir: root,
      message: 'prune test',
      author: { name: 'Prune Test', email: 'prune@example.test' },
    })
    await git.addRemote({
      fs,
      dir: root,
      remote: 'origin',
      url: 'https://git.example.test/team/repo.git',
    })
    const headOid = await git.resolveRef({ fs, dir: root, ref: 'HEAD' })
    await git.writeRef({ fs, dir: root, ref: 'refs/remotes/origin/main', value: headOid })
    await git.writeRef({ fs, dir: root, ref: 'refs/remotes/origin/feature/gone', value: headOid })
    await git.writeRef({ fs, dir: root, ref: 'refs/remotes/origin/HEAD', value: headOid })
    return root
  }

  function trackingRef(root: string, name: string): string {
    return path.join(root, '.git', 'refs', 'remotes', 'origin', name)
  }

  it('deletes tracking refs whose branch is gone and keeps live refs plus HEAD', async () => {
    const root = await pruneFixture()
    const listSpy = vi.spyOn(git, 'listServerRefs').mockResolvedValue([
      { ref: 'refs/heads/main', oid: 'a'.repeat(40) },
    ])
    const http = { request: vi.fn() }

    const out = await commandRemotePrune(root, ['origin'], http as never)

    expect(out).toBe(' * [pruned] origin/feature/gone\n')
    expect(listSpy).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://git.example.test/team/repo.git',
      prefix: 'refs/heads/',
    }))
    expect(fs.existsSync(trackingRef(root, 'feature/gone'))).toBe(false)
    expect(fs.existsSync(trackingRef(root, 'main'))).toBe(true)
    expect(fs.existsSync(trackingRef(root, 'HEAD'))).toBe(true)
  })

  it('reports dry-run candidates without deleting anything', async () => {
    const root = await pruneFixture()
    vi.spyOn(git, 'listServerRefs').mockResolvedValue([
      { ref: 'refs/heads/main', oid: 'a'.repeat(40) },
    ])

    const out = await commandRemotePrune(root, ['origin', '--dry-run'], { request: vi.fn() } as never)

    expect(out).toBe(' * [would prune] origin/feature/gone\n')
    expect(fs.existsSync(trackingRef(root, 'feature/gone'))).toBe(true)
    expect(fs.existsSync(trackingRef(root, 'main'))).toBe(true)
  })

  it('keeps every tracking ref when the remote still has all branches', async () => {
    const root = await pruneFixture()
    vi.spyOn(git, 'listServerRefs').mockResolvedValue([
      { ref: 'refs/heads/main', oid: 'a'.repeat(40) },
      { ref: 'refs/heads/feature/gone', oid: 'b'.repeat(40) },
    ])

    const out = await commandRemotePrune(root, ['origin', '-n'], { request: vi.fn() } as never)

    expect(out).toBe('')
    expect(fs.existsSync(trackingRef(root, 'feature/gone'))).toBe(true)
  })

  it('fails closed for unknown remotes and invalid arguments before network access', async () => {
    const root = await pruneFixture()
    const http = { request: vi.fn() }

    await expect(commandRemotePrune(root, ['upstream'], http as never))
      .rejects.toThrow(/remote 'upstream' is not configured/)
    await expect(commandRemotePrune(root, [], http as never))
      .rejects.toThrow(/exactly one remote name/)
    await expect(commandRemotePrune(root, ['origin', 'extra'], http as never))
      .rejects.toThrow(/exactly one remote name/)
    await expect(commandRemotePrune(root, ['--force', 'origin'], http as never))
      .rejects.toThrow(/unsupported prune option/)
    expect(http.request).not.toHaveBeenCalled()
  })
})
