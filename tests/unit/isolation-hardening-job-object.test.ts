import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileWindowsJobRunner } from '../../scripts/build-win-job-runner.mjs'
import { IsolationHardening } from '../../electron/sandbox/IsolationHardening'

describe.skipIf(process.platform !== 'win32')('Windows isolation self-check', () => {
  let tempDir = ''
  let previousRunnerPath: string | undefined

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-isolation-test-'))
    const runnerPath = path.join(tempDir, 'win-job-runner.exe')
    compileWindowsJobRunner({ outputPath: runnerPath })
    previousRunnerPath = process.env.NW_JOB_RUNNER_PATH
    process.env.NW_JOB_RUNNER_PATH = runnerPath
  }, 120_000)

  afterAll(() => {
    if (previousRunnerPath === undefined) delete process.env.NW_JOB_RUNNER_PATH
    else process.env.NW_JOB_RUNNER_PATH = previousRunnerPath
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('reports Job Object and AppContainer as applied without claiming MXC', () => {
    const report = IsolationHardening.getInstance().selfCheck()
    expect(report.applied.some((item) => item.includes('Windows Job Object'))).toBe(true)
    expect(report.applied.some((item) => item.includes('Windows AppContainer'))).toBe(true)
    expect(report.unsupported.some((item) => item.item.includes('MXC'))).toBe(true)
    expect(report.degraded).toBe(true)
  })
})
