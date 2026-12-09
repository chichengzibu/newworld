#!/usr/bin/env node
import { _electron as electron } from 'playwright'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveBuildArtifact } from './lib/build-artifacts.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = path.join(ROOT, '.tmp-build-logs', 'soak.json')
const RELEASE_EXECUTABLE = path.join(ROOT, 'release', 'win-unpacked', 'New World.exe')
const DEV_ENTRY = path.join(ROOT, 'dist-electron', 'main.js')
const ROUTES = [
  '/chat',
  '/settings',
  '/skills',
  '/schedule',
  '/im-management',
  '/permissions',
  '/models',
]
const EIGHT_HOURS_SECONDS = 8 * 60 * 60

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

function flag(name) {
  return process.argv.includes(`--${name}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isoNow() {
  return new Date().toISOString()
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
    if (!existsSync(executable)) throw new Error(`Soak executable does not exist: ${executable}`)
    return { mode: 'packaged', executablePath: executable, source: 'explicit' }
  }

  const current = resolveBuildArtifact(ROOT, path.join('win-unpacked', 'New World.exe'))
  if (current.buildOutput) {
    if (!current.exists) {
      throw new Error(
        `Build output pointer does not contain a packaged executable: ${current.path}`,
      )
    }
    return { mode: 'packaged', executablePath: current.path, source: 'build-output' }
  }

  if (existsSync(RELEASE_EXECUTABLE)) {
    return { mode: 'packaged', executablePath: RELEASE_EXECUTABLE, source: 'release-dir' }
  }
  if (existsSync(DEV_ENTRY)) {
    return {
      mode: 'development-entry',
      executablePath: null,
      mainEntry: DEV_ENTRY,
      source: 'development-entry',
    }
  }
  throw new Error(
    'No soak target found. Run npm run build, pass --executable, '
    + 'or build dist-electron/main.js first.',
  )
}

function memoryWorkingSet(samples) {
  return samples.reduce((total, sample) => {
    const value = Number(sample?.memory?.workingSetSize ?? 0)
    return total + (Number.isFinite(value) ? value : 0)
  }, 0)
}

function memoryPrivateBytes(samples) {
  return samples.reduce((total, sample) => {
    const value = Number(sample?.memory?.privateBytes ?? 0)
    return total + (Number.isFinite(value) ? value : 0)
  }, 0)
}

export async function runSoak(options = {}) {
  const durationSeconds = Math.max(10, Number(options.durationSeconds ?? EIGHT_HOURS_SECONDS))
  const intervalMs = Math.max(1_000, Number(options.intervalMs ?? 60_000))
  const startupTimeoutMs = Math.max(10_000, Number(options.startupTimeoutMs ?? 45_000))
  const outPath = path.resolve(options.outPath ?? DEFAULT_OUT)
  const jsonlPath = path.resolve(
    options.jsonlPath ?? path.join(path.dirname(outPath), 'soak-samples.jsonl'),
  )
  const target = resolveTarget(options.executablePath)
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'new-world-soak-'))
  const startedAt = Date.now()
  const samples = []
  const pageErrors = []
  const consoleErrors = []
  let rendererCrashes = 0
  let appExited = false
  let app = null
  let window = null
  let failureReason = null
  let consecutiveFailures = 0

  mkdirSync(path.dirname(outPath), { recursive: true })
  mkdirSync(path.dirname(jsonlPath), { recursive: true })
  writeFileSync(jsonlPath, '', 'utf8')

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined),
  )
  env.NW_E2E = '1'
  env.NW_SKIP_SPLASH = '1'
  env.NW_SKIP_UPDATE_CHECK = '1'
  env.NW_APPCONTAINER_CACHE = path.join(userDataDir, 'appcontainer-grants-v1.txt')
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'

  const attachObservers = (page, label) => {
    page.on('pageerror', (error) => {
      pageErrors.push({ at: isoNow(), page: label, message: String(error?.message ?? error).slice(0, 2_000) })
    })
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      consoleErrors.push({ at: isoNow(), page: label, message: message.text().slice(0, 2_000) })
    })
    page.on('crash', () => {
      rendererCrashes += 1
    })
  }

  try {
    const launchOptions = {
      args: ['--no-sandbox', `--user-data-dir=${userDataDir}`],
      cwd: target.mode === 'packaged'
        ? path.dirname(target.executablePath)
        : ROOT,
      env,
      timeout: startupTimeoutMs,
    }
    if (target.mode === 'packaged') {
      launchOptions.executablePath = target.executablePath
    } else {
      launchOptions.args.unshift(target.mainEntry)
    }

    app = await electron.launch(launchOptions)
    app.process().on('exit', () => {
      appExited = true
    })
    app.on('window', (page) => attachObservers(page, `window-${Date.now()}`))
    window = await app.firstWindow()
    attachObservers(window, 'main')
    await window.waitForLoadState('domcontentloaded')
    await window.waitForSelector('#app', { state: 'visible', timeout: startupTimeoutMs })
    await window.waitForFunction(
      () => Boolean(globalThis.electronAPI?.app?.getVersion),
      null,
      { timeout: startupTimeoutMs },
    )

    const deadline = Date.now() + durationSeconds * 1_000
    let index = 0
    while (Date.now() < deadline) {
      index += 1
      const sampleStartedAt = Date.now()
      const route = ROUTES[(index - 1) % ROUTES.length]
      let ipcVersion = null
      let metrics = []
      let sampleFailure = null

      try {
        if (!window || window.isClosed()) throw new Error('main window is closed')
        if (appExited) throw new Error('Electron process exited')
        if (rendererCrashes > 0) throw new Error('renderer crash observed')

        await window.evaluate((nextRoute) => {
          window.location.hash = nextRoute
        }, route)
        await window.waitForURL(new RegExp(`#${route.replaceAll('/', '\\/')}`), { timeout: 10_000 })
        await window.waitForSelector('#app', { state: 'visible', timeout: 10_000 })

        const ipc = await window.evaluate(async () => {
          const api = globalThis.electronAPI
          if (!api?.app?.getVersion || !api?.config?.getAll) {
            return { ok: false, error: 'electronAPI bridge is unavailable' }
          }
          const version = await api.app.getVersion()
          const config = await api.config.getAll()
          return {
            ok: version?.success === true && config?.success === true,
            version: version?.data ?? null,
            error: version?.error ?? config?.error ?? null,
          }
        })
        if (!ipc.ok) throw new Error(`IPC probe failed: ${ipc.error ?? 'unknown error'}`)
        ipcVersion = ipc.version

        metrics = await app.evaluate(({ app: electronApp }) => (
          electronApp.getAppMetrics().map((metric) => ({
            pid: metric.pid,
            type: metric.type,
            cpu: metric.cpu ?? null,
            memory: metric.memory ?? null,
          }))
        ))
      } catch (error) {
        sampleFailure = error instanceof Error ? error.message : String(error)
        consecutiveFailures += 1
      }

      const sample = {
        schemaVersion: 1,
        index,
        at: isoNow(),
        elapsedMs: Date.now() - startedAt,
        route,
        ok: !sampleFailure,
        failure: sampleFailure,
        ipcVersion,
        processCount: metrics.length,
        workingSetSizeKb: memoryWorkingSet(metrics),
        privateBytesKb: memoryPrivateBytes(metrics),
        metrics,
        pageErrors: pageErrors.length,
        consoleErrors: consoleErrors.length,
        rendererCrashes,
        appExited,
      }
      samples.push(sample)
      appendFileSync(jsonlPath, `${JSON.stringify(sample)}\n`, 'utf8')

      if (sample.ok) consecutiveFailures = 0
      if (consecutiveFailures >= 3 || rendererCrashes > 0 || appExited) {
        failureReason = sampleFailure ?? 'application exited or renderer crashed'
        break
      }

      if (flag('fail-on-console-error') && consoleErrors.length > 0) {
        failureReason = `console error observed: ${consoleErrors.at(-1)?.message}`
        break
      }
      if (pageErrors.length > 0) {
        failureReason = `page error observed: ${pageErrors.at(-1)?.message}`
        break
      }

      const sampleDurationMs = Date.now() - sampleStartedAt
      const waitMs = Math.max(0, intervalMs - sampleDurationMs)
      if (waitMs > 0) await sleep(Math.min(waitMs, Math.max(0, deadline - Date.now())))
    }

    if (!failureReason && Date.now() < deadline - 1_000) {
      failureReason = `soak loop ended early with ${Math.round((deadline - Date.now()) / 1_000)}s remaining`
    }
  } catch (error) {
    failureReason = error instanceof Error ? error.message : String(error)
  } finally {
    await app?.close().catch(() => {})
    if (!options.keepUserData) {
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }

  const actualDurationMs = Date.now() - startedAt
  const workingSet = samples.map((sample) => sample.workingSetSizeKb).filter(Number.isFinite)
  const passed = !failureReason && samples.length > 0 && samples.every((sample) => sample.ok)
  const report = {
    schemaVersion: 1,
    generatedAt: isoNow(),
    mode: target.mode,
    targetSource: target.source,
    target: target.executablePath
      ? path.relative(ROOT, target.executablePath).replaceAll('\\', '/')
      : path.relative(ROOT, target.mainEntry).replaceAll('\\', '/'),
    targetSha256: target.executablePath ? await fileSha256(target.executablePath) : null,
    requestedDurationSeconds: durationSeconds,
    actualDurationSeconds: Number((actualDurationMs / 1_000).toFixed(3)),
    intervalMs,
    startupMs: samples.length > 0 ? samples[0].elapsedMs : null,
    sampleCount: samples.length,
    passed,
    eligibleForEightHourGate:
      passed && durationSeconds >= EIGHT_HOURS_SECONDS && actualDurationMs >= EIGHT_HOURS_SECONDS * 1_000,
    failureReason,
    counters: {
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
      rendererCrashes,
    },
    memory: {
      initialWorkingSetKb: workingSet[0] ?? null,
      finalWorkingSetKb: workingSet.at(-1) ?? null,
      peakWorkingSetKb: workingSet.length > 0 ? Math.max(...workingSet) : null,
      averageWorkingSetKb: workingSet.length > 0
        ? Math.round(workingSet.reduce((total, value) => total + value, 0) / workingSet.length)
        : null,
    },
    pageErrors,
    consoleErrors,
    limitations: [
      'A duration below eight hours is a smoke test, not a public-beta stability proof.',
      'The sampler exercises route transitions and IPC; it does not prove every provider or external connector remains healthy.',
      'Memory numbers come from Electron app metrics and are recorded without leak thresholds in this version.',
    ],
  }
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

  console.log(`[soak] target: ${report.target} (${report.targetSource})`)
  console.log(
    `[soak] ${report.actualDurationSeconds}s, ${report.sampleCount} samples, `
    + `${report.counters.pageErrors} page errors, ${report.counters.consoleErrors} console errors`,
  )
  console.log(`[soak] peak working set: ${report.memory.peakWorkingSetKb ?? 'n/a'} KiB`)
  console.log(`[soak] short-run pass: ${passed ? 'PASS' : 'FAIL'}`)
  console.log(`[soak] eight-hour gate: ${report.eligibleForEightHourGate ? 'PASS' : 'NOT MET'}`)
  console.log(`[soak] report: ${outPath}`)

  if (!passed) throw new Error(failureReason ?? 'soak failed')
  return report
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
  runSoak({
    durationSeconds: Number(arg('duration-seconds', String(EIGHT_HOURS_SECONDS))),
    intervalMs: Number(arg('interval-ms', '60000')),
    startupTimeoutMs: Number(arg('startup-timeout-ms', '45000')),
    executablePath: arg('executable', ''),
    outPath: arg('out', DEFAULT_OUT),
    jsonlPath: arg('jsonl-out', ''),
    keepUserData: flag('keep-user-data'),
  }).catch((error) => {
    console.error(`soak failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
