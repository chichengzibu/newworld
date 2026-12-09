import fs from 'node:fs'
import path from 'node:path'
import * as git from 'isomorphic-git'
import type { HttpClient } from 'isomorphic-git/http/node'
import {
  parsePublicHttpsGitUrl,
  PUBLIC_HTTPS_GIT_HTTP,
} from './gitRuntimeHttp'
import { isSafeGitRefName } from './gitRefs'
import { readMergeState } from './gitMergeState'

export class GitRemoteError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message)
  }
}

interface ParsedCloneArgs {
  url: string
  directory?: string
  branch?: string
  depth?: number
}

interface ParsedFetchArgs {
  remote: string
  branch?: string
  depth?: number
}

interface ParsedPushArgs {
  remote: string
  branch?: string
  setUpstream: boolean
}

interface ParsedPruneArgs {
  remote: string
  dryRun: boolean
}

function assertSafeBranchName(branch: string): void {
  if (!isSafeGitRefName(branch)) {
    throw new GitRemoteError(`invalid branch name: ${branch}`, 128)
  }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function canonicalExistingAncestor(candidate: string): string {
  let current = path.resolve(candidate)
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) throw new GitRemoteError('cannot resolve clone target ancestry', 128)
    current = parent
  }
  return fs.realpathSync(current)
}

function resolveWorkspaceDirectory(workspace: string, requested: string): string {
  if (path.isAbsolute(requested)) {
    throw new GitRemoteError('clone target must be a workspace-relative path', 128)
  }
  const root = path.resolve(workspace)
  const resolved = path.resolve(root, requested)
  if (!isInside(root, resolved)) {
    throw new GitRemoteError(`clone target escapes the AppContainer workspace: ${requested}`, 128)
  }
  const canonicalRoot = canonicalExistingAncestor(root)
  const canonicalTarget = canonicalExistingAncestor(resolved)
  if (!isInside(canonicalRoot, canonicalTarget)) {
    throw new GitRemoteError(
      `clone target escapes the AppContainer workspace through a link: ${requested}`,
      128,
    )
  }
  return resolved
}

function parseRemoteUrl(raw: string): URL {
  try {
    return parsePublicHttpsGitUrl(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const exitCode = /only unauthenticated HTTPS|credentials in remote URLs/.test(message) ? 2 : 128
    throw new GitRemoteError(message, exitCode)
  }
}

function parsePositiveInteger(value: string, name: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000) {
    throw new GitRemoteError(`${name} must be an integer between 1 and 1000`, 129)
  }
  return parsed
}

function parseCloneArgs(args: string[]): ParsedCloneArgs {
  let url: string | undefined
  let directory: string | undefined
  let branch: string | undefined
  let depth: number | undefined

  for (let index = 0; index < args.length;) {
    const value = args[index]
    if (value === '--depth') {
      const next = args[index + 1]
      if (next === undefined) throw new GitRemoteError('--depth requires a value', 129)
      depth = parsePositiveInteger(next, '--depth')
      index += 2
    } else if (value.startsWith('--depth=')) {
      depth = parsePositiveInteger(value.slice('--depth='.length), '--depth')
      index++
    } else if (value === '--branch' || value === '-b') {
      const next = args[index + 1]
      if (!next || next.startsWith('-')) throw new GitRemoteError(`${value} requires a branch`, 129)
      branch = next
      index += 2
    } else if (value.startsWith('--branch=')) {
      branch = value.slice('--branch='.length)
      if (!branch) throw new GitRemoteError('--branch requires a branch', 129)
      index++
    } else if (value === '--single-branch' || value === '--no-tags') {
      index++
    } else if (value.startsWith('-')) {
      throw new GitRemoteError(`unsupported clone option: ${value}`, 129)
    } else if (!url) {
      url = value
      index++
    } else if (!directory) {
      directory = value
      index++
    } else {
      throw new GitRemoteError('clone accepts at most one URL and one directory', 129)
    }
  }

  if (!url) throw new GitRemoteError('clone requires a repository URL', 129)
  return { url, ...(directory ? { directory } : {}), ...(branch ? { branch } : {}), ...(depth ? { depth } : {}) }
}

function defaultCloneDirectory(remote: URL): string {
  const segment = remote.pathname
    .split('/')
    .filter(Boolean)
    .at(-1)
    ?.replace(/\.git$/i, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, '_')
  return segment || 'repository'
}

export async function commandRemoteClone(
  workspace: string,
  cwd: string,
  args: string[],
  http: HttpClient = PUBLIC_HTTPS_GIT_HTTP,
): Promise<string> {
  const parsed = parseCloneArgs(args)
  const remote = parseRemoteUrl(parsed.url)
  const target = resolveWorkspaceDirectory(
    workspace,
    parsed.directory ?? defaultCloneDirectory(remote),
  )
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory()) {
      throw new GitRemoteError(`clone target exists and is not a directory: ${target}`, 128)
    }
    if (fs.readdirSync(target).length > 0) {
      throw new GitRemoteError(`clone target already exists and is not empty: ${target}`, 128)
    }
  }

  await git.clone({
    fs,
    http,
    dir: target,
    url: remote.toString(),
    ...(parsed.branch ? { ref: parsed.branch } : {}),
    ...(parsed.depth ? { depth: parsed.depth } : {}),
    singleBranch: Boolean(parsed.branch || parsed.depth),
    noTags: true,
  })
  const relativeTarget = path.relative(cwd, target) || '.'
  return `Cloning into '${relativeTarget}'...\ndone.\n`
}

function parseFetchArgs(args: string[], allowBranch: boolean): ParsedFetchArgs {
  let remote = 'origin'
  let branch: string | undefined
  let depth: number | undefined
  const positionals: string[] = []

  for (let index = 0; index < args.length;) {
    const value = args[index]
    if (value === '--depth') {
      const next = args[index + 1]
      if (next === undefined) throw new GitRemoteError('--depth requires a value', 129)
      depth = parsePositiveInteger(next, '--depth')
      index += 2
    } else if (value.startsWith('--depth=')) {
      depth = parsePositiveInteger(value.slice('--depth='.length), '--depth')
      index++
    } else if (value === '--no-tags') {
      index++
    } else if (value.startsWith('-')) {
      throw new GitRemoteError(`unsupported fetch option: ${value}`, 129)
    } else {
      positionals.push(value)
      index++
    }
  }

  if (positionals.length > (allowBranch ? 2 : 1)) {
    throw new GitRemoteError(
      allowBranch ? 'pull accepts [remote] [branch]' : 'fetch accepts [remote] [branch]',
      129,
    )
  }
  if (positionals[0]) remote = positionals[0]
  if (positionals[1]) branch = positionals[1]
  return { remote, ...(branch ? { branch } : {}), ...(depth ? { depth } : {}) }
}

function parsePushArgs(args: string[]): ParsedPushArgs {
  let remote = 'origin'
  let branch: string | undefined
  let setUpstream = false
  const positionals: string[] = []

  for (const value of args) {
    if (value === '-u' || value === '--set-upstream') {
      setUpstream = true
    } else if (value.startsWith('-')) {
      throw new GitRemoteError(`unsupported push option: ${value}`, 129)
    } else {
      positionals.push(value)
    }
  }

  if (positionals.length > 2) {
    throw new GitRemoteError('push accepts [remote] [branch]', 129)
  }
  if (positionals[0]) remote = positionals[0]
  if (positionals[1]) branch = positionals[1]
  if (branch?.includes(':')) {
    throw new GitRemoteError('push refspecs are not enabled; use [remote] [branch]', 129)
  }
  if (branch) assertSafeBranchName(branch)
  return { remote, ...(branch ? { branch } : {}), setUpstream }
}

function parsePruneArgs(args: string[]): ParsedPruneArgs {
  let dryRun = false
  const positionals: string[] = []
  for (const value of args) {
    if (value === '--dry-run' || value === '-n') {
      dryRun = true
    } else if (value.startsWith('-')) {
      throw new GitRemoteError(`unsupported prune option: ${value}`, 129)
    } else {
      positionals.push(value)
    }
  }
  if (positionals.length !== 1) {
    throw new GitRemoteError('prune requires exactly one remote name', 129)
  }
  return { remote: positionals[0], dryRun }
}

async function remoteUrl(repoDir: string, remote: string): Promise<string> {
  const remotes = await git.listRemotes({ fs, dir: repoDir })
  const match = remotes.find((candidate) => candidate.remote === remote)
  if (!match?.url) {
    throw new GitRemoteError(`remote '${remote}' is not configured`, 128)
  }
  return parseRemoteUrl(match.url).toString()
}

async function repositoryRoot(repoDir: string): Promise<string> {
  try {
    return await git.findRoot({ fs, filepath: repoDir })
  } catch {
    throw new GitRemoteError('not a git repository', 128)
  }
}

export async function commandRemoteFetch(
  repoDir: string,
  args: string[],
  http: HttpClient = PUBLIC_HTTPS_GIT_HTTP,
): Promise<string> {
  const root = await repositoryRoot(repoDir)
  const parsed = parseFetchArgs(args, true)
  const url = await remoteUrl(root, parsed.remote)
  await git.fetch({
    fs,
    http,
    dir: root,
    remote: parsed.remote,
    url,
    ...(parsed.branch ? { ref: parsed.branch } : {}),
    ...(parsed.depth ? { depth: parsed.depth } : {}),
    singleBranch: Boolean(parsed.branch),
    tags: false,
  })
  return `Fetched '${parsed.remote}'${parsed.branch ? ` ${parsed.branch}` : ''}.\n`
}

export async function commandRemotePull(
  repoDir: string,
  args: string[],
  http: HttpClient = PUBLIC_HTTPS_GIT_HTTP,
): Promise<string> {
  const root = await repositoryRoot(repoDir)
  if (readMergeState(root)) {
    throw new GitRemoteError(
      'pull is refused while a merge is in progress; run merge --continue or merge --abort first',
      1,
    )
  }
  const parsed = parseFetchArgs(args, true)
  const branch = parsed.branch ??
    (await git.currentBranch({ fs, dir: root, fullname: false, test: true }))
  if (!branch) {
    throw new GitRemoteError('pull requires a named branch; detached HEAD is not supported', 128)
  }
  const url = await remoteUrl(root, parsed.remote)
  const configuredName = await git.getConfig({ fs, dir: root, path: 'user.name' })
  const configuredEmail = await git.getConfig({ fs, dir: root, path: 'user.email' })
  const author = {
    name: typeof configuredName === 'string' && configuredName ? configuredName : 'New World',
    email: typeof configuredEmail === 'string' && configuredEmail ? configuredEmail : 'newworld@localhost',
  }
  const before = await git.resolveRef({ fs, dir: root, ref: branch })
  await git.pull({
    fs,
    http,
    dir: root,
    remote: parsed.remote,
    url,
    ref: branch,
    singleBranch: true,
    fastForwardOnly: true,
    author,
    ...(parsed.depth ? { depth: parsed.depth } : {}),
  })
  const after = await git.resolveRef({ fs, dir: root, ref: branch })
  if (before === after) {
    return 'Already up to date.\n'
  }
  return `Fast-forwarded ${branch} to ${after.slice(0, 7)}.\n`
}

export async function commandRemotePush(
  repoDir: string,
  args: string[],
  http: HttpClient = PUBLIC_HTTPS_GIT_HTTP,
): Promise<string> {
  const root = await repositoryRoot(repoDir)
  const parsed = parsePushArgs(args)
  const branch = parsed.branch ??
    (await git.currentBranch({ fs, dir: root, fullname: false, test: true }))
  if (!branch) {
    throw new GitRemoteError('push requires a named branch; detached HEAD is not supported', 128)
  }
  assertSafeBranchName(branch)
  await git.resolveRef({ fs, dir: root, ref: branch })
  const url = await remoteUrl(root, parsed.remote)
  const result = await git.push({
    fs,
    http,
    dir: root,
    remote: parsed.remote,
    url,
    ref: branch,
    remoteRef: branch,
  })
  if (!result.ok) {
    throw new GitRemoteError(result.error ?? 'remote rejected push', 1)
  }
  if (parsed.setUpstream) {
    await git.setConfig({
      fs,
      dir: root,
      path: `branch.${branch}.remote`,
      value: parsed.remote,
    })
    await git.setConfig({
      fs,
      dir: root,
      path: `branch.${branch}.merge`,
      value: `refs/heads/${branch}`,
    })
  }
  return `Pushed '${branch}' to '${parsed.remote}'.\n`
}

/**
 * `git remote prune <remote>` deletes stale remote-tracking refs: local
 * refs/remotes/<remote>/* entries whose branch no longer exists on the
 * remote. The server branch list comes from a single bounded ls-refs
 * request, keeping the trusted main process the only component that
 * contacts the remote. HEAD is symbolic and never a prune candidate.
 */
export async function commandRemotePrune(
  repoDir: string,
  args: string[],
  http: HttpClient = PUBLIC_HTTPS_GIT_HTTP,
): Promise<string> {
  const root = await repositoryRoot(repoDir)
  const parsed = parsePruneArgs(args)
  const url = await remoteUrl(root, parsed.remote)
  const serverRefs = await git.listServerRefs({ http, url, prefix: 'refs/heads/' })
  const liveBranches = new Set(
    serverRefs
      .map((ref) => ref.ref)
      .filter((ref) => ref.startsWith('refs/heads/'))
      .map((ref) => ref.slice('refs/heads/'.length)),
  )
  const tracking = (await git.listBranches({ fs, dir: root, remote: parsed.remote }))
    .filter((ref) => ref !== 'HEAD' && !ref.endsWith('^{}'))
  const stale = tracking.filter((ref) => !liveBranches.has(ref))
  if (stale.length === 0) return ''
  const lines: string[] = []
  for (const ref of stale) {
    if (!parsed.dryRun) {
      await git.deleteRef({ fs, dir: root, ref: `refs/remotes/${parsed.remote}/${ref}` })
    }
    lines.push(` * [${parsed.dryRun ? 'would prune' : 'pruned'}] ${parsed.remote}/${ref}`)
  }
  return `${lines.join('\n')}\n`
}
