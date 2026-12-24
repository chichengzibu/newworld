/**
 * New World - useAutoUpdater 单测(自 Settings.vue 抽出)
 *
 * 自动更新簇此前没有直接单测, 本文件补渲染端状态机用例:
 * 版本号加载双通道回退 / 检查更新(不支持、失败、新版本、已最新、异常) /
 * 下载(不支持、成功、失败、异常) / 安装(异常兜底) /
 * 主进程事件绑定(update-available / update-downloaded / error 仅在 checking/downloading 生效)。
 * electronAPI 全替身, 不触真实更新请求。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  warnings: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
    warning: (m: string) => { ui.warnings.push(String(m)) },
  },
}))

;(globalThis as any).window = (globalThis as any).window || {}

/** 每个用例前替换 electronAPI 替身(composable 在调用时读取 window.electronAPI) */
function setApi(api: unknown): void {
  ;(globalThis as any).window.electronAPI = api
}

/** t 替身: 带 version 命名参数时把版本号拼进 key, 便于断言消息内容 */
const t = (key: string, named?: Record<string, unknown>) =>
  named && typeof named.version === 'string' ? `${key}:${named.version}` : key

function setup() {
  return useAutoUpdater({ t })
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.warnings = []
})

import { useAutoUpdater } from '../../src/composables/useAutoUpdater'

describe('useAutoUpdater: 版本号加载', () => {
  it('优先 autoUpdater.getVersion 通道, 成功写入', async () => {
    setApi({ autoUpdater: { getVersion: vi.fn().mockResolvedValue({ success: true, data: '1.2.3' }) } })
    const { appVersion, loadAppVersion } = setup()
    await loadAppVersion()
    expect(appVersion.value).toBe('1.2.3')
  })

  it('autoUpdater 通道缺失时回退 app.getVersion', async () => {
    setApi({ app: { getVersion: vi.fn().mockResolvedValue({ success: true, data: '0.9.0' }) } })
    const { appVersion, loadAppVersion } = setup()
    await loadAppVersion()
    expect(appVersion.value).toBe('0.9.0')
  })

  it('autoUpdater.getVersion 返回失败时回退 app.getVersion', async () => {
    setApi({
      autoUpdater: { getVersion: vi.fn().mockResolvedValue({ success: false }) },
      app: { getVersion: vi.fn().mockResolvedValue({ success: true, data: '2.0.0' }) },
    })
    const { appVersion, loadAppVersion } = setup()
    await loadAppVersion()
    expect(appVersion.value).toBe('2.0.0')
  })

  it('双通道都缺失时回退构建期版本且不抛出(inc-454 契约)', async () => {
    setApi({})
    const { appVersion, loadAppVersion } = setup()
    await expect(loadAppVersion()).resolves.toBeUndefined()
    // inc-454: 双通道 IPC 缺失时回退 __APP_VERSION__ 构建期注入值, 关于页版本行不再永挂「加载中…」
    expect(appVersion.value).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('异常被捕获不外抛', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    setApi({ autoUpdater: { getVersion: vi.fn().mockRejectedValue(new Error('boom')) } })
    const { appVersion, loadAppVersion } = setup()
    await expect(loadAppVersion()).resolves.toBeUndefined()
    expect(appVersion.value).toBe('')
    spy.mockRestore()
  })
})

describe('useAutoUpdater: 检查更新', () => {
  it('缺少 check API 时提示 about.notSupported', async () => {
    setApi({})
    const { isChecking, updateStatus, handleCheckUpdate } = setup()
    await handleCheckUpdate()
    expect(ui.warnings).toEqual(['about.notSupported'])
    expect(isChecking.value).toBe(false)
    expect(updateStatus.value).toBe('idle')
  })

  it('检查失败进入 error 态并透出 result.error', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockResolvedValue({ success: false, error: 'network down' }) } })
    const { updateStatus, updateError, handleCheckUpdate } = setup()
    await handleCheckUpdate()
    expect(updateStatus.value).toBe('error')
    expect(updateError.value).toBe('network down')
    expect(ui.errors).toEqual(['network down'])
  })

  it('失败无 error 时使用默认文案 about.checkFailed', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockResolvedValue({ success: false }) } })
    const { updateError, handleCheckUpdate } = setup()
    await handleCheckUpdate()
    expect(updateError.value).toBe('about.checkFailed')
    expect(ui.errors).toEqual(['about.checkFailed'])
  })

  it('发现新版本标记 available 并记录版本号', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockResolvedValue({ success: true, data: { version: '2.0.0' } }) } })
    const m = setup()
    m.appVersion.value = '1.0.0'
    await m.handleCheckUpdate()
    expect(m.updateStatus.value).toBe('available')
    expect(m.availableVersion.value).toBe('2.0.0')
    expect(ui.success).toEqual(['about.newVersionFound:2.0.0'])
    expect(m.isChecking.value).toBe(false)
    expect(m.updateError.value).toBe('')
  })

  it('版本与当前一致标记 up-to-date', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockResolvedValue({ success: true, data: { version: '1.0.0' } }) } })
    const m = setup()
    m.appVersion.value = '1.0.0'
    await m.handleCheckUpdate()
    expect(m.updateStatus.value).toBe('up-to-date')
    expect(ui.success).toEqual(['about.alreadyLatest'])
  })

  it('success 无版本数据时同样视为 up-to-date', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockResolvedValue({ success: true, data: {} }) } })
    const m = setup()
    await m.handleCheckUpdate()
    expect(m.updateStatus.value).toBe('up-to-date')
  })

  it('异常被捕获且 isChecking 收口', async () => {
    setApi({ autoUpdater: { check: vi.fn().mockRejectedValue(new Error('timeout')) } })
    const m = setup()
    await m.handleCheckUpdate()
    expect(m.updateStatus.value).toBe('error')
    expect(m.updateError.value).toBe('timeout')
    expect(m.isChecking.value).toBe(false)
    expect(ui.errors).toEqual(['timeout'])
  })

  it('检查期间处于 checking 瞬态, 完成后收口', async () => {
    let release: ((v: any) => void) | null = null
    setApi({
      autoUpdater: {
        check: vi.fn().mockImplementation(() => new Promise<void>((res) => { release = res })),
      },
    })
    const m = setup()
    m.appVersion.value = '1.0.0'
    const pending = m.handleCheckUpdate()
    expect(m.isChecking.value).toBe(true)
    expect(m.updateStatus.value).toBe('checking')
    release?.({ success: true, data: { version: '1.0.0' } })
    await pending
    expect(m.isChecking.value).toBe(false)
    expect(m.updateStatus.value).toBe('up-to-date')
  })
})

describe('useAutoUpdater: 下载更新', () => {
  it('缺少 download API 时提示 about.notSupported', async () => {
    setApi({})
    const { isDownloading, handleDownloadUpdate } = setup()
    await handleDownloadUpdate()
    expect(ui.warnings).toEqual(['about.notSupported'])
    expect(isDownloading.value).toBe(false)
  })

  it('成功提示 downloadStarted 且 isDownloading 收口', async () => {
    setApi({ autoUpdater: { download: vi.fn().mockResolvedValue({ success: true }) } })
    const m = setup()
    await m.handleDownloadUpdate()
    expect(ui.success).toEqual(['about.downloadStarted'])
    expect(m.isDownloading.value).toBe(false)
  })

  it('失败回到 available 并透出 result.error', async () => {
    setApi({ autoUpdater: { download: vi.fn().mockResolvedValue({ success: false, error: 'disk full' }) } })
    const m = setup()
    await m.handleDownloadUpdate()
    expect(m.updateStatus.value).toBe('available')
    expect(ui.errors).toEqual(['disk full'])
    expect(m.isDownloading.value).toBe(false)
  })

  it('失败无 error 时使用默认文案 about.downloadFailed', async () => {
    setApi({ autoUpdater: { download: vi.fn().mockResolvedValue({ success: false }) } })
    const m = setup()
    await m.handleDownloadUpdate()
    expect(ui.errors).toEqual(['about.downloadFailed'])
  })

  it('异常进入 error 态', async () => {
    setApi({ autoUpdater: { download: vi.fn().mockRejectedValue(new Error('net down')) } })
    const m = setup()
    await m.handleDownloadUpdate()
    expect(m.updateStatus.value).toBe('error')
    expect(m.updateError.value).toBe('net down')
    expect(m.isDownloading.value).toBe(false)
  })
})

describe('useAutoUpdater: 安装更新', () => {
  it('缺少 install API 时提示 about.notSupported', async () => {
    setApi({})
    await setup().handleInstallUpdate()
    expect(ui.warnings).toEqual(['about.notSupported'])
  })

  it('安装成功保持静默', async () => {
    setApi({ autoUpdater: { install: vi.fn().mockResolvedValue({ success: true }) } })
    await setup().handleInstallUpdate()
    expect(ui.errors).toHaveLength(0)
    expect(ui.success).toHaveLength(0)
  })

  it('安装异常被捕获并以 ElMessage 透出', async () => {
    setApi({ autoUpdater: { install: vi.fn().mockRejectedValue(new Error('restart failed')) } })
    await setup().handleInstallUpdate()
    expect(ui.errors).toEqual(['restart failed'])
  })
})

describe('useAutoUpdater: 主进程事件绑定', () => {
  it('API 缺失直接返回; 空对象也不抛出', () => {
    setApi({})
    expect(() => setup().bindAutoUpdaterEvents()).not.toThrow()
    setApi({ autoUpdater: {} })
    expect(() => setup().bindAutoUpdaterEvents()).not.toThrow()
  })

  it('update-available 仅版本不同才改变状态', () => {
    let onAvailable: ((d: { version: string }) => void) | null = null
    setApi({ autoUpdater: { onUpdateAvailable: vi.fn((cb: any) => { onAvailable = cb }) } })
    const m = setup()
    m.appVersion.value = '1.0.0'
    m.bindAutoUpdaterEvents()
    onAvailable?.({ version: '2.0.0' })
    expect(m.availableVersion.value).toBe('2.0.0')
    expect(m.updateStatus.value).toBe('available')
    onAvailable?.({ version: '1.0.0' })
    expect(m.availableVersion.value).toBe('1.0.0')
  })

  it('update-downloaded 进入 downloaded 态并提示', () => {
    let onDownloaded: ((d: { version: string }) => void) | null = null
    setApi({ autoUpdater: { onUpdateDownloaded: vi.fn((cb: any) => { onDownloaded = cb }) } })
    const m = setup()
    m.bindAutoUpdaterEvents()
    onDownloaded?.({ version: '3.0.0' })
    expect(m.updateStatus.value).toBe('downloaded')
    expect(m.availableVersion.value).toBe('3.0.0')
    expect(ui.success).toEqual(['about.downloadedHint:3.0.0'])
  })

  it('error 仅在 checking/downloading 期间生效', () => {
    let onError: ((d: { message: string }) => void) | null = null
    setApi({ autoUpdater: { onError: vi.fn((cb: any) => { onError = cb }) } })
    const m = setup()
    m.bindAutoUpdaterEvents()
    onError?.({ message: 'idle-time error' })
    expect(m.updateStatus.value).toBe('idle')
    expect(m.updateError.value).toBe('')
    m.updateStatus.value = 'checking'
    onError?.({ message: 'check failed' })
    expect(m.updateStatus.value).toBe('error')
    expect(m.updateError.value).toBe('check failed')
    m.updateStatus.value = 'downloading'
    onError?.({ message: 'download failed' })
    expect(m.updateError.value).toBe('download failed')
    m.updateStatus.value = 'available'
    onError?.({ message: 'late error' })
    expect(m.updateError.value).toBe('download failed')
  })
})
