import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAbortLease } from '../../../electron/llm/abortLease'

describe('LLM abort lease', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('forwards caller cancellation without inventing a timeout', () => {
    const parent = new AbortController()
    const lease = createAbortLease(parent.signal, 60_000)

    parent.abort(new Error('user stopped'))

    expect(lease.signal.aborted).toBe(true)
    expect((lease.signal.reason as Error).message).toBe('user stopped')
    lease.dispose()
  })

  it('aborts with TimeoutError when the request exceeds its budget', () => {
    vi.useFakeTimers()
    const lease = createAbortLease(undefined, 3_000)

    vi.advanceTimersByTime(2_999)
    expect(lease.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)

    expect(lease.signal.aborted).toBe(true)
    expect((lease.signal.reason as Error).name).toBe('TimeoutError')
    expect((lease.signal.reason as Error).message).toContain('3000ms')
    lease.dispose()
  })

  it('stops the timer and parent listener after disposal', () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    const lease = createAbortLease(parent.signal, 3_000)

    lease.dispose()
    vi.advanceTimersByTime(5_000)
    parent.abort()

    expect(lease.signal.aborted).toBe(false)
  })
})
