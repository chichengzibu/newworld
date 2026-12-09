#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DEFAULT_THRESHOLDS,
  buildBenchmarkEvidence,
  validateFixture,
} from './lib/public-beta-benchmark.mjs'
import { resolveBuildArtifact } from './lib/build-artifacts.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_FIXTURE = path.join(ROOT, 'benchmarks', 'public-beta', 'v1', 'tasks.json')
const DEFAULT_OUT = path.join(ROOT, 'docs', 'release', 'public-beta-benchmark.json')
const RAW_DIR = path.join(ROOT, '.tmp-build-logs', 'public-beta-benchmark')

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function taskPattern(tasks) {
  return tasks.map((task) => escapeRegExp(task.test)).join('|')
}

function run(label, command, args, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const child = spawn(command, args, {
      cwd: ROOT,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      stdout += text
      process.stdout.write(text)
    })
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString()
      stderr += text
      process.stderr.write(text)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code: code ?? 1,
        signal,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      })
    })
  })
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

function readJson(file, label) {
  if (!existsSync(file)) throw new Error(`${label} report is missing: ${file}`)
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`${label} report is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function appVersion() {
  return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
}

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
  } catch {
    return null
  }
}

export async function runPublicBetaBenchmark(options = {}) {
  const fixturePath = path.resolve(options.fixturePath ?? DEFAULT_FIXTURE)
  const outPath = path.resolve(options.outPath ?? DEFAULT_OUT)
  const timeoutMs = Math.max(60_000, Number(options.timeoutMs ?? 30 * 60_000))
  const version = appVersion()
  const installer = resolveBuildArtifact(
    ROOT,
    `NewWorld-${version}-Setup.exe`,
    {
      explicitPath: options.installerPath ?? process.env.NW_INSTALLER_PATH ?? '',
    },
  )
  if (!installer.exists) {
    const expected = installer.path ?? path.join('.tmp-build-logs', 'build-output.json')
    throw new Error(
      `Current installer candidate is missing: ${expected}. `
      + 'Run npm run build or pass --installer <path>.',
    )
  }
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(fixture.thresholds ?? {}) }
  const fixtureErrors = validateFixture(fixture, thresholds)
  if (fixtureErrors.length > 0) {
    throw new Error(`Invalid benchmark fixture:\n- ${fixtureErrors.join('\n- ')}`)
  }

  const vitestTasks = fixture.tasks.filter((task) => task.runner === 'vitest')
  const playwrightTasks = fixture.tasks.filter((task) => task.runner === 'playwright')
  const vitestFiles = [...new Set(vitestTasks.map((task) => task.file))]
  const playwrightFiles = [...new Set(playwrightTasks.map((task) => task.file))]
  const vitestReportPath = path.join(RAW_DIR, 'vitest.json')
  const playwrightReportPath = path.join(RAW_DIR, 'playwright.json')
  mkdirSync(RAW_DIR, { recursive: true })
  mkdirSync(path.dirname(outPath), { recursive: true })

  const baseEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined),
  )
  const startedAt = Date.now()

  console.log(`[benchmark] ${fixture.benchmarkId}: ${fixture.tasks.length} tasks`)
  console.log(`[benchmark] Vitest ${vitestTasks.length} tasks across ${vitestFiles.length} files`)
  const vitestRun = await run(
    'Vitest benchmark',
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      ...vitestFiles,
      '--maxWorkers=1',
      '--reporter=json',
      '--outputFile',
      vitestReportPath,
    ],
    {
      ...baseEnv,
      NW_TEST_MAX_WORKERS: '1',
      NO_COLOR: '1',
    },
    timeoutMs,
  )

  console.log(`[benchmark] Playwright ${playwrightTasks.length} tasks across ${playwrightFiles.length} files`)
  const playwrightRun = await run(
    'Playwright benchmark',
    process.execPath,
    [
      path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js'),
      'test',
      ...playwrightFiles,
      '--reporter=json',
      '--grep',
      taskPattern(playwrightTasks),
    ],
    {
      ...baseEnv,
      E2E_ELECTRON: '1',
      NW_APPCONTAINER_CACHE: path.join(RAW_DIR, 'appcontainer-grants-v1.txt'),
      PLAYWRIGHT_JSON_OUTPUT_NAME: playwrightReportPath,
      NO_COLOR: '1',
    },
    timeoutMs,
  )

  const vitestReport = readJson(vitestReportPath, 'Vitest')
  const playwrightReport = existsSync(playwrightReportPath)
    ? readJson(playwrightReportPath, 'Playwright')
    : JSON.parse(playwrightRun.stdout)
  const evidence = buildBenchmarkEvidence({
    fixture,
    vitestReport,
    playwrightReport,
    root: ROOT,
    thresholds,
    metadata: {
      wallDurationMs: Date.now() - startedAt,
      sourceMode: 'current-workspace',
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        appVersion: version,
        gitHead: gitHead(),
        distElectronExists: existsSync(path.join(ROOT, 'dist-electron', 'main.js')),
        installer: {
          file: path.relative(ROOT, installer.path).replaceAll('\\', '/'),
          source: installer.source,
          outputDir: installer.buildOutput?.outputDir ?? null,
          sha256: await fileSha256(installer.path),
        },
      },
      runner: {
        vitest: {
          exitCode: vitestRun.code,
          durationMs: vitestRun.durationMs,
        },
        playwright: {
          exitCode: playwrightRun.code,
          durationMs: playwrightRun.durationMs,
        },
      },
    },
  })
  writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')

  const { summary, gate } = evidence
  console.log(
    `[benchmark] ${summary.passed}/${summary.total} passed, ${summary.failed} failed, `
    + `${summary.skipped} skipped, ${summary.missing} missing`,
  )
  console.log(
    `[benchmark] non-safety=${(summary.nonSafetyPassRate * 100).toFixed(1)}% `
    + `safety=${(summary.safetyPassRate * 100).toFixed(1)}%`,
  )
  console.log(`[benchmark] gate: ${gate.passed ? 'PASS' : 'FAIL'}`)
  console.log(`[benchmark] evidence: ${outPath}`)

  if (vitestRun.code !== 0 || playwrightRun.code !== 0 || !gate.passed) {
    throw new Error(
      `Public beta benchmark did not pass (vitest=${vitestRun.code}, playwright=${playwrightRun.code})`,
    )
  }
  return evidence
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
  runPublicBetaBenchmark({
    fixturePath: arg('fixture', DEFAULT_FIXTURE),
    outPath: arg('out', DEFAULT_OUT),
    installerPath: arg('installer', process.env.NW_INSTALLER_PATH ?? ''),
    timeoutMs: Number(arg('timeout-ms', String(30 * 60_000))),
  }).catch((error) => {
    console.error(`public beta benchmark failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
