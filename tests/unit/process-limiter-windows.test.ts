import { describe, expect, it } from 'vitest'
import { parseWindowsProcessSnapshot } from '../../electron/sandbox/ProcessLimiter'

describe('ProcessLimiter Windows snapshot parser', () => {
  it('parses the line-oriented Win32_Process snapshot', () => {
    const snapshot = parseWindowsProcessSnapshot([
      '100,1,1048576',
      '101,100,2097152',
      '102,101,4194304',
      '',
    ].join('\r\n'))

    expect(snapshot?.get(100)).toEqual({
      pid: 100,
      parentPid: 1,
      workingSetBytes: 1_048_576,
    })
    expect(snapshot?.get(102)?.parentPid).toBe(101)
  })

  it('ignores malformed lines and invalid process ids', () => {
    const snapshot = parseWindowsProcessSnapshot([
      'not-a-process',
      '0,1,10',
      '-1,1,10',
      '12,-2,10',
      '13,4,-5',
      '14,4,8192',
    ].join('\n'))

    expect(Array.from(snapshot?.keys() ?? [])).toEqual([14])
  })

  it('returns null when no valid process records exist', () => {
    expect(parseWindowsProcessSnapshot('header\nnoise\n')).toBeNull()
  })
})
