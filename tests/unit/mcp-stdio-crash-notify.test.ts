// @vitest-environment node

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { StdioTransport } from '../../electron/mcp/transport/stdio'

type ExitInfo = { code: number | null; signal: NodeJS.Signals | null }

function makeTransport(onUnexpectedExit?: (info: ExitInfo) => void) {
  const transport = new StdioTransport({
    command: process.execPath,
    args: ['-e', ''],
    serverName: 'crash-notify',
    onUnexpectedExit,
  })
  const internals = transport as unknown as {
    child: EventEmitter | null
    state: string
    handleExit: (code: number | null, signal: NodeJS.Signals | null) => void
  }
  internals.child = new EventEmitter()
  internals.state = 'ready'
  return internals
}

describe('StdioTransport unexpected-exit notification', () => {
  it('non-zero exit marks crashed and fires onUnexpectedExit with code/signal', () => {
    const onUnexpectedExit = vi.fn()
    const internals = makeTransport(onUnexpectedExit)
    internals.handleExit(3, null)
    expect(internals.state).toBe('crashed')
    expect(onUnexpectedExit).toHaveBeenCalledTimes(1)
    expect(onUnexpectedExit).toHaveBeenCalledWith({ code: 3, signal: null })
  })

  it('signal-killed child (SIGKILL) fires the callback', () => {
    const onUnexpectedExit = vi.fn()
    const internals = makeTransport(onUnexpectedExit)
    internals.handleExit(null, 'SIGKILL')
    expect(internals.state).toBe('crashed')
    expect(onUnexpectedExit).toHaveBeenCalledWith({ code: null, signal: 'SIGKILL' })
  })

  it('clean exit 0 and SIGTERM/SIGINT stop without firing the callback', () => {
    const cases: Array<[number | null, NodeJS.Signals | null]> = [
      [0, null],
      [null, 'SIGTERM'],
      [null, 'SIGINT'],
    ]
    for (const [code, signal] of cases) {
      const onUnexpectedExit = vi.fn()
      const internals = makeTransport(onUnexpectedExit)
      internals.handleExit(code, signal)
      expect(internals.state).toBe('stopped')
      expect(onUnexpectedExit).not.toHaveBeenCalled()
    }
  })

  it('a throwing observer callback never breaks exit handling', () => {
    const internals = makeTransport(() => {
      throw new Error('observer boom')
    })
    expect(() => internals.handleExit(1, null)).not.toThrow()
    expect(internals.state).toBe('crashed')
  })
})