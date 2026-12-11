// @vitest-environment node

import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StdioTransport } from '../../electron/mcp/transport/stdio'

afterEach(() => {
  vi.useRealTimers()
})

describe('StdioTransport stop', () => {
  it('SIGTERM 后进程仍未退出时会补发 SIGKILL', async () => {
    vi.useFakeTimers()
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null
      signalCode: NodeJS.Signals | null
      killed: boolean
      kill: ReturnType<typeof vi.fn>
    }
    child.exitCode = null
    child.signalCode = null
    child.killed = false
    child.kill = vi.fn((signal: NodeJS.Signals) => {
      child.killed = true
      return true
    })
    const transport = new StdioTransport({
      command: process.execPath,
      args: ['-e', ''],
      serverName: 'stubborn-stdio',
    })
    const internals = transport as unknown as {
      child: EventEmitter
      state: string
    }
    internals.child = child
    internals.state = 'ready'

    const stopping = transport.stop()
    expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGTERM')
    expect(child.kill).not.toHaveBeenCalledWith('SIGKILL')

    await vi.advanceTimersByTimeAsync(1000)
    await stopping

    expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL')
  })
})
