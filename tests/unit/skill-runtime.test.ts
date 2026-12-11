import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-skill-runtime') },
}))

vi.mock('electron-log', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    transports: {
      file: { resolvePathFn: vi.fn(), maxSize: 0, format: '', level: 'info' },
      console: { level: 'info', format: '' },
    },
  },
}))

import { SkillRuntime } from '../../electron/runtime/skill/SkillRuntime'

describe('SkillRuntime resolved result contract', () => {
  beforeEach(() => {
    SkillRuntime.resetInstance()
  })

  it('marks a resolved ok:false result as failed', async () => {
    const runtime = SkillRuntime.getInstance()
    runtime.register({
      name: 'test:resolved-failure',
      description: 'resolved failure',
      handler: async () => ({ ok: false, error: 'connector unavailable' }),
    })

    const result = await runtime.invoke('test:resolved-failure', {})

    expect(result.ok).toBe(false)
    expect(result.error).toBe('connector unavailable')
  })

  it('marks a resolved stub result as failed', async () => {
    const runtime = SkillRuntime.getInstance()
    runtime.register({
      name: 'test:stub',
      description: 'stub result',
      handler: async () => ({ ok: true, stub: true }),
    })

    const result = await runtime.invoke('test:stub', {})

    expect(result.ok).toBe(false)
    expect(result.error).toContain('stub:true')
  })

  it('keeps a normal resolved result successful', async () => {
    const runtime = SkillRuntime.getInstance()
    runtime.register({
      name: 'test:success',
      description: 'success',
      handler: async () => ({ ok: true, value: 42 }),
    })

    const result = await runtime.invoke('test:success', {})

    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ ok: true, value: 42 })
  })

  it('keeps thrown handler errors failed', async () => {
    const runtime = SkillRuntime.getInstance()
    runtime.register({
      name: 'test:throw',
      description: 'throw',
      handler: async () => {
        throw new Error('boom')
      },
    })

    const result = await runtime.invoke('test:throw', {})

    expect(result.ok).toBe(false)
    expect(result.error).toContain('boom')
  })

  it('requires a permission token on the scheduled execution path', () => {
    const runtime = SkillRuntime.getInstance()
    const handler = vi.fn(async () => ({ ok: true }))
    runtime.register({
      name: 'test:scheduled-permission',
      description: 'scheduled permission',
      requiresPermission: true,
      handler,
    })

    expect(() => runtime.schedule('test:scheduled-permission', {})).toThrow('permissionToken')
    expect(handler).not.toHaveBeenCalled()
  })
})
