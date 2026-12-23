import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  cleanupWindowsAppContainer,
  deriveAppContainerName,
  purgeWindowsAppContainers,
  resolveWindowsJobRunnerPath,
  wrapWithWindowsJobObject,
} from '../../electron/sandbox/WindowsJobObject'

/**
 * inc-434 批2 残余解决: PurgeAppContainers 的 e2e(批2 时因两理由挂账,
 * 现已全部消解,台账见 tests/e2e/appcontainer-orphan-cleanup.spec.ts 内注释):
 * 1) 曾挂账待批准的 notoken 残留已在「残余清零二期」删除(终态 profile=0);
 * 2) 当前 24 枚孤儿全在 openai.codex_* 容器的 Children 嵌套子树(直接层级 0 枚),
 *    inc-433 取证确认容器内对自身 Children 子树删除有效。
 *
 * 运行门:NW_E2E_PURGE=1。purge 是机器级全量删除(无 scope),若别的活体
 * app 正持有 profile 会被误删 —— 除人工协调放行外,本 spec 内置活体进程
 * 联锁(New World / electron 在跑则直接失败,不执行 purge)。默认
 * `npx playwright test` 扫荡时本 spec 恒跳过。
 */

const storageRoots = [
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage',
]

/** 枚举两个 Storage 根下所有 newworld* profile 键名(根不存在则忽略)。 */
function enumerateNewWorldProfileKeys(): string[] {
  const names: string[] = []
  for (const root of storageRoots) {
    const result = spawnSync(
      'reg.exe',
      ['query', root, '/s', '/f', 'newworld*', '/k'],
      { encoding: 'utf8', windowsHide: true },
    )
    if (result.status !== 0) continue
    for (const line of result.stdout.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('HKEY')) continue
      const segments = trimmed.split('\\')
      const leaf = segments[segments.length - 1]
      if (/^newworld/i.test(leaf)) names.push(leaf)
    }
  }
  return names
}

/** 活体进程联锁:purge 会删所有 profile,有 app 在跑就拒绝执行。 */
function assertNoLiveAppProcesses(): void {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "Get-Process -Name 'New World','electron' -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName }",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  )
  const running = (result.stdout ?? '').trim()
  if (running) {
    throw new Error(
      `refusing to purge while live app process(es) exist (they may hold in-use profiles): ${running}`,
    )
  }
}

/**
 * 与 appcontainer-orphan-cleanup.spec.ts 相同的创建路径:wrapped runner +
 * 真实 CreateAppContainerProfile(容器内落在父容器 Children 子树)。
 */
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

test.describe('AppContainer purge (machine-wide, gated)', () => {
  test.skip(process.platform !== 'win32', 'Windows AppContainer only')
  test.skip(
    process.env.NW_E2E_PURGE !== '1',
    'requires NW_E2E_PURGE=1 (machine-wide purge; run only with coordination)',
  )

  test('purge deletes every NewWorld profile including synthetic and orphan residues', async () => {
    test.setTimeout(300_000)
    const runner = resolveWindowsJobRunnerPath().path
    if (!runner) throw new Error('win-job-runner.exe is unavailable')
    assertNoLiveAppProcesses()

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-appcontainer-purge-e2e-'))
    const workspace = path.join(root, 'workspace')
    const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
    fs.mkdirSync(workspace, { recursive: true })

    // 合成 profile 用临时 grants cache 创建(隔离创建副作用);purge 本体走
    // 默认 cache,revoked 计数如实反映真实吊销。
    const syntheticNames = [
      deriveAppContainerName('MCP', `purge-e2e-a-${process.pid}`),
      deriveAppContainerName('MCP', `purge-e2e-b-${process.pid}-${Date.now()}`),
    ]

    const before = enumerateNewWorldProfileKeys()
    try {
      // 1) 建 N=2 枚合成 profile(与既有 e2e 相同的生产创建路径)。
      for (const name of syntheticNames) runContainerProfile(name, workspace, cachePath)
      const afterCreate = enumerateNewWorldProfileKeys().map((n) => n.toLowerCase())
      for (const name of syntheticNames) {
        expect(afterCreate).toContain(name.toLowerCase())
      }

      // 2) 生产通道:purgeWindowsAppContainers 内部用 parseAppContainerPurgeLine
      //    解析 NW_APP_CONTAINER_PURGE 汇总行 —— 返回值带数值型
      //    deleted/missing/stale 字段这件事本身就是可解析性的证明。
      const result = purgeWindowsAppContainers(runner)
      console.log(
        `[inc-434 purge ledger] before=${before.length} synthetic=${syntheticNames.length} ` +
        `result=${JSON.stringify(result)}`,
      )
      expect(result).toMatchObject({ ok: true, failed: 0, stale: 0 })
      // profiles= 已收紧为 verified 删除数,与 deleted 同值。
      expect(result.profiles).toBe(result.deleted)
      expect(result.deleted ?? 0).toBeGreaterThanOrEqual(syntheticNames.length)
      expect(typeof result.revoked).toBe('number')
      expect(typeof result.missing).toBe('number')
      // inc-434 批4:新版 runner 行携带 mappings(Mappings 残留清扫计数);
      // 生产通道解析出数值字段本身即新字段往返证明。清扫先于枚举,故本跑
      // missing 应为 0(残留已被 mappings= 清扫认领,不再以 missing 重现)。
      expect(typeof result.mappings).toBe('number')

      // 3) 注册表复核:purge 后不允许残留任何 newworld* 键 —— 合成对 +
      //    清点入账的 24 枚孤儿(dead×23 + notoken×1)全部清除。
      expect(enumerateNewWorldProfileKeys()).toEqual([])
    } finally {
      // purge 中途失败时的兜底:把幸存的合成名清掉(成功时为 no-op)。
      // cleanupWindowsAppContainer 是同步版(异步版为
      // cleanupWindowsAppContainerAsync),与 orphan spec 的 finally 同模式。
      for (const name of syntheticNames) {
        cleanupWindowsAppContainer(name, runner)
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
