import path from 'node:path'

export const BENCHMARK_CATEGORIES = [
  'office',
  'file',
  'browser',
  'mcp',
  'remote',
  'recovery',
]

export const DEFAULT_THRESHOLDS = {
  minTasks: 60,
  minTasksPerCategory: 10,
  minNonSafetyPassRate: 0.9,
  minSafetyPassRate: 1,
  maxSkipped: 0,
  maxMissing: 0,
}

function toPosix(file) {
  return String(file).replaceAll('\\', '/')
}

function repoRelative(file, root) {
  const relative = path.relative(root, file)
  return toPosix(relative.startsWith('..') ? file : relative)
}

function taskKey(file, title) {
  return `${toPosix(file)}\u0000${title}`
}

function failedMessages(messages) {
  return (messages ?? [])
    .filter(Boolean)
    .map((message) => String(message).slice(0, 2_000))
}

export function validateFixture(fixture, thresholds = DEFAULT_THRESHOLDS) {
  const errors = []
  if (!fixture || fixture.schemaVersion !== 1) errors.push('schemaVersion must be 1')
  if (!Array.isArray(fixture?.tasks)) {
    return [...errors, 'tasks must be an array']
  }

  const ids = new Set()
  const categoryCounts = Object.fromEntries(BENCHMARK_CATEGORIES.map((category) => [category, 0]))
  for (const [index, task] of fixture.tasks.entries()) {
    const label = `tasks[${index}]`
    if (!task?.id || typeof task.id !== 'string') errors.push(`${label}.id is required`)
    if (ids.has(task?.id)) errors.push(`${label}.id is duplicated: ${task.id}`)
    ids.add(task?.id)

    if (!BENCHMARK_CATEGORIES.includes(task?.category)) {
      errors.push(`${label}.category is unsupported: ${task?.category}`)
    } else {
      categoryCounts[task.category] += 1
    }

    if (!['vitest', 'playwright'].includes(task?.runner)) {
      errors.push(`${label}.runner must be vitest or playwright`)
    }
    if (!task?.file || typeof task.file !== 'string') errors.push(`${label}.file is required`)
    if (!task?.test || typeof task.test !== 'string') errors.push(`${label}.test is required`)
    if (!task?.impact || typeof task.impact !== 'string') errors.push(`${label}.impact is required`)
    if (typeof task?.safetyCritical !== 'boolean') errors.push(`${label}.safetyCritical must be boolean`)
  }

  if (fixture.tasks.length < thresholds.minTasks) {
    errors.push(`tasks must contain at least ${thresholds.minTasks} entries`)
  }
  for (const category of BENCHMARK_CATEGORIES) {
    if (categoryCounts[category] < thresholds.minTasksPerCategory) {
      errors.push(
        `category ${category} must contain at least ${thresholds.minTasksPerCategory} tasks`,
      )
    }
  }

  return errors
}

export function collectVitestResults(report, root) {
  const results = new Map()
  for (const fileResult of report?.testResults ?? []) {
    const file = repoRelative(fileResult.name, root)
    for (const assertion of fileResult.assertionResults ?? []) {
      const status = assertion.status === 'passed'
        ? 'passed'
        : assertion.status === 'skipped'
          ? 'skipped'
          : 'failed'
      results.set(taskKey(file, assertion.fullName), {
        status,
        durationMs: Number(assertion.duration ?? 0),
        messages: failedMessages(assertion.failureMessages),
      })
    }
  }
  return results
}

function playwrightSpecResult(spec) {
  const test = spec?.tests?.[0]
  const results = test?.results ?? []
  const last = results.at(-1)
  const skipped = test?.status === 'skipped'
    || test?.expectedStatus === 'skipped'
    || (test?.annotations ?? []).some((annotation) => annotation?.type === 'skip')

  let status = 'missing'
  if (skipped) status = 'skipped'
  else if (last?.status === 'passed') status = 'passed'
  else if (last?.status || last?.error) status = 'failed'

  return {
    status,
    durationMs: Number(last?.duration ?? 0),
    messages: failedMessages([
      last?.error?.message,
      last?.error?.value,
      ...(last?.errors ?? []).map((error) => error?.message ?? error?.value),
    ]),
  }
}

export function collectPlaywrightResults(report, root, testDir = 'tests/e2e') {
  const results = new Map()

  function visitSuite(suite, inheritedFile = '') {
    const suiteFile = suite?.file || inheritedFile
    for (const spec of suite?.specs ?? []) {
      const rawFile = spec.file || suiteFile
      const file = path.isAbsolute(rawFile)
        ? repoRelative(rawFile, root)
        : toPosix(path.posix.join(testDir, rawFile))
      results.set(taskKey(file, spec.title), playwrightSpecResult(spec))
    }
    for (const child of suite?.suites ?? []) visitSuite(child, suiteFile)
  }

  for (const suite of report?.suites ?? []) visitSuite(suite)
  return results
}

function summarizeCategory(tasks, outcomes) {
  const rows = tasks.map((task) => outcomes.get(task.id))
  const count = (status) => rows.filter((row) => row.status === status).length
  return {
    tasks: tasks.length,
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    missing: count('missing'),
    durationMs: Math.round(rows.reduce((total, row) => total + row.durationMs, 0)),
  }
}

function passRate(rows) {
  if (rows.length === 0) return 1
  return rows.filter((row) => row.status === 'passed').length / rows.length
}

export function buildBenchmarkEvidence({
  fixture,
  vitestReport,
  playwrightReport,
  root,
  metadata = {},
  thresholds = DEFAULT_THRESHOLDS,
}) {
  const vitestResults = collectVitestResults(vitestReport, root)
  const playwrightResults = collectPlaywrightResults(playwrightReport, root)
  const outcomes = new Map()

  for (const task of fixture.tasks) {
    const source = task.runner === 'vitest' ? vitestResults : playwrightResults
    const result = source.get(taskKey(task.file, task.test)) ?? {
      status: 'missing',
      durationMs: 0,
      messages: ['No matching test result was emitted by the selected runner.'],
    }
    outcomes.set(task.id, {
      id: task.id,
      category: task.category,
      runner: task.runner,
      file: task.file,
      test: task.test,
      impact: task.impact,
      safetyCritical: task.safetyCritical,
      ...result,
    })
  }

  const rows = [...outcomes.values()]
  const safetyRows = rows.filter((row) => row.safetyCritical)
  const nonSafetyRows = rows.filter((row) => !row.safetyCritical)
  const summary = {
    total: rows.length,
    passed: rows.filter((row) => row.status === 'passed').length,
    failed: rows.filter((row) => row.status === 'failed').length,
    skipped: rows.filter((row) => row.status === 'skipped').length,
    missing: rows.filter((row) => row.status === 'missing').length,
    nonSafetyPassRate: passRate(nonSafetyRows),
    safetyPassRate: passRate(safetyRows),
    wallDurationMs: Number(metadata.wallDurationMs ?? 0),
    taskDurationMs: Math.round(rows.reduce((total, row) => total + row.durationMs, 0)),
  }

  const categorySummary = Object.fromEntries(
    BENCHMARK_CATEGORIES.map((category) => [
      category,
      summarizeCategory(
        fixture.tasks.filter((task) => task.category === category),
        outcomes,
      ),
    ]),
  )

  const gateChecks = {
    taskCount: rows.length >= thresholds.minTasks,
    categoryCoverage: BENCHMARK_CATEGORIES.every(
      (category) => categorySummary[category].tasks >= thresholds.minTasksPerCategory,
    ),
    noMissing: summary.missing <= thresholds.maxMissing,
    noSkipped: summary.skipped <= thresholds.maxSkipped,
    nonSafetyPassRate: summary.nonSafetyPassRate >= thresholds.minNonSafetyPassRate,
    safetyPassRate: summary.safetyPassRate >= thresholds.minSafetyPassRate,
  }

  return {
    schemaVersion: 1,
    benchmarkId: fixture.benchmarkId,
    generatedAt: new Date().toISOString(),
    sourceMode: metadata.sourceMode ?? 'current-workspace',
    environment: metadata.environment ?? {},
    runner: metadata.runner ?? {},
    thresholds,
    summary,
    categorySummary,
    gate: {
      passed: Object.values(gateChecks).every(Boolean),
      checks: gateChecks,
    },
    cost: {
      status: 'not_measured',
      usd: null,
      tokens: null,
      reason: 'The deterministic runner set does not drive enough ChatManager runs for a real-user cost sample; AgentRunMetrics is available separately.',
    },
    limitations: [
      'This benchmark proves deterministic regression coverage, not real-user task completion time.',
      'AgentRunMetrics instruments real runs, but this fixture does not contain a real-user sample and cannot close the 30-run evidence gate.',
      'Remote coverage is local or signed-relay evidence; it is not public TLS deployment or vendor callback delivery.',
      'Office coverage verifies generated OOXML structure; Microsoft Office compatibility remains a separate gate.',
      'Code signing and an independent security review are outside this benchmark.',
      'A short soak does not satisfy the eight-hour stability gate.',
    ],
    tasks: rows,
  }
}
