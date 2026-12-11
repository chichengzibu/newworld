import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn((k: string) => `/tmp/newworld-wc-${k}`) },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import { WebContainerRunner } from '../../electron/sandbox/WebContainerRunner'

describe('WebContainerRunner', () => {
  let runner: WebContainerRunner

  beforeEach(() => {
    vi.clearAllMocks()
    runner = WebContainerRunner.getInstance()
    ;(runner as any).booted = false
  })

  it('getInstance returns singleton', () => {
    expect(WebContainerRunner.getInstance()).toBe(runner)
  })

  it('boot fails closed while WebContainer is unavailable', async () => {
    const r = await runner.boot()
    expect(r.ok).toBe(false)
    expect(r.stub).toBe(true)
  })

  it('boot is idempotent', async () => {
    const r1 = await runner.boot()
    const r2 = await runner.boot()
    expect(r1.ok).toBe(false)
    expect(r2.ok).toBe(false)
  })

  it('mount unknown workspace returns ok=false', async () => {
    const r = await runner.mount('nonexistent-ws-id')
    expect(r.ok).toBe(false)
    expect(r.fileCount).toBe(0)
  })

  it('mount existing workspace still fails closed without a real runtime', async () => {
    const { WorkspaceManager } = await import('../../electron/sandbox/workspace')
    const ws = WorkspaceManager.getInstance().createWorkspace({ name: 'wc-test' })
    const r = await runner.mount(ws.id)
    expect(r.ok).toBe(false)
    expect(r.fileCount).toBeGreaterThanOrEqual(0)
    expect(r.stub).toBe(true)
  })

  it('does not emit a server-ready URL before a real boot and mount', async () => {
    let received: any = null
    runner.onServerReady((e) => { received = e })
    const result = runner.__emitServerReady(3000)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not booted')
    expect(received).toBeNull()
  })

  it('boot publishes webcontainer:ipc-request for renderer to handle', async () => {
    const events: any[] = []
    const off = (runner as any).bus.subscribe('webcontainer:ipc-request', (e: any) => events.push(e))
    await runner.boot()
    expect(events.some(e => e.action === 'boot')).toBe(true)
    off()
  })

  it('spawn publishes ipc-request with cmd and args', async () => {
    const events: any[] = []
    const off = (runner as any).bus.subscribe('webcontainer:ipc-request', (e: any) => events.push(e))
    await runner.spawn('npm', ['install'])
    expect(events.some(e => e.action === 'spawn' && e.cmd === 'npm')).toBe(true)
    off()
  })

  it('spawn never reports exitCode 0 when no command executed', async () => {
    const result = await runner.spawn('npm', ['install'])
    expect(result.ok).toBe(false)
    expect(result.exitCode).not.toBe(0)
    expect(result.stub).toBe(true)
    expect(result.stderr).toContain('no command was executed')
  })

  it('does not publish booted or mounted success events for stub operations', async () => {
    const events: string[] = []
    const bus = (runner as any).bus
    const offBooted = bus.subscribe('webcontainer:booted', () => events.push('booted'))
    const offMounted = bus.subscribe('webcontainer:mounted', () => events.push('mounted'))
    const { WorkspaceManager } = await import('../../electron/sandbox/workspace')
    const ws = WorkspaceManager.getInstance().createWorkspace({ name: 'wc-events' })
    await runner.boot()
    await runner.mount(ws.id)
    expect(events).toEqual([])
    offBooted()
    offMounted()
  })
})
