import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as isomorphicGit from 'isomorphic-git'
import { runGitRuntime } from '../../electron/sandbox/gitRuntime'

describe('git manual conflict resolution', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function workspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-merge-'))
    roots.push(root)
    return root
  }

  async function run(root: string, args: string[]) {
    return runGitRuntime(args, { cwd: root })
  }

  interface Conflicted {
    root: string
    mainOid: string
    featureOid: string
  }

  /**
   * base touches shared/both/del-us/untouched; feature modifies all three
   * merge candidates; main modifies shared/both and deletes del-us. The
   * resulting merge conflicts as UU shared.txt, UU both.txt, DU del-us.txt.
   */
  async function conflictedWorkspace(): Promise<Conflicted> {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'shared.txt'), 'base')
    fs.writeFileSync(path.join(root, 'both.txt'), 'base')
    fs.writeFileSync(path.join(root, 'del-us.txt'), 'delete-me')
    fs.writeFileSync(path.join(root, 'untouched.txt'), 'same')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'Merge Test'])
    await run(root, ['config', 'user.email', 'merge@example.test'])
    await run(root, ['add', '.'])
    expect((await run(root, ['commit', '-m', 'base'])).exitCode).toBe(0)
    expect((await run(root, ['branch', 'feature'])).exitCode).toBe(0)

    await run(root, ['checkout', 'feature'])
    fs.writeFileSync(path.join(root, 'shared.txt'), 'feature-side')
    fs.writeFileSync(path.join(root, 'both.txt'), 'feature-side')
    fs.writeFileSync(path.join(root, 'del-us.txt'), 'feature edit')
    await run(root, ['add', '.'])
    expect((await run(root, ['commit', '-m', 'feature'])).exitCode).toBe(0)
    const featureOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'feature' })

    await run(root, ['checkout', 'main'])
    fs.writeFileSync(path.join(root, 'shared.txt'), 'main-side')
    fs.writeFileSync(path.join(root, 'both.txt'), 'main-side')
    fs.rmSync(path.join(root, 'del-us.txt'))
    await run(root, ['add', '.'])
    expect((await run(root, ['commit', '-m', 'main'])).exitCode).toBe(0)
    const mainOid = await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })

    const merged = await run(root, ['merge', 'feature'])
    expect(merged.exitCode, merged.stderr).toBe(1)
    return { root, mainOid, featureOid }
  }

  it('reports conflicts, persists merge state and leaves markers in the worktree', async () => {
    const { root, mainOid, featureOid } = await conflictedWorkspace()

    const merged = await run(root, ['merge', 'feature'])
    // conflictedWorkspace already merged; re-running must hit the in-progress guard
    expect(merged.exitCode).toBe(1)
    expect(merged.stderr).toContain('a merge is already in progress')

    // state was persisted by the first merge inside conflictedWorkspace
    const shared = fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')
    expect(shared).toContain('<<<<<<<')
    expect(shared).toContain('main-side')
    expect(shared).toContain('feature-side')
    expect(shared).toContain('>>>>>>>')
    expect(fs.readFileSync(path.join(root, 'del-us.txt'), 'utf8')).toBe('feature edit')
    expect(fs.readFileSync(path.join(root, '.git', 'MERGE_HEAD'), 'utf8').trim()).toBe(featureOid)
    expect(fs.readFileSync(path.join(root, '.git', 'ORIG_HEAD'), 'utf8').trim()).toBe(mainOid)
    expect(fs.readFileSync(path.join(root, '.git', 'MERGE_MSG'), 'utf8')).toContain(
      "Merge branch 'feature' into 'main'",
    )
    expect(await isomorphicGit.resolveRef({ fs, dir: root, ref: 'main' })).toBe(mainOid)
  })

  it('reports the conflict list on stdout when the merge stops', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'shared.txt'), 'base')
    fs.writeFileSync(path.join(root, 'del-us.txt'), 'delete-me')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'Report Test'])
    await run(root, ['config', 'user.email', 'report@example.test'])
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'base'])
    await run(root, ['branch', 'feature'])

    await run(root, ['checkout', 'feature'])
    fs.writeFileSync(path.join(root, 'shared.txt'), 'feature-side')
    fs.writeFileSync(path.join(root, 'del-us.txt'), 'feature edit')
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'feature'])
    await run(root, ['checkout', 'main'])
    fs.writeFileSync(path.join(root, 'shared.txt'), 'main-side')
    fs.rmSync(path.join(root, 'del-us.txt'))
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'main'])

    const merged = await run(root, ['merge', 'feature'])
    expect(merged.exitCode).toBe(1)
    expect(merged.stderr).toBe('')
    expect(merged.stdout).toContain('CONFLICT (content): Merge conflict in shared.txt')
    expect(merged.stdout).toContain(
      "CONFLICT (modify/delete): del-us.txt deleted in 'main' and modified in 'feature'.",
    )
    expect(merged.stdout).toContain("Version 'feature' of 'del-us.txt' left in tree.")
    expect(merged.stdout).toContain(
      'Automatic merge failed; fix conflicts and then commit the result.',
    )
  })

  it('lists unmerged paths in both status forms with git-style labels', async () => {
    const { root } = await conflictedWorkspace()

    const short = await run(root, ['status', '--porcelain'])
    expect(short.exitCode).toBe(0)
    expect(short.stdout).toBe('UU both.txt\nDU del-us.txt\nUU shared.txt\n')

    const long = await run(root, ['status'])
    expect(long.exitCode).toBe(0)
    expect(long.stdout).toContain('On branch main')
    expect(long.stdout).toContain('You have unmerged paths.')
    expect(long.stdout).toContain('Unmerged paths:')
    expect(long.stdout).toContain('  (use "git add <file>..." to mark resolution)')
    expect(long.stdout).toContain('  both modified: both.txt')
    expect(long.stdout).toContain('  deleted by us: del-us.txt')
    expect(long.stdout).toContain('  both modified: shared.txt')
    expect(long.stdout).toContain(
      'fix conflicts and run "git merge --continue", or run "git merge --abort"',
    )
  })

  it('refuses new merges, checkouts and unfinished commits while a merge is in progress', async () => {
    const { root } = await conflictedWorkspace()

    const merge = await run(root, ['merge', 'main'])
    expect(merge.exitCode).toBe(1)
    expect(merge.stderr).toContain('a merge is already in progress')

    const checkout = await run(root, ['checkout', 'feature'])
    expect(checkout.exitCode).toBe(1)
    expect(checkout.stderr).toContain('checkout is refused while a merge is in progress')

    const commit = await run(root, ['commit', '-m', 'half-baked'])
    expect(commit.exitCode).toBe(1)
    expect(commit.stderr).toContain('unresolved conflicts remain')

    const continued = await run(root, ['merge', '--continue'])
    expect(continued.exitCode).toBe(1)
    expect(continued.stderr).toContain('unresolved conflicts remain')

    const amend = await run(root, ['commit', '--amend', '-m', 'nope'])
    expect(amend.exitCode).toBe(1)
    expect(amend.stderr).toContain('--amend is not available while a merge is in progress')

    // status and add remain available during the merge
    expect((await run(root, ['status', '--porcelain'])).exitCode).toBe(0)
  })

  it('rejects malformed merge invocations', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'Parse Test'])
    await run(root, ['config', 'user.email', 'parse@example.test'])
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'base'])

    const bogus = await run(root, ['merge', '--bogus'])
    expect(bogus.exitCode).toBe(129)
    expect(bogus.stderr).toContain('unsupported merge option: --bogus')

    const both = await run(root, ['merge', '--abort', '--continue'])
    expect(both.exitCode).toBe(129)
    expect(both.stderr).toContain('at most one of --abort or --continue')

    const withRef = await run(root, ['merge', '--continue', 'main'])
    expect(withRef.exitCode).toBe(129)
    expect(withRef.stderr).toContain('do not accept refs')

    const twoRefs = await run(root, ['merge', 'main', 'feature'])
    expect(twoRefs.exitCode).toBe(129)
    expect(twoRefs.stderr).toContain('merge requires one branch or ref')
  })

  it('completes the merge with merge --continue after resolving and staging', async () => {
    const { root, mainOid, featureOid } = await conflictedWorkspace()

    fs.writeFileSync(path.join(root, 'shared.txt'), 'resolved shared')
    fs.writeFileSync(path.join(root, 'both.txt'), 'resolved both')
    // del-us.txt keeps the feature-side content that the merge left in tree
    const added = await run(root, ['add', 'shared.txt', 'both.txt', 'del-us.txt'])
    expect(added.exitCode, added.stderr).toBe(0)
    expect((await run(root, ['status', '--porcelain'])).stdout).toBe(
      'M  both.txt\nA  del-us.txt\nM  shared.txt\n',
    )

    const continued = await run(root, ['merge', '--continue'])
    expect(continued.exitCode, continued.stderr).toBe(0)
    expect(continued.stdout).toMatch(/^\[main [0-9a-f]{7}\] Merge branch 'feature' into 'main'\n$/)

    expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(fs.existsSync(path.join(root, '.git', 'ORIG_HEAD'))).toBe(false)
    expect(fs.existsSync(path.join(root, '.git', 'MERGE_MSG'))).toBe(false)
    expect((await run(root, ['status', '--porcelain'])).stdout).toBe('')
    expect(fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')).toBe('resolved shared')
    expect(fs.readFileSync(path.join(root, 'del-us.txt'), 'utf8')).toBe('feature edit')

    const [head] = await isomorphicGit.log({ fs, dir: root, depth: 1 })
    expect(head.commit.parent).toHaveLength(2)
    expect(head.commit.parent).toEqual([mainOid, featureOid])
  })

  it('finalizes the merge with commit -m using the given message', async () => {
    const { root, mainOid, featureOid } = await conflictedWorkspace()

    fs.writeFileSync(path.join(root, 'shared.txt'), 'resolved shared')
    fs.writeFileSync(path.join(root, 'both.txt'), 'resolved both')
    await run(root, ['add', 'shared.txt', 'both.txt', 'del-us.txt'])

    const committed = await run(root, ['commit', '-m', 'merged by hand'])
    expect(committed.exitCode, committed.stderr).toBe(0)
    expect(committed.stdout).toMatch(/^\[main [0-9a-f]{7}\] merged by hand\n$/)
    expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(false)

    const [head] = await isomorphicGit.log({ fs, dir: root, depth: 1 })
    expect(head.commit.parent).toEqual([mainOid, featureOid])
    expect(head.commit.message).toContain('merged by hand')
  })

  it('aborts the merge, restores the pre-merge state and preserves unrelated edits', async () => {
    const { root } = await conflictedWorkspace()

    // an unrelated unstaged edit that abort must keep
    fs.writeFileSync(path.join(root, 'untouched.txt'), 'dirty edit')

    const aborted = await run(root, ['merge', '--abort'])
    expect(aborted.exitCode, aborted.stderr).toBe(0)
    expect(aborted.stdout).toMatch(/^Aborted merge; restored the pre-merge state \([0-9a-f]{7}\)\.\n$/)

    expect(fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')).toBe('main-side')
    expect(fs.readFileSync(path.join(root, 'both.txt'), 'utf8')).toBe('main-side')
    expect(fs.existsSync(path.join(root, 'del-us.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(root, 'untouched.txt'), 'utf8')).toBe('dirty edit')
    expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(fs.existsSync(path.join(root, '.git', 'ORIG_HEAD'))).toBe(false)
    expect(fs.existsSync(path.join(root, '.git', 'MERGE_MSG'))).toBe(false)

    const status = await run(root, ['status', '--porcelain'])
    expect(status.stdout).toBe(' M untouched.txt\n')
  })

  it('refuses abort while a resolved file has staged and unstaged changes, then recovers', async () => {
    const { root } = await conflictedWorkspace()

    fs.writeFileSync(path.join(root, 'shared.txt'), 'resolved shared')
    await run(root, ['add', 'shared.txt'])
    // touch the worktree copy again so the file now differs from both index and HEAD
    fs.writeFileSync(path.join(root, 'shared.txt'), 'resolved shared, still editing')

    const refused = await run(root, ['merge', '--abort'])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('has both staged and unstaged changes')

    // staging the current content makes the abort safe again
    await run(root, ['add', 'shared.txt'])
    const aborted = await run(root, ['merge', '--abort'])
    expect(aborted.exitCode, aborted.stderr).toBe(0)
    expect(fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')).toBe('main-side')
    expect(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'))).toBe(false)
  })

  it('handles deleted-by-theirs conflicts with the UD status and matching report', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'gone.txt'), 'base')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'UD Test'])
    await run(root, ['config', 'user.email', 'ud@example.test'])
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'base'])
    await run(root, ['branch', 'feature'])

    await run(root, ['checkout', 'feature'])
    fs.rmSync(path.join(root, 'gone.txt'))
    await run(root, ['add', '-A'])
    await run(root, ['commit', '-m', 'remove gone'])
    await run(root, ['checkout', 'main'])
    fs.writeFileSync(path.join(root, 'gone.txt'), 'main edit')
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'edit gone'])

    const merged = await run(root, ['merge', 'feature'])
    expect(merged.exitCode).toBe(1)
    expect(merged.stdout).toContain(
      "CONFLICT (modify/delete): gone.txt deleted in 'feature' and modified in 'main'.",
    )
    expect(merged.stdout).toContain("Version 'main' of 'gone.txt' left in tree.")
    expect(fs.readFileSync(path.join(root, 'gone.txt'), 'utf8')).toBe('main edit')

    const short = await run(root, ['status', '--porcelain'])
    expect(short.stdout).toBe('UD gone.txt\n')
    const long = await run(root, ['status'])
    expect(long.stdout).toContain('  deleted by them: gone.txt')

    // keep our version and finish
    await run(root, ['add', 'gone.txt'])
    const continued = await run(root, ['merge', '--continue'])
    expect(continued.exitCode, continued.stderr).toBe(0)
    expect(fs.readFileSync(path.join(root, 'gone.txt'), 'utf8')).toBe('main edit')
    expect((await run(root, ['status', '--porcelain'])).stdout).toBe('')
  })

  it('requires a merge in progress for continue and abort', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    expect((await run(root, ['init', '-b', 'main'])).exitCode).toBe(0)
    await run(root, ['config', 'user.name', 'Idle Test'])
    await run(root, ['config', 'user.email', 'idle@example.test'])
    await run(root, ['add', '.'])
    await run(root, ['commit', '-m', 'base'])

    const continued = await run(root, ['merge', '--continue'])
    expect(continued.exitCode).toBe(1)
    expect(continued.stderr).toContain('merge --continue requires a merge in progress')

    const aborted = await run(root, ['merge', '--abort'])
    expect(aborted.exitCode).toBe(1)
    expect(aborted.stderr).toContain('merge --abort requires a merge in progress')
  })

  it('fails closed when MERGE_HEAD is corrupted', async () => {
    const { root } = await conflictedWorkspace()
    fs.writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), 'not-an-oid\n')

    const continued = await run(root, ['merge', '--continue'])
    expect(continued.exitCode).toBe(128)
    expect(continued.stderr).toContain('corrupted')

    const committed = await run(root, ['commit', '-m', 'x'])
    expect(committed.exitCode).toBe(128)
    expect(committed.stderr).toContain('corrupted')

    // status keeps working: it only checks MERGE_HEAD presence, not its content
    expect((await run(root, ['status', '--porcelain'])).exitCode).toBe(0)
  })

  it('reports incomplete merge state when MERGE_HEAD is missing but conflicts remain', async () => {
    const { root } = await conflictedWorkspace()
    fs.rmSync(path.join(root, '.git', 'MERGE_HEAD'))
    fs.rmSync(path.join(root, '.git', 'ORIG_HEAD'))
    fs.rmSync(path.join(root, '.git', 'MERGE_MSG'))

    const committed = await run(root, ['commit', '-m', 'x'])
    expect(committed.exitCode).toBe(1)
    expect(committed.stderr).toContain('.git/MERGE_HEAD is missing')
    expect(committed.stderr).toContain('merge state is incomplete')

    const checkout = await run(root, ['checkout', 'feature'])
    expect(checkout.exitCode).toBe(1)
    expect(checkout.stderr).toContain('checkout is refused while a merge is in progress')

    // abort still works from the unmerged index alone
    const aborted = await run(root, ['merge', '--abort'])
    expect(aborted.exitCode, aborted.stderr).toBe(0)
    expect(fs.readFileSync(path.join(root, 'shared.txt'), 'utf8')).toBe('main-side')
    expect((await run(root, ['status', '--porcelain'])).stdout).toBe('')
  })
})