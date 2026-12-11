import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn((k: string) => `/tmp/newworld-pf-${k}`) },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import { PortForwarder } from '../../electron/sandbox/PortForwarder'

describe('PortForwarder', () => {
  let pf: PortForwarder

  beforeEach(() => {
    vi.clearAllMocks()
    pf = PortForwarder.getInstance()
  })

  it('getInstance returns singleton', () => {
    expect(PortForwarder.getInstance()).toBe(pf)
  })

  it('fails closed instead of allocating a URL with no listener', () => {
    const r = pf.forwardPort(3000, 'ws-1')
    expect(r.ok).toBe(false)
    expect(r.entry).toBeUndefined()
    expect(r.error).toContain('未创建预览 URL')
    expect(pf.listForwarded()).toEqual([])
  })

  it('keeps the forwarded list empty while the runtime is unavailable', () => {
    pf.forwardPort(3000)
    pf.forwardPort(5173)
    expect(pf.listForwarded()).toEqual([])
  })

  it('getForward returns undefined for unknown id', () => {
    const got = pf.getForward('nonexistent')
    expect(got).toBeUndefined()
  })

  it('proxyRequest reports unavailable instead of pretending a forward exists', async () => {
    const result = await pf.proxyRequest('missing', { method: 'GET', url: '/', headers: {} })
    expect(result.statusCode).toBe(503)
    expect(result.stub).toBe(true)
    expect(result.body).toContain('unavailable')
  })
})
