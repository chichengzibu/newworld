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

  // inc-434 批2 残余更新:purge 现已有 e2e(tests/e2e/appcontainer-purge.spec.ts,
  // NW_E2E_PURGE=1 门 + 活体进程联锁)。原「刻意不覆盖」的两理由已消解,入账:
  // 1) 曾挂账待批准的 ~8 枚 notoken 残留已在「残余清零二期」全部删除(见
  //    docs/release/competitive-gap-plan-2026-12-19.md L80-88,终态
  //    NewWorld profile=0);当前注册表的 24 枚嵌套孤儿(newworld.cli.*×21、
  //    newworld.mcp.*×2、newworld.agent.sandbox×1)是 e2e/巡览运行新产生的,
  //    2026-12-23 清点:dead-owner×23 + notoken×1,live=0 —— 正是 purge 应清理
  //    的对象,purge e2e 运行即顺带清零。
  // 2) 「直接层级键 no-op」只影响 Storage 直接层级;这 24 枚全在
  //    openai.codex_*/Children 嵌套子树,inc-433 取证确认容器内对自身
  //    Children 子树删除有效,精确计数成立。
  // 三态解析契约仍由单测覆盖(parseAppContainerPurgeLine,见
  // tests/unit/windows-job-object.test.ts)。

  // inc-434 批4 残余 B 归因(设计决定入账,非代码变更):启动回收器
  // CleanupOrphanAppContainers 只删 SID 被活动 grants cache 记录
  // (LoadGrantCacheSids)的 profile,这是 cache 作用域纪律而非盲区 ——
  // C# 侧 ERROR_NONE_MAPPED(1340) 注释说明:删除未记录授权的 profile 会
  // 孤儿化其 ACE 并污染后续授权。归因证据(排除另两个候选):
  // 1) 非 Children 盲区:Storage 走法递归 Children(批3 purge 找全 24 枚
  //    嵌套孤儿;本文件单测钉死嵌套可见);Mappings 顶层不递归只隐藏
  //    「元数据残留」,不隐藏活体/死体 profile(Storage 走法全覆盖)。
  // 2) 非时刻问题:回收器启动时运行,上轮孤儿的 owner 届时已死;同轮
  //    CLI prewarm profile 的 owner 活体、本就应 kept(设计)。
  // 3) 生产自愈:默认 cache 跨会话持久,上轮 CLI prewarm 孤儿的 SID 已被
  //    记录,下次启动回收器即可认领删除(本文件 test 1 = same-cache 启动
  //    认领 dead-owner profile,2/2 绿两次实证)。临时 cache 的 e2e 孤儿
  //    随测试目录消亡、永不可认领,只能由 purge 兜底(批3 实证 24/24
  //    全清)。
  // 4) 元数据残留(Mappings 子键 DisplayName 指向已消失的 Storage 键)
  //    由 purge 的残余清扫(SweepNewWorldMappingResidue,汇总行 mappings=
  //    计数)根除,不再跨轮累积 —— missing= 挂账就此消解。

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
