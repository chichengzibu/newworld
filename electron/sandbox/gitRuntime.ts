import fs from 'node:fs'
import path from 'node:path'
import * as git from 'isomorphic-git'
import type { HttpClient } from 'isomorphic-git/http/node'
import {
  createPublicHttpsGitClient,
  parsePublicHttpsGitUrl,
} from './gitRuntimeHttp'
import {
  GitRemoteError,
  commandRemoteClone,
  commandRemoteFetch,
  commandRemotePull,
} from './gitRuntimeRemote'
import { isSafeGitRefName } from './gitRefs'
import {
  GitIndexParseError,
  parseUnmergedIndexEntries,
  type UnmergedIndexEntry,
} from './gitIndexUnmerged'
import {
  clearMergeState,
  mergeStatePath,
  readMergeState,
  writeMergeState,
  type MergeState,
} from './gitMergeState'

export interface GitRuntimeRunOptions {
  cwd: string
  /** Test seam; production uses the unauthenticated public HTTPS client. */
  http?: HttpClient
}

export interface GitRuntimeResult {
  exitCode: number
  stdout: string
  stderr: string
}

const VERSION = '1.45.1'
const DEFAULT_BRANCH = 'main'
const DEFAULT_AUTHOR_NAME = 'New World'
const DEFAULT_AUTHOR_EMAIL = 'newworld@localhost'

const UNSUPPORTED_COMMANDS = new Set([
  'restore',
  'rebase',
  'reset',
  'revert',
  'cherry-pick',
  'push',
  'submodule',
  'worktree',
  'stash',
  'tag',
  'gc',
  'fsck',
  'filter-branch',
])

class GitCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message)
  }
}

/**
 * Signals that a merge stopped on conflicts: the worktree now carries the
 * conflict markers and .git holds MERGE_HEAD/ORIG_HEAD/MERGE_MSG. Reported
 * on stdout with exit code 1, mirroring git's own conflict output.
 */
class MergeConflictOutcome extends Error {
  constructor(readonly stdout: string) {
    super('merge stopped on conflicts')
    this.name = 'MergeConflictOutcome'
  }
}

function isGitErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === code
  )
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function canonicalExistingAncestor(candidate: string): string {
  let current = path.resolve(candidate)
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) throw new GitCommandError('cannot resolve workspace ancestry', 128)
    current = parent
  }
  return fs.realpathSync(current)
}

function resolveInsideWorkspace(workspace: string, requested: string): string {
  const root = path.resolve(workspace)
  const resolved = path.resolve(root, requested)
  if (!isInside(root, resolved)) {
    throw new GitCommandError(`path escapes the AppContainer workspace: ${requested}`, 128)
  }
  const canonicalRoot = canonicalExistingAncestor(root)
  const canonicalTarget = canonicalExistingAncestor(resolved)
  if (!isInside(canonicalRoot, canonicalTarget)) {
    throw new GitCommandError(
      `path escapes the AppContainer workspace through a link: ${requested}`,
      128,
    )
  }
  return resolved
}

function findRepositoryRoot(start: string, workspace: string): string {
  let current = path.resolve(start)
  const boundary = path.resolve(workspace)
  while (isInside(boundary, current)) {
    const marker = path.join(current, '.git')
    if (fs.existsSync(marker)) return current
    if (current === boundary) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  throw new GitCommandError('not a git repository (or any parent within the workspace)', 128)
}

function normalizeGlobalArgs(
  workspace: string,
  args: string[],
): { cwd: string; command: string; args: string[] } {
  let cwd = path.resolve(workspace)
  let index = 0
  while (index < args.length) {
    const value = args[index]
    if (value === '--no-pager' || value === '--no-color') {
      index++
      continue
    }
    if (value === '-C') {
      const directory = args[index + 1]
      if (!directory) throw new GitCommandError('-C requires a directory', 129)
      cwd = resolveInsideWorkspace(workspace, directory)
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
        throw new GitCommandError(`cannot change to '${directory}': not a directory`, 128)
      }
      index += 2
      continue
    }
    if (value.startsWith('-C') && value.length > 2) {
      cwd = resolveInsideWorkspace(workspace, value.slice(2))
      index++
      continue
    }
    break
  }
  return { cwd, command: args[index] ?? '', args: args.slice(index + 1) }
}

function usage(): string {
  return [
    'usage: git <command> [<args>]',
    '',
    'Supported local commands:',
    '  version | --version',
    '  init [directory] [--initial-branch=<name>]',
    '  status [--short|--porcelain] [--branch]',
    '  add [-A|--all] <path>...',
    '  commit -m <message> [--amend] [--allow-empty]',
    '  log [--oneline] [-n <count>] [<ref>]',
    '  branch [<name>]',
    '  checkout <branch>',
    '  switch <branch>',
    '  merge <ref> | merge --continue | merge --abort',
    '  remote [-v] | get-url <name> | add|set-url <name> <https-url> | remove <name> | rename <old> <new> | show <name>',
    '  config [--get] <key> [<value>]',
    '  rev-parse --show-toplevel|--git-dir|--is-inside-work-tree',
    '  clone <https-url> [directory] [--depth <n>] [--branch <name>]',
    '  fetch [remote] [branch] [--depth <n>]',
    '  pull [remote] [branch] [--depth <n>] [--no-tags]',
    '  push [remote] [branch] [--set-upstream]',
    '',
    'Remote operations support HTTPS only. This AppContainer runtime handles',
    'unauthenticated public repositories; private remotes execute in the trusted',
    'main process. Push is main-process only. A conflicted merge is left in the',
    'worktree with conflict markers and merge state; resolve the files, stage',
    'them with add, then run merge --continue or merge --abort. SSH, URL',
    'credentials, force push and history-rewrite commands fail closed.',
  ].join('\n')
}

function parseOptionValue(
  args: string[],
  index: number,
  name: string,
): { value: string; next: number } {
  const current = args[index]
  if (current.startsWith(`${name}=`)) {
    return { value: current.slice(name.length + 1), next: index + 1 }
  }
  const value = args[index + 1]
  if (value === undefined) throw new GitCommandError(`${name} requires a value`, 129)
  return { value, next: index + 2 }
}

async function commandInit(repoCwd: string, args: string[]): Promise<string> {
  let directory = repoCwd
  let branch = DEFAULT_BRANCH
  for (let index = 0; index < args.length;) {
    const value = args[index]
    if (value === '-b' || value === '--initial-branch') {
      const parsed = parseOptionValue(args, index, value)
      branch = parsed.value
      index = parsed.next
      continue
    }
    if (value.startsWith('--initial-branch=')) {
      branch = value.slice('--initial-branch='.length)
      index++
      continue
    }
    if (value.startsWith('-')) {
      throw new GitCommandError(`unsupported init option: ${value}`, 129)
    }
    if (directory !== repoCwd) throw new GitCommandError('init accepts at most one directory', 129)
    directory = resolveInsideWorkspace(repoCwd, value)
    index++
  }
  if (!branch || branch.startsWith('-')) throw new GitCommandError('invalid initial branch name', 128)
  fs.mkdirSync(directory, { recursive: true })
  const existing = fs.existsSync(path.join(directory, '.git'))
  await git.init({ fs, dir: directory, defaultBranch: branch })
  return `${existing ? 'Reinitialized' : 'Initialized'} empty Git repository in ${path.join(directory, '.git')}${path.sep}\n`
}

type StatusRow = [string, number, number, number]

function isUntrackedRuntimeTemp([filepath, head]: StatusRow): boolean {
  if (head !== 0) return false
  const normalized = filepath.replace(/\\/g, '/')
  return normalized === '.nw-tmp' || normalized.startsWith('.nw-tmp/')
}

function porcelainRow([filepath, head, workdir, stage]: StatusRow): string | null {
  if (head === 0 && stage === 0) return `?? ${filepath}`
  if (head === 0 && stage === 2) return workdir === 2 ? `A  ${filepath}` : `AD ${filepath}`
  if (head === 0 && stage === 3) return `AM ${filepath}`
  if (head === 1 && workdir === 0 && stage === 0) return `D  ${filepath}`
  if (head === 1 && workdir === 0 && stage === 1) return ` D ${filepath}`
  if (head === 1 && stage === 0) return `D  ${filepath}`
  if (head === 1 && stage === 1 && workdir === 2) return ` M ${filepath}`
  if (head === 1 && stage === 2 && workdir === 2) return `M  ${filepath}`
  if (head === 1 && stage === 3 && workdir === 2) return `MM ${filepath}`
  if (head === 2 && stage !== 1) return `M  ${filepath}`
  return null
}

function listUnmergedPaths(repoDir: string): UnmergedIndexEntry[] {
  const indexPath = path.join(repoDir, '.git', 'index')
  if (!fs.existsSync(indexPath)) return []
  let buffer: Buffer
  try {
    buffer = fs.readFileSync(indexPath)
  } catch (error) {
    throw new GitCommandError(
      `cannot read .git/index for conflict inspection: ${(error as Error).message}`,
      128,
    )
  }
  try {
    return parseUnmergedIndexEntries(buffer)
  } catch (error) {
    if (error instanceof GitIndexParseError) {
      throw new GitCommandError(`cannot inspect merge conflicts: ${error.message}`, 128)
    }
    throw error
  }
}

function mergeInProgress(repoDir: string): boolean {
  if (fs.existsSync(mergeStatePath(repoDir, 'MERGE_HEAD'))) return true
  return listUnmergedPaths(repoDir).length > 0
}

function unmergedLabel(entry: UnmergedIndexEntry): string {
  const has = (stage: number): boolean => entry.stages.includes(stage)
  if (has(1) && has(2) && has(3)) return 'both modified'
  if (has(1) && has(3)) return 'deleted by us'
  if (has(1) && has(2)) return 'deleted by them'
  return 'unmerged'
}

function unmergedPorcelainCode(entry: UnmergedIndexEntry): string {
  const has = (stage: number): boolean => entry.stages.includes(stage)
  if (has(1) && has(2) && has(3)) return `UU ${entry.filepath}`
  if (has(1) && has(3)) return `DU ${entry.filepath}`
  if (has(1) && has(2)) return `UD ${entry.filepath}`
  return `UU ${entry.filepath}`
}

function conflictReport(
  data: {
    filepaths?: string[]
    bothModified?: string[]
    deleteByUs?: string[]
    deleteByTheirs?: string[]
  },
  current: string,
  target: string,
): string {
  const deleteByUs = new Set(data.deleteByUs ?? [])
  const deleteByTheirs = new Set(data.deleteByTheirs ?? [])
  const lines: string[] = []
  for (const filepath of data.filepaths ?? []) {
    if (deleteByUs.has(filepath)) {
      lines.push(
        `CONFLICT (modify/delete): ${filepath} deleted in '${current}' and modified in '${target}'.`,
        `Version '${target}' of '${filepath}' left in tree.`,
      )
    } else if (deleteByTheirs.has(filepath)) {
      lines.push(
        `CONFLICT (modify/delete): ${filepath} deleted in '${target}' and modified in '${current}'.`,
        `Version '${current}' of '${filepath}' left in tree.`,
      )
    } else {
      lines.push(`CONFLICT (content): Merge conflict in ${filepath}`)
    }
  }
  lines.push('Automatic merge failed; fix conflicts and then commit the result.')
  return `${lines.join('\n')}\n`
}

async function commandStatus(repoDir: string, args: string[]): Promise<string> {
  let short = false
  let showBranch = false
  for (const value of args) {
    if (value === '--short' || value === '--porcelain') short = true
    else if (value === '--branch' || value === '-b') showBranch = true
    else if (value === '--untracked-files=all' || value === '-uall') {
      // statusMatrix already enumerates untracked files.
    } else {
      throw new GitCommandError(`unsupported status option: ${value}`, 129)
    }
  }
  const unmerged = listUnmergedPaths(repoDir)
  const unmergedByPath = new Set(unmerged.map((entry) => entry.filepath))
  const branch = (await git.currentBranch({ fs, dir: repoDir, test: true })) ?? 'HEAD'
  const rows = ((await git.statusMatrix({
    fs,
    dir: repoDir,
    refresh: true,
  })) as StatusRow[])
    .filter((row) => !isUntrackedRuntimeTemp(row))
    .filter((row) => !unmergedByPath.has(row[0]))
  const porcelain = rows.map(porcelainRow).filter((line): line is string => line !== null)

  if (short) {
    const lines = [
      ...(showBranch ? [`## ${branch}`] : []),
      ...porcelain,
      ...unmerged.map((entry) => unmergedPorcelainCode(entry)),
    ]
    return lines.join('\n') + (lines.length ? '\n' : '')
  }

  const staged = porcelain.filter((line) => line[0] !== ' ' && line[0] !== '?')
  const unstaged = porcelain.filter((line) => line[0] === ' ' || line[1] !== ' ')
  const untracked = porcelain.filter((line) => line.startsWith('??'))
  const lines = [`On branch ${branch}`, '']
  if (unmerged.length > 0) {
    lines.push('You have unmerged paths.', '')
  }
  if (porcelain.length === 0 && unmerged.length === 0) {
    lines.push('nothing to commit, working tree clean')
  } else {
    if (staged.length > 0) {
      lines.push('Changes to be committed:', ...staged.map((line) => `  ${line}`), '')
    }
    if (unstaged.length > 0) {
      lines.push('Changes not staged for commit:', ...unstaged.map((line) => `  ${line}`), '')
    }
    if (untracked.length > 0) {
      lines.push('Untracked files:', ...untracked.map((line) => `  ${line}`), '')
    }
  }
  if (unmerged.length > 0) {
    lines.push('Unmerged paths:', '  (use "git add <file>..." to mark resolution)')
    for (const entry of unmerged) {
      lines.push(`  ${unmergedLabel(entry)}: ${entry.filepath}`)
    }
    lines.push(
      '',
      'fix conflicts and run "git merge --continue", or run "git merge --abort"',
      '',
    )
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function matchesPathspec(filepath: string, spec: string): boolean {
  const normalized = spec.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (normalized === '' || normalized === '.') return true
  return filepath === normalized || filepath.startsWith(`${normalized}/`)
}

async function commandAdd(repoDir: string, args: string[]): Promise<string> {
  const paths: string[] = []
  let all = false
  for (const value of args) {
    if (value === '-A' || value === '--all') all = true
    else if (value.startsWith('-')) throw new GitCommandError(`unsupported add option: ${value}`, 129)
    else {
      if (path.isAbsolute(value)) {
        throw new GitCommandError('absolute paths are not accepted; use a workspace-relative path', 128)
      }
      const resolved = resolveInsideWorkspace(repoDir, value)
      if (!isInside(repoDir, resolved)) {
        throw new GitCommandError(`path escapes the repository: ${value}`, 128)
      }
      paths.push(value)
    }
  }
  if (!all && paths.length === 0) {
    throw new GitCommandError('nothing specified, nothing added', 128)
  }

  const rows = (await git.statusMatrix({ fs, dir: repoDir, refresh: true })) as StatusRow[]
  for (const [filepath, head, workdir, stage] of rows) {
    if (isUntrackedRuntimeTemp([filepath, head, workdir, stage])) continue
    if (!all && !paths.some((spec) => matchesPathspec(filepath, spec))) continue
    if (head !== 0 && workdir === 0) {
      await git.remove({ fs, dir: repoDir, filepath })
    } else if (stage !== 2) {
      await git.add({ fs, dir: repoDir, filepath })
    }
  }
  return ''
}

async function commandCommit(repoDir: string, args: string[]): Promise<string> {
  const messages: string[] = []
  let amend = false
  let allowEmpty = false
  for (let index = 0; index < args.length;) {
    const value = args[index]
    if (value === '-m' || value === '--message') {
      const parsed = parseOptionValue(args, index, value)
      messages.push(parsed.value)
      index = parsed.next
    } else if (value.startsWith('--message=')) {
      messages.push(value.slice('--message='.length))
      index++
    } else if (value === '--amend') {
      amend = true
      index++
    } else if (value === '--allow-empty') {
      allowEmpty = true
      index++
    } else if (value === '--no-verify' || value === '-n') {
      index++
    } else {
      throw new GitCommandError(`unsupported commit option: ${value}`, 129)
    }
  }
  const mergeState = readMergeState(repoDir)
  const unmerged = listUnmergedPaths(repoDir)
  if (mergeState || unmerged.length > 0) {
    if (amend) {
      throw new GitCommandError(
        'commit --amend is not available while a merge is in progress',
        1,
      )
    }
    if (!mergeState) {
      throw new GitCommandError(
        'unmerged paths are present but .git/MERGE_HEAD is missing; the merge state is incomplete - run merge --abort to restore the pre-merge state and retry the merge',
        1,
      )
    }
    if (unmerged.length > 0) {
      throw new GitCommandError(
        `cannot complete the merge: unresolved conflicts remain in ${unmerged
          .map((entry) => entry.filepath)
          .join(', ')}; resolve them, stage the result with git add, then run merge --continue`,
        1,
      )
    }
    return finishMerge(repoDir, mergeState, messages.length > 0 ? messages.join('\n\n') : undefined)
  }

  if (messages.length === 0) {
    throw new GitCommandError('commit requires -m <message>; interactive editors are unavailable', 128)
  }
  const message = messages.join('\n\n')
  const author = await resolveCommitIdentity(repoDir)
  const oid = await git.commit({
    fs,
    dir: repoDir,
    message,
    author,
    committer: author,
    amend,
    disallowEmpty: !allowEmpty,
  })
  const branch = (await git.currentBranch({ fs, dir: repoDir, test: true })) ?? 'HEAD'
  return `[${branch} ${oid.slice(0, 7)}] ${message.split('\n')[0]}\n`
}

async function resolveCommitIdentity(repoDir: string): Promise<{
  name: string
  email: string
}> {
  const authorName = await git.getConfig({ fs, dir: repoDir, path: 'user.name' })
  const authorEmail = await git.getConfig({ fs, dir: repoDir, path: 'user.email' })
  return {
    name: typeof authorName === 'string' && authorName ? authorName : DEFAULT_AUTHOR_NAME,
    email: typeof authorEmail === 'string' && authorEmail ? authorEmail : DEFAULT_AUTHOR_EMAIL,
  }
}

async function commandLog(repoDir: string, args: string[]): Promise<string> {
  let depth = 20
  let oneline = false
  let ref: string | undefined
  for (let index = 0; index < args.length;) {
    const value = args[index]
    if (value === '--oneline') {
      oneline = true
      index++
    } else if (value === '-n' || value === '--max-count') {
      const parsed = parseOptionValue(args, index, value)
      depth = Number(parsed.value)
      index = parsed.next
    } else if (value.startsWith('--max-count=')) {
      depth = Number(value.slice('--max-count='.length))
      index++
    } else if (value.startsWith('-n') && value.length > 2) {
      depth = Number(value.slice(2))
      index++
    } else if (value.startsWith('-')) {
      throw new GitCommandError(`unsupported log option: ${value}`, 129)
    } else if (ref) {
      throw new GitCommandError('log accepts at most one ref', 129)
    } else {
      ref = value
      index++
    }
  }
  if (!Number.isInteger(depth) || depth < 1 || depth > 1000) {
    throw new GitCommandError('log depth must be between 1 and 1000', 129)
  }
  let entries: Awaited<ReturnType<typeof git.log>>
  try {
    entries = await git.log({ fs, dir: repoDir, depth, ...(ref ? { ref } : {}) })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/not found|does not have any commits|Could not find/i.test(message)) {
      throw new GitCommandError('your current branch does not have any commits yet', 128)
    }
    throw error
  }
  if (oneline) {
    return entries.map(({ oid, commit }) => `${oid.slice(0, 7)} ${commit.message.split('\n')[0]}`).join('\n') +
      (entries.length ? '\n' : '')
  }
  return entries.map(({ oid, commit }) => {
    const timestamp = commit.committer.timestamp * 1000
    const date = new Date(timestamp).toISOString()
    const indented = commit.message.trimEnd().split('\n').map((line) => `    ${line}`).join('\n')
    return [
      `commit ${oid}`,
      `Author: ${commit.author.name} <${commit.author.email}>`,
      `Date:   ${date}`,
      '',
      indented,
    ].join('\n')
  }).join('\n\n') + (entries.length ? '\n' : '')
}

async function commandBranch(repoDir: string, args: string[]): Promise<string> {
  if (args.some((value) => value.startsWith('-'))) {
    throw new GitCommandError('branch deletion, renaming and remotes are not enabled', 129)
  }
  if (args.length === 0) {
    const current = (await git.currentBranch({ fs, dir: repoDir, test: true })) ?? ''
    const branches = await git.listBranches({ fs, dir: repoDir })
    return `${branches.sort().map((name) => `${name === current ? '*' : ' '} ${name}`).join('\n')}\n`
  }
  if (args.length !== 1) throw new GitCommandError('branch accepts one name', 129)
  if (!isSafeGitRefName(args[0])) {
    throw new GitCommandError(`invalid branch name: ${args[0]}`, 128)
  }
  await git.branch({ fs, dir: repoDir, ref: args[0] })
  return ''
}

function assertSafeRemoteName(name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new GitCommandError(`invalid remote name: ${name}`, 128)
  }
}

function parseRemoteConfigUrl(raw: string): string {
  try {
    return parsePublicHttpsGitUrl(raw).toString()
  } catch (error) {
    throw new GitCommandError(
      error instanceof Error ? error.message : String(error),
      2,
    )
  }
}

async function commandRemote(repoDir: string, args: string[]): Promise<string> {
  const remotes = (await git.listRemotes({ fs, dir: repoDir }))
    .sort((left, right) => left.remote.localeCompare(right.remote))

  if (args.length === 0 || (args.length === 1 && args[0] === '-v')) {
    if (args[0] === '-v') {
      return remotes.map(({ remote, url }) =>
        `${remote}\t${url} (fetch)\n${remote}\t${url} (push)`,
      ).join('\n') + (remotes.length ? '\n' : '')
    }
    return remotes.map(({ remote }) => remote).join('\n') +
      (remotes.length ? '\n' : '')
  }

  const operation = args[0]
  if (operation === 'get-url') {
    if (args.length !== 2) throw new GitCommandError('remote get-url requires one name', 129)
    const name = args[1]
    assertSafeRemoteName(name)
    const match = remotes.find(({ remote }) => remote === name)
    if (!match) throw new GitCommandError(`remote '${name}' is not configured`, 128)
    return `${parseRemoteConfigUrl(match.url)}\n`
  }

  if (operation === 'add' || operation === 'set-url') {
    if (args.length !== 3) {
      throw new GitCommandError(`remote ${operation} requires <name> <https-url>`, 129)
    }
    const name = args[1]
    assertSafeRemoteName(name)
    const exists = remotes.some(({ remote }) => remote === name)
    if (operation === 'add' && exists) {
      throw new GitCommandError(`remote '${name}' already exists`, 128)
    }
    if (operation === 'set-url' && !exists) {
      throw new GitCommandError(`remote '${name}' is not configured`, 128)
    }
    const url = parseRemoteConfigUrl(args[2])
    await git.addRemote({
      fs,
      dir: repoDir,
      remote: name,
      url,
      force: operation === 'set-url',
    })
    return ''
  }

  if (operation === 'remove' || operation === 'rm') {
    if (args.length !== 2) throw new GitCommandError('remote remove requires one name', 129)
    const name = args[1]
    assertSafeRemoteName(name)
    if (!remotes.some(({ remote }) => remote === name)) {
      throw new GitCommandError(`remote '${name}' is not configured`, 128)
    }
    await git.deleteRemote({ fs, dir: repoDir, remote: name })
    return ''
  }

  if (operation === 'prune') {
    throw new GitCommandError(
      'remote prune is not enabled; it must contact the remote from the trusted main process',
      129,
    )
  }

  if (operation === 'show') {
    if (args.length !== 2) throw new GitCommandError('remote show requires one name', 129)
    const name = args[1]
    assertSafeRemoteName(name)
    const match = remotes.find(({ remote }) => remote === name)
    if (!match) throw new GitCommandError(`remote '${name}' is not configured`, 128)
    const url = parseRemoteConfigUrl(match.url)
    const pushRaw = await git.getConfig({ fs, dir: repoDir, path: `remote.${name}.push` })
    const pushURL =
      typeof pushRaw === 'string' && pushRaw ? parseRemoteConfigUrl(pushRaw) : url
    const tracking = (await git.listBranches({ fs, dir: repoDir, remote: name }))
      .filter((ref) => !ref.endsWith('^{}'))
    const upstream: string[] = []
    for (const branch of await git.listBranches({ fs, dir: repoDir })) {
      const remoteName = await git.getConfig({ fs, dir: repoDir, path: `branch.${branch}.remote` })
      if (typeof remoteName !== 'string' || remoteName !== name) continue
      const mergeRaw = await git.getConfig({ fs, dir: repoDir, path: `branch.${branch}.merge` })
      const mergeBranch =
        typeof mergeRaw === 'string' && mergeRaw.startsWith('refs/heads/')
          ? mergeRaw.slice('refs/heads/'.length)
          : typeof mergeRaw === 'string' && mergeRaw
            ? mergeRaw
            : '(unknown)'
      upstream.push(`    ${branch} -> ${name}/${mergeBranch}`)
    }
    const lines = [
      `* remote ${name}`,
      `  Fetch URL: ${url}`,
      `  Push  URL: ${pushURL}`,
      '  Remote-tracking branches:',
    ]
    if (tracking.length === 0) {
      lines.push('    (none)')
    } else {
      for (const ref of tracking) lines.push(`    ${name}/${ref}`)
    }
    lines.push('  Upstream branches:')
    if (upstream.length === 0) {
      lines.push('    (none)')
    } else {
      lines.push(...upstream)
    }
    return `${lines.join('\n')}\n`
  }

  if (operation === 'rename') {
    if (args.length !== 3) throw new GitCommandError('remote rename requires <old> <new>', 129)
    const oldName = args[1]
    const newName = args[2]
    assertSafeRemoteName(oldName)
    assertSafeRemoteName(newName)
    if (!remotes.some(({ remote }) => remote === oldName)) {
      throw new GitCommandError(`remote '${oldName}' is not configured`, 128)
    }
    if (remotes.some(({ remote }) => remote === newName)) {
      throw new GitCommandError(`remote '${newName}' already exists`, 128)
    }
    const match = remotes.find(({ remote }) => remote === oldName)
    if (!match) throw new GitCommandError(`remote '${oldName}' is not configured`, 128)
    const url = parseRemoteConfigUrl(match.url)
    const fetchRaw = await git.getConfig({ fs, dir: repoDir, path: `remote.${oldName}.fetch` })
    const pushRaw = await git.getConfig({ fs, dir: repoDir, path: `remote.${oldName}.push` })

    // Resolve every tracking ref before writing anything, so a corrupt ref
    // fails closed instead of leaving a half-renamed remote behind.
    const tracking = (await git.listBranches({ fs, dir: repoDir, remote: oldName }))
      .filter((ref) => !ref.endsWith('^{}'))
    const migrated: Array<{ ref: string; oid: string }> = []
    for (const ref of tracking) {
      const oid = await git.resolveRef({
        fs,
        dir: repoDir,
        ref: `refs/remotes/${oldName}/${ref}`,
      })
      migrated.push({ ref, oid })
    }
    for (const { ref, oid } of migrated) {
      await git.writeRef({
        fs,
        dir: repoDir,
        ref: `refs/remotes/${newName}/${ref}`,
        value: oid,
        force: true,
      })
    }

    await git.addRemote({ fs, dir: repoDir, remote: newName, url })
    if (typeof fetchRaw === 'string' && fetchRaw) {
      await git.setConfig({
        fs,
        dir: repoDir,
        path: `remote.${newName}.fetch`,
        value: fetchRaw.split(`refs/remotes/${oldName}/`).join(`refs/remotes/${newName}/`),
      })
    }
    if (typeof pushRaw === 'string' && pushRaw) {
      await git.setConfig({ fs, dir: repoDir, path: `remote.${newName}.push`, value: pushRaw })
    }

    // Re-point local branches whose upstream was the old remote.
    for (const branch of await git.listBranches({ fs, dir: repoDir })) {
      const remoteName = await git.getConfig({ fs, dir: repoDir, path: `branch.${branch}.remote` })
      if (typeof remoteName === 'string' && remoteName === oldName) {
        await git.setConfig({ fs, dir: repoDir, path: `branch.${branch}.remote`, value: newName })
      }
    }

    await git.deleteRemote({ fs, dir: repoDir, remote: oldName })
    for (const { ref } of migrated) {
      await git.deleteRef({ fs, dir: repoDir, ref: `refs/remotes/${oldName}/${ref}` })
    }
    return `Renamed remote '${oldName}' to '${newName}'.\n`
  }

  throw new GitCommandError(
    `unsupported remote operation: ${operation}; HTTPS add/set-url/remove/rename/show are allowed`,
    129,
  )
}

async function commandCheckout(repoDir: string, args: string[]): Promise<string> {
  if (mergeInProgress(repoDir)) {
    throw new GitCommandError(
      'checkout is refused while a merge is in progress; run merge --continue or merge --abort first',
      1,
    )
  }
  if (args.length !== 1 || args[0].startsWith('-')) {
    throw new GitCommandError('checkout requires one branch name', 129)
  }
  const branch = args[0]
  if (!isSafeGitRefName(branch)) {
    throw new GitCommandError(`invalid branch name: ${branch}`, 128)
  }
  const branches = await git.listBranches({ fs, dir: repoDir })
  if (!branches.includes(branch)) {
    throw new GitCommandError(`branch '${branch}' does not exist`, 128)
  }
  const current = await git.currentBranch({ fs, dir: repoDir, fullname: false, test: true })
  if (current === branch) return `Already on '${branch}'.\n`
  await git.checkout({
    fs,
    dir: repoDir,
    ref: branch,
    force: false,
  })
  return `Switched to branch '${branch}'.\n`
}

async function finishMerge(
  repoDir: string,
  state: MergeState,
  messageOverride?: string,
): Promise<string> {
  if (!state.ourOid) {
    throw new GitCommandError(
      'merge state is incomplete: .git/ORIG_HEAD is missing; run merge --abort and retry the merge',
      128,
    )
  }
  const unresolved = listUnmergedPaths(repoDir)
  if (unresolved.length > 0) {
    throw new GitCommandError(
      `cannot complete the merge: unresolved conflicts remain in ${unresolved
        .map((entry) => entry.filepath)
        .join(', ')}; resolve them, stage the result with git add, then run merge --continue`,
      1,
    )
  }
  const branch = (await git.currentBranch({ fs, dir: repoDir, fullname: false, test: true }))
  if (!branch) {
    throw new GitCommandError('cannot complete the merge: a named current branch is required', 128)
  }
  const headOid = await git.resolveRef({ fs, dir: repoDir, ref: branch })
  if (headOid !== state.ourOid) {
    throw new GitCommandError(
      `merge state is inconsistent: '${branch}' moved to ${headOid.slice(0, 7)} but the merge started at ${state.ourOid.slice(0, 7)}; run merge --abort and retry the merge`,
      1,
    )
  }
  const identity = await resolveCommitIdentity(repoDir)
  const message =
    messageOverride ?? state.message ?? `Merge ${state.theirOid.slice(0, 7)} into '${branch}'`
  const oid = await git.commit({
    fs,
    dir: repoDir,
    message,
    author: identity,
    committer: identity,
    parent: [state.ourOid, state.theirOid],
  })
  clearMergeState(repoDir)
  return `[${branch} ${oid.slice(0, 7)}] ${message.split('\n')[0]}\n`
}

async function commandMergeContinue(repoDir: string): Promise<string> {
  const state = readMergeState(repoDir)
  if (!state) {
    throw new GitCommandError(
      'merge --continue requires a merge in progress; .git/MERGE_HEAD is missing',
      1,
    )
  }
  return finishMerge(repoDir, state)
}

async function commandMergeAbort(repoDir: string): Promise<string> {
  const state = readMergeState(repoDir)
  const unmerged = listUnmergedPaths(repoDir)
  if (!state && unmerged.length === 0) {
    throw new GitCommandError('merge --abort requires a merge in progress', 1)
  }
  const branch = (await git.currentBranch({ fs, dir: repoDir, fullname: false, test: true }))
  if (!branch) {
    throw new GitCommandError('merge --abort requires a named current branch', 128)
  }
  const headOid = await git.resolveRef({ fs, dir: repoDir, ref: branch })
  if (state && state.ourOid && headOid !== state.ourOid) {
    throw new GitCommandError(
      `merge state is inconsistent: '${branch}' moved to ${headOid.slice(0, 7)} but the merge started at ${state.ourOid.slice(0, 7)}`,
      1,
    )
  }
  try {
    await git.abortMerge({ fs, dir: repoDir, commit: headOid })
  } catch (error) {
    if (isGitErrorCode(error, 'IndexResetError')) {
      const data = (error as { data?: { filepath?: string } }).data
      throw new GitCommandError(
        `merge --abort refused: '${data?.filepath ?? 'unknown'}' has both staged and unstaged changes; stage it with git add or complete the merge, then retry`,
        1,
      )
    }
    throw error
  }
  // abortMerge silently skips unmerged paths that are absent from the
  // pre-merge commit (deleted-by-us conflicts): their worktree files and
  // index stage entries would survive. Remove them here so the repository
  // truly returns to its pre-merge state.
  const headFiles = new Set(await git.listFiles({ fs, dir: repoDir, ref: headOid }))
  for (const entry of unmerged) {
    if (headFiles.has(entry.filepath)) continue
    await git.remove({ fs, dir: repoDir, filepath: entry.filepath })
    fs.rmSync(path.join(repoDir, entry.filepath), { force: true })
  }
  clearMergeState(repoDir)
  return `Aborted merge; restored the pre-merge state (${headOid.slice(0, 7)}).\n`
}

async function commandMerge(repoDir: string, args: string[]): Promise<string> {
  let target: string | null = null
  let mode: 'merge' | 'continue' | 'abort' = 'merge'
  for (const value of args) {
    if (value === '--abort' || value === '--continue') {
      if (mode !== 'merge') {
        throw new GitCommandError('merge accepts at most one of --abort or --continue', 129)
      }
      mode = value === '--abort' ? 'abort' : 'continue'
    } else if (value.startsWith('-')) {
      throw new GitCommandError(`unsupported merge option: ${value}`, 129)
    } else {
      if (target !== null) {
        throw new GitCommandError('merge requires one branch or ref', 129)
      }
      target = value
    }
  }
  if (mode !== 'merge') {
    if (target !== null) {
      throw new GitCommandError('merge --abort and merge --continue do not accept refs', 129)
    }
    return mode === 'abort' ? commandMergeAbort(repoDir) : commandMergeContinue(repoDir)
  }
  if (target === null) {
    throw new GitCommandError('merge requires one branch or ref', 129)
  }
  if (!isSafeGitRefName(target)) {
    throw new GitCommandError(`invalid merge ref: ${target}`, 128)
  }
  if (mergeInProgress(repoDir)) {
    throw new GitCommandError(
      `a merge is already in progress; resolve conflicts and run merge --continue, or run merge --abort before merging '${target}'`,
      1,
    )
  }
  const current = await git.currentBranch({ fs, dir: repoDir, fullname: false, test: true })
  if (!current) {
    throw new GitCommandError('merge requires a named current branch', 128)
  }
  const currentOid = await git.resolveRef({ fs, dir: repoDir, ref: current })
  const targetOid = await git.resolveRef({ fs, dir: repoDir, ref: target })
  if (targetOid === currentOid) return 'Already up to date.\n'
  const isFastForward = await git.isDescendent({
    fs,
    dir: repoDir,
    oid: targetOid,
    ancestor: currentOid,
    depth: -1,
  })
  if (isFastForward) {
    return fastForwardMerge(repoDir, current, currentOid, targetOid)
  }

  const alreadyMerged = await git.isDescendent({
    fs,
    dir: repoDir,
    oid: currentOid,
    ancestor: targetOid,
    depth: -1,
  })
  if (alreadyMerged) return 'Already up to date.\n'

  const rows = ((await git.statusMatrix({
    fs,
    dir: repoDir,
    refresh: true,
  })) as StatusRow[]).filter((row) => !isUntrackedRuntimeTemp(row))
  if (rows.some((row) => porcelainRow(row) !== null)) {
    throw new GitCommandError(
      `merge refused: local changes are present; commit or stash them before merging '${target}'`,
      1,
    )
  }

  const identity = await resolveCommitIdentity(repoDir)
  let worktreeUpdated = false
  try {
    const result = await git.merge({
      fs,
      dir: repoDir,
      ours: current,
      theirs: target,
      fastForwardOnly: false,
      noUpdateBranch: true,
      // Conflicts are left in the worktree with markers; the merge state is
      // persisted below when the library reports MergeConflictError.
      abortOnConflict: false,
      message: `Merge branch '${target}' into '${current}'`,
      author: identity,
      committer: identity,
    })
    if (result.alreadyMerged) return 'Already up to date.\n'
    if (!result.mergeCommit || !result.oid) {
      throw new GitCommandError(`merge refused: '${target}' did not produce a merge commit`, 1)
    }

    await git.checkout({
      fs,
      dir: repoDir,
      ref: result.oid,
      noUpdateHead: true,
      force: false,
    })
    worktreeUpdated = true
    await git.writeRef({
      fs,
      dir: repoDir,
      ref: `refs/heads/${current}`,
      value: result.oid,
      force: true,
    })
    return `Merged '${target}' into '${current}' (${result.oid.slice(0, 7)}).\n`
  } catch (error) {
    if (worktreeUpdated) {
      try {
        await git.checkout({
          fs,
          dir: repoDir,
          ref: currentOid,
          noUpdateHead: true,
          force: false,
        })
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          `merge update failed and worktree recovery also failed for '${current}'`,
        )
      }
    }
    if (isGitErrorCode(error, 'MergeConflictError')) {
      const data = (error as {
        data?: {
          filepaths?: string[]
          bothModified?: string[]
          deleteByUs?: string[]
          deleteByTheirs?: string[]
        }
      }).data ?? {}
      writeMergeState(repoDir, {
        ourOid: currentOid,
        theirOid: targetOid,
        message: `Merge branch '${target}' into '${current}'`,
      })
      throw new MergeConflictOutcome(conflictReport(data, current, target))
    }
    throw error
  }
}

async function fastForwardMerge(
  repoDir: string,
  current: string,
  currentOid: string,
  targetOid: string,
): Promise<string> {
  let worktreeUpdated = false
  try {
    await git.checkout({
      fs,
      dir: repoDir,
      ref: targetOid,
      noUpdateHead: true,
      force: false,
    })
    worktreeUpdated = true
    await git.writeRef({
      fs,
      dir: repoDir,
      ref: `refs/heads/${current}`,
      value: targetOid,
      force: true,
    })
  } catch (error) {
    if (worktreeUpdated) {
      try {
        await git.checkout({
          fs,
          dir: repoDir,
          ref: currentOid,
          noUpdateHead: true,
          force: false,
        })
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          `fast-forward update failed and worktree recovery also failed for '${current}'`,
        )
      }
    }
    throw error
  }
  return `Fast-forwarded ${current} to ${targetOid.slice(0, 7)}.\n`
}

async function commandConfig(repoDir: string, args: string[]): Promise<string> {
  const filtered: string[] = []
  let get = false
  for (const value of args) {
    if (value === '--get') get = true
    else if (value === '--local') {
      // isomorphic-git currently supports local config only.
    } else if (value === '--global' || value === '--system') {
      throw new GitCommandError('only repository-local config is available in AppContainer', 129)
    } else if (value === '--list' || value === '-l') {
      throw new GitCommandError('config --list is unavailable; read explicit keys with --get', 129)
    } else if (value.startsWith('-')) {
      throw new GitCommandError(`unsupported config option: ${value}`, 129)
    } else {
      filtered.push(value)
    }
  }
  const [key, value, ...extra] = filtered
  if (!key || extra.length > 0) throw new GitCommandError('config requires <key> [<value>]', 129)
  if (value === undefined || get) {
    const result = await git.getConfig({ fs, dir: repoDir, path: key })
    if (result === undefined) throw new GitCommandError(`config key not found: ${key}`, 1)
    return `${String(result)}\n`
  }
  await git.setConfig({ fs, dir: repoDir, path: key, value })
  return ''
}

async function commandRevParse(repoDir: string, args: string[]): Promise<string> {
  if (args.length !== 1) throw new GitCommandError('rev-parse requires one supported option', 129)
  if (args[0] === '--show-toplevel') return `${repoDir}\n`
  if (args[0] === '--git-dir') return `${path.join(repoDir, '.git')}\n`
  if (args[0] === '--is-inside-work-tree') return 'true\n'
  throw new GitCommandError(`unsupported rev-parse option: ${args[0]}`, 129)
}

export async function runGitRuntime(
  argv: string[],
  options: GitRuntimeRunOptions,
): Promise<GitRuntimeResult> {
  const workspace = path.resolve(options.cwd)
  try {
    const http = options.http ?? createPublicHttpsGitClient()
    const normalized = normalizeGlobalArgs(workspace, argv)
    const { command, args } = normalized
    if (!command) {
      return { exitCode: 1, stdout: '', stderr: `${usage()}\n` }
    }
    if (command === '--version' || command === 'version') {
      return {
        exitCode: 0,
        stdout: `git version ${VERSION} (isomorphic-git; New World AppContainer)\n`,
        stderr: '',
      }
    }
    if (command === '--help' || command === '-h' || command === 'help') {
      return { exitCode: 0, stdout: `${usage()}\n`, stderr: '' }
    }
    if (UNSUPPORTED_COMMANDS.has(command)) {
      throw new GitCommandError(
        `git ${command} is not enabled in the AppContainer runtime; unsupported operations fail closed`,
        2,
      )
    }

    if (command === 'init') {
      return { exitCode: 0, stdout: await commandInit(normalized.cwd, args), stderr: '' }
    }
    if (command === 'clone') {
      return {
        exitCode: 0,
        stdout: await commandRemoteClone(workspace, normalized.cwd, args, http),
        stderr: '',
      }
    }

    const repoDir = findRepositoryRoot(normalized.cwd, workspace)
    let stdout = ''
    if (command === 'status') stdout = await commandStatus(repoDir, args)
    else if (command === 'add') stdout = await commandAdd(repoDir, args)
    else if (command === 'commit') stdout = await commandCommit(repoDir, args)
    else if (command === 'log') stdout = await commandLog(repoDir, args)
    else if (command === 'branch') stdout = await commandBranch(repoDir, args)
    else if (command === 'remote') stdout = await commandRemote(repoDir, args)
    else if (command === 'checkout' || command === 'switch') {
      stdout = await commandCheckout(repoDir, args)
    }
    else if (command === 'merge') stdout = await commandMerge(repoDir, args)
    else if (command === 'config') stdout = await commandConfig(repoDir, args)
    else if (command === 'rev-parse') stdout = await commandRevParse(repoDir, args)
    else if (command === 'fetch') stdout = await commandRemoteFetch(repoDir, args, http)
    else if (command === 'pull') stdout = await commandRemotePull(repoDir, args, http)
    else throw new GitCommandError(`unknown command: ${command}`, 1)
    return { exitCode: 0, stdout, stderr: '' }
  } catch (error) {
    if (error instanceof MergeConflictOutcome) {
      return { exitCode: 1, stdout: error.stdout, stderr: '' }
    }
    if (error instanceof GitCommandError) {
      return { exitCode: error.exitCode, stdout: '', stderr: `fatal: ${error.message}\n` }
    }
    if (error instanceof GitRemoteError) {
      return { exitCode: error.exitCode, stdout: '', stderr: `fatal: ${error.message}\n` }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { exitCode: 128, stdout: '', stderr: `fatal: ${message}\n` }
  }
}
