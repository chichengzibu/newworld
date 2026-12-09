import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { SandboxProxy } from '../../electron/sandbox/proxy'

describe('SandboxProxy', () => {
  let proxy: SandboxProxy

  beforeEach(() => {
    vi.restoreAllMocks()
    proxy = SandboxProxy.getInstance()
  })

  it('forwards a bounded response from a loopback target', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>preview</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    )

    const result = await proxy.forward(
      { method: 'GET', url: '/index', headers: { host: 'attacker.invalid' } },
      'http://127.0.0.1:5173',
    )

    expect(result.statusCode).toBe(200)
    expect(result.stub).toBe(false)
    expect(result.body).toContain('preview')
    const [requestUrl, init] = fetchMock.mock.calls[0]
    expect(String(requestUrl)).toBe('http://127.0.0.1:5173/index')
    expect((init?.headers as Record<string, string>).host).toBe('127.0.0.1:5173')
    expect(init?.redirect).toBe('manual')
  })

  it('rejects non-loopback proxy targets', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const result = await proxy.forward(
      { method: 'GET', url: '/', headers: {} },
      'https://example.com',
    )
    expect(result.statusCode).toBe(403)
    expect(result.stub).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects absolute request URLs that leave the target origin', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const result = await proxy.forward(
      { method: 'GET', url: 'http://example.com/steal', headers: {} },
      'http://localhost:5173',
    )
    expect(result.statusCode).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns a plain-text 502 when the response exceeds the byte budget', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(8 * 1024 * 1024 + 1) },
      }),
    )
    const result = await proxy.forward(
      { method: 'GET', url: '/large', headers: {} },
      'http://127.0.0.1:5173',
    )
    expect(result.statusCode).toBe(502)
    expect(result.stub).toBe(true)
    expect(result.headers['content-type']).toContain('text/plain')
    expect(result.body).not.toContain('<html>')
    expect(result.error).toContain('byte budget')
  })

  it('rejects a redirect that leaves the loopback target origin', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data' },
      }))

    const result = await proxy.forward(
      { method: 'GET', url: '/redirect', headers: {} },
      'http://127.0.0.1:5173',
    )

    expect(result.statusCode).toBe(403)
    expect(result.stub).toBe(true)
    expect(result.error).toContain('redirect must stay')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]?.redirect).toBe('manual')
  })

  it('follows a same-origin redirect with a fresh host header', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: '/ready' },
      }))
      .mockResolvedValueOnce(new Response('<html>ready</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }))

    const result = await proxy.forward(
      { method: 'GET', url: '/start', headers: {} },
      'http://localhost:5173/base',
    )

    expect(result.statusCode).toBe(200)
    expect(result.body).toContain('ready')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://localhost:5173/ready')
    expect((fetchMock.mock.calls[1][1]?.headers as Record<string, string>).host).toBe('localhost:5173')
  })
})
