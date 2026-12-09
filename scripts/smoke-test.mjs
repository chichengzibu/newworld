#!/usr/bin/env node
/**
 * New World end-to-end smoke test (Phase 4 Task 5)
 *
 * Strategy A (lightweight): verify build artifacts + key code surface.
 * Does NOT spawn a real Electron process (no GUI, sub-second).
 *
 * Validates:
 *   1. Build artifacts exist (dist-electron/main.js, dist-electron/preload.js, dist/index.html)
 *   2. electron-builder output (release/latest.yml or platform-equivalent)
 *   3. Configuration integrity (package.json, electron-builder.json5)
 *   4. Source code integrity (electron/main.ts, electron/preload.ts, src/main.ts, src/App.vue)
 *   5. IPC surface: built main.js exposes a healthy number of ipcMain.handle calls
 *   6. Renderer build artifacts (dist/ hashed js assets)
 *   7. Repo hygiene: git diff --check clean for working tree and index
 *
 * Usage:
 *   node scripts/smoke-test.mjs     # verify existing build artifacts
 *   SMOKE_FULL=1 node ...           # also run `npm run build` first
 *
 * Exit 0 = all passed, Exit 1 = any failure.
 */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  manifestFileName,
  normalizePlatform,
  parseLatestYml,
  verifyLatestManifest,
} from './lib/release-metadata.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const require = createRequire(import.meta.url)
const args = process.argv.slice(2)

function readBuildOutputRecord() {
  const recordPath = join(ROOT, '.tmp-build-logs', 'build-output.json')
  try {
    return JSON.parse(readFileSync(recordPath, 'utf-8'))
  } catch {
    return null
  }
}

const buildRecord = readBuildOutputRecord()
const valueArg = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
const releasePlatform = normalizePlatform(
  valueArg('--platform=') || process.env.NW_PLATFORM || buildRecord?.platform || process.platform,
)
const requestedReleaseDir = valueArg('--release-dir=')
  || process.env.NW_RELEASE_DIR
  || buildRecord?.outputDir
  || 'release'
const releaseDir = resolve(ROOT, requestedReleaseDir)
const manifestName = manifestFileName(releasePlatform)

let passed = 0
let failed = 0
const failures = []

function check(label, fn) {
  const startMs = Date.now()
  try {
    const result = fn()
    if (result === false) throw new Error('check returned false')
    passed++
    console.log(`  ✅ ${label} (${Date.now() - startMs}ms)`)
  } catch (e) {
    failed++
    const errMsg = e instanceof Error ? e.message : String(e)
    console.log(`  ❌ ${label}: ${errMsg}`)
    failures.push({ label, error: errMsg })
  }
}

function fileSize(p) {
  if (!existsSync(p)) return 0
  return statSync(p).size
}

console.log('🔥 New World smoke test')
console.log(`   root: ${ROOT}`)
console.log(`   release: ${releaseDir}`)
console.log(`   platform: ${releasePlatform}\n`)

if (process.env.SMOKE_FULL === '1') {
  console.log('0. Build (SMOKE_FULL=1):')
  check('npm run build exits 0', () => {
    const r = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'pipe', shell: true })
    if (r.status !== 0) {
      throw new Error(`build failed (exit ${r.status}): ${r.stderr?.toString().slice(-500) ?? ''}`)
    }
    return true
  })
  console.log('')
}

console.log('1. Build artifacts:')
check('dist-electron/main.js exists & non-trivial', () => {
  const p = join(ROOT, 'dist-electron/main.js')
  if (!existsSync(p)) throw new Error('missing (run `npm run build` first)')
  const size = fileSize(p)
  if (size < 10000) throw new Error(`too small: ${size} bytes (build incomplete?)`)
  return true
})
check('dist-electron/preload.js exists & non-trivial', () => {
  const p = join(ROOT, 'dist-electron/preload.js')
  if (!existsSync(p)) throw new Error('missing (run `npm run build` first)')
  const size = fileSize(p)
  if (size < 1000) throw new Error(`too small: ${size} bytes`)
  return true
})
check('dist/index.html exists (vite renderer)', () => {
  const p = join(ROOT, 'dist/index.html')
  if (!existsSync(p)) throw new Error('missing (run `npm run build` first)')
  const size = fileSize(p)
  if (size < 200) throw new Error(`too small: ${size} bytes`)
  return true
})
// 【M3-F 改】原先这条断言查 `dist-electron/tsconfig.node.tsbuildinfo`
// —— 那是"用 tsc 产 main.js"的年代留下的产物证明。构建早已改走 vite
// (esbuild),tsc 不再 emit → 这条断言**永远失败**,是条过期断言。
//
// 换成真正有意义的那道门:主进程类型检查。
// 【为什么重要】类型错误里藏着「模块被删了但 import 还在」这类构建级故障 ——
// 曾经有 4 条断链让 electron 主进程构建直接失败,而构建本身**不做类型检查**。
// 现在 build.mjs 把 typecheck 设为门禁,这里再验一次它确实过。
check('主进程类型检查通过 (tsc --noEmit,构建门禁)', () => {
  const r = spawnSync(
    process.execPath,
    [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', 'tsconfig.node.json'],
    { cwd: ROOT, encoding: 'utf-8', timeout: 300000 },
  )
  if (r.status !== 0) {
    const out = `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter(Boolean).slice(0, 12).join('\n')
    throw new Error(`主进程类型检查未通过:\n${out}`)
  }
  return true
})

console.log('\n2. electron-builder output:')
check(`${manifestName} exists (electron-updater manifest)`, () => {
  const p = join(releaseDir, manifestName)
  if (!existsSync(p)) throw new Error('missing (run `npm run build` first)')
  return true
})
check('update manifest references complete, matching installers', () => {
  const manifestPath = join(releaseDir, manifestName)
  const manifest = parseLatestYml(readFileSync(manifestPath, 'utf-8'))
  const errors = verifyLatestManifest(manifest, releaseDir)
  if (errors.length > 0) throw new Error(errors.join('; '))
  console.log(`     -> ${manifest.files.length} artifact(s), ${manifest.path}`)
  return true
})

if (releasePlatform === 'win32') {
  const packagedResources = join(releaseDir, 'win-unpacked', 'resources', 'resources')
  if (existsSync(join(releaseDir, 'win-unpacked'))) {
    check('packaged runtime resources are present', () => {
      for (const name of [
        'splash.html',
        'icon.png',
        'icon.ico',
        'win-job-runner.exe',
        'win-input-runner.exe',
        'git-runtime.cjs',
      ]) {
        if (!existsSync(join(packagedResources, name))) throw new Error(`missing ${name}`)
      }
      return true
    })
    check('packaged resources exclude installer hook scripts', () => {
      for (const name of ['installer.nsh', 'installer-common.nsh', 'installer-e2e.nsh']) {
        if (existsSync(join(packagedResources, name))) throw new Error(`unexpected ${name}`)
      }
      return true
    })
    check('packaged app contains the built-in MCP filesystem server', () => {
      const asarPath = join(releaseDir, 'win-unpacked', 'resources', 'app.asar')
      if (!existsSync(asarPath)) throw new Error(`missing ${asarPath}`)
      const { listPackage } = require('@electron/asar')
      const entries = listPackage(asarPath)
      if (!entries.some((entry) => /dist-electron[\\/]mcp[\\/]bin[\\/]filesystem-server\.mjs$/.test(entry))) {
        throw new Error('dist-electron/mcp/bin/filesystem-server.mjs is missing from app.asar')
      }
      return true
    })
    check('packaged Windows Job Object helper can apply and query limits', () => {
      const runner = join(packagedResources, 'win-job-runner.exe')
      if (!existsSync(runner)) throw new Error('missing win-job-runner.exe')
      const probe = spawnSync(
        runner,
        ['--probe', '--memory-mb', '1024', '--processes', '64'],
        { encoding: 'utf8', timeout: 5000, windowsHide: true },
      )
      if (probe.status !== 0) {
        throw new Error(`probe failed (${probe.status}): ${probe.stderr || probe.stdout}`)
      }
      if (!/killOnClose=1/.test(probe.stdout) || !/jobMemoryMb=1024/.test(probe.stdout)) {
        throw new Error(`unexpected probe output: ${probe.stdout}`)
      }
      return true
    })
    check('packaged Windows input helper reports a single-display SendInput surface', () => {
      const runner = join(packagedResources, 'win-input-runner.exe')
      if (!existsSync(runner)) throw new Error('missing win-input-runner.exe')
      const probe = spawnSync(
        runner,
        ['--probe'],
        { encoding: 'utf8', timeout: 5000, windowsHide: true },
      )
      if (probe.status !== 0) {
        throw new Error(`probe failed (${probe.status}): ${probe.stderr || probe.stdout}`)
      }
      if (!/NW_INPUT_PROBE ok=1/.test(probe.stdout) || !/singleMonitor=[01]/.test(probe.stdout)) {
        throw new Error(`unexpected probe output: ${probe.stdout}`)
      }
      return true
    })
    check('packaged Git runtime is self-contained and reports its version', () => {
      const runtime = join(packagedResources, 'git-runtime.cjs')
      if (!existsSync(runtime)) throw new Error('missing git-runtime.cjs')
      const probe = spawnSync(process.execPath, [runtime, '--version'], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      })
      if (probe.status !== 0) {
        throw new Error(`runtime probe failed (${probe.status}): ${probe.stderr || probe.stdout}`)
      }
      if (!/^git version \d+\.\d+\.\d+/.test(probe.stdout)) {
        throw new Error(`unexpected runtime output: ${probe.stdout}`)
      }
      return true
    })
    check('packaged Git runtime completes fast-forward and clean divergent merges', () => {
      const runtime = join(packagedResources, 'git-runtime.cjs')
      const root = mkdtempSync(join(tmpdir(), 'nw-packaged-git-'))
      const run = (gitArgs) => {
        const result = spawnSync(process.execPath, [runtime, ...gitArgs], {
          cwd: root,
          encoding: 'utf8',
          timeout: 10_000,
          windowsHide: true,
        })
        if (result.status !== 0) {
          throw new Error(
            `git ${gitArgs.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`,
          )
        }
        return result.stdout
      }

      try {
        writeFileSync(join(root, 'base.txt'), 'base')
        run(['init', '--initial-branch=main'])
        run(['config', 'user.name', 'Packaged Runtime Smoke'])
        run(['config', 'user.email', 'packaged-smoke@example.test'])
        run(['add', '.'])
        run(['commit', '-m', 'base'])
        run(['branch', 'feature'])

        run(['checkout', 'feature'])
        writeFileSync(join(root, 'feature.txt'), 'feature')
        run(['add', 'feature.txt'])
        run(['commit', '-m', 'feature'])
        run(['checkout', 'main'])
        if (!/^Fast-forwarded main to [a-f0-9]{7}\.\n$/.test(run(['merge', 'feature']))) {
          throw new Error('fast-forward merge output did not match')
        }

        run(['branch', 'divergent'])
        run(['checkout', 'divergent'])
        writeFileSync(join(root, 'divergent.txt'), 'divergent')
        run(['add', 'divergent.txt'])
        run(['commit', '-m', 'divergent'])
        run(['checkout', 'main'])
        writeFileSync(join(root, 'main.txt'), 'main second line')
        run(['add', 'main.txt'])
        run(['commit', '-m', 'main second'])
        if (!/^Merged 'divergent' into 'main' \([a-f0-9]{7}\)\.\n$/.test(
          run(['merge', 'divergent']),
        )) {
          throw new Error('clean divergent merge output did not match')
        }
        if (!existsSync(join(root, 'feature.txt'))
          || !existsSync(join(root, 'divergent.txt'))
          || !existsSync(join(root, 'main.txt'))) {
          throw new Error('merge result is missing branch files')
        }
        if (run(['status', '--porcelain']) !== '') {
          throw new Error('worktree is not clean after merge')
        }
        return true
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  }
}

console.log('\n3. Configuration:')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'))
check('package.json has semver version', () => /^\d+\.\d+\.\d+/.test(pkg.version))
check('package.json#main points to dist-electron/main.js', () => pkg.main === 'dist-electron/main.js')
check('package.json has electron-builder devDep', () => !!pkg.devDependencies['electron-builder'])
check('package.json has electron devDep', () => !!pkg.devDependencies.electron)
check('package.json has vitest devDep', () => !!pkg.devDependencies.vitest)
check('package.json has electron-updater dep', () => !!pkg.dependencies['electron-updater'])
check('package.json has @playwright/test devDep', () => !!pkg.devDependencies['@playwright/test'])
check('electron-builder.json5 declares github publish provider', () => {
  const cfg = readFileSync(join(ROOT, 'electron-builder.json5'), 'utf-8')
  if (!/provider['":\s]+['"]?github/.test(cfg)) throw new Error('publish provider not github')
  return true
})
check('electron-builder.json5 declares files globs', () => {
  const cfg = readFileSync(join(ROOT, 'electron-builder.json5'), 'utf-8')
  if (!cfg.includes('dist/**/*') || !cfg.includes('dist-electron/**/*')) {
    throw new Error('files globs missing')
  }
  return true
})
check('installer grants packaged runtime read access', () => {
  const installer = readFileSync(join(ROOT, 'resources', 'installer.nsh'), 'utf-8')
  const common = readFileSync(join(ROOT, 'resources', 'installer-common.nsh'), 'utf-8')
  if (!installer.includes('installer-common.nsh')) throw new Error('installer does not include shared ACL hook')
  if (!common.includes('*S-1-15-2-1:(OI)(CI)(RX)')) throw new Error('ALL APPLICATION PACKAGES ACL grant missing')
  if (!common.includes('"$SYSDIR\\icacls.exe"')) throw new Error('installer must invoke icacls via an absolute system path')
  if (!common.includes('NewWorld-install-acl.log')) throw new Error('installer ACL failure diagnostics missing')
  return true
})

console.log('\n4. Source code integrity:')
check('electron/main.ts exists', () => existsSync(join(ROOT, 'electron/main.ts')))
check('electron/preload.ts exists', () => existsSync(join(ROOT, 'electron/preload.ts')))
check('src/main.ts exists', () => existsSync(join(ROOT, 'src/main.ts')))
check('src/App.vue exists', () => existsSync(join(ROOT, 'src/App.vue')))

console.log('\n5. IPC surface (post-build grep):')
let ipcCount = 0
check('main.js contains healthy ipcMain.handle count (>= 20)', () => {
  const main = readFileSync(join(ROOT, 'dist-electron/main.js'), 'utf-8')
  ipcCount = (main.match(/ipcMain\.handle/g) || []).length
  console.log(`     -> ${ipcCount} ipcMain.handle calls`)
  if (ipcCount < 20) throw new Error(`only ${ipcCount} handlers (expected >= 20)`)
  return true
})
check('preload.js exposes contextBridge', () => {
  const preload = readFileSync(join(ROOT, 'dist-electron/preload.js'), 'utf-8')
  if (!preload.includes('contextBridge')) throw new Error('no contextBridge usage')
  return true
})
check('preload.js wires at least 3 ipcRenderer.invoke channels', () => {
  const preload = readFileSync(join(ROOT, 'dist-electron/preload.js'), 'utf-8')
  const count = (preload.match(/ipcRenderer\.invoke/g) || []).length
  console.log(`     -> ${count} ipcRenderer.invoke calls`)
  if (count < 3) throw new Error(`only ${count} invoke channels`)
  return true
})

console.log('\n6. Renderer build:')
check('dist/ contains hashed js assets (recursive scan)', () => {
  const distDir = join(ROOT, 'dist')
  if (!existsSync(distDir)) throw new Error('dist/ missing')
  const jsAssets = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(js|mjs)$/.test(entry.name)) jsAssets.push(full)
    }
  }
  walk(distDir)
  if (jsAssets.length === 0) throw new Error('no js assets under dist/')
  console.log(`     -> ${jsAssets.length} renderer assets`)
  return true
})

console.log('\n7. Repo hygiene:')
check('git diff --check clean (working tree + index, no whitespace errors)', () => {
  for (const args of [['diff', '--check'], ['diff', '--cached', '--check']]) {
    const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
    if (res.error) throw new Error(`failed to run git ${args.join(' ')}: ${res.error.message}`)
    const out = (res.stdout || '').trim()
    if (out !== '') throw new Error(`git ${args.join(' ')} reported whitespace errors:\n${out}`)
  }
  return true
})

console.log(`\n📊 Results: ${passed} passed, ${failed} failed${ipcCount > 0 ? `, ${ipcCount} ipc handlers total` : ''}`)

if (failed > 0) {
  console.error('\n❌ Smoke test FAILED')
  console.error(failures.map((f) => `   - ${f.label}: ${f.error}`).join('\n'))
  process.exit(1)
}

console.log('\n✅ Smoke test PASSED')
process.exit(0)
