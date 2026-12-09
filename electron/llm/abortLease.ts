export interface AbortLease {
  signal: AbortSignal
  dispose(): void
}

/**
 * Combine a caller-owned abort signal with a bounded request timeout.
 *
 * The lease owns only its controller/listener/timer. Disposing it never aborts
 * the underlying request; the caller decides when an in-flight request ends.
 */
export function createAbortLease(
  parent: AbortSignal | undefined,
  timeoutMs: number | undefined,
  label = 'LLM request',
): AbortLease {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  const forwardParentAbort = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(parent?.reason)
    }
  }

  if (parent) {
    if (parent.aborted) {
      forwardParentAbort()
    } else {
      parent.addEventListener('abort', forwardParentAbort, { once: true })
    }
  }

  const requestedTimeout = timeoutMs ?? 0
  const boundedTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(600_000, Math.max(1_000, Math.floor(requestedTimeout)))
    : 0
  if (boundedTimeout > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${boundedTimeout}ms`)
      error.name = 'TimeoutError'
      controller.abort(error)
    }, boundedTimeout)
  }

  return {
    signal: controller.signal,
    dispose(): void {
      if (timer) clearTimeout(timer)
      parent?.removeEventListener('abort', forwardParentAbort)
    },
  }
}
