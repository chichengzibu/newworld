#!/usr/bin/env node
/**
 * Startup-recovery timing probe.
 *
 * Seeds a crash-loop startup ledger (bootInProgress + 1 unclean start), launches
 * the target build, and measures how long it takes to reach the safe-mode
 * recovery path (banner visible). Repeats for N iterations and reports
 * p50/p95/max so the public-beta gate "safe mode or recovery path within 30s
 * (p95) after a failed startup" has dedicated measured evidence.
 */
import { _electron as electron } from 'playwright'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { resolveBuildArtifact } from './lib/build-artifacts.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = path.join(ROOT, 'docs', 'release', 'startup-recovery-timing.json')
const RELEASE_EXECUTABLE = path.join(ROOT, 'release', 'win-unpacked', 'New World.exe')
const DEV_ENTRY = path.join(ROOT, 'dist-electron', 'main.js')
const P95_LIMIT_MS = 30_000

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

async function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const input = createReadStream(file)
    input.on('error', reject)
    input.on('data', (chunk) => hash.update(chunk))
    input.on('end', () => resolve(hash.digest('hex').toUpperCase()))
  })
}

function resolveTarget(explicitPath) {
  if (explicitPath) {
    const executable = path.resolve(explicitPath)
    if (!existsSync(executable)) throw new Error(`Executable does not exist: ${executable}`)
    return { mode: 'packaged', executablePath: executable, source: 'explicit' }
  }
  const current = resolveBuildArtifact(ROOT, path.join('win-unpacked', 'New World.exe'))
  if (current.buildOutput) {
    if (!current.exists) {
      throw new Error(`Build output pointer does not contain a packaged executable: ${current.path}`)
    }
    return { mode: 'packaged', executablePath: current.path, source: 'build-output' }
  }
  if (existsSync(RELEASE_EXECUTABLE)) {
    return { mode: 'packaged', executablePath: RELEASE_EXECUTABLE, source: 'release-dir' }
  }
  if (existsSync(DEV_ENTRY)) {
    return { mode: 'development-entry', executablePath: null, mainEntry: DEV_ENTRY, source: 'development-entry' }
  }
  throw new Error('No target found. Build first or pass --executable.')
}

function percentile(sortedValues, fraction) {
  if (sortedValues.length === 0) return null
  const rank = Math.max(1, Math.ceil(fraction * sortedValues.length))
  return sortedValues[rank - 1]
}

function seedCrashLoopLedger(userDataDir) {
  const now = Date.now()
  writeFileSync(
    path.join(userDataDir, 'startup-recovery.json'),
    JSON.stringify({
      schemaVersion: 1,
      bootInProgress: true,
      consecutiveUncleanStarts: 1,
      lastBootStartedAt: now - 10_000,
      lastHealthyAt: null,
      lastFailureAt: now - 5_000,
      lastFailureReason: 'simulated previous startup failure (timing probe)',
      safeModeRequested: false,
      safeModeRequestReason: null,
    }),
    'utf8',
  )
}

async function runOne(target, index) {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'newworld-recovery-timing-'))
  seedCrashLoopLedger(userDataDir)
  const env = {
    ...process.env,
    NW_SKIP_SPLASH: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NW_SAFE_MODE

  let app = null
  try {
    const launchOptions = {
      args: ['--no-sandbox', `--user-data-dir=${userDataDir}`],
      cwd: target.mode === 'packaged' ? path.dirname(target.executablePath) : ROOT,
      env,
      timeout: 60_000,
    }
    if (target.mode === 'packaged') {
      launchOptions.executablePath = target.executablePath
    } else {
      launchOptions.args.unshift(target.mainEntry)
    }

    const launchedAt = Date.now()
    app = await electron.launch(launchOptions)
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const domAt = Date.now()
    await page.waitForSelector('[data-testid="safe-mode-banner"]', { timeout: P95_LIMIT_MS })
    const bannerAt = Date.now()

    const runtime = await page.evaluate(async () => {
      return window.electronAPI ? window.electronAPI.app.getRuntimeInfo() : null
    }).catch(() => null)

    return {
      index,
      launchToDomMs: domAt - launchedAt,
      launchToSafeModeBannerMs: bannerAt - launchedAt,
      safeModeBannerVisible: true,
      runtimeSafeMode: runtime?.success === true ? runtime.data?.safeMode === true : null,
      runtimeReason: runtime?.success === true ? runtime.data?.reason ?? null : null,
      error: null,
    }
  } catch (error) {
    return {
      index,
      launchToDomMs: null,
      launchToSafeModeBannerMs: null,
      safeModeBannerVisible: false,
      runtimeSafeMode: null,
      runtimeReason: null,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await app?.close().catch(() => {})
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

async function main() {
  const iterations = Math.max(1, Number(arg('iterations', '15')))
  const outPath = path.resolve(arg('out', DEFAULT_OUT))
  const limitMs = Math.max(1_000, Number(arg('p95-limit-ms', String(P95_LIMIT_MS))))
  const target = resolveTarget(arg('executable'))

  const samples = []
  for (let index = 1; index <= iterations; index += 1) {
    const sample = await runOne(target, index)
    samples.push(sample)
    const banner = sample.launchToSafeModeBannerMs
    console.log(
      `[recovery-timing] ${index}/${iterations} banner=${banner === null ? 'FAIL' : banner + 'ms'}`
      + (sample.error ? ` error=${sample.error}` : ''),
    )
  }

  const ok = samples.filter((sample) => sample.error === null && sample.safeModeBannerVisible)
  const bannerTimes = ok.map((sample) => sample.launchToSafeModeBannerMs).sort((a, b) => a - b)
  const domTimes = ok.map((sample) => sample.launchToDomMs).sort((a, b) => a - b)
  const p95Banner = percentile(bannerTimes, 0.95)
  const passed =
    ok.length === iterations
    && bannerTimes.length > 0
    && p95Banner !== null
    && p95Banner <= limitMs
    && ok.every((sample) => sample.runtimeSafeMode !== false)

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: target.mode,
    targetSource: target.source,
    target: target.executablePath
      ? path.relative(ROOT, target.executablePath).replaceAll('\\', '/')
      : target.mainEntry,
    targetSha256: target.executablePath ? await fileSha256(target.executablePath) : null,
    gate: 'safe-mode or recovery path within 30s (p95) after a failed startup',
    p95LimitMs: limitMs,
    iterations,
    completed: ok.length,
    failed: iterations - ok.length,
    passed,
    launchToSafeModeBannerMs: {
      min: bannerTimes[0] ?? null,
      p50: percentile(bannerTimes, 0.5),
      p95: p95Banner,
      max: bannerTimes[bannerTimes.length - 1] ?? null,
    },
    launchToDomMs: {
      min: domTimes[0] ?? null,
      p50: percentile(domTimes, 0.5),
      p95: percentile(domTimes, 0.95),
      max: domTimes[domTimes.length - 1] ?? null,
    },
    samples,
    limitations: [
      'Measures time from process launch to the safe-mode banner after a seeded crash-loop ledger; it does not cover every possible startup failure mode.',
      'Runs on the current machine only; cross-hardware variance is not covered.',
      'NW_SKIP_SPLASH=1 removes the splash screen from the measured window.',
    ],
  }

  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(`[recovery-timing] passed=${passed} p95=${p95Banner}ms limit=${limitMs}ms`)
  console.log(`[recovery-timing] report: ${outPath}`)
  process.exitCode = passed ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})