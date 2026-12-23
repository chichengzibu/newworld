import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  cleanupWindowsAppContainer,
  deriveAppContainerName,
  resolveWindowsJobRunnerPath,
  wrapWithWindowsJobObject,
} from '../../electron/sandbox/WindowsJobObject'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')
const storageRoot =
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'

function registryHasProfile(name: string): boolean {
  const result = spawnSync(
    'reg.exe',
    ['query', storageRoot, '/f', name, '/s'],
    { encoding: 'utf8', windowsHide: true },
  )
  return result.status === 0
}

function runContainerProfile(name: string, workspace: string, cachePath: string): void {
  const runner = resolveWindowsJobRunnerPath().path
  if (!runner) throw new Error('win-job-runner.exe is unavailable')
  const wrapped = wrapWithWindowsJobObject(
    process.execPath,
    ['-e', 'process.stdout.write("profile-ready")'],
    { maxMemoryMB: 512, maxProcesses: 8 },
    runner,
    { workspace, name },
  )
  const result = spawnSync(wrapped.command, wrapped.args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
  })
  if (result.status !== 0 || !result.stdout.includes('profile-ready')) {
    throw new Error(`failed to create AppContainer profile: ${result.stderr || result.stdout}`)
  }
}

test.describe('AppContainer crash residue cleanup', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')
  test.skip(process.platform !== 'win32', 'Windows AppContainer only')

  // inc-434 说明:此处刻意没有 PurgeAppContainers 的 e2e。原因:
  // 1) purge 是机器级全量删除(EnumerateNewWorldProfiles 枚举所有
  //    NewWorld profile 逐个删,无 scope 参数),运行它会删掉 inc-433
  //    明确保留待批准的 ~8 枚 notoken 残留 profile —— 需另行显式批准,
  //    不能顺手在测试里执行。
  // 2) 共享机器上无法精确计数:DeleteAppContainerProfile 对 Storage
  //    直接层级键是 no-op,既有 stale 污染会让 deleted/missing 的精确
  //    断言失真。
  // 三态解析契约由单测覆盖(parseAppContainerPurgeLine,见
  // tests/unit/windows-job-object.test.ts);其依赖的预检/复核原语已由
  // 本文件与上述单测的真 runner 测试等价覆盖(C# 删除循环与
  // CleanupOrphanAppContainers 同构,且已被验证)。

  test('startup removes dead-owner profiles and preserves a live concurrent owner', async () => {
    test.setTimeout(90_000)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-appcontainer-orphan-e2e-'))
    const userDataDir = path.join(root, 'profile')
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(workspace, { recursive: true })

    const liveName = deriveAppContainerName('MCP', `live-e2e-owner-${process.pid}`)
    const deadPid = 2147483646
    const deadStartedAt = Date.now() - 86_400_000
    // Hand-built names respect the 50-char CreateAppContainerProfile limit
    // (inc-433): digest filler shrinks 24 -> 16 hex chars; only the
    // owner-token tail (dead pid / reused pid + stale start) carries meaning.
    const deadName =
      `NewWorld.MCP.${'b'.repeat(16)}.` +
      `${deadPid.toString(36)}.${deadStartedAt.toString(36)}`
    const reusedPidName =
      `NewWorld.MCP.${'d'.repeat(16)}.` +
      `${process.pid.toString(36)}.${deadStartedAt.toString(36)}`

    let app: ElectronApplication | null = null
    try {
      runContainerProfile(deadName, workspace, cachePath)
      runContainerProfile(reusedPidName, workspace, cachePath)
      runContainerProfile(liveName, workspace, cachePath)
      expect(registryHasProfile(deadName)).toBe(true)
      expect(registryHasProfile(reusedPidName)).toBe(true)
      expect(registryHasProfile(liveName)).toBe(true)

      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
        ),
      ) as Record<string, string>
      app = await electron.launch({
        args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
        cwd: repoRoot,
        env: {
          ...env,
          NW_E2E: '1',
          NW_SKIP_SPLASH: '1',
          NW_APPCONTAINER_CACHE: cachePath,
          ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
        },
        timeout: 30_000,
      })
      await app.firstWindow()

      await expect.poll(() => registryHasProfile(deadName), { timeout: 20_000 }).toBe(false)
      await expect.poll(() => registryHasProfile(reusedPidName), { timeout: 20_000 }).toBe(false)
      expect(registryHasProfile(liveName)).toBe(true)
    } finally {
      if (app) await app.close().catch(() => {})
      const runner = resolveWindowsJobRunnerPath().path
      if (runner) {
        cleanupWindowsAppContainer(liveName, runner)
        cleanupWindowsAppContainer(deadName, runner)
        cleanupWindowsAppContainer(reusedPidName, runner)
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('reports verified deletion, missing and stale states from the runner', () => {
    // inc-434 报告契约三态。容器自身视图(Children 子树)内创建/删除 profile
    // 真实生效 → deleted 必须带 verified=1;不存在的名字 → missing;
    // 「仅 reg add 的注册表键、userenv 不认」的删除是 no-op →
    // stale/verified=0 且 ok=false(fail-closed),不计入删除成功。
    // (容器化 no-op 无法直接构造真实删除位置,这里用同型的「仅注册表键」
    // 位置等价覆盖:DeleteAppContainerProfile 同样动不了它。)
    test.setTimeout(120_000)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-appcontainer-states-e2e-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    fs.mkdirSync(workspace, { recursive: true })

    const runner = resolveWindowsJobRunnerPath().path
    if (!runner) throw new Error('win-job-runner.exe is unavailable')
    const freshName = deriveAppContainerName('MCP', `verified-e2e-${process.pid}-${Date.now()}`)
    const missingName = deriveAppContainerName('MCP', `missing-e2e-${process.pid}-${Date.now()}`)
    // 段数 <5 → 启动孤儿回收器只会 kept 它,不干扰其他用例;
    // ≤50 字符避免 DeleteAppContainerProfile 的 E_INVALIDARG 噪声(inc-433 上限)。
    const staleName = `NewWorld.MCP.stale-fake-e2e.${process.pid}`

    const previousCache = process.env.NW_APPCONTAINER_CACHE
    process.env.NW_APPCONTAINER_CACHE = cachePath
    try {
      // 1) deleted + verified=1:Children 子树创建真实生效,删除后键消失。
      runContainerProfile(freshName, workspace, cachePath)
      expect(registryHasProfile(freshName)).toBe(true)
      const deleted = cleanupWindowsAppContainer(freshName, runner)
      expect(deleted).toMatchObject({
        ok: true,
        name: freshName,
        profile: 'deleted',
        verified: 1,
      })
      expect(registryHasProfile(freshName)).toBe(false)

      // 2) missing:注册表里本来就没有,如实上报而非错误。
      expect(registryHasProfile(missingName)).toBe(false)
      const missing = cleanupWindowsAppContainer(missingName, runner)
      expect(missing).toMatchObject({ ok: true, name: missingName, profile: 'missing' })
      expect(missing.verified).toBeUndefined()

      // 3) stale:伪造「仅注册表键」位置,Delete 调用动不了它。
      expect(registryHasProfile(staleName)).toBe(false)
      const added = spawnSync('reg.exe', ['add', `${storageRoot}\\${staleName}`, '/f'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      expect(added.status, added.stderr).toBe(0)
      try {
        expect(registryHasProfile(staleName)).toBe(true)
        const stale = cleanupWindowsAppContainer(staleName, runner)
        expect(stale).toMatchObject({
          ok: false,
          name: staleName,
          profile: 'stale',
          verified: 0,
        })
        // 键确实还在 —— stale 是如实反映,不是解析错误。
        expect(registryHasProfile(staleName)).toBe(true)
      } finally {
        const removed = spawnSync('reg.exe', ['delete', `${storageRoot}\\${staleName}`, '/f'], {
          encoding: 'utf8',
          windowsHide: true,
        })
        expect(removed.status, removed.stderr).toBe(0)
      }
    } finally {
      if (previousCache === undefined) delete process.env.NW_APPCONTAINER_CACHE
      else process.env.NW_APPCONTAINER_CACHE = previousCache
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
