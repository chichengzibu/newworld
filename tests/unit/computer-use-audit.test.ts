// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { appendComputerUseAudit } from '../../electron/computeruse/ComputerUseAudit'
import { TEST_USER_DATA } from './test-host'

describe('Computer Use audit', () => {
  it('writes bounded, single-line records without input text', () => {
    appendComputerUseAudit({
      phase: 'failed',
      planId: 'plan-1',
      kind: 'type',
      targetProcess: 'notepad\nmalicious',
      textLength: 12,
      code: 'TARGET_CHANGED',
      error: 'foreground\nwindow changed',
      durationMs: 42.8,
    })
    const file = path.join(TEST_USER_DATA, 'audit', 'computeruse.audit.jsonl')
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0])
    expect(record).toMatchObject({
      phase: 'failed',
      planId: 'plan-1',
      kind: 'type',
      targetProcess: 'notepad malicious',
      textLength: 12,
      code: 'TARGET_CHANGED',
      error: 'foreground window changed',
      durationMs: 42,
    })
    expect(lines[0]).not.toContain('secret prompt text')
  })
})
