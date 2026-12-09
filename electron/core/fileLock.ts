import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'

export interface FileLockOptions {
  timeoutMs?: number
  staleMs?: number
  retryDelayMs?: number
}

const DEFAULTS = {
  timeoutMs: 3_000,
  staleMs: 15_000,
  retryDelayMs: 25,
} as const

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function releaseOwnedLock(lockPath: string, token: string): Promise<void> {
  try {
    const current = await fs.promises.readFile(lockPath, 'utf8')
    if (current !== token) return
    await fs.promises.unlink(lockPath)
  } catch {
    // A stale-lock owner may already have removed the file.
  }
}

/**
 * Serializes a short critical section through an exclusive lock file.
 *
 * The lock is only a coordination primitive, not a data store. Callers must
 * still use atomic writes for the protected file. Stale locks are removed only
 * after the configured age, which keeps a crashed process from blocking all
 * future webhook deliveries.
 */
export async function withFileLock<T>(
  lockPath: string,
  action: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULTS.timeoutMs)
  const staleMs = Math.max(1, options.staleMs ?? DEFAULTS.staleMs)
  const retryDelayMs = Math.max(1, options.retryDelayMs ?? DEFAULTS.retryDelayMs)
  const deadline = Date.now() + timeoutMs
  const token = `${process.pid}:${Date.now()}:${randomBytes(12).toString('hex')}`

  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true })

  for (;;) {
    let handle: fs.promises.FileHandle | null = null
    try {
      handle = await fs.promises.open(lockPath, 'wx', 0o600)
      await handle.writeFile(token, 'utf8')
      await handle.close()
      handle = null
      break
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => {})
        handle = null
      }
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw error

      try {
        const stat = await fs.promises.stat(lockPath)
        if (Date.now() - stat.mtimeMs > staleMs) {
          await fs.promises.unlink(lockPath).catch(() => {})
          continue
        }
      } catch {
        continue
      }

      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for file lock: ${lockPath}`)
      }
      await sleep(retryDelayMs)
    }
  }

  try {
    return await action()
  } finally {
    await releaseOwnedLock(lockPath, token)
  }
}
