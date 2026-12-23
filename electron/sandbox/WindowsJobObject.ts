import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface WindowsJobLimits {
  maxMemoryMB: number
  maxProcesses: number
}

export interface WindowsJobRunnerStatus {
  available: boolean
  path?: string
  reason?: string
}

export interface WindowsJobWrapResult {
  command: string
  args: string[]
  applied: boolean
  runnerPath?: string
  fallbackReason?: string
  appContainer?: boolean
  appContainerNetwork?: boolean
}

export interface WindowsJobProbe {
  ok: boolean
  memoryMb: number
  jobMemoryMb: number
  processes: number
  killOnClose: boolean
  flags: number
}

export interface WindowsAppContainerProbe {
  ok: boolean
  sid: string
  network: boolean
}

export interface WindowsAppContainerCleanupResult {
  ok: boolean
  name?: string
  profile: 'deleted' | 'missing' | 'stale' | 'partial'
  revoked: number
  failed?: number
  /**
   * inc-434: 1 = 删除后注册表复核确认键已消失;0 = 键仍在(删除调用被静默
   * 吞掉,如容器化宿主的 DeleteAppContainerProfile no-op),该行语义为
   * stale。missing 行不发此字段;旧版 runner 行解析结果也没有此字段。
   */
  verified?: number
  reason?: string
}

export interface WindowsAppContainerPurgeResult {
  ok: boolean
  /** 仅统计注册表复核确认消失(verified)的删除 —— 与 deleted 同值。 */
  profiles: number
  revoked: number
  failed?: number
  reason?: string
  /** inc-434: profiles 的显式镜像(verified 删除数),便于断言。 */
  deleted?: number
  /** inc-434: 预检即不在注册表的候选(本来就不存在,不是错误)。 */
  missing?: number
  /** inc-434: 删除调用后键仍在(静默失败)。>0 时 ok=false(fail-closed)。 */
  stale?: number
  /** inc-434 残余清扫批: 本次清扫掉的 Mappings 残留子键数(仅新版 runner
   *  汇总行携带;旧版 runner 行的解析结果没有此字段)。 */
  mappings?: number
}

export interface WindowsAppContainerOrphanCleanupResult {
  ok: boolean
  /** 仅统计注册表复核确认消失(verified=1)的删除 —— 与 deleted 同值。 */
  profiles: number
  revoked: number
  kept: number
  failed?: number
  reason?: string
  /** inc-434: profiles 的显式镜像(verified 删除数),便于断言。 */
  deleted?: number
  /** inc-434: 预检即不在注册表的候选(本来就不存在,不是错误)。 */
  missing?: number
  /** inc-434: 删除调用后键仍在(静默失败)。>0 时 ok=false(fail-closed)。 */
  stale?: number
}

export interface WindowsAppContainerOptions {
  workspace: string
  networkAccess?: boolean
  name?: string
  grantPaths?: string[]
  /** Read-only directory grants for bundled runtimes and other immutable resources. */
  readOnlyGrantPaths?: string[]
  /**
   * Skip DACL writes on executable ancestors. Use only when those ancestors
   * already provide traverse access; writing an explicit ACE triggers costly
   * inherited-DACL propagation across large trees such as node_modules.
   */
  skipExecutableAncestorGrants?: boolean
  /**
   * Electron's Chromium sandbox rejects executable directories that have a
   * package-specific ACE but omit ALL APPLICATION PACKAGES. Only enable this
   * for the application's own runtime directory, never for user data or
   * arbitrary executable trees.
   */
  allowAllAppPackages?: boolean
}

export const DEFAULT_WINDOWS_JOB_LIMITS: WindowsJobLimits = {
  maxMemoryMB: 4096,
  maxProcesses: 64,
}

export const DEFAULT_APP_CONTAINER_NAME = 'NewWorld.Agent.Sandbox'

/**
 * Hard limit measured on Windows 10 22H2 (userenv CreateAppContainerProfile):
 * names of 50 characters or fewer succeed; 51+ fail with E_INVALIDARG
 * (0x80070057). Every generated or forwarded profile name must respect it.
 */
export const APP_CONTAINER_NAME_MAX_LENGTH = 50

const APP_CONTAINER_STARTED_AT = Math.floor(Date.now() - process.uptime() * 1000)
export const APP_CONTAINER_OWNER_TOKEN =
  `${process.pid.toString(36)}.${APP_CONTAINER_STARTED_AT.toString(36)}`

/**
 * Build a stable AppContainer identity from a logical namespace and owner.
 * Hashing avoids user-controlled profile names while keeping one SID per
 * command scope or MCP server. The trailing owner token lets startup cleanup
 * distinguish a dead application instance from a concurrent live one.
 *
 * Layout `NewWorld.<ns>.<digest>.<ownerToken>` must stay within
 * APP_CONTAINER_NAME_MAX_LENGTH or Windows rejects the profile with
 * E_INVALIDARG. The digest absorbs the leftover budget (floor of 8 hex chars
 * = 32 bits; the per-instance owner token already separates instances, and
 * the namespace is trimmed first when the token is long), so the total
 * length is capped by construction. ownerToken is generated from process
 * values (pid + start timestamp, <= 17 chars in practice); tokens longer
 * than 30 chars cannot fit and are the caller's responsibility.
 */
export function buildAppContainerName(
  namespace: string,
  identity: string,
  ownerToken: string,
): string {
  const sanitized = namespace.replace(/[^a-zA-Z0-9._-]/g, '_') || 'Sandbox'
  // Overhead = 'NewWorld.' + ns + '.' + digest + '.' + ownerToken.
  const overhead = 'NewWorld.'.length + 2 + ownerToken.length
  const maxNamespace = Math.max(1, Math.min(24, APP_CONTAINER_NAME_MAX_LENGTH - overhead - 8))
  const safeNamespace = sanitized.slice(0, maxNamespace)
  const digestLength = Math.max(
    8,
    Math.min(24, APP_CONTAINER_NAME_MAX_LENGTH - overhead - safeNamespace.length),
  )
  const digest = createHash('sha256').update(identity).digest('hex').slice(0, digestLength)
  return `NewWorld.${safeNamespace}.${digest}.${ownerToken}`
}

export function deriveAppContainerName(namespace: string, identity: string): string {
  return buildAppContainerName(namespace, identity, APP_CONTAINER_OWNER_TOKEN)
}

function existingFile(candidate: string | undefined): string | null {
  if (!candidate) return null
  try {
    return fs.statSync(candidate).isFile() ? candidate : null
  } catch {
    return null
  }
}

/**
 * Resolve the packaged helper without importing Electron so this boundary can
 * also be exercised by plain Node tests.
 */
export function resolveWindowsJobRunnerPath(): WindowsJobRunnerStatus {
  if (process.platform !== 'win32') {
    return { available: false, reason: 'Windows Job Object is unavailable on this platform' }
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    process.env.NW_JOB_RUNNER_PATH,
    resourcesPath ? path.join(resourcesPath, 'resources', 'win-job-runner.exe') : undefined,
    path.join(process.cwd(), 'resources', 'win-job-runner.exe'),
  ]
  for (const candidate of candidates) {
    const found = existingFile(candidate)
    if (found) return { available: true, path: found }
  }
  return {
    available: false,
    reason: 'win-job-runner.exe is missing; run `npm run build:win-job-runner`',
  }
}

export function wrapWithWindowsJobObject(
  command: string,
  args: string[],
  limits: Partial<WindowsJobLimits> = {},
  runnerPath?: string,
  appContainer?: WindowsAppContainerOptions,
): WindowsJobWrapResult {
  if (process.platform !== 'win32') {
    return { command, args, applied: false, fallbackReason: 'non-Windows platform' }
  }
  if (appContainer?.name && appContainer.name.length > APP_CONTAINER_NAME_MAX_LENGTH) {
    // Tripwire: deriveAppContainerName caps by construction, so this only
    // fires on hand-built names. Refuse before spawning — callers treat
    // applied:false as fail-closed ("隔离不可用，已拒绝执行").
    return {
      command,
      args,
      applied: false,
      fallbackReason:
        `AppContainer name exceeds the ${APP_CONTAINER_NAME_MAX_LENGTH}-character Windows limit ` +
        `(length=${appContainer.name.length})`,
    }
  }
  const status = runnerPath
    ? existingFile(runnerPath)
      ? { available: true, path: runnerPath }
      : { available: false, reason: `missing runner: ${runnerPath}` }
    : resolveWindowsJobRunnerPath()
  if (!status.available || !status.path) {
    return {
      command,
      args,
      applied: false,
      fallbackReason: status.reason || 'Windows Job Object runner unavailable',
    }
  }

  const memory = Math.max(64, Math.floor(limits.maxMemoryMB ?? DEFAULT_WINDOWS_JOB_LIMITS.maxMemoryMB))
  const processes = Math.max(2, Math.floor(limits.maxProcesses ?? DEFAULT_WINDOWS_JOB_LIMITS.maxProcesses))
  const appContainerArgs = appContainer
    ? [
        '--app-container', appContainer.name ?? DEFAULT_APP_CONTAINER_NAME,
        '--skip-ancestor-grants',
        '--workspace', appContainer.workspace,
        ...(appContainer.networkAccess ? ['--network'] : []),
        ...(appContainer.grantPaths ?? []).flatMap((grantPath) => ['--grant-path', grantPath]),
        ...(appContainer.readOnlyGrantPaths ?? []).flatMap((grantPath) => [
          '--read-only-path',
          grantPath,
        ]),
        ...(appContainer.skipExecutableAncestorGrants
          ? ['--skip-executable-ancestor-grants']
          : []),
        ...(appContainer.allowAllAppPackages ? ['--allow-all-app-packages'] : []),
      ]
    : []
  return {
    command: status.path,
    args: [
      ...appContainerArgs,
      '--memory-mb', String(memory),
      '--processes', String(processes),
      '--',
      command,
      ...args,
    ],
    applied: true,
    runnerPath: status.path,
    ...(appContainer
      ? {
          appContainer: true,
          appContainerNetwork: appContainer.networkAccess === true,
        }
      : {}),
  }
}

export function probeWindowsJobObject(
  runnerPath = resolveWindowsJobRunnerPath().path,
  limits: Partial<WindowsJobLimits> = {},
): WindowsJobProbe | null {
  if (!runnerPath || !existingFile(runnerPath)) return null
  const memory = Math.max(64, Math.floor(limits.maxMemoryMB ?? 1024))
  const processes = Math.max(2, Math.floor(limits.maxProcesses ?? DEFAULT_WINDOWS_JOB_LIMITS.maxProcesses))
  try {
    const output = execFileSync(
      runnerPath,
      ['--probe', '--memory-mb', String(memory), '--processes', String(processes)],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
    )
    const fields = new Map<string, string>()
    for (const token of output.trim().split(/\s+/)) {
      const index = token.indexOf('=')
      if (index > 0) fields.set(token.slice(0, index), token.slice(index + 1))
    }
    if (fields.get('v') !== '1') return null
    const flags = Number(fields.get('flags'))
    return {
      ok: true,
      memoryMb: Number(fields.get('memoryMb')),
      jobMemoryMb: Number(fields.get('jobMemoryMb')),
      processes: Number(fields.get('processes')),
      killOnClose: fields.get('killOnClose') === '1',
      flags,
    }
  } catch {
    return null
  }
}

export function probeWindowsAppContainer(
  runnerPath = resolveWindowsJobRunnerPath().path,
  workspace = process.cwd(),
  options: Omit<WindowsAppContainerOptions, 'workspace'> = {},
): WindowsAppContainerProbe | null {
  if (!runnerPath || !existingFile(runnerPath)) return null
  try {
    const output = execFileSync(
      runnerPath,
      [
        '--probe',
        '--app-container', options.name ?? DEFAULT_APP_CONTAINER_NAME,
        '--workspace', workspace,
        ...(options.networkAccess ? ['--network'] : []),
      ],
      { encoding: 'utf8', timeout: 10000, windowsHide: true },
    )
    const line = output
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith('NW_APP_CONTAINER_PROBE '))
    if (!line) return null
    const fields = new Map<string, string>()
    for (const token of line.trim().split(/\s+/)) {
      const index = token.indexOf('=')
      if (index > 0) fields.set(token.slice(0, index), token.slice(index + 1))
    }
    if (fields.get('v') !== '1' || fields.get('appContainer') !== '1') return null
    return {
      ok: true,
      sid: fields.get('sid') ?? '',
      network: fields.get('network') === '1',
    }
  } catch {
    return null
  }
}

/**
 * Remove the ACLs recorded for one AppContainer profile and delete the
 * profile itself. Missing profiles are treated as already clean. inc-434: a
 * delete whose registry key survives (containerized no-op) is reported as
 * `stale` (verified=0, ok=false) instead of silently counting as deleted.
 */
export function cleanupWindowsAppContainer(
  name: string,
  runnerPath = resolveWindowsJobRunnerPath().path,
): WindowsAppContainerCleanupResult {
  if (!runnerPath || !existingFile(runnerPath)) {
    return { ok: false, profile: 'partial', revoked: 0, reason: 'win-job-runner.exe is unavailable' }
  }
  try {
    const output = execFileSync(
      runnerPath,
      ['--cleanup-app-container', name],
      { encoding: 'utf8', timeout: 120_000, windowsHide: true },
    )
    const line = output
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith('NW_APP_CONTAINER_CLEANUP '))
    if (!line) {
      return { ok: false, profile: 'partial', revoked: 0, reason: 'cleanup result missing' }
    }
    return parseAppContainerCleanupLine(line, name)
  } catch (error) {
    return {
      ok: false,
      profile: 'partial',
      revoked: 0,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Parse one NW_APP_CONTAINER_CLEANUP report row.
 *
 * inc-434 三态契约:`deleted` 只有带 verified=1 才成立 —— 容器化宿主里
 * DeleteAppContainerProfile 可能返回成功却不删键,verified=0 一律归一为
 * `stale` 且 ok=false,任何调用方都不能把它计成删除成功。verified 字段
 * 缺失视为旧版 runner 行,维持旧契约(信任 profile 字段)。
 */
export function parseAppContainerCleanupLine(line: string, fallbackName: string): WindowsAppContainerCleanupResult {
  const fields = parseProbeFields(line)
  const rawProfile = fields.get('profile')
  const failed = Number(fields.get('failed') ?? 0)
  const verifiedField = fields.get('verified')
  const verified = verifiedField === undefined ? undefined : Number(verifiedField)

  let profile: WindowsAppContainerCleanupResult['profile']
  if (rawProfile === 'missing') {
    profile = 'missing'
  } else if (rawProfile === 'stale') {
    profile = 'stale'
  } else if (rawProfile === 'deleted') {
    profile = verifiedField === undefined || verified === 1 ? 'deleted' : 'stale'
  } else {
    profile = 'partial'
  }

  return {
    ok: (profile === 'deleted' || profile === 'missing') && failed === 0,
    name: fields.get('name') || fallbackName,
    profile,
    revoked: Number(fields.get('revoked') ?? 0),
    failed,
    ...(verified === undefined ? {} : { verified }),
  }
}

/**
 * Async twin of cleanupWindowsAppContainer for callers that must not block
 * the event loop (MCP stdio exit hooks). Same runner invocation and result
 * contract; never rejects.
 */
export function cleanupWindowsAppContainerAsync(
  name: string,
  runnerPath = resolveWindowsJobRunnerPath().path,
): Promise<WindowsAppContainerCleanupResult> {
  if (!runnerPath || !existingFile(runnerPath)) {
    return Promise.resolve({ ok: false, profile: 'partial', revoked: 0, reason: 'win-job-runner.exe is unavailable' })
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | null = null
    let settled = false
    const finish = (result: WindowsAppContainerCleanupResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    const child = spawn(runnerPath, ['--cleanup-app-container', name], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      finish({ ok: false, profile: 'partial', revoked: 0, reason: error.message })
    })
    child.on('close', (code) => {
      const line = stdout
        .split(/\r?\n/)
        .find((candidate) => candidate.startsWith('NW_APP_CONTAINER_CLEANUP '))
      if (code !== 0 || !line) {
        finish({
          ok: false,
          profile: 'partial',
          revoked: 0,
          reason: (stderr || stdout || `helper exited with code ${code ?? 'null'}`).trim(),
        })
        return
      }
      finish(parseAppContainerCleanupLine(line, name))
    })
    timer = setTimeout(() => {
      try { child.kill() } catch { /* already exited */ }
      finish({ ok: false, profile: 'partial', revoked: 0, reason: 'cleanup timed out' })
    }, 120_000)
    timer.unref?.()
  })
}

/**
 * Remove every ACL recorded in the active grant cache and delete all New
 * World AppContainer profiles. Intended for uninstall, never for updates.
 *
 * inc-434: 聚合结果如实区分三类 —— deleted/profiles 只数注册表复核确认
 * 消失的删除,missing 是本来就不存在的候选,stale 是删除调用没动键的静默
 * 失败(stale>0 时 ok=false,fail-closed)。
 */
export function purgeWindowsAppContainers(
  runnerPath = resolveWindowsJobRunnerPath().path,
): WindowsAppContainerPurgeResult {
  if (!runnerPath || !existingFile(runnerPath)) {
    return { ok: false, profiles: 0, revoked: 0, reason: 'win-job-runner.exe is unavailable' }
  }
  try {
    const output = execFileSync(
      runnerPath,
      ['--purge-app-containers'],
      { encoding: 'utf8', timeout: 180_000, windowsHide: true },
    )
    const line = output
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith('NW_APP_CONTAINER_PURGE '))
    if (!line) {
      return { ok: false, profiles: 0, revoked: 0, reason: 'purge result missing' }
    }
    return parseAppContainerPurgeLine(line)
  } catch (error) {
    return {
      ok: false,
      profiles: 0,
      revoked: 0,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Parse one NW_APP_CONTAINER_PURGE summary row.
 *
 * inc-434: `profiles`(及镜像 `deleted`)只会是 runner 复核过的删除数;
 * `stale`>0 时 ok=false(有 profile 没真删掉,不得报成功),`missing` 不是
 * 错误、不影响 ok。旧版汇总行没有新字段时退化为 missing=0/stale=0、
 * deleted=profiles,保持向后兼容。
 *
 * 残余清扫批新增 `mappings`:本次以 Mappings-only 残留清扫掉的子键数,
 * 仅新版 runner 行携带;条件包含保证旧行解析输出连 mappings 键都没有,
 * 既有断言与调用方行为不变。mappings 是清扫计数、不是失败信号,不参与
 * ok 判定。
 */
export function parseAppContainerPurgeLine(line: string): WindowsAppContainerPurgeResult {
  const fields = parseProbeFields(line)
  const failed = Number(fields.get('failed') ?? 0)
  const profiles = Number(fields.get('profiles') ?? 0)
  const missing = Number(fields.get('missing') ?? 0)
  const stale = Number(fields.get('stale') ?? 0)
  const deletedField = fields.get('deleted')
  const result: WindowsAppContainerPurgeResult = {
    ok: failed === 0 && stale === 0,
    profiles,
    revoked: Number(fields.get('revoked') ?? 0),
    failed,
    deleted: deletedField === undefined ? profiles : Number(deletedField),
    missing,
    stale,
  }
  // inc-434: mappings 字段只在新版 runner 行出现 —— 条件包含,旧行输出
  // 保持无此键(向后兼容契约,单测钉死)。
  const mappingsField = fields.get('mappings')
  if (mappingsField !== undefined) {
    result.mappings = Number(mappingsField)
  }
  return result
}

/**
 * Remove AppContainer profiles whose owning application process is gone.
 * Profiles belonging to live processes are preserved by matching both PID and
 * process start time encoded in the profile name.
 *
 * inc-434: 聚合结果如实区分三类 —— deleted/profiles 只数注册表复核确认
 * 消失的删除,missing 是本来就不存在的候选,stale 是删除调用没动键的静默
 * 失败(stale>0 时 ok=false,fail-closed)。
 */
export async function cleanupOrphanWindowsAppContainers(
  runnerPath = resolveWindowsJobRunnerPath().path,
): Promise<WindowsAppContainerOrphanCleanupResult> {
  if (!runnerPath || !existingFile(runnerPath)) {
    return { ok: false, profiles: 0, revoked: 0, kept: 0, reason: 'win-job-runner.exe is unavailable' }
  }
  return await new Promise((resolve) => {
    const child = spawn(
      runnerPath,
      ['--cleanup-orphan-app-containers'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const finish = (result: WindowsAppContainerOrphanCleanupResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      finish({ ok: false, profiles: 0, revoked: 0, kept: 0, reason: error.message })
    })
    child.on('close', (code) => {
      const line = stdout
        .split(/\r?\n/)
        .find((candidate) => candidate.startsWith('NW_APP_CONTAINER_ORPHAN_CLEANUP '))
      if (code !== 0 || !line) {
        finish({
          ok: false,
          profiles: 0,
          revoked: 0,
          kept: 0,
          reason: (stderr || stdout || `helper exited with code ${code ?? 'null'}`).trim(),
        })
        return
      }
      finish(parseAppContainerOrphanCleanupLine(line))
    })
    timer = setTimeout(() => {
      try { child.kill() } catch { /* already exited */ }
      finish({ ok: false, profiles: 0, revoked: 0, kept: 0, reason: 'orphan cleanup timed out' })
    }, 180_000)
    timer.unref?.()
  })
}

/**
 * Parse one NW_APP_CONTAINER_ORPHAN_CLEANUP summary row.
 *
 * inc-434: `profiles`(及镜像 `deleted`)只会是 runner 复核过的删除数;
 * `stale`>0 时 ok=false(有 profile 没真删掉,不得报成功),`missing` 不是
 * 错误、不影响 ok。旧版汇总行没有新字段时退化为 missing=0/stale=0、
 * deleted=profiles,保持向后兼容。
 */
export function parseAppContainerOrphanCleanupLine(line: string): WindowsAppContainerOrphanCleanupResult {
  const fields = parseProbeFields(line)
  const failed = Number(fields.get('failed') ?? 0)
  const profiles = Number(fields.get('profiles') ?? 0)
  const missing = Number(fields.get('missing') ?? 0)
  const stale = Number(fields.get('stale') ?? 0)
  const deletedField = fields.get('deleted')
  return {
    ok: failed === 0 && stale === 0,
    profiles,
    revoked: Number(fields.get('revoked') ?? 0),
    kept: Number(fields.get('kept') ?? 0),
    failed,
    deleted: deletedField === undefined ? profiles : Number(deletedField),
    missing,
    stale,
  }
}

function parseProbeFields(line: string): Map<string, string> {
  const fields = new Map<string, string>()
  for (const token of line.trim().split(/\s+/)) {
    const index = token.indexOf('=')
    if (index > 0) fields.set(token.slice(0, index), token.slice(index + 1))
  }
  return fields
}

/**
 * Populate the AppContainer profile and workspace ACL cache before the first
 * user command. The first grant walks the directory ancestry and can take
 * roughly 10-15 seconds; subsequent launches hit the helper's local cache.
 */
export async function prewarmWindowsAppContainer(
  workspace: string,
  runnerPath = resolveWindowsJobRunnerPath().path,
  options: Omit<WindowsAppContainerOptions, 'workspace'> = {},
  executable?: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (process.platform !== 'win32') return { ok: false, reason: 'non-Windows platform' }
  if (!runnerPath || !existingFile(runnerPath)) {
    return { ok: false, reason: 'win-job-runner.exe is unavailable' }
  }
  try {
    fs.mkdirSync(workspace, { recursive: true })
  } catch (error) {
    return { ok: false, reason: String(error) }
  }

  return await new Promise((resolve) => {
    const child = spawn(
      runnerPath,
      [
        '--prepare-app-container',
        '--skip-ancestor-grants',
        '--workspace', workspace,
        ...(options.networkAccess ? ['--network'] : []),
        ...(options.grantPaths ?? []).flatMap((grantPath) => ['--grant-path', grantPath]),
        ...(options.readOnlyGrantPaths ?? []).flatMap((grantPath) => [
          '--read-only-path',
          grantPath,
        ]),
        ...(options.skipExecutableAncestorGrants
          ? ['--skip-executable-ancestor-grants']
          : []),
        ...(options.allowAllAppPackages ? ['--allow-all-app-packages'] : []),
        ...(options.name ? ['--app-container', options.name] : []),
        ...(executable ? ['--', executable] : []),
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: { ok: boolean; reason?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => finish({ ok: false, reason: error.message }))
    child.on('close', (code) => {
      if (code === 0 && stdout.includes('NW_APP_CONTAINER_PREPARED')) {
        finish({ ok: true })
      } else {
        finish({
          ok: false,
          reason: (stderr || stdout || `helper exited with code ${code ?? 'null'}`).trim(),
        })
      }
    })
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already exited */ }
      finish({ ok: false, reason: 'AppContainer prewarm timed out' })
    }, 60_000)
    timer.unref?.()
  })
}
