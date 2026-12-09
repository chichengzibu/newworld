import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as isomorphicGit from 'isomorphic-git'
import { runGitRuntime } from '../../electron/sandbox/gitRuntime'

describe('git remote show and rename', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function workspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-remote-'))
    roots.push(root)
    return root
  }

  async function run(root: string, args: string[]) {
    return runGitRuntime(args, { cwd: root })
  }

  async function repoWithCommit(): Promise<string> {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'Remote Test'])
    await run(root, ['config', 'user.email', 'remote@example.test'])
    await run(root, ['add', '.'])
    expect((await run(root, ['commit', '-m', 'base'])).exitCode).toBe(0)
    return root
  }

  it('shows URL, tracking refs and upstream branches', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })
    await isomorphicGit.writeRef({
      fs,
      dir: root,
      ref: 'refs/remotes/origin/main',
      value: mainOid,
      force: true,
    })
    await isomorphicGit.setConfig({ fs, dir: root, path: 'remote.origin.push', value: 'https://example.test/owner/repo-push.git' })
    await isomorphicGit.setConfig({ fs, dir: root, path: 'branch.main.remote', value: 'origin' })
    await isomorphicGit.setConfig({ fs, dir: root, path: 'branch.main.merge', value: 'refs/heads/main' })

    const shown = await run(root, ['remote', 'show', 'origin'])
    expect(shown.exitCode, shown.stderr).toBe(0)
    expect(shown.stdout).toContain('* remote origin')
    expect(shown.stdout).toContain('Fetch URL: https://example.test/owner/repo.git')
    expect(shown.stdout).toContain('Push  URL: https://example.test/owner/repo-push.git')
    expect(shown.stdout).toContain('    origin/main')
    expect(shown.stdout).toContain('    main -> origin/main')
  })

  it('shows (none) sections for a bare remote and rejects unknown names', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)

    const shown = await run(root, ['remote', 'show', 'origin'])
    expect(shown.exitCode, shown.stderr).toBe(0)
    expect(shown.stdout).toContain('Remote-tracking branches:\n    (none)')
    expect(shown.stdout).toContain('Upstream branches:\n    (none)')
    expect(shown.stdout).toContain('Push  URL: https://example.test/owner/repo.git')

    const missing = await run(root, ['remote', 'show', 'upstream'])
    expect(missing.exitCode).toBe(128)
    expect(missing.stderr).toContain("remote 'upstream' is not configured")
  })

  it('renames a remote with its URL, tracking refs, refspec and upstreams', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['branch', 'dev'])).exitCode).toBe(0)
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })
    for (const ref of ['main', 'dev']) {
      await isomorphicGit.writeRef({
        fs,
        dir: root,
        ref: `refs/remotes/origin/${ref}`,
        value: mainOid,
        force: true,
      })
    }
    await isomorphicGit.setConfig({ fs, dir: root, path: 'remote.origin.push', value: 'https://example.test/owner/repo-push.git' })
    for (const branch of ['main', 'dev']) {
      await isomorphicGit.setConfig({ fs, dir: root, path: `branch.${branch}.remote`, value: 'origin' })
      await isomorphicGit.setConfig({ fs, dir: root, path: `branch.${branch}.merge`, value: `refs/heads/${branch}` })
    }

    const renamed = await run(root, ['remote', 'rename', 'origin', 'upstream2'])
    expect(renamed.exitCode, renamed.stderr).toBe(0)
    expect(renamed.stdout).toBe("Renamed remote 'origin' to 'upstream2'.\n")

    // config moved over intact
    expect((await run(root, ['remote'])).stdout).toBe('upstream2\n')
    expect((await run(root, ['remote', 'get-url', 'upstream2'])).stdout).toBe(
      'https://example.test/owner/repo.git\n',
    )
    expect(await isomorphicGit.getConfig({ fs, dir: root, path: 'remote.origin.url' })).toBeFalsy()
    expect(await isomorphicGit.getConfig({ fs, dir: root, path: 'remote.upstream2.push' })).toBe(
      'https://example.test/owner/repo-push.git',
    )
    expect(await isomorphicGit.getConfig({ fs, dir: root, path: 'remote.upstream2.fetch' })).toBe(
      '+refs/heads/*:refs/remotes/upstream2/*',
    )

    // tracking refs migrated and old ones removed
    expect(
      await isomorphicGit.resolveRef({ fs, dir: root, ref: 'refs/remotes/upstream2/main' }),
    ).toBe(mainOid)
    expect(
      await isomorphicGit.resolveRef({ fs, dir: root, ref: 'refs/remotes/upstream2/dev' }),
    ).toBe(mainOid)
    await expect(
      isomorphicGit.resolveRef({ fs, dir: root, ref: 'refs/remotes/origin/main' }),
    ).rejects.toThrow()

    // branch upstreams re-pointed
    expect(await isomorphicGit.getConfig({ fs, dir: root, path: 'branch.main.remote' })).toBe('upstream2')
    expect(await isomorphicGit.getConfig({ fs, dir: root, path: 'branch.dev.remote' })).toBe('upstream2')

    const shown = await run(root, ['remote', 'show', 'upstream2'])
    expect(shown.exitCode, shown.stderr).toBe(0)
    expect(shown.stdout).toContain('    upstream2/main')
    expect(shown.stdout).toContain('    upstream2/dev')
    expect(shown.stdout).toContain('    main -> upstream2/main')
    expect(shown.stdout).toContain('    dev -> upstream2/dev')
  })

  it('renames a remote without tracking refs or upstreams', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)

    const renamed = await run(root, ['remote', 'rename', 'origin', 'mirror'])
    expect(renamed.exitCode, renamed.stderr).toBe(0)
    expect((await run(root, ['remote'])).stdout).toBe('mirror\n')
  })

  it('rejects invalid rename arguments and states fail closed', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)

    const missing = await run(root, ['remote', 'rename', 'nope', 'other'])
    expect(missing.exitCode).toBe(128)
    expect(missing.stderr).toContain("remote 'nope' is not configured")

    expect((await run(root, ['remote', 'add', 'upstream', 'https://example.test/other/repo.git'])).exitCode).toBe(0)
    const exists = await run(root, ['remote', 'rename', 'origin', 'upstream'])
    expect(exists.exitCode).toBe(128)
    expect(exists.stderr).toContain("remote 'upstream' already exists")
    expect((await run(root, ['remote'])).stdout).toBe('origin\nupstream\n')

    const invalid = await run(root, ['remote', 'rename', 'origin', 'bad/name'])
    expect(invalid.exitCode).toBe(128)
    expect(invalid.stderr).toContain('invalid remote name')

    const arity = await run(root, ['remote', 'rename', 'origin'])
    expect(arity.exitCode).toBe(129)
    expect(arity.stderr).toContain('remote rename requires <old> <new>')
  })

  it('rejects prune explicitly and lists rename/show as supported', async () => {
    const root = await repoWithCommit()
    expect((await run(root, ['remote', 'add', 'origin', 'https://example.test/owner/repo.git'])).exitCode).toBe(0)

    const pruned = await run(root, ['remote', 'prune', 'origin'])
    expect(pruned.exitCode).toBe(129)
    expect(pruned.stderr).toContain('remote prune is not enabled')

    const bogus = await run(root, ['remote', 'bogus'])
    expect(bogus.exitCode).toBe(129)
    expect(bogus.stderr).toContain('add/set-url/remove/rename/show are allowed')
  })
})