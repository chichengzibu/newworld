import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as isomorphicGit from 'isomorphic-git'
import { runGitRuntime } from '../../electron/sandbox/gitRuntime'
import {
  createPublicHttpsGitClient,
} from '../../electron/sandbox/gitRuntimeHttp'

describe('bundled Git runtime', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function workspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-runtime-'))
    roots.push(root)
    return root
  }

  it('reports the runtime version and rejects unsupported credential and history commands', async () => {
    const root = workspace()
    const version = await runGitRuntime(['--version'], { cwd: root })
    expect(version).toMatchObject({ exitCode: 0, stderr: '' })
    expect(version.stdout).toMatch(/^git version \d+\.\d+\.\d+/)

    const ssh = await runGitRuntime(['clone', 'git@example.test:owner/repo.git'], { cwd: root })
    expect(ssh.exitCode).toBe(2)
    expect(ssh.stderr).toContain('only unauthenticated HTTPS')
    expect(ssh.stderr).toContain('fail closed')

    const credentialUrl = await runGitRuntime(
      ['clone', 'https://token:secret@example.test/repo.git'],
      { cwd: root },
    )
    expect(credentialUrl.exitCode).toBe(2)
    expect(credentialUrl.stderr).toContain('credentials in remote URLs are rejected')

    const push = await runGitRuntime(['push', 'origin', 'main'], { cwd: root })
    expect(push.exitCode).toBe(2)
    expect(push.stderr).toContain('push is not enabled')
  })

  it('runs a local repository workflow without invoking a host Git executable', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'hello.txt'), 'first')

    expect((await runGitRuntime(['init', '--initial-branch=main'], { cwd: root })).exitCode).toBe(0)
    expect((await runGitRuntime(['config', 'user.name', 'Runtime Test'], { cwd: root })).exitCode).toBe(0)
    expect(
      (await runGitRuntime(['config', 'user.email', 'runtime@example.test'], { cwd: root })).exitCode,
    ).toBe(0)

    const untracked = await runGitRuntime(['status', '--short'], { cwd: root })
    expect(untracked.stdout).toBe('?? hello.txt\n')

    expect((await runGitRuntime(['add', 'hello.txt'], { cwd: root })).exitCode).toBe(0)
    const staged = await runGitRuntime(['status', '--short'], { cwd: root })
    expect(staged.stdout).toBe('A  hello.txt\n')

    const commit = await runGitRuntime(['commit', '-m', 'initial commit'], { cwd: root })
    expect(commit.exitCode, commit.stderr).toBe(0)
    expect(commit.stdout).toMatch(/^\[main [a-f0-9]{7}\] initial commit\n$/)

    const log = await runGitRuntime(['log', '--oneline', '-n', '1'], { cwd: root })
    expect(log.stdout).toMatch(/^[a-f0-9]{7} initial commit\n$/)

    expect((await runGitRuntime(['branch', 'feature'], { cwd: root })).exitCode).toBe(0)
    const branches = await runGitRuntime(['branch'], { cwd: root })
    expect(branches.stdout).toContain('* main')
    expect(branches.stdout).toContain('  feature')

    fs.writeFileSync(path.join(root, 'hello.txt'), 'second')
    const modified = await runGitRuntime(['status', '--porcelain'], { cwd: root })
    expect(modified.stdout).toBe(' M hello.txt\n')
  })

  it('keeps AppContainer runtime temp files out of status, merges and commits', async () => {
    const root = workspace()
    fs.mkdirSync(path.join(root, '.nw-tmp', 'AppData', 'Local'), { recursive: true })
    fs.writeFileSync(path.join(root, '.nw-tmp', 'AppData', 'Local', 'cache.bin'), 'internal')
    fs.writeFileSync(path.join(root, 'project.txt'), 'project')

    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Runtime Temp Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'runtime-temp@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })

    expect((await runGitRuntime(['status', '--porcelain'], { cwd: root })).stdout).toBe(
      'A  project.txt\n',
    )
    expect(await isomorphicGit.listFiles({ fs, dir: root })).toEqual(['project.txt'])

    await runGitRuntime(['commit', '-m', 'project'], { cwd: root })
    expect((await runGitRuntime(['status', '--porcelain'], { cwd: root })).stdout).toBe('')
    expect(fs.readFileSync(
      path.join(root, '.nw-tmp', 'AppData', 'Local', 'cache.bin'),
      'utf8',
    )).toBe('internal')
  })

  it('manages only HTTPS remotes with bounded names and operations', async () => {
    const root = workspace()
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })

    const added = await runGitRuntime(
      ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'],
      { cwd: root },
    )
    expect(added.exitCode, added.stderr).toBe(0)

    expect((await runGitRuntime(['remote'], { cwd: root })).stdout).toBe('origin\n')
    expect((await runGitRuntime(['remote', '-v'], { cwd: root })).stdout).toBe(
      'origin\thttps://example.test/owner/repo.git (fetch)\n' +
      'origin\thttps://example.test/owner/repo.git (push)\n',
    )
    expect((await runGitRuntime(['remote', 'get-url', 'origin'], { cwd: root })).stdout).toBe(
      'https://example.test/owner/repo.git\n',
    )

    const changed = await runGitRuntime(
      ['remote', 'set-url', 'origin', 'https://example.test/owner/next.git'],
      { cwd: root },
    )
    expect(changed.exitCode, changed.stderr).toBe(0)
    expect((await runGitRuntime(['remote', 'get-url', 'origin'], { cwd: root })).stdout).toBe(
      'https://example.test/owner/next.git\n',
    )

    const rejected = [
      ['remote', 'add', 'ssh', 'git@example.test:owner/repo.git'],
      ['remote', 'add', 'plain', 'http://example.test/owner/repo.git'],
      ['remote', 'add', 'local', 'file:///tmp/repo.git'],
      ['remote', 'add', 'secret', 'https://token:value@example.test/owner/repo.git'],
      ['remote', 'add', 'control', 'https://example.test/repo.git\nmalicious=true'],
      ['remote', 'add', 'long', `https://example.test/${'a'.repeat(8_192)}.git`],
      ['remote', 'add', 'bad/name', 'https://example.test/owner/repo.git'],
      ['remote', 'add', 'origin', 'https://example.test/another.git'],
      ['remote', 'get-url', 'missing'],
    ]
    for (const args of rejected) {
      const result = await runGitRuntime(args, { cwd: root })
      expect(result.exitCode, `${args.join(' ')}: ${result.stderr}`).not.toBe(0)
    }

    const removed = await runGitRuntime(['remote', 'remove', 'origin'], { cwd: root })
    expect(removed.exitCode, removed.stderr).toBe(0)
    expect((await runGitRuntime(['remote'], { cwd: root })).stdout).toBe('')
  })

  it('preserves argument boundaries and rejects paths outside the workspace', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'note.txt'), 'content')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Boundary Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'boundary@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    const commit = await runGitRuntime(
      ['commit', '-m', 'message with spaces & symbols --literal'],
      { cwd: root },
    )
    expect(commit.exitCode, commit.stderr).toBe(0)

    const outside = path.join(root, '..', 'outside')
    const result = await runGitRuntime(['-C', outside, 'status'], { cwd: root })
    expect(result.exitCode).toBe(128)
    expect(result.stderr).toContain('path escapes the AppContainer workspace')
  })

  it('does not expose global config as a successful no-op', async () => {
    const root = workspace()
    await runGitRuntime(['init'], { cwd: root })
    const config = await runGitRuntime(['config', '--global', 'user.name', 'ignored'], { cwd: root })
    expect(config.exitCode).toBe(129)
    expect(config.stderr).toContain('only repository-local config')
  })

  it('switches branches and performs fast-forward-only merges', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Branch Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'branch@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    expect((await runGitRuntime(['commit', '-m', 'base'], { cwd: root })).exitCode).toBe(0)
    expect((await runGitRuntime(['branch', 'feature'], { cwd: root })).exitCode).toBe(0)

    const switched = await runGitRuntime(['switch', 'feature'], { cwd: root })
    expect(switched.exitCode, switched.stderr).toBe(0)
    fs.writeFileSync(path.join(root, 'feature.txt'), 'feature')
    await runGitRuntime(['add', 'feature.txt'], { cwd: root })
    expect((await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })).exitCode).toBe(0)

    expect((await runGitRuntime(['checkout', 'main'], { cwd: root })).exitCode).toBe(0)
    expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(false)
    const merged = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merged.exitCode, merged.stderr).toBe(0)
    expect(merged.stdout).toMatch(/^Fast-forwarded main to [a-f0-9]{7}\.\n$/)
    expect(fs.readFileSync(path.join(root, 'feature.txt'), 'utf8')).toBe('feature')
  })

  it('creates a merge commit for clean divergent branches and recognizes already-merged targets', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Merge Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'merge@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })

    fs.writeFileSync(path.join(root, 'main.txt'), 'main')
    await runGitRuntime(['add', 'main.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'main'], { cwd: root })
    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'feature.txt'), 'feature')
    await runGitRuntime(['add', 'feature.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    const merged = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merged.exitCode, merged.stderr).toBe(0)
    expect(merged.stdout).toMatch(/^Merged 'feature' into 'main' \([a-f0-9]{7}\)\.\n$/)
    expect(fs.existsSync(path.join(root, 'main.txt'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(true)
    expect((await runGitRuntime(['status', '--porcelain'], { cwd: root })).stdout).toBe('')

    const [head] = await isomorphicGit.log({ fs, dir: root, depth: 1 })
    expect(head.commit.parent).toHaveLength(2)

    const repeated = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(repeated.exitCode, repeated.stderr).toBe(0)
    expect(repeated.stdout).toBe('Already up to date.\n')
  })

  it('leaves a divergent merge conflict in the worktree with markers and merge state', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'shared.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Conflict Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'conflict@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })

    fs.writeFileSync(path.join(root, 'shared.txt'), 'main')
    await runGitRuntime(['add', 'shared.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'main'], { cwd: root })
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })

    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'shared.txt'), 'feature')
    await runGitRuntime(['add', 'shared.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    const featureOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'feature' })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    const merged = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merged.exitCode).toBe(1)
    expect(merged.stdout).toContain('CONFLICT (content): Merge conflict in shared.txt')
    expect(merged.stdout).toContain(
      'Automatic merge failed; fix conflicts and then commit the result.',
    )
    expect(merged.stderr).toBe('')
    const worktree = fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')
    expect(worktree).toContain('<<<<<<<')
    expect(worktree).toContain('main')
    expect(worktree).toContain('>>>>>>>')
    expect(fs.readFileSync(path.join(root, '.git', 'MERGE_HEAD'), 'utf8').trim()).toBe(featureOid)
    expect(fs.readFileSync(path.join(root, '.git', 'ORIG_HEAD'), 'utf8').trim()).toBe(mainOid)
    expect(fs.readFileSync(path.join(root, '.git', 'MERGE_MSG'), 'utf8')).toContain(
      "Merge branch 'feature' into 'main'",
    )
    expect(await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })).toBe(mainOid)
    expect((await runGitRuntime(['status', '--porcelain'], { cwd: root })).stdout).toBe(
      'UU shared.txt\n',
    )
  })

  it('refuses divergent merges with local changes before writing any merge state', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Dirty Divergent Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'dirty-divergent@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })

    fs.writeFileSync(path.join(root, 'main.txt'), 'main')
    await runGitRuntime(['add', 'main.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'main'], { cwd: root })
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })

    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'feature.txt'), 'feature')
    await runGitRuntime(['add', 'feature.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    fs.writeFileSync(path.join(root, 'main.txt'), 'local edit')
    const merged = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merged.exitCode).not.toBe(0)
    expect(merged.stderr).toContain('local changes are present')
    expect(fs.readFileSync(path.join(root, 'main.txt'), 'utf8')).toBe('local edit')
    expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(false)
    expect(await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })).toBe(mainOid)
  })

  it('preserves untracked files when checkout would overwrite them', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Checkout Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'checkout@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'feature.txt'), 'tracked feature')
    await runGitRuntime(['add', 'feature.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    fs.writeFileSync(path.join(root, 'feature.txt'), 'untracked local')
    const checkout = await runGitRuntime(['checkout', 'feature'], { cwd: root })
    expect(checkout.exitCode).not.toBe(0)
    expect(fs.readFileSync(path.join(root, 'feature.txt'), 'utf8')).toBe('untracked local')
  })

  it('refuses merges that would overwrite uncommitted worktree changes', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Dirty Merge Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'dirty-merge@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'base.txt'), 'feature edit')
    await runGitRuntime(['add', 'base.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    fs.writeFileSync(path.join(root, 'base.txt'), 'local edit')
    const merge = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merge.exitCode).not.toBe(0)
    expect(fs.readFileSync(path.join(root, 'base.txt'), 'utf8')).toBe('local edit')
  })

  it('restores the worktree when a fast-forward ref update fails', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'base.txt'), 'base')
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    await runGitRuntime(['config', 'user.name', 'Atomic Merge Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'atomic-merge@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })
    await runGitRuntime(['branch', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'feature.txt'), 'feature')
    await runGitRuntime(['add', 'feature.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    const writeRef = vi
      .spyOn(isomorphicGit, 'writeRef')
      .mockRejectedValueOnce(new Error('simulated ref write failure'))
    try {
      const merge = await runGitRuntime(['merge', 'feature'], { cwd: root })
      expect(merge.exitCode).not.toBe(0)
      expect(merge.stderr).toContain('simulated ref write failure')
    } finally {
      writeRef.mockRestore()
    }

    expect(fs.readFileSync(path.join(root, 'base.txt'), 'utf8')).toBe('base')
    expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(false)
    expect(await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })).toBe(mainOid)
    expect((await runGitRuntime(['status', '--porcelain'], { cwd: root })).stdout).toBe('')
  })

  it('validates remote clone targets before any network operation', async () => {
    const root = workspace()
    const outside = await runGitRuntime(
      ['clone', 'https://example.test/owner/repo.git', '..\\outside'],
      { cwd: root },
    )
    expect(outside.exitCode).toBe(128)
    expect(outside.stderr).toContain('escapes the AppContainer workspace')

    fs.mkdirSync(path.join(root, 'occupied'))
    fs.writeFileSync(path.join(root, 'occupied', 'keep.txt'), 'keep')
    const occupied = await runGitRuntime(
      ['clone', 'https://example.test/owner/repo.git', 'occupied'],
      { cwd: root },
    )
    expect(occupied.exitCode).toBe(128)
    expect(occupied.stderr).toContain('not empty')
  })

  it('rejects junction escapes for -C and clone targets', async () => {
    const root = workspace()
    const outside = workspace()
    const linked = path.join(root, 'linked-outside')
    fs.symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')

    const changed = await runGitRuntime(['-C', 'linked-outside', 'fetch'], { cwd: root })
    expect(changed.exitCode).toBe(128)
    expect(changed.stderr).toContain('through a link')

    const cloned = await runGitRuntime(
      ['clone', 'https://example.test/owner/repo.git', 'linked-outside/repo'],
      { cwd: root },
    )
    expect(cloned.exitCode).toBe(128)
    expect(cloned.stderr).toContain('through a link')
  })

  it('blocks non-HTTPS HTTP-client requests and redirects at the transport boundary', async () => {
    const initial = createPublicHttpsGitClient(vi.fn(async () => new Response(null, {
      status: 200,
    })))
    await expect(initial.request({ url: 'http://example.test/repo' })).rejects.toThrow(
      'only unauthenticated HTTPS',
    )

    const redirected = createPublicHttpsGitClient(vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://example.test/repo/info/refs' },
    })))
    await expect(
      redirected.request({ url: 'https://example.test/repo' }),
    ).rejects.toThrow('only unauthenticated HTTPS')
  })

  it('parses remote and branch arguments before reporting missing remotes', async () => {
    const root = workspace()
    await runGitRuntime(['init', '-b', 'main'], { cwd: root })
    const fetch = await runGitRuntime(['fetch', 'origin', 'main'], { cwd: root })
    expect(fetch.exitCode).toBe(128)
    expect(fetch.stderr).toContain("remote 'origin' is not configured")
    expect(fetch.stderr).not.toContain('accepts [remote] [branch]')

    const pull = await runGitRuntime(['pull', 'upstream', 'main'], { cwd: root })
    expect(pull.exitCode).toBe(128)
    expect(pull.stderr).toContain("remote 'upstream' is not configured")
  })

})
