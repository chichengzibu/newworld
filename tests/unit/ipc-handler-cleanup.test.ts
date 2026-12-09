import { describe, expect, it, vi } from 'vitest'
import { removeIpcHandlers } from '../../electron/core/ipcHandlerCleanup'

describe('removeIpcHandlers', () => {
  it('removes actual channel names instead of enumerating eventNames array indices', () => {
    const removeHandler = vi.fn()
    const removed = removeIpcHandlers({
      eventNames: () => ['skills:list', 'chat:message:send'],
      removeHandler,
    })

    expect(removeHandler.mock.calls.map(([channel]) => channel)).toEqual([
      'skills:list',
      'chat:message:send',
    ])
    expect(removed).toEqual(['skills:list', 'chat:message:send'])
    expect(removeHandler).not.toHaveBeenCalledWith('0')
    expect(removeHandler).not.toHaveBeenCalledWith('1')
  })

  it('also removes tracked handlers missing from eventNames', () => {
    const removeHandler = vi.fn()
    const removed = removeIpcHandlers(
      { eventNames: () => ['skills:list'], removeHandler },
      ['manual:channel'],
    )

    expect(removed).toEqual(['manual:channel', 'skills:list'])
  })

  it('continues cleanup when one removeHandler call throws', () => {
    const removeHandler = vi.fn((channel: string) => {
      if (channel === 'broken') throw new Error('already removed')
    })
    const removed = removeIpcHandlers({
      eventNames: () => ['broken', 'healthy'],
      removeHandler,
    })

    expect(removeHandler).toHaveBeenCalledTimes(2)
    expect(removed).toEqual(['healthy'])
  })
})
