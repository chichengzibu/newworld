import { describe, expect, it } from 'vitest'
import {
  OPENCLAW_OPERATION_PERMISSIONS,
  getOpenClawOperationPermission,
  isOpenClawOperationType,
} from '../../electron/openclaw/OpenClawOperationPolicy'

describe('OpenClaw operation policy', () => {
  it('maps all public operation families to explicit permissions', () => {
    expect(getOpenClawOperationPermission('rename_file')).toEqual({
      category: 'filesystem',
      action: 'write',
    })
    expect(getOpenClawOperationPermission('browser_screenshot')).toEqual({
      category: 'filesystem',
      action: 'write',
    })
    expect(getOpenClawOperationPermission('browser_click')).toEqual({
      category: 'system',
      action: 'execute',
    })
    expect(Object.keys(OPENCLAW_OPERATION_PERMISSIONS)).toHaveLength(20)
  })

  it('fails closed for unknown, empty and non-string operation names', () => {
    for (const operation of ['', 'shell', '__proto__', 'constructor', null, undefined, 1, {}]) {
      expect(isOpenClawOperationType(operation)).toBe(false)
      expect(getOpenClawOperationPermission(operation)).toBeNull()
    }
  })

  it('does not treat inherited object properties as operations', () => {
    expect(isOpenClawOperationType('toString')).toBe(false)
    expect(getOpenClawOperationPermission('hasOwnProperty')).toBeNull()
  })
})
