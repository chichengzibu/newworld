#!/usr/bin/env node
/**
 * Skill policy reuse benchmark.
 *
 * Runs the production skill-trial path against a real local model. The same six
 * tasks run twice: once with the benchmark skill enabled, once with that skill
 * suppressed. The grader requires opaque team policy codes that only exist in
 * the skill body, so a passing with-skill run is evidence that the model loaded
 * and reused the skill instruction rather than guessed from general knowledge.
 */

import { _electron as electron } from 'playwright'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE_DIR = path.join(ROOT, 'benchmarks', 'learning-benefit', 'v1')
const FIXTURE_PATH = path.join(FIXTURE_DIR, 'tasks.json')
const MAIN_ENTRY = path.join(ROOT, 'dist-electron', 'main.js')
const DEFAULT_OUT = path.join(ROOT, 'docs', 'release', 'learning-benefit-benchmark.json')

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const model = arg('model', 'qwen3.5:9b')
const baseUrl = arg('base-url', 'http://127.0.0.1:11434/v1')
const outPath = path.resolve(arg('out', DEFAULT_OUT))
const repeats = Math.max(1, Math.min(5, Number(arg('repeats', '1')) || 1))
const timeoutMs = Math.max(60_000, Number(arg('timeout-ms', '900000')) || 900_000)

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function withTimeout(promise, timeout, label) {
  let timer
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 (${timeout}ms)`)), timeout)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer))
}

async function assertOllamaModel() {
  const root = baseUrl.replace(/\/v1\/?$/, '')
  const response = await fetch(`${root}/api/tags`, { signal: AbortSignal.timeout(10_000) })
  assert(response.ok, `Ollama 不可达: ${response.status} ${response.statusText}`)
  const payload = await response.json()
  const names = new Set((payload.models ?? []).map((entry) => entry.name ?? entry.model).filter(Boolean))
  assert(names.has(model), `Ollama 未安装模型 ${model}；可用模型: ${[...names].join(', ')}`)
  // 【inc-112】2026-12-10 复现性调查：12-03 工件未记录引擎版本，只能靠文件 mtime 推断
  // 引擎在工件生成后被更新；从此把 /api/version 钉进证据，避免同类归因缺口。
  let engineVersion = 'unknown'
  try {
    const versionResponse = await fetch(`${root}/api/version`, { signal: AbortSignal.timeout(10_000) })
    if (versionResponse.ok) {
      const versionPayload = await versionResponse.json()
      engineVersion = String(versionPayload.version ?? 'unknown')
    }
  } catch {
    // 版本探测失败不阻断基准，如实记录 unknown
  }
  return engineVersion
}

async function main() {
  assert(existsSync(MAIN_ENTRY), '缺少 dist-electron/main.js，请先运行 npm run build')
  assert(existsSync(FIXTURE_PATH), `缺少基准夹具: ${FIXTURE_PATH}`)
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8'))
  assert(Array.isArray(fixture.tasks) && fixture.tasks.length >= 6, '基准任务至少需要 6 个')
  const engineVersion = await assertOllamaModel()

  const tempRoot = mkdtempSync(path.join(tmpdir(), 'nw-learning-benefit-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const extraSkillsDir = path.join(tempRoot, 'extra-skills')
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(extraSkillsDir, { recursive: true })
  cpSync(
    path.join(FIXTURE_DIR, 'skills', fixture.skillId),
    path.join(extraSkillsDir, fixture.skillId),
    { recursive: true },
  )
  writeFileSync(
    path.join(userDataDir, 'config.json'),
    JSON.stringify({
      schemaVersion: 2,
      skills: { extraDirs: [extraSkillsDir] },
    }, null, 2),
    'utf-8',
  )

  let app
  try {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    app = await electron.launch({
      args: [MAIN_ENTRY, '--no-sandbox', `--user-data-dir=${userDataDir}`],
      cwd: ROOT,
      env: {
        ...env,
        NW_E2E: '1',
        NW_SKIP_SPLASH: '1',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      timeout: 30_000,
    })
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForSelector('#app', { timeout: 20_000 })
    await window.waitForTimeout(1_000)

    const added = await window.evaluate(async ({ providerModel, providerBaseUrl }) => {
      const api = globalThis.electronAPI
      const response = await api.models.add({
        name: 'Learning Benefit Benchmark (Ollama)',
        type: 'openai',
        baseUrl: providerBaseUrl,
        apiKey: 'ollama',
        enabled: true,
        timeout: 120_000,
        defaultModel: providerModel,
        models: [{ id: providerModel, name: providerModel, capabilities: ['chat', 'tools'] }],
      })
      return response
    }, { providerModel: model, providerBaseUrl: baseUrl })
    assert(added?.success, `注入 provider 失败: ${added?.error ?? 'unknown error'}`)

    const listed = await window.evaluate(async () => globalThis.electronAPI.skills.list())
    assert(listed?.success, `读取技能失败: ${listed?.error ?? 'unknown error'}`)
    const skill = (listed.data ?? []).find((entry) => entry.id === fixture.skillId)
    assert(skill, `基准技能未加载: ${fixture.skillId}`)
    assert(skill.enabled !== false, '基准技能被禁用')

    const response = await withTimeout(
      window.evaluate(async (payload) => (
        globalThis.electronAPI.skills.runUtilityTrial(payload)
      ), {
        skillId: fixture.skillId,
        tasks: fixture.tasks,
        enableJudge: false,
        repeats,
      }),
      timeoutMs,
      '技能对照实验',
    )
    assert(response?.success, `技能对照实验失败: ${response?.error ?? 'unknown error'}`)

    const evidence = {
      schemaVersion: 1,
      benchmarkId: fixture.benchmarkId,
      generatedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        model,
        baseUrl,
        engineVersion,
        repeats,
        judgeEnabled: false,
      },
      fixture: {
        skillId: fixture.skillId,
        skillName: fixture.skillName,
        taskCount: fixture.tasks.length,
        tasks: fixture.tasks.map((task) => task.id),
      },
      result: response.data,
      interpretation: response.data?.summary?.verdict === 'positive'
        ? '技能组的硬性策略遵循率高于禁用组，且配对检验达到当前判定门槛。'
        : '本次结果不足以证明技能带来正向收益，不能作为公测收益证据。',
    }
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(evidence, null, 2), 'utf-8')

    const summary = evidence.result.summary
    console.log(`benchmark: ${fixture.benchmarkId}`)
    console.log(`model: ${model}`)
    console.log(`engine: ${engineVersion}`)
    console.log(`pairs: ${summary.n}, repeats: ${summary.repeats}`)
    console.log(`with-skill: ${summary.withSkillSuccesses}/${summary.n}`)
    console.log(`without-skill: ${summary.withoutSkillSuccesses}/${summary.n}`)
    console.log(`delta: ${(summary.delta * 100).toFixed(1)}%, p=${summary.stats.pValue.toFixed(4)}`)
    console.log(`verdict: ${summary.verdict}`)
    console.log(`evidence: ${outPath}`)

    assert(summary.verdict === 'positive', `基准结论不是 positive: ${summary.verdict} — ${summary.note}`)
  } finally {
    await app?.close().catch(() => {})
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`learning benefit benchmark failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
