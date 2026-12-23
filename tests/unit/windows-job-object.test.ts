import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileWindowsJobRunner } from '../../scripts/build-win-job-runner.mjs'
import {
  deriveAppContainerName,
  buildAppContainerName,
  APP_CONTAINER_OWNER_TOKEN,
  cleanupWindowsAppContainer,
  cleanupOrphanWindowsAppContainers,
  parseAppContainerCleanupLine,
  parseAppContainerOrphanCleanupLine,
  parseAppContainerPurgeLine,
  prewarmWindowsAppContainer,
  probeWindowsAppContainer,
  probeWindowsJobObject,
  wrapWithWindowsJobObject,
} from '../../electron/sandbox/WindowsJobObject'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitDead(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return !alive(pid)
}

function runHelper(
  runnerPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(runnerPath, args, {
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function aclRuleCount(target: string): number {
  const result = spawnSync('icacls.exe', [target], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) {
    throw new Error(`icacls failed for ${target}: ${result.stderr}`)
  }
  const count = result.stdout.split(/\r?\n/).filter(line => line.includes(':(')).length
  if (count === 0) {
    throw new Error(`unexpected icacls output for ${target}: ${result.stdout}`)
  }
  return count
}

// inc-434 报告契约测试用的注册表工具。直接层级键的 reg add/delete 在容器内
// 实测有效(与 userenv DeleteAppContainerProfile 的 no-op 是两回事),用来
// 构造「仅注册表键、userenv 不认」的 stale 场景。
const STORAGE_ROOT =
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'

function registryKeyExists(name: string): boolean {
  const result = spawnSync(
    'reg.exe',
    ['query', STORAGE_ROOT, '/f', name, '/s'],
    { encoding: 'utf8', windowsHide: true },
  )
  return result.status === 0
}

function addRegistryKey(name: string): void {
  const result = spawnSync('reg.exe', ['add', `${STORAGE_ROOT}\\${name}`, '/f'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`reg add failed for ${name}: ${result.stderr || result.stdout}`)
  }
}

function removeRegistryKey(name: string): void {
  const result = spawnSync('reg.exe', ['delete', `${STORAGE_ROOT}\\${name}`, '/f'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`reg delete failed for ${name}: ${result.stderr || result.stdout}`)
  }
}

describe.skipIf(process.platform !== 'win32')('Windows Job Object runner', () => {
  let tempDir = ''
  let runnerPath = ''

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-job-runner-test-'))
    runnerPath = path.join(tempDir, 'win-job-runner.exe')
    compileWindowsJobRunner({ outputPath: runnerPath })
  }, 120_000)

  afterAll(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('probes aggregate memory, process and kill-on-close limits', () => {
    const probe = probeWindowsJobObject(runnerPath, {
      maxMemoryMB: 1024,
      maxProcesses: 12,
    })
    expect(probe).toMatchObject({
      ok: true,
      memoryMb: 1024,
      jobMemoryMb: 1024,
      processes: 12,
      killOnClose: true,
    })
    expect(probe?.flags).toBeGreaterThan(0)
  })

  it('creates a real AppContainer profile and reports network off by default', () => {
    const probe = probeWindowsAppContainer(runnerPath, REPO_ROOT)
    expect(probe).toMatchObject({
      ok: true,
      network: false,
    })
    expect(probe?.sid).toMatch(/^S-1-15-2-/)
  })

  it('wraps the actual command after an option separator', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { maxMemoryMB: 512, maxProcesses: 8 },
      runnerPath,
    )
    expect(wrapped.applied).toBe(true)
    expect(wrapped.command).toBe(runnerPath)
    expect(wrapped.args).toEqual([
      '--memory-mb', '512',
      '--processes', '8',
      '--',
      process.execPath,
      '-e',
      'process.stdout.write("ok")',
    ])
  })

  it('passes workspace and network policy to the AppContainer runner', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { maxMemoryMB: 512, maxProcesses: 8 },
      runnerPath,
      {
        workspace: REPO_ROOT,
        name: 'NewWorld.Test.Network',
        networkAccess: true,
      },
    )
    expect(wrapped.appContainer).toBe(true)
    expect(wrapped.appContainerNetwork).toBe(true)
    expect(wrapped.args.slice(0, 8)).toEqual([
      '--app-container', 'NewWorld.Test.Network',
      '--skip-ancestor-grants',
      '--workspace', REPO_ROOT,
      '--network',
      '--memory-mb', '512',
    ])
  })

  it('only requests app-wide executable access through the explicit runtime flag', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { maxMemoryMB: 512, maxProcesses: 8 },
      runnerPath,
      {
        workspace: REPO_ROOT,
        name: 'NewWorld.Test.Runtime',
        allowAllAppPackages: true,
      },
    )
    expect(wrapped.args).toContain('--allow-all-app-packages')
  })

  it('can skip executable ancestor DACL propagation for known runtime paths', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { maxMemoryMB: 512, maxProcesses: 8 },
      runnerPath,
      {
        workspace: REPO_ROOT,
        name: 'NewWorld.Test.MinimalGrants',
        skipExecutableAncestorGrants: true,
      },
    )
    expect(wrapped.args).toContain('--skip-executable-ancestor-grants')
  })

  it('does not grow shared runtime ACLs for every AppContainer SID', async () => {
    const runtimeDirectory = path.dirname(process.execPath)
    const cachePath = path.join(tempDir, 'shared-runtime-grants-v1.txt')
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath

    const names: string[] = []
    try {
      const prepare = async (index: number) => {
        const name = deriveAppContainerName(
          'MCP',
          `shared-runtime-acl-${process.pid}-${index}-${Date.now()}`,
        )
        const workspace = path.join(tempDir, `shared-runtime-workspace-${index}`)
        fs.mkdirSync(workspace, { recursive: true })
        names.push(name)
        await expect(prewarmWindowsAppContainer(
          workspace,
          runnerPath,
          {
            name,
            allowAllAppPackages: true,
            skipExecutableAncestorGrants: true,
          },
          process.execPath,
        )).resolves.toMatchObject({ ok: true })
      }

      await prepare(0)
      const afterFirstGrant = aclRuleCount(runtimeDirectory)
      for (let index = 1; index < 5; index++) {
        await prepare(index)
      }
      expect(aclRuleCount(runtimeDirectory)).toBe(afterFirstGrant)
    } finally {
      for (const name of names) {
        cleanupWindowsAppContainer(name, runnerPath)
      }
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
    }
  }, 60_000)

  it('passes read-only runtime grants separately from writable workspace grants', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { maxMemoryMB: 512, maxProcesses: 8 },
      runnerPath,
      {
        workspace: REPO_ROOT,
        name: 'NewWorld.Test.ReadOnlyRuntime',
        readOnlyGrantPaths: [path.join(REPO_ROOT, 'resources')],
      },
    )
    expect(wrapped.args).toContain('--read-only-path')
    expect(wrapped.args).toContain(path.join(REPO_ROOT, 'resources'))
    expect(wrapped.args).not.toContain('--grant-path')
  })

  it('does not write read-only resource ancestor ACLs when traversal is skipped', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-readonly-ancestors-'))
    const workspace = path.join(root, 'workspace')
    const resources = path.join(root, 'runtime-resources')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const name = deriveAppContainerName('Test', `readonly-ancestors-${process.pid}`)
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(resources, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      const parentRulesBefore = aclRuleCount(root)
      const prepared = await prewarmWindowsAppContainer(
        workspace,
        runnerPath,
        {
          name,
          readOnlyGrantPaths: [resources],
          skipExecutableAncestorGrants: true,
          allowAllAppPackages: true,
        },
        process.execPath,
      )
      expect(prepared).toMatchObject({ ok: true })
      expect(aclRuleCount(root)).toBe(parentRulesBefore)
    } finally {
      cleanupWindowsAppContainer(name, runnerPath)
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it('revokes cached ACLs and deletes an AppContainer profile', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-cleanup-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const name = `NewWorld.Test.Cleanup.${process.pid}`
    fs.mkdirSync(workspace, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      const prepared = spawnSync(
        runnerPath,
        [
          '--app-container', name,
          '--prepare-app-container',
          '--skip-ancestor-grants',
          '--workspace', workspace,
        ],
        {
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
          env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
        },
      )
      expect(prepared.status, prepared.stderr).toBe(0)
      const sid = /sid=(S-1-15-2-\d+(?:-\d+)+)/.exec(prepared.stdout)?.[1]
      expect(sid).toBeTruthy()
      expect(fs.readFileSync(cachePath, 'utf8')).toContain(sid!)

      const cleanup = cleanupWindowsAppContainer(name, runnerPath)
      expect(cleanup).toMatchObject({
        ok: true,
        name,
        profile: 'deleted',
        revoked: 1,
        verified: 1,
      })
      expect(fs.existsSync(cachePath)).toBe(false)
      const acl = spawnSync('icacls.exe', [workspace], {
        encoding: 'utf8',
        windowsHide: true,
      })
      expect(acl.status).toBe(0)
      expect(acl.stdout).not.toContain(sid!)
    } finally {
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('treats an already-revoked cached ACL as cleanup success', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-already-revoked-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const name = `NewWorld.Test.AlreadyRevoked.${process.pid}`
    fs.mkdirSync(workspace, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      const prepared = spawnSync(
        runnerPath,
        [
          '--app-container', name,
          '--prepare-app-container',
          '--skip-ancestor-grants',
          '--workspace', workspace,
        ],
        {
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
          env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
        },
      )
      expect(prepared.status, prepared.stderr).toBe(0)
      const sid = /sid=(S-1-15-2-\d+(?:-\d+)+)/.exec(prepared.stdout)?.[1]
      expect(sid).toBeTruthy()

      const manualRevoke = spawnSync(
        'icacls.exe',
        [workspace, '/remove:g', `*${sid}`, '/Q', '/C'],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(manualRevoke.status, manualRevoke.stderr).toBe(0)

      const cleanup = cleanupWindowsAppContainer(name, runnerPath)
      expect(cleanup).toMatchObject({
        ok: true,
        name,
        profile: 'deleted',
        revoked: 1,
        verified: 1,
      })
      expect(fs.existsSync(cachePath)).toBe(false)
    } finally {
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      cleanupWindowsAppContainer(name, runnerPath)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('serializes concurrent cleanups across helper processes without losing cache entries', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-concurrent-cleanup-'))
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const env = { ...process.env, NW_APPCONTAINER_CACHE: cachePath }
    const profiles = ['a', 'b'].map((suffix) => ({
      name: `NewWorld.Test.ConcurrentCleanup.${suffix}.${process.pid}`,
      workspace: path.join(root, `workspace-${suffix}`),
      sid: '',
    }))
    try {
      for (const profile of profiles) {
        fs.mkdirSync(profile.workspace, { recursive: true })
        const prepared = spawnSync(
          runnerPath,
          [
            '--app-container', profile.name,
            '--prepare-app-container',
            '--skip-ancestor-grants',
            '--workspace', profile.workspace,
          ],
          { encoding: 'utf8', timeout: 30_000, windowsHide: true, env },
        )
        expect(prepared.status, prepared.stderr).toBe(0)
        profile.sid = /sid=(S-1-15-2-\d+(?:-\d+)+)/.exec(prepared.stdout)?.[1] ?? ''
        expect(profile.sid).toBeTruthy()
      }

      const results = await Promise.all(
        profiles.map((profile) => runHelper(
          runnerPath,
          ['--cleanup-app-container', profile.name],
          env,
        )),
      )
      for (const result of results) {
        expect(result.code, result.stderr).toBe(0)
        expect(result.stdout).toContain('profile=deleted')
        expect(result.stdout).toContain('failed=0')
      }
      expect(fs.existsSync(cachePath)).toBe(false)
      for (const profile of profiles) {
        const acl = spawnSync('icacls.exe', [profile.workspace], {
          encoding: 'utf8',
          windowsHide: true,
        })
        expect(acl.status).toBe(0)
        expect(acl.stdout).not.toContain(profile.sid)
      }
    } finally {
      for (const profile of profiles) {
        cleanupWindowsAppContainer(profile.name, runnerPath)
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it('keeps the profile and grant cache when ACL revocation fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-revoke-failure-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const fakeIcacls = path.join(path.dirname(runnerPath), 'icacls.exe')
    const name = `NewWorld.Test.RevokeFailure.${process.pid}`
    fs.mkdirSync(workspace, { recursive: true })
    const env = { ...process.env, NW_APPCONTAINER_CACHE: cachePath }
    try {
      const prepared = spawnSync(
        runnerPath,
        [
          '--app-container', name,
          '--prepare-app-container',
          '--skip-ancestor-grants',
          '--workspace', workspace,
        ],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true, env },
      )
      expect(prepared.status, prepared.stderr).toBe(0)
      const sid = /sid=(S-1-15-2-\d+(?:-\d+)+)/.exec(prepared.stdout)?.[1]
      expect(sid).toBeTruthy()
      expect(fs.readFileSync(cachePath, 'utf8')).toContain(sid!)

      fs.copyFileSync(
        path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'),
        fakeIcacls,
      )
      const failedCleanup = spawnSync(
        runnerPath,
        ['--cleanup-app-container', name],
        {
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
          env,
        },
      )
      expect(failedCleanup.status, failedCleanup.stderr).toBe(0)
      expect(failedCleanup.stdout).toContain('profile=partial')
      expect(failedCleanup.stdout).toContain('failed=1')
      expect(fs.existsSync(cachePath)).toBe(true)
      expect(fs.readFileSync(cachePath, 'utf8')).toContain(sid!)

      fs.rmSync(fakeIcacls, { force: true })
      const retry = spawnSync(
        runnerPath,
        ['--cleanup-app-container', name],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true, env },
      )
      expect(retry.status, retry.stderr).toBe(0)
      expect(retry.stdout).toContain('profile=deleted')
      expect(retry.stdout).toContain('revoked=1')
      expect(retry.stdout).toContain('failed=0')
      expect(fs.existsSync(cachePath)).toBe(false)
    } finally {
      fs.rmSync(fakeIcacls, { force: true })
      spawnSync(
        runnerPath,
        ['--cleanup-app-container', name],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true, env },
      )
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 45_000)

  it('cleans dead and PID-reused profiles while preserving the live owner profile', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-orphans-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const liveName = deriveAppContainerName('MCP', `orphan-cleanup-live-${process.pid}`)
    const stalePid = 2147483646
    const staleStartedAt = Date.now() - 86_400_000
    // Hand-built names must respect the 50-char CreateAppContainerProfile
    // limit (inc-433). The digest slot is fake filler here — only the
    // owner-token tail (dead pid / reused pid + stale start time) carries
    // test meaning, so it shrinks from 24 to 16 hex chars.
    const staleName =
      `NewWorld.MCP.${'a'.repeat(16)}.` +
      `${stalePid.toString(36)}.${staleStartedAt.toString(36)}`
    const reusedPidName =
      `NewWorld.MCP.${'c'.repeat(16)}.` +
      `${process.pid.toString(36)}.${(Date.now() - 86_400_000).toString(36)}`
    fs.mkdirSync(workspace, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      for (const name of [liveName, staleName, reusedPidName]) {
        const prepared = spawnSync(
          runnerPath,
          [
            '--app-container', name,
            '--prepare-app-container',
            '--skip-ancestor-grants',
            '--workspace', workspace,
          ],
          {
            encoding: 'utf8',
            timeout: 30_000,
            windowsHide: true,
            env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
          },
        )
        expect(prepared.status, prepared.stderr).toBe(0)
        expect(prepared.stdout).toContain('NW_APP_CONTAINER_PREPARED')
      }

      const cleanup = await cleanupOrphanWindowsAppContainers(runnerPath)
      expect(cleanup.ok).toBe(true)
      expect(cleanup.profiles).toBeGreaterThanOrEqual(1)
      expect(cleanup.kept).toBeGreaterThanOrEqual(1)
      // inc-434 三态口径:profiles/deleted 只数注册表复核消失的删除;
      // missing/stale 单列。本环境 Children 子树删除真实生效 → 两者应为 0。
      expect(cleanup.deleted).toBeGreaterThanOrEqual(1)
      expect(cleanup.deleted).toBe(cleanup.profiles)
      expect(cleanup.missing).toBe(0)
      expect(cleanup.stale).toBe(0)
      const storageRoot =
        'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'
      const staleRegistry = spawnSync(
        'reg.exe',
        ['query', storageRoot, '/f', staleName, '/s'],
        { encoding: 'utf8', windowsHide: true },
      )
      const liveRegistry = spawnSync(
        'reg.exe',
        ['query', storageRoot, '/f', liveName, '/s'],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(staleRegistry.status, staleRegistry.stdout).not.toBe(0)
      const reusedPidRegistry = spawnSync(
        'reg.exe',
        ['query', storageRoot, '/f', reusedPidName, '/s'],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(reusedPidRegistry.status, reusedPidRegistry.stdout).not.toBe(0)
      expect(liveRegistry.status, liveRegistry.stdout).toBe(0)
      expect(liveRegistry.stdout).toContain(liveName.toLowerCase())
      expect(cleanupWindowsAppContainer(liveName, runnerPath).profile).toBe('deleted')
    } finally {
      cleanupWindowsAppContainer(liveName, runnerPath)
      cleanupWindowsAppContainer(staleName, runnerPath)
      cleanupWindowsAppContainer(reusedPidName, runnerPath)
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 90_000)

  it('reports missing for a profile name that was never registered', () => {
    // inc-434:「本来就不存在」如实报 missing —— 不是 deleted,也不是错误。
    const name = `NewWorld.Test.Missing434.${process.pid}`
    expect(registryKeyExists(name)).toBe(false)

    const cleanup = cleanupWindowsAppContainer(name, runnerPath)
    expect(cleanup).toMatchObject({ ok: true, name, profile: 'missing' })
    // missing 行不发 verified —— 没有发生删除,无从复核。
    expect(cleanup.verified).toBeUndefined()
  }, 30_000)

  it('reports a delete whose registry key survives as stale with verified=0', () => {
    // 构造 no-op:直接向 Storage 根写「仅注册表键」(无 userenv 注册、无
    // Mappings)。DeleteAppContainerProfile 动不了它(容器化宿主里对这类
    // 位置本就是 no-op),删除后复核必须如实报 stale/verified=0,绝不计入
    // deleted。名字段数 <5 → 孤儿回收器只会 kept,不干扰其他用例。
    const name = `NewWorld.Test.Stale434.${process.pid}`
    expect(registryKeyExists(name)).toBe(false)
    addRegistryKey(name)
    try {
      expect(registryKeyExists(name)).toBe(true)

      const cleanup = cleanupWindowsAppContainer(name, runnerPath)
      expect(cleanup).toMatchObject({
        ok: false,
        name,
        profile: 'stale',
        verified: 0,
      })
      // 键确实还在 —— stale 是如实反映,不是解析错误。
      expect(registryKeyExists(name)).toBe(true)
    } finally {
      removeRegistryKey(name)
      expect(registryKeyExists(name)).toBe(false)
    }
  }, 30_000)

  it('parses the cleanup report three-state contract without a runner', () => {
    // 报告行契约(纯解析,不需要真 runner):verified=0 一律不得计入 deleted。
    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=deleted verified=1 revoked=1 failed=0',
      'N',
    )).toEqual({ ok: true, name: 'N', profile: 'deleted', revoked: 1, failed: 0, verified: 1 })

    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=deleted verified=0 revoked=1 failed=0',
      'N',
    )).toEqual({ ok: false, name: 'N', profile: 'stale', revoked: 1, failed: 0, verified: 0 })

    // 旧版 runner 行(无 verified 字段)维持旧契约:信任 profile=deleted。
    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=deleted revoked=1 failed=0',
      'N',
    )).toEqual({ ok: true, name: 'N', profile: 'deleted', revoked: 1, failed: 0 })

    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=missing revoked=0 failed=0',
      'N',
    )).toEqual({ ok: true, name: 'N', profile: 'missing', revoked: 0, failed: 0 })

    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=stale verified=0 revoked=0 failed=0',
      'N',
    )).toEqual({ ok: false, name: 'N', profile: 'stale', revoked: 0, failed: 0, verified: 0 })

    // 未知 profile 值 → partial + ok=false(fail-closed)。
    expect(parseAppContainerCleanupLine(
      'NW_APP_CONTAINER_CLEANUP v=1 name=N profile=weird revoked=0 failed=0',
      'N',
    )).toMatchObject({ ok: false, profile: 'partial' })
  })

  it('parses the orphan cleanup summary with honest three-state counts', () => {
    expect(parseAppContainerOrphanCleanupLine(
      'NW_APP_CONTAINER_ORPHAN_CLEANUP v=1 profiles=2 deleted=2 missing=1 stale=0 revoked=3 kept=1 failed=0',
    )).toEqual({
      ok: true,
      profiles: 2,
      revoked: 3,
      kept: 1,
      failed: 0,
      deleted: 2,
      missing: 1,
      stale: 0,
    })

    // stale>0 → fail-closed:ok=false,且 profiles/deleted 不含 stale。
    expect(parseAppContainerOrphanCleanupLine(
      'NW_APP_CONTAINER_ORPHAN_CLEANUP v=1 profiles=1 deleted=1 missing=0 stale=1 revoked=2 kept=0 failed=0',
    )).toMatchObject({ ok: false, profiles: 1, deleted: 1, missing: 0, stale: 1 })

    // missing 不是错误:不影响 ok。
    expect(parseAppContainerOrphanCleanupLine(
      'NW_APP_CONTAINER_ORPHAN_CLEANUP v=1 profiles=0 deleted=0 missing=3 stale=0 revoked=0 kept=0 failed=0',
    )).toMatchObject({ ok: true, profiles: 0, missing: 3, stale: 0 })

    // 旧版汇总行(无 deleted/missing/stale 字段):deleted 回落到 profiles。
    expect(parseAppContainerOrphanCleanupLine(
      'NW_APP_CONTAINER_ORPHAN_CLEANUP v=1 profiles=2 revoked=1 kept=0 failed=0',
    )).toEqual({
      ok: true,
      profiles: 2,
      revoked: 1,
      kept: 0,
      failed: 0,
      deleted: 2,
      missing: 0,
      stale: 0,
    })
  })

  it('parses the purge summary with honest three-state counts', () => {
    // 不在本文件里跑真实 purge:purge 是机器级全量删除(会删掉 inc-433
    // 明确保留待批准的 notoken 残留 profile),共享机器上也无法精确计数
    // (Storage 直接层级键的删除是 no-op,既有 stale 污染会让断言失真)。
    // 三态契约用合成行覆盖;C# 删除循环与已被真 runner 测试验证过的
    // CleanupOrphanAppContainers 循环同构(预检/复核同一对原语)。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=2 deleted=2 missing=1 stale=0 revoked=5 failed=0',
    )).toEqual({
      ok: true,
      profiles: 2,
      revoked: 5,
      failed: 0,
      deleted: 2,
      missing: 1,
      stale: 0,
    })

    // stale>0 → fail-closed:ok=false,且 profiles/deleted 不含 stale。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=1 deleted=1 missing=0 stale=1 revoked=5 failed=0',
    )).toMatchObject({ ok: false, profiles: 1, deleted: 1, missing: 0, stale: 1 })

    // missing 不是错误:不影响 ok。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=0 deleted=0 missing=3 stale=0 revoked=5 failed=0',
    )).toMatchObject({ ok: true, profiles: 0, missing: 3, stale: 0 })

    // revoke 失败的早退行(C# 早退路径):failed>0 同样 fail-closed。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=0 deleted=0 missing=0 stale=0 revoked=0 failed=3',
    )).toMatchObject({ ok: false, profiles: 0, deleted: 0, missing: 0, stale: 0, failed: 3 })

    // 旧版汇总行(无 deleted/missing/stale 字段):deleted 回落到 profiles。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=2 revoked=1 failed=0',
    )).toEqual({
      ok: true,
      profiles: 2,
      revoked: 1,
      failed: 0,
      deleted: 2,
      missing: 0,
      stale: 0,
    })
  })

  it('parses the mappings sweep field conditionally (inc-434 残余清扫批)', () => {
    // 新版 runner 行携带 mappings:本次清扫掉的 Mappings 残留子键数。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=2 deleted=2 missing=0 stale=0 mappings=10 revoked=44 failed=0',
    )).toEqual({
      ok: true,
      profiles: 2,
      revoked: 44,
      failed: 0,
      deleted: 2,
      missing: 0,
      stale: 0,
      mappings: 10,
    })

    // mappings=0 也是新版行显式携带的字段(区分「清扫了 0 枚」与「旧版行」)。
    const zeroSweep = parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=0 deleted=0 missing=0 stale=0 mappings=0 revoked=0 failed=0',
    )
    expect(zeroSweep.mappings).toBe(0)

    // 旧版行(无 mappings 字段):解析输出连 mappings 键都没有 —— 向后兼容契约。
    const legacy = parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=2 revoked=1 failed=0',
    )
    expect(legacy.mappings).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(legacy, 'mappings')).toBe(false)

    // mappings 是清扫计数、不是失败信号:不参与 ok 判定。
    expect(parseAppContainerPurgeLine(
      'NW_APP_CONTAINER_PURGE v=1 profiles=0 deleted=0 missing=0 stale=0 mappings=5 revoked=0 failed=0',
    )).toMatchObject({ ok: true, mappings: 5 })
  })

  it('derives stable, distinct AppContainer names for independent owners', () => {
    const first = deriveAppContainerName('MCP', 'server-a')
    const firstAgain = deriveAppContainerName('MCP', 'server-a')
    const second = deriveAppContainerName('MCP', 'server-b')
    expect(first).toBe(firstAgain)
    expect(first).not.toBe(second)
    // Digest length adapts to the owner-token budget (8..24 hex chars).
    expect(first).toMatch(/^NewWorld\.MCP\.[a-f0-9]{8,24}\.[a-z0-9]+\.[a-z0-9]+$/)
    expect(first.length).toBeLessThanOrEqual(50)
  })

  it('keeps generated AppContainer names within the 50-character Windows limit', () => {
    // inc-433: CreateAppContainerProfile rejects >50 chars with E_INVALIDARG
    // (0x80070057, measured Win10 22H2). The name budget must hold for
    // adversarial namespaces/identities and for owner tokens of every
    // realistic width (pid36 <= 7 chars + timestamp36 <= 10 chars), not
    // just the current process values.
    const tokens = [
      APP_CONTAINER_OWNER_TOKEN,
      'zik0zi.1q2abcy4',      // dead-owner style token (15 chars)
      '2jkhs7f.1e2abcy4z',    // pathological realistic max (17 chars)
      '0.1',                  // degenerate short token
    ]
    const namespaces = ['CLI', 'MCP', 'Test', 'x'.repeat(100), '中文命名.空间', '', 'a.b.c.d']
    const identities = ['small', 'x'.repeat(10_000), 'path/with\\dots and 中文']
    for (const token of tokens) {
      for (const namespace of namespaces) {
        for (const identity of identities) {
          const name = buildAppContainerName(namespace, identity, token)
          expect(name.length, `token=${token.length} ns=${namespace.length}`)
            .toBeLessThanOrEqual(50)
          expect(name.startsWith('NewWorld.')).toBe(true)
          // The owner token must remain the trailing segments so the C#
          // orphan reaper (TryParseOwnerToken) can still parse it.
          expect(name.endsWith(`.${token}`)).toBe(true)
        }
      }
    }
    // Production call-site namespaces stay within the limit.
    expect(deriveAppContainerName('CLI', process.cwd()).length).toBeLessThanOrEqual(50)
    expect(deriveAppContainerName('MCP', 'server').length).toBeLessThanOrEqual(50)
  })

  it('refuses to wrap commands when the AppContainer name exceeds the Windows limit', () => {
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', ''],
      {},
      runnerPath,
      { workspace: process.cwd(), name: `NewWorld.Test.${'f'.repeat(60)}` },
    )
    expect(wrapped.applied).toBe(false)
    expect(wrapped.fallbackReason).toContain('50-character')
  })

  it('blocks filesystem reads outside the granted workspace', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-boundary-'))
    const workspace = path.join(root, 'workspace')
    const outside = path.join(root, 'outside')
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const insideFile = path.join(workspace, 'inside.txt')
    const outsideFile = path.join(outside, 'secret.txt')
    fs.writeFileSync(insideFile, 'inside-ok')
    fs.writeFileSync(outsideFile, 'outside-secret')
    const script = [
      "const fs=require('fs')",
      "const out={}",
      "try{out.inside=fs.readFileSync(process.argv[1],'utf8')}catch(e){out.inside='ERR:'+e.code}",
      "try{out.outside=fs.readFileSync(process.argv[2],'utf8')}catch(e){out.outside='ERR:'+e.code}",
      "process.stdout.write(JSON.stringify(out))",
    ].join(';')
    try {
      const wrapped = wrapWithWindowsJobObject(
        process.execPath,
        ['-e', script, insideFile, outsideFile],
        { maxMemoryMB: 1024, maxProcesses: 16 },
        runnerPath,
        { workspace },
      )
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(wrapped.command, wrapped.args, {
          cwd: workspace,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (chunk) => { stdout += chunk })
        child.stderr.on('data', (chunk) => { stderr += chunk })
        child.on('close', (code) => resolve({ code, stdout, stderr }))
      })
      expect(result.code, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({
        inside: 'inside-ok',
        outside: 'ERR:EPERM',
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('grants bundled runtime resources read-only access', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-readonly-'))
    const workspace = path.join(root, 'workspace')
    const resources = path.join(root, 'runtime-resources')
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(resources, { recursive: true })
    const runtime = path.join(resources, 'git-runtime.cjs')
    fs.writeFileSync(runtime, 'runtime-read-ok')
    const script = [
      "const fs=require('fs')",
      "const out={}",
      "try{out.read=fs.readFileSync(process.argv[1],'utf8')}catch(e){out.read='ERR:'+e.code}",
      "try{fs.appendFileSync(process.argv[1],'write');out.write='unexpected'}catch(e){out.write=e.code}",
      "process.stdout.write(JSON.stringify(out))",
    ].join(';')
    try {
      const wrapped = wrapWithWindowsJobObject(
        process.execPath,
        ['-e', script, runtime],
        { maxMemoryMB: 1024, maxProcesses: 16 },
        runnerPath,
        {
          workspace,
          readOnlyGrantPaths: [resources],
        },
      )
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(wrapped.command, wrapped.args, {
          cwd: workspace,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (chunk) => { stdout += chunk })
        child.stderr.on('data', (chunk) => { stderr += chunk })
        child.on('close', (code) => resolve({ code, stdout, stderr }))
      })
      expect(result.code, result.stderr).toBe(0)
      const observed = JSON.parse(result.stdout) as { read: string; write: string }
      expect(observed.read).toBe('runtime-read-ok')
      expect(observed.write).toMatch(/^(EPERM|EACCES)$/)
      expect(fs.readFileSync(runtime, 'utf8')).toBe('runtime-read-ok')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('preserves spaces and embedded quotes in target arguments', async () => {
    const targetArgs = ['a b', 'quote"inside', 'tail\\']
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...targetArgs],
      { maxMemoryMB: 1024, maxProcesses: 16 },
      runnerPath,
    )
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(wrapped.command, wrapped.args, {
        cwd: REPO_ROOT,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(targetArgs)
  })

  it('terminates grandchildren when the target process exits', async () => {
    const targetScript = [
      "const { spawn } = require('node:child_process')",
      "const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' })",
      "process.stdout.write(String(child.pid))",
      "setTimeout(() => process.exit(0), 100)",
    ].join('; ')
    const wrapped = wrapWithWindowsJobObject(
      process.execPath,
      ['-e', targetScript],
      { maxMemoryMB: 1024, maxProcesses: 16 },
      runnerPath,
    )
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(wrapped.command, wrapped.args, {
        cwd: REPO_ROOT,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })

    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    const grandchildPid = Number(result.stdout)
    expect(grandchildPid).toBeGreaterThan(0)
    expect(await waitDead(grandchildPid)).toBe(true)
  }, 30_000)

  it('rolls back applied grants when a later grant fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-rollback-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    const missingGrant = path.join(root, 'missing-grant-target')
    const name = deriveAppContainerName('Test', `grant-rollback-${process.pid}-${Date.now()}`)
    fs.mkdirSync(workspace, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      const failed = spawnSync(
        runnerPath,
        [
          '--app-container', name,
          '--prepare-app-container',
          '--skip-ancestor-grants',
          '--workspace', workspace,
          '--grant-path', missingGrant,
        ],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath } },
      )
      expect(failed.status, failed.stderr).toBe(125)
      expect(failed.stderr).toContain('NW_JOB_ERROR')
      // The workspace ACE was rolled back, so nothing survived to record.
      expect(fs.existsSync(cachePath)).toBe(false)
      const acl = spawnSync('icacls.exe', [workspace], { encoding: 'utf8', windowsHide: true })
      expect(acl.status).toBe(0)
      expect(acl.stdout).not.toMatch(/\*?S-1-15-2-\d+(?:-\d+)+/)
      // inc-434 correction: the failed prepare exits during argument parsing
      // (--grant-path validation runs before profile creation), so the profile
      // never existed and the registry truth is `missing`. The previous
      // `deleted` expectation was a containerized-context false positive:
      // userenv Derive/Delete return S_OK for unknown names here and the
      // pre-inc-434 cleanup trusted those return codes (verified against the
      // HEAD runner: it printed profile=deleted for this never-created name).
      const cleanup = cleanupWindowsAppContainer(name, runnerPath)
      expect(cleanup).toMatchObject({ ok: true, profile: 'missing', revoked: 0 })
    } finally {
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      cleanupWindowsAppContainer(name, runnerPath)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 45_000)

  it('keeps dead-owner profiles whose grants are not recorded in the active cache', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-orphan-scope-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'empty-cache.txt')
    const recordCache = path.join(root, 'record-cache.txt')
    const stalePid = 2147483646
    const staleStartedAt = Date.now() - 86_400_000
    // 16-hex-char digest filler keeps the hand-built name within the
    // 50-char CreateAppContainerProfile limit (inc-433); semantics ride
    // on the dead-owner token tail only.
    const staleName =
      `NewWorld.MCP.${'e'.repeat(16)}.` +
      `${stalePid.toString(36)}.${staleStartedAt.toString(36)}`
    fs.mkdirSync(workspace, { recursive: true })
    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      // Grants are recorded into a different cache file, so the active
      // (empty) cache has no account of this profile.
      const prepared = spawnSync(
        runnerPath,
        [
          '--app-container', staleName,
          '--prepare-app-container',
          '--skip-ancestor-grants',
          '--workspace', workspace,
        ],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, NW_APPCONTAINER_CACHE: recordCache } },
      )
      expect(prepared.status, prepared.stderr).toBe(0)
      const cleanup = await cleanupOrphanWindowsAppContainers(runnerPath)
      expect(cleanup.ok).toBe(true)
      const storageRoot =
        'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'
      const registry = spawnSync('reg.exe', ['query', storageRoot, '/f', staleName, '/s'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      // Cache-scoped reaper: an unrecorded dead profile survives instead of
      // leaving orphaned ACEs behind.
      expect(registry.status, registry.stdout).toBe(0)
    } finally {
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      cleanupWindowsAppContainer(staleName, runnerPath)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 90_000)
})
