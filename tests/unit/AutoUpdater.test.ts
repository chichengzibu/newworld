import { describe, it, expect, vi, beforeEach } from 'vitest'

const { autoUpdaterListeners, ipcHandlers, appGetVersionMock, appIsPackaged, dialogShowMessageBox, webContentsSend, windowIsDestroyed } = vi.hoisted(() => {
  const listeners: Record<string, Array<(arg: any) => void>> = {}
  const handlers: Record<string, (event: any, ...args: any[]) => any> = {}
  const appGetVersionMock = vi.fn(() => '2.0.3')
  const appIsPackaged = vi.fn(() => false)
  const dialogShowMessageBox = vi.fn().mockResolvedValue({ response: 0 })
  const webContentsSend = vi.fn()
  const windowIsDestroyed = vi.fn(() => false)
  return { autoUpdaterListeners: listeners, ipcHandlers: handlers, appGetVersionMock, appIsPackaged, dialogShowMessageBox, webContentsSend, windowIsDestroyed }
})

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: vi.fn((event: string, listener: (arg: any) => void) => {
      if (!autoUpdaterListeners[event]) autoUpdaterListeners[event] = []
      autoUpdaterListeners[event].push(listener)
    }),
    removeListener: vi.fn((event: string, listener: (arg: any) => void) => {
      autoUpdaterListeners[event] = (autoUpdaterListeners[event] || []).filter(
        (candidate) => candidate !== listener,
      )
    }),
    checkForUpdates: vi.fn().mockResolvedValue({ updateInfo: { version: '2.1.0' } }),
    downloadUpdate: vi.fn().mockResolvedValue(undefined),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    autoDownload: false,
    autoInstallOnAppQuit: true,
  },
}))

vi.mock('electron', () => ({
  app: {
    getVersion: appGetVersionMock,
    get isPackaged() {
      return appIsPackaged()
    },
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: any) => {
      ipcHandlers[channel] = handler
    }),
  },
  BrowserWindow: {},
  dialog: { showMessageBox: dialogShowMessageBox },
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    }),
  },
}))

import { AutoUpdater } from '../../electron/core/AutoUpdater'

function makeMockWindow(): any {
  return {
    isDestroyed: windowIsDestroyed,
    webContents: { send: webContentsSend },
  }
}

function getListener(event: string) {
  const arr = autoUpdaterListeners[event] || []
  if (arr.length === 0) throw new Error(`no listener registered for ${event}`)
  return arr[arr.length - 1]
}

describe('AutoUpdater', () => {
  beforeEach(async () => {
    Object.keys(autoUpdaterListeners).forEach((k) => delete autoUpdaterListeners[k])
    Object.keys(ipcHandlers).forEach((k) => delete ipcHandlers[k])
    appGetVersionMock.mockClear()
    appGetVersionMock.mockReturnValue('2.0.3')
    appIsPackaged.mockReturnValue(false)
    dialogShowMessageBox.mockClear()
    dialogShowMessageBox.mockResolvedValue({ response: 0 })
    webContentsSend.mockClear()
    windowIsDestroyed.mockClear()
    windowIsDestroyed.mockReturnValue(false)
    const { autoUpdater } = await import('electron-updater')
    ;(autoUpdater.checkForUpdates as any).mockClear()
    ;(autoUpdater.checkForUpdates as any).mockResolvedValue({ updateInfo: { version: '2.1.0' } })
    ;(autoUpdater.downloadUpdate as any).mockClear()
    ;(autoUpdater.downloadUpdate as any).mockResolvedValue(undefined)
    ;(autoUpdater.quitAndInstall as any).mockClear()
    ;(autoUpdater.setFeedURL as any).mockClear()
    delete process.env.NW_E2E
    delete process.env.NW_UPDATE_FEED_URL
    delete process.env.NW_SKIP_UPDATE_DIALOG
    // ensure skip flag is set so we don't get background timers in tests
    process.env.NW_SKIP_UPDATE_CHECK = '1'
  })

  it('initialize registers listeners and 4 IPC handlers', async () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)

    const { autoUpdater } = await import('electron-updater')
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    expect(autoUpdaterListeners['update-available']).toBeDefined()
    expect(autoUpdaterListeners['update-downloaded']).toBeDefined()
    expect(autoUpdaterListeners['error']).toBeDefined()

    expect(Object.keys(ipcHandlers).sort()).toEqual(
      ['autoUpdater:check', 'autoUpdater:download', 'autoUpdater:getVersion', 'autoUpdater:install'],
    )
  })

  it('update-available event sends payload to webContents', () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    getListener('update-available')({ version: '2.1.0', releaseDate: '2026-07-22', releaseNotes: 'patch' })
    expect(webContentsSend).toHaveBeenCalledWith('autoUpdater:onUpdateAvailable', {
      version: '2.1.0',
      releaseDate: '2026-07-22',
      releaseNotes: 'patch',
    })
  })

  it('update-downloaded event triggers dialog and quitAndInstall when user clicks restart', async () => {
    const win = makeMockWindow()
    const updater = new AutoUpdater()
    updater.initialize(win)
    getListener('update-downloaded')({ version: '2.1.0' })
    expect(webContentsSend).toHaveBeenCalledWith('autoUpdater:onUpdateDownloaded', { version: '2.1.0' })
    // dialog is async; flush microtasks
    await Promise.resolve()
    await Promise.resolve()
    expect(dialogShowMessageBox).toHaveBeenCalled()
    const quitAndInstall = (await import('electron-updater')).autoUpdater.quitAndInstall as any
    expect(quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('autoUpdater:check handler returns success with version', async () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    const handler = ipcHandlers['autoUpdater:check']
    const result = await handler({}, undefined)
    expect(result.success).toBe(true)
    expect(result.data.version).toBe('2.1.0')
  })

  it('autoUpdater:download waits for the completed download event', async () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    getListener('update-available')({ version: '2.1.0' })
    const handler = ipcHandlers['autoUpdater:download']
    let settled = false
    const resultPromise = handler({}, undefined).finally(() => {
      settled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    process.env.NW_E2E = '1'
    process.env.NW_SKIP_UPDATE_DIALOG = '1'
    getListener('update-downloaded')({ version: '2.1.0' })
    const result = await resultPromise
    expect(result.success).toBe(true)
    const dl = (await import('electron-updater')).autoUpdater.downloadUpdate as any
    expect(dl).toHaveBeenCalled()
    delete process.env.NW_E2E
  })

  it('autoUpdater:install handler invokes a silent forced restart', async () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    const handler = ipcHandlers['autoUpdater:install']
    const result = await handler({}, undefined)
    expect(result.success).toBe(true)
    const { autoUpdater } = await import('electron-updater')
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('packaged install snapshots the current app before quitAndInstall', async () => {
    appIsPackaged.mockReturnValue(true)
    const recovery = { prepareUpdateSnapshot: vi.fn() } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())
    ;(updater as any).downloadedVersion = '2.1.0'
    const { autoUpdater } = await import('electron-updater')
    ;(autoUpdater.quitAndInstall as any).mockClear()

    const result = await ipcHandlers['autoUpdater:install']({}, undefined)

    expect(result.success).toBe(true)
    expect(recovery.prepareUpdateSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      fromVersion: '2.0.3',
      toVersion: '2.1.0',
      executableName: expect.any(String),
    }))
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('a failed pre-install snapshot blocks the packaged update', async () => {
    appIsPackaged.mockReturnValue(true)
    const recovery = {
      prepareUpdateSnapshot: vi.fn(() => {
        throw new Error('disk full')
      }),
    } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())
    ;(updater as any).downloadedVersion = '2.1.0'
    const { autoUpdater } = await import('electron-updater')
    ;(autoUpdater.quitAndInstall as any).mockClear()

    const result = await ipcHandlers['autoUpdater:install']({}, undefined)

    expect(result.success).toBe(false)
    expect(result.error).toContain('disk full')
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('autoUpdater:check returns failure when checkForUpdates throws', async () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    const { autoUpdater } = await import('electron-updater')
    ;(autoUpdater.checkForUpdates as any).mockRejectedValueOnce(new Error('boom'))
    const handler = ipcHandlers['autoUpdater:check']
    const result = await handler({}, undefined)
    expect(result.success).toBe(false)
    expect(result.error).toContain('boom')
  })

  it('autoUpdater:getVersion returns app.getVersion()', () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    const handler = ipcHandlers['autoUpdater:getVersion']
    const result = handler({}, undefined)
    expect(result.success).toBe(true)
    expect(result.data).toBe('2.0.3')
    expect(appGetVersionMock).toHaveBeenCalled()
  })

  it('error event sends payload to webContents', () => {
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    getListener('error')(new Error('network failure'))
    expect(webContentsSend).toHaveBeenCalledWith('autoUpdater:onError', { message: 'Error: network failure' })
  })

  it('skips webContents send when window is destroyed', () => {
    windowIsDestroyed.mockReturnValue(true)
    const win = makeMockWindow()
    new AutoUpdater().initialize(win)
    getListener('update-available')({ version: '2.1.0' })
    expect(webContentsSend).not.toHaveBeenCalled()
  })

  it('suppresses update-available notifications after a rollback', () => {
    const recovery = {
      isVersionSuppressed: vi.fn((version: string) => version === '2.1.0'),
    } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())

    getListener('update-available')({ version: '2.1.0' })

    expect(webContentsSend).not.toHaveBeenCalledWith(
      'autoUpdater:onUpdateAvailable',
      expect.anything(),
    )
  })

  it('returns no update when the server version is suppressed', async () => {
    const recovery = {
      isVersionSuppressed: vi.fn((version: string) => version === '2.1.0'),
    } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())

    const result = await ipcHandlers['autoUpdater:check']({}, undefined)

    expect(result).toEqual({
      success: true,
      data: { version: null, suppressedVersion: '2.1.0' },
    })
  })

  it('blocks downloading a suppressed version', async () => {
    const recovery = {
      isVersionSuppressed: vi.fn((version: string) => version === '2.1.0'),
    } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())
    getListener('update-available')({ version: '2.1.0' })

    const result = await ipcHandlers['autoUpdater:download']({}, undefined)

    expect(result.success).toBe(false)
    expect(result.error).toContain('已因回滚被暂时抑制')
    const { autoUpdater } = await import('electron-updater')
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('blocks installing a suppressed version before taking a snapshot', async () => {
    appIsPackaged.mockReturnValue(true)
    const recovery = {
      isVersionSuppressed: vi.fn((version: string) => version === '2.1.0'),
      prepareUpdateSnapshot: vi.fn(),
    } as any
    const updater = new AutoUpdater(recovery)
    updater.initialize(makeMockWindow())
    ;(updater as any).downloadedVersion = '2.1.0'

    const result = await ipcHandlers['autoUpdater:install']({}, undefined)

    expect(result.success).toBe(false)
    expect(result.error).toContain('已因回滚被暂时抑制')
    expect(recovery.prepareUpdateSnapshot).not.toHaveBeenCalled()
    const { autoUpdater } = await import('electron-updater')
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('uses a local generic feed only in E2E mode', async () => {
    process.env.NW_E2E = '1'
    process.env.NW_UPDATE_FEED_URL = 'http://127.0.0.1:4567/updates'

    new AutoUpdater().initialize(makeMockWindow())

    const { autoUpdater } = await import('electron-updater')
    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'http://127.0.0.1:4567/updates',
    })

    delete process.env.NW_E2E
  })

  it('rejects an E2E feed with a non-HTTP protocol', () => {
    process.env.NW_E2E = '1'
    process.env.NW_UPDATE_FEED_URL = 'file:///tmp/updates'

    expect(() => new AutoUpdater().initialize(makeMockWindow()))
      .toThrow('unsupported E2E update feed protocol')

    delete process.env.NW_E2E
  })

  it('skips the native restart dialog when the packaged update drill requests it', async () => {
    process.env.NW_E2E = '1'
    process.env.NW_SKIP_UPDATE_DIALOG = '1'
    const updater = new AutoUpdater()
    updater.initialize(makeMockWindow())

    getListener('update-downloaded')({ version: '2.1.0' })
    await Promise.resolve()

    expect(dialogShowMessageBox).not.toHaveBeenCalled()

    delete process.env.NW_E2E
  })
})
