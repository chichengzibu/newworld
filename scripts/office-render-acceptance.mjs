import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_LOGS = path.join(ROOT, '.tmp-build-logs')
const GOLDEN_DIR = path.join(BUILD_LOGS, 'office-golden')
const cliArgs = process.argv.slice(2)
const valueArg = (prefix) => cliArgs.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
const OUTPUT_DIR = path.resolve(
  ROOT,
  valueArg('--output=') || process.env.NW_OFFICE_ACCEPTANCE_OUTPUT || path.join(BUILD_LOGS, 'office-render-acceptance'),
)
const EVIDENCE = path.resolve(
  ROOT,
  valueArg('--evidence=') || process.env.NW_OFFICE_ACCEPTANCE_EVIDENCE || path.join(BUILD_LOGS, 'office-render-acceptance.json'),
)
const CONFIG = path.join(OUTPUT_DIR, 'acceptance-config.json')
const VITEST = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const REQUESTED_PROVIDER = String(valueArg('--provider=') || process.env.NW_OFFICE_PROVIDER || 'any').toLowerCase()
const REQUIRE_CORE_APPLICATIONS = cliArgs.includes('--require-core') || process.env.NW_OFFICE_REQUIRE_CORE === '1'
const PROVIDER_ARG = {
  any: 'Any',
  wps: 'WPS',
  microsoft: 'Microsoft',
}[REQUESTED_PROVIDER]

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} exited with ${result.status ?? result.signal}`)
  }
}

if (!fs.existsSync(VITEST)) {
  throw new Error(`Vitest CLI missing: ${VITEST}. Run npm install first.`)
}
if (!fs.existsSync(POWERSHELL)) {
  throw new Error(`Windows PowerShell missing: ${POWERSHELL}`)
}
if (!PROVIDER_ARG) {
  throw new Error(`Unsupported NW_OFFICE_PROVIDER: ${REQUESTED_PROVIDER}. Use any, wps or microsoft.`)
}

fs.rmSync(GOLDEN_DIR, { recursive: true, force: true })
fs.rmSync(OUTPUT_DIR, { recursive: true, force: true })
fs.rmSync(EVIDENCE, { force: true })
fs.mkdirSync(GOLDEN_DIR, { recursive: true })
fs.mkdirSync(OUTPUT_DIR, { recursive: true })
fs.writeFileSync(CONFIG, JSON.stringify({
  cases: [
    {
      id: 'word',
      type: 'document',
      name: '中文办公验收报告.docx',
      markers: ['中文办公验收报告', '文档可以打开并继续编辑', '标题层级保留'],
    },
    {
      id: 'excel',
      type: 'spreadsheet',
      name: '中文数据验收.xlsx',
      markers: ['项目', '文档生成', '120', '91.7%'],
    },
    {
      id: 'powerpoint',
      type: 'presentation',
      name: '平台能力验收.pptx',
      markers: ['New World 平台能力验收', 'Windows 本地优先', '公开 beta 仍受安全与签名门禁约束'],
    },
    {
      id: 'word-professional',
      type: 'document',
      name: '经营简报黄金样本.docx',
      markers: ['经营简报', '关键指标', '收入达到目标', '成本仍需优化'],
    },
    {
      id: 'excel-professional',
      type: 'spreadsheet',
      name: '经营数据黄金样本.xlsx',
      markers: ['项目', '一季度', '156', '86.7%'],
    },
    {
      id: 'powerpoint-professional',
      type: 'presentation',
      name: '经营分析黄金样本.pptx',
      markers: ['经营概览', '收入', '聚焦高毛利客户'],
    },
  ],
}, null, 2), 'utf8')

run(process.execPath, [VITEST, 'run', 'tests/unit/office-artifact-golden.test.ts'], {
  env: {
    ...process.env,
    NW_OFFICE_GOLDEN_OUTPUT: GOLDEN_DIR,
    NW_TEST_MAX_WORKERS: '1',
  },
})

const acceptanceArgs = [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  path.join(ROOT, 'scripts', 'office-render-acceptance.ps1'),
  '-SourceDir',
  GOLDEN_DIR,
  '-OutputDir',
  OUTPUT_DIR,
  '-ConfigPath',
  CONFIG,
  '-RequireProvider',
  PROVIDER_ARG,
  '-ReportPath',
  EVIDENCE,
]
if (REQUIRE_CORE_APPLICATIONS) acceptanceArgs.push('-RequireCoreApplications')
run(POWERSHELL, acceptanceArgs)

const evidence = JSON.parse(fs.readFileSync(EVIDENCE, 'utf8'))
if (evidence.status !== 'passed') {
  throw new Error(`Office render acceptance failed: ${evidence.error || 'unknown error'}`)
}
if (String(evidence.requestedProvider).toLowerCase() !== REQUESTED_PROVIDER) {
  throw new Error(`Office evidence provider gate mismatch: requested ${REQUESTED_PROVIDER}, evidence ${evidence.requestedProvider}`)
}
if (REQUIRE_CORE_APPLICATIONS) {
  for (const type of ['document', 'spreadsheet', 'presentation']) {
    if (!evidence.applicationTypes?.includes(type)) {
      throw new Error(`Office evidence is missing application type: ${type}`)
    }
  }
}
const providers = (evidence.providerSummary || [])
  .map((entry) => `${entry.providerId}:${entry.cases}`)
  .join(', ')
console.log(`Office render acceptance passed: provider=${REQUESTED_PROVIDER}, cases=${evidence.results.length}, evidence=${EVIDENCE}`)
console.log(`Office providers: ${providers}`)
