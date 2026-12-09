// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  collectPlaywrightResults,
  collectVitestResults,
  validateFixture,
} from '../../scripts/lib/public-beta-benchmark.mjs'

const ROOT = path.resolve(__dirname, '..', '..')
const FIXTURE = path.join(ROOT, 'benchmarks', 'public-beta', 'v1', 'tasks.json')

describe('public beta benchmark contract', () => {
  it('ships 60 unique tasks with exactly 10 tasks in each required category', () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    expect(validateFixture(fixture)).toEqual([])
    expect(new Set(fixture.tasks.map((task: { id: string }) => task.id)).size).toBe(60)
  })

  it('maps exact Vitest full names and treats skipped as not passed', () => {
    const results = collectVitestResults({
      testResults: [{
        name: path.join(ROOT, 'tests', 'unit', 'sample.test.ts'),
        assertionResults: [{
          fullName: 'suite passes',
          status: 'passed',
          duration: 12,
          failureMessages: [],
        }, {
          fullName: 'suite skipped',
          status: 'skipped',
          duration: 0,
          failureMessages: [],
        }],
      }],
    }, ROOT)

    expect(results.get('tests/unit/sample.test.ts\u0000suite passes')).toMatchObject({
      status: 'passed',
      durationMs: 12,
    })
    expect(results.get('tests/unit/sample.test.ts\u0000suite skipped')).toMatchObject({
      status: 'skipped',
    })
  })

  it('walks nested Playwright suites and requires a real passed result', () => {
    const results = collectPlaywrightResults({
      suites: [{
        file: 'sample.spec.ts',
        suites: [{
          file: 'sample.spec.ts',
          specs: [{
            title: 'desktop task',
            file: 'sample.spec.ts',
            tests: [{
              status: 'expected',
              results: [{ status: 'passed', duration: 321 }],
            }],
          }, {
            title: 'listed but not executed',
            file: 'sample.spec.ts',
            tests: [{
              status: 'expected',
              expectedStatus: 'passed',
              results: [],
            }],
          }],
        }],
      }],
    }, ROOT)

    expect(results.get('tests/e2e/sample.spec.ts\u0000desktop task')).toMatchObject({
      status: 'passed',
      durationMs: 321,
    })
    expect(results.get('tests/e2e/sample.spec.ts\u0000listed but not executed')).toMatchObject({
      status: 'missing',
    })
  })
})
