export interface IpcHandlerCleanupTarget {
  eventNames(): Array<string | symbol>
  removeHandler(channel: string): void
}

/**
 * Remove both explicitly tracked handlers and handlers exposed by ipcMain.
 *
 * `ipcMain.eventNames()` already returns channel names. Enumerating its keys
 * yields array indices ("0", "1", ...) and silently leaves the real handlers
 * registered.
 */
export function removeIpcHandlers(
  target: IpcHandlerCleanupTarget,
  trackedChannels: Iterable<string> = [],
): string[] {
  const channels = new Set<string>(trackedChannels)
  for (const name of target.eventNames()) {
    if (typeof name === 'string') channels.add(name)
  }

  const removed: string[] = []
  for (const channel of channels) {
    try {
      target.removeHandler(channel)
      removed.push(channel)
    } catch {
      // Cleanup must continue even if one channel was already detached.
    }
  }
  return removed
}
