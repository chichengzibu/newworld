#!/usr/bin/env node
/**
 * New World sandbox selfcheck 脚本(W10.3)
 * 用法: pnpm sandbox:selfcheck  或  node scripts/sandbox-selfcheck.mjs
 *
 * 7 项检查:
 * 1. docker installed (docker --version)
 * 2. docker daemon up (docker info)
 * 3. base image exists (docker image inspect newworld/sandbox-base:latest)
 * 4. can run hello (docker run hello-world, timeout 30s)
 * 5. Windows Job Object helper applies real memory/process limits
 * 6. Windows AppContainer profile can be created
 * 7. self-test L1 (本地 SandboxL1 stub 不可用, 标记 skip)
 */

import { execSync, spawnSync } from 'node:child_process'
import fs, { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const results = []
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function check(name, fn) {
  const startMs = Date.now()
  try {
    const ok = fn()
    results.push({ name, ok: !!ok, durationMs: Date.now() - startMs, error: ok ? undefined : 'returned false' })
  } catch (e) {
    results.push({ name, ok: false, durationMs: Date.now() - startMs, error: String(e.message ?? e) })
  }
}

check('docker-installed', () => {
  const out = execSync('docker --version', { encoding: 'utf-8', timeout: 5000, stdio: 'pipe' }).trim()
  console.log(`  → ${out}`)
  return true
})

check('docker-daemon-up', () => {
  const out = execSync('docker info 2>&1', { encoding: 'utf-8', timeout: 5000, stdio: 'pipe' })
  if (out.toLowerCase().includes('cannot connect') || out.toLowerCase().includes('permission denied')) {
    throw new Error('daemon down or permission denied')
  }
  console.log('  → daemon OK')
  return true
})

check('base-image-exists', () => {
  try {
    execSync('docker image inspect newworld/sandbox-base:latest', { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 })
    console.log('  → image exists')
    return true
  } catch {
    console.log('  → image NOT found (W9 阶段可能未 build, 可用 sandbox:build-base 构建)')
    return false
  }
})

check('can-run-hello', () => {
  const r = spawnSync('docker', ['run', '--rm', 'hello-world'], { encoding: 'utf-8', timeout: 30_000, stdio: 'pipe' })
  if (r.status !== 0) throw new Error(`docker run hello-world exit ${r.status}: ${r.stderr?.slice(0, 200)}`)
  console.log('  → hello-world ok')
  return true
})

check('windows-job-object', () => {
  if (process.platform !== 'win32') {
    console.log('  → not applicable outside Windows')
    return true
  }
  const runner = path.join(ROOT, 'resources', 'win-job-runner.exe')
  if (!existsSync(runner)) {
    throw new Error('resources/win-job-runner.exe missing; run npm run build:win-job-runner')
  }
  const r = spawnSync(
    runner,
    ['--probe', '--memory-mb', '1024', '--processes', '64'],
    { encoding: 'utf-8', timeout: 5000, stdio: 'pipe', windowsHide: true },
  )
  if (r.status !== 0) {
    throw new Error(`probe exit ${r.status}: ${(r.stderr || r.stdout || '').slice(0, 200)}`)
  }
  const output = String(r.stdout || '').trim()
  if (!output.includes('v=1') || !output.includes('killOnClose=1') || !output.includes('jobMemoryMb=1024')) {
    throw new Error(`unexpected probe output: ${output.slice(0, 200)}`)
  }
  console.log(`  → ${output}`)
  return true
})

check('windows-app-container', () => {
  if (process.platform !== 'win32') {
    console.log('  → not applicable outside Windows')
    return true
  }
  const runner = path.join(ROOT, 'resources', 'win-job-runner.exe')
  if (!existsSync(runner)) {
    throw new Error('resources/win-job-runner.exe missing; run npm run build:win-job-runner')
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-selfcheck-'))
  const workspace = path.join(root, 'workspace')
  const outside = path.join(root, 'outside')
  const appContainerName = `NewWorld.SelfCheck.${process.pid}`
  const cachePath = path.join(root, 'appcontainer-grants-v1.txt')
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
    const r = spawnSync(
      runner,
      [
        '--app-container',
        appContainerName,
        '--skip-ancestor-grants',
        '--workspace', workspace,
        '--',
        process.execPath,
        '-e', script,
        insideFile,
        outsideFile,
      ],
      {
        encoding: 'utf-8',
        timeout: 20000,
        stdio: 'pipe',
        windowsHide: true,
        env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
      },
    )
    if (r.status !== 0) {
      throw new Error(`appcontainer probe exit ${r.status}: ${(r.stderr || r.stdout || '').slice(0, 200)}`)
    }
    const parsed = JSON.parse(String(r.stdout || '').trim())
    if (parsed.inside !== 'inside-ok' || parsed.outside !== 'ERR:EPERM') {
      throw new Error(`unexpected appcontainer boundary result: ${JSON.stringify(parsed)}`)
    }
    console.log('  → workspace readable, outside file denied (EPERM)')
    return true
  } finally {
    spawnSync(
      runner,
      ['--cleanup-app-container', appContainerName],
      {
        encoding: 'utf-8',
        timeout: 30000,
        stdio: 'pipe',
        windowsHide: true,
        env: { ...process.env, NW_APPCONTAINER_CACHE: cachePath },
      },
    )
    fs.rmSync(root, { recursive: true, force: true })
  }
})

check('l1-self-test', () => {
  const platform = process.platform
  console.log(`  → platform=${platform} (experimental SandboxL1 path remains disabled)`)
  return false
})

const okCount = results.filter(r => r.ok).length
const totalCount = results.length
const passRate = (okCount / totalCount * 100).toFixed(0)

console.log()
console.log('========== sandbox selfcheck ==========')
for (const r of results) {
  const mark = r.ok ? '✅' : '❌'
  const note = r.error ? ` (${r.error.slice(0, 80)})` : ''
  console.log(`  ${mark} ${r.name.padEnd(25)} ${r.durationMs}ms${note}`)
}
console.log('----------------------------------------')
console.log(`  ${okCount}/${totalCount} passed (${passRate}%)`)
console.log('========================================')

process.exit(okCount === totalCount ? 0 : 1)
