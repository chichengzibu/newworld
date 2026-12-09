import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn((k: string) => `/tmp/newworld-int-c2a-${k}`) },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {},
  dialog: {},
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: {
      file: { resolvePathFn: () => {}, maxSize: 0, format: '', level: 'info' },
      console: { level: 'info', format: '' },
    },
  },
}))

describe('Integration: Chat → Agent → Tool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('ChatManager is a singleton', async () => {
    const { ChatManager } = await import('../../electron/chat/ChatManager')
    const a = ChatManager.getInstance()
    const b = ChatManager.getInstance()
    expect(a).toBe(b)
  })
})
