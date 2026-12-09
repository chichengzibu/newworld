// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { on: vi.fn() },
}))

import { McpElicitationBroker } from '../../electron/mcp/McpElicitationBroker'

const request = {
  server: 'interactive',
  message: 'Choose a value',
  requestedSchema: {
    type: 'object' as const,
    properties: {
      value: { type: 'string' as const },
    },
    required: ['value'],
  },
}

afterEach(() => {
  vi.useRealTimers()
})

describe('McpElicitationBroker', () => {
  it('发送一次性请求并只接受一次有效回执', async () => {
    const broker = new McpElicitationBroker()
    let promptId = ''
    const result = broker.request(request, (prompt) => {
      promptId = prompt.requestId
    }, 5_000)

    expect(promptId).not.toBe('')
    expect(broker.respond(promptId, {
      action: 'accept',
      content: { value: 'ok' },
    })).toBe(true)
    await expect(result).resolves.toEqual({
      action: 'accept',
      content: { value: 'ok' },
    })
    expect(broker.respond(promptId, { action: 'decline' })).toBe(false)
    expect(broker.pendingCount).toBe(0)
  })

  it('并发请求立即取消，不显示第二个表单', async () => {
    const broker = new McpElicitationBroker()
    const send = vi.fn()
    const first = broker.request(request, send, 5_000)
    const second = broker.request(
      { ...request, server: 'second-server' },
      send,
      5_000,
    )

    expect(send).toHaveBeenCalledOnce()
    await expect(second).resolves.toEqual({ action: 'cancel' })
    expect(broker.pendingCount).toBe(1)

    const prompt = send.mock.calls[0][0] as { requestId: string }
    broker.respond(prompt.requestId, { action: 'decline' })
    await expect(first).resolves.toEqual({ action: 'decline' })
  })

  it('超时和停服都会取消待处理请求', async () => {
    vi.useFakeTimers()
    const broker = new McpElicitationBroker()
    const timeoutResult = broker.request(request, vi.fn(), 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(timeoutResult).resolves.toEqual({ action: 'cancel' })

    const serverResult = broker.request(request, vi.fn(), 5_000)
    broker.cancelServer('interactive')
    await expect(serverResult).resolves.toEqual({ action: 'cancel' })
    expect(broker.pendingCount).toBe(0)
  })
})
