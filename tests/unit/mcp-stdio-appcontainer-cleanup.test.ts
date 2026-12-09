// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import { StdioTransport } from '../../electron/mcp/transport/stdio'
import type { StdioTransportOptions } from '../../electron/mcp/transport/stdio'

const { cleanupMock } = vi.hoisted(() => ({
  cleanupMock: vi.fn((): Promise<{ ok: boolean; profile: string; revoked: number }> =>
    Promise.resolve({ ok: true, profile: 'deleted', revoked: 0 })),
}))

vi.mock('../../electron/sandbox/WindowsJobObject', () => ({
  cleanupWindowsAppContainerAsync: cleanupMock,
  prewarmWindowsAppContainer: vi.fn(() => Promise.resolve({ ok: true })),
  wrapWithWindowsJobObject: vi.fn(() => ({ command: 'stub.exe', args: [], applied: false })),
}))

type TransportInternals = {
  child: null
  state: string
  handleExit: (code: number | null, signal: NodeJS.Signals | null) => void
}

function makeTransport(overrides: Partial<StdioTransportOptions> = {}) {
  const transport = new StdioTransport({
    command: process.execPath,
    args: ['-e', ''],
    serverName: 'cleanup-probe',
    ...overrides,
  })
  const internals = transport as unknown as TransportInternals
  internals.child = null
  internals.state = 'ready'
  return internals
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}
describe.skipIf(process.platform !== 'win32')('StdioTransport AppContainer exit cleanup', () => {
  afterEach(() => {
    cleanupMock.mockClear()
    cleanupMock.mockResolvedValue({ ok: true, profile: 'deleted', revoked: 0 })
  })

  it('cleans the named profile once when the child exits', async () => {
    const internals = makeTransport({ appContainerName: 'NewWorld.MCP.cleanup-unit' })
    expect(() => internals.handleExit(0, null)).not.toThrow()
    await flush()
    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(cleanupMock).toHaveBeenCalledWith('NewWorld.MCP.cleanup-unit', undefined)
  })

  it('never touches the shared default container', async () => {
    const internals = makeTransport({})
    internals.handleExit(0, null)
    await flush()
    expect(cleanupMock).not.toHaveBeenCalled()
  })

  it('stays out when AppContainer is disabled', async () => {
    const internals = makeTransport({ appContainerName: 'NewWorld.MCP.off', appContainer: false })
    internals.handleExit(0, null)
    await flush()
    expect(cleanupMock).not.toHaveBeenCalled()
  })

  it('schedules cleanup only once per transport', async () => {
    const internals = makeTransport({ appContainerName: 'NewWorld.MCP.once' })
    internals.handleExit(0, null)
    internals.handleExit(0, null)
    await flush()
    expect(cleanupMock).toHaveBeenCalledTimes(1)
  })

  it('swallows cleanup failures without breaking exit handling', async () => {
    cleanupMock.mockRejectedValueOnce(new Error('runner boom'))
    const internals = makeTransport({ appContainerName: 'NewWorld.MCP.reject' })
    expect(() => internals.handleExit(1, null)).not.toThrow()
    await flush()
    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(internals.state).toBe('crashed')
  })
})
