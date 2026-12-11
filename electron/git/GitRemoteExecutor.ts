import fs from 'node:fs'
import path from 'node:path'
import { GitCredentialStore, type GitCredentialRecord } from './GitCredentialStore'
import {
  createPublicHttpsGitClient,
  parsePublicHttpsGitUrl,
} from '../sandbox/gitRuntimeHttp'
import {
  GitRemoteError,
  commandRemoteClone,
  commandRemoteFetch,
  commandRemotePrune,
  commandRemotePull,
  commandRemotePush,
} from '../sandbox/gitRuntimeRemote'
import type { HttpClient } from 'isomorphic-git/http/node'

const DROP_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'set-cookie',
  'transfer-encoding',
  'upgrade',
])

export interface GitRemoteInvocation {
  cwd: string
  command: 'clone' | 'fetch' | 'pull' | 'push' | 'prune'
  args: string[]
}

export interface MainProcessGitRemoteOptions {
  cwd: string
  args: string[]
  timeoutMs: number
  signal?: AbortSignal
  store?: GitCredentialStore
  fetchImpl?: typeof fetch
}

export interface MainProcessGitRemoteResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number
  timedOut: boolean
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function resolveGitCwd(start: string, requested: string): string {
  const root = path.resolve(start)
  const resolved = path.resolve(start, requested)
  if (!isInside(root, resolved)) {
    throw new Error(`-C escapes the workspace: ${requested}`)
  }
  try {
    const canonicalRoot = fs.realpathSync(root)
    const canonicalCwd = fs.realpathSync(resolved)
    if (!fs.statSync(canonicalCwd).isDirectory()) {
      throw new Error(`-C target is not a directory: ${requested}`)
    }
    if (!isInside(canonicalRoot, canonicalCwd)) {
      throw new Error(`-C escapes the workspace through a link: ${requested}`)
    }
    return canonicalCwd
  } catch (error) {
    if (error instanceof Error && /escapes the workspace|not a directory/.test(error.message)) {
      throw error
    }
    throw new Error(`-C target is unavailable: ${requested}`)
  }
}

/**
 * Resolve only the bounded remote operations that New World implements
 * itself: clone/fetch/pull/push plus `git remote prune`, the one remote
 * subcommand that needs network access. Every other Git command, including
 * every other remote subcommand, remains on the local AppContainer runtime.
 */
export function resolveGitRemoteInvocation(
  cwd: string,
  args: string[],
): GitRemoteInvocation | null {
  let resolvedCwd = path.resolve(cwd)
  let index = 0
  while (index < args.length) {
    const value = args[index]
    if (value === '--no-pager' || value === '--no-color') {
      index++
      continue
    }
    if (value === '-C') {
      const directory = args[index + 1]
      if (!directory) throw new Error('-C requires a directory')
      resolvedCwd = resolveGitCwd(resolvedCwd, directory)
      index += 2
      continue
    }
    if (value.startsWith('-C') && value.length > 2) {
      resolvedCwd = resolveGitCwd(resolvedCwd, value.slice(2))
      index++
      continue
    }
    break
  }

  const command = args[index]
  if (command === 'remote') {
    if (args[index + 1] === 'prune') {
      return {
        cwd: resolvedCwd,
        command: 'prune',
        args: args.slice(index + 2),
      }
    }
    return null
  }
  if (
    command !== 'clone' &&
    command !== 'fetch' &&
    command !== 'pull' &&
    command !== 'push'
  ) {
    return null
  }
  return {
    cwd: resolvedCwd,
    command,
    args: args.slice(index + 1),
  }
}

function basicAuthorization(username: string, secret: string): string {
  return `Basic ${Buffer.from(`${username}:${secret}`, 'utf8').toString('base64')}`
}

function redactCredentialMessage(
  error: unknown,
  credential: GitCredentialRecord | undefined,
): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (!credential) return new Error(message)
  const authorization = basicAuthorization(credential.username, credential.secret)
  return new Error(
    message
      .split(credential.secret).join('[redacted]')
      .split(authorization).join('[redacted]'),
  )
}

function pathMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') return true
  return pathname === prefix ||
    pathname.startsWith(`${prefix}/`) ||
    pathname === `${prefix}.git` ||
    pathname.startsWith(`${prefix}.git/`)
}

function stripResponseSecrets(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const name of DROP_RESPONSE_HEADERS) headers.delete(name)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function credentialForTarget(
  store: GitCredentialStore,
  target: URL,
): GitCredentialRecord | undefined {
  store.reloadFromDisk()
  const matches = store.list()
    .filter((credential) =>
      credential.origin === target.origin &&
      pathMatches(target.pathname, credential.pathPrefix),
    )
    .sort((left, right) => right.pathPrefix.length - left.pathPrefix.length)
  const match = matches[0]
  if (!match) return undefined
  return store.findById(match.id)
}

function redirectTarget(response: Response, current: URL): URL | null {
  const location = response.headers.get('location')
  if (
    !location ||
    response.status < 300 ||
    response.status >= 400 ||
    (response.status !== 301 &&
      response.status !== 302 &&
      response.status !== 303 &&
      response.status !== 307 &&
      response.status !== 308)
  ) {
    return null
  }
  return parsePublicHttpsGitUrl(new URL(location, current).toString())
}

/**
 * Private HTTPS requests execute in the trusted main process because Windows
 * AppContainer blocks loopback by default. This client still rejects HTTP,
 * strips renderer/runtime Authorization and Cookie fields, injects a fresh
 * scoped PAT per request, and prevents Set-Cookie from reaching isomorphic-git.
 */
export function createMainProcessGitHttpClient(options: {
  store: GitCredentialStore
  fetchImpl?: typeof fetch
  outerSignal?: AbortSignal
}): HttpClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const authenticatedFetch: typeof fetch = async (input, init = {}) => {
    const target = new URL(String(input))
    const headers = new Headers(init.headers)
    headers.delete('authorization')
    headers.delete('cookie')
    const credential = credentialForTarget(options.store, target)
    if (credential) {
      headers.set('authorization', basicAuthorization(credential.username, credential.secret))
    }
    const signals = [init.signal, options.outerSignal].filter(
      (signal): signal is AbortSignal => Boolean(signal),
    )
    let response: Response
    try {
      response = await fetchImpl(target.toString(), {
        ...init,
        headers,
        ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}),
        redirect: 'manual',
      })
    } catch (error) {
      throw redactCredentialMessage(error, credential)
    }
    const redirect = redirectTarget(response, target)
    if (redirect) {
      const redirectCredential = credentialForTarget(options.store, redirect)
      if (credential) {
        if (redirect.origin !== target.origin || redirectCredential?.id !== credential.id) {
          throw new Error('authenticated Git redirect leaves the credential scope')
        }
      } else if (redirectCredential) {
        throw new Error('unauthenticated Git redirect entered a credential scope')
      }
    }
    return stripResponseSecrets(response)
  }
  return createPublicHttpsGitClient(authenticatedFetch)
}

export async function executeGitRemoteInMainProcess(
  options: MainProcessGitRemoteOptions,
): Promise<MainProcessGitRemoteResult> {
  const invocation = resolveGitRemoteInvocation(options.cwd, options.args)
  if (!invocation) {
    return {
      ok: false,
      stdout: '',
      stderr: 'unsupported main-process Git operation',
      exitCode: 2,
      timedOut: false,
    }
  }

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal
  const store = options.store ?? new GitCredentialStore()
  const http = createMainProcessGitHttpClient({
    store,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    outerSignal: signal,
  })

  try {
    let stdout: string
    switch (invocation.command) {
      case 'clone':
        stdout = await commandRemoteClone(
          invocation.cwd,
          invocation.cwd,
          invocation.args,
          http,
        )
        break
      case 'fetch':
        stdout = await commandRemoteFetch(invocation.cwd, invocation.args, http)
        break
      case 'pull':
        stdout = await commandRemotePull(invocation.cwd, invocation.args, http)
        break
      case 'push':
        stdout = await commandRemotePush(invocation.cwd, invocation.args, http)
        break
      case 'prune':
        stdout = await commandRemotePrune(invocation.cwd, invocation.args, http)
        break
    }
    return { ok: true, stdout, stderr: '', exitCode: 0, timedOut: false }
  } catch (error) {
    const timedOut = timeoutSignal.aborted || options.signal?.aborted === true
    const exitCode = error instanceof GitRemoteError ? error.exitCode : 1
    return {
      ok: false,
      stdout: '',
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
      exitCode,
      timedOut,
    }
  }
}
