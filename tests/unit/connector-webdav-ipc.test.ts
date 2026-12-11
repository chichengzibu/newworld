/**
 * connector:webdav IPC 测试（inc-45）
 *
 * 守的是「口令脱敏 + 保存合并 + 测试不回显」三条安全底线：
 *   · get/save 回渲染端一律脱敏（hasPassword/configured 标志），明文口令不出主进程；
 *   · 完整账号编辑留空口令时保留已存口令；仅开关保存不清空账号（防误删凭据）；
 *   · test 只回根目录条目数，失败如实回显原因且不回显口令；serverUrl 保存即校验失败关闭。
 *
 * WebDavClient 模块级 mock（test 用例不触真实网络）；WebDavConfigStore 用真实现
 * （TEST_USER_DATA 每用例清空，验证真实加密落盘与脱敏链路）。
 */
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebDavConfigStore } from '../../electron/connector/WebDavConfigStore'
import { registerConnectorConfigIpc } from '../../electron/ipc/connector-config'

const webdavMocks = vi.hoisted(() => ({
  ctors: [] as Array<Record<string, unknown>>,
  listFolder: vi.fn(),
}))

vi.mock('../../electron/connector/webdav/WebDavClient', () => ({
  WebDavClient: class MockWebDavClient {
    constructor(opts: Record<string, unknown>) {
      webdavMocks.ctors.push(opts)
    }
    listFolder(path?: string): Promise<unknown[]> {
      return webdavMocks.listFolder(path)
    }
  },
}))

describe('connector:webdav IPC', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
    webdavMocks.ctors.length = 0
    webdavMocks.listFolder.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function register() {
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    registerConnectorConfigIpc({ log } as never)
    const invoke = (channel: string, ...args: unknown[]): unknown => {
      const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
      if (!call) throw new Error('missing IPC handler: ' + channel)
      return (call[1] as (event: unknown, ...args: unknown[]) => unknown)({}, ...args)
    }
    return { invoke, log }
  }

  it('get 脱敏：不回明文口令，只回 hasPassword / configured 标志', async () => {
    const { invoke } = register()
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'TOP-SECRET-WEBDAV-PASS',
      label: '测试云盘',
    })
    const got = (await invoke('connector:webdav:get')) as {
      success: boolean
      data: Record<string, unknown>
    }
    expect(got.success).toBe(true)
    expect(got.data).not.toHaveProperty('password')
    expect(got.data).toMatchObject({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      label: '测试云盘',
      hasPassword: true,
      configured: true,
    })
  })

  it('get 未配置：configured=false，hasPassword=false', async () => {
    const { invoke } = register()
    const got = (await invoke('connector:webdav:get')) as { success: boolean; data: Record<string, unknown> }
    expect(got.success).toBe(true)
    expect(got.data).toMatchObject({ hasPassword: false, configured: false })
  })

  it('set 口令合并：留空保留已存口令，新值替换；仅开关保存不清空账号', async () => {
    const { invoke } = register()
    const store = WebDavConfigStore.getInstance()
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'OLD-PASS',
    })
    expect(store.get().password).toBe('OLD-PASS')
    // 完整账号编辑但口令留空 → 保留 OLD-PASS
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      label: '新标签',
    })
    expect(store.get().password).toBe('OLD-PASS')
    expect(store.get().label).toBe('新标签')
    // 新口令 → 替换
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'NEW-PASS',
    })
    expect(store.get().password).toBe('NEW-PASS')
    // 仅开关保存（无账号字段）→ 账号与凭据完整保留
    await invoke('connector:webdav:set', { enabled: false })
    expect(store.get()).toMatchObject({
      enabled: false,
      serverUrl: 'https://dav.example.com/dav',
      password: 'NEW-PASS',
    })
  })

  it('set 非法 serverUrl：失败关闭回错误，不落盘', async () => {
    const { invoke } = register()
    const store = WebDavConfigStore.getInstance()
    const res = (await invoke('connector:webdav:set', {
      serverUrl: 'ftp://dav.example.com',
      username: 'u@example.com',
      password: 'p',
    })) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(String(res.error)).toContain('http(s) URL')
    expect(store.get()).toEqual({})
  })

  it('测试连接：回根目录条目数，凭据取已存配置且只进协议层', async () => {
    const { invoke } = register()
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'SAVED-PASS',
    })
    webdavMocks.listFolder.mockResolvedValue([{ path: 'a' }, { path: 'b' }])
    const res = (await invoke('connector:webdav:test', {})) as {
      success: boolean
      data?: { entryCount: number }
      error?: string
    }
    expect(res.success).toBe(true)
    expect(res.data).toEqual({ entryCount: 2 })
    expect(webdavMocks.listFolder).toHaveBeenCalledWith('')
    expect(webdavMocks.ctors).toHaveLength(1)
    expect(webdavMocks.ctors[0]).toMatchObject({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'SAVED-PASS',
    })
  })

  it('测试连接：账号未配置完整显式回「未配置完整」，不触协议层', async () => {
    const { invoke } = register()
    const res = (await invoke('connector:webdav:test', {})) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('未配置完整')
    expect(webdavMocks.listFolder).not.toHaveBeenCalled()
    expect(webdavMocks.ctors).toHaveLength(0)
  })

  it('测试连接：失败原因如实透传且不回显口令；显式入参优先于已存配置', async () => {
    const { invoke } = register()
    await invoke('connector:webdav:set', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'SAVED-PASS',
    })
    webdavMocks.listFolder.mockRejectedValue(
      new Error('WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令'),
    )
    const res = (await invoke('connector:webdav:test', {
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'ARGS-PASS',
    })) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('认证失败')
    expect(res.error).not.toContain('SAVED-PASS')
    expect(res.error).not.toContain('ARGS-PASS')
    expect(webdavMocks.ctors[0]).toMatchObject({ password: 'ARGS-PASS' })
  })

  it('revoke 撤销授权（inc-63）：清除凭据并回空视图（configured=false），后续 get 未配置', async () => {
    const { invoke } = register()
    await invoke('connector:webdav:set', { serverUrl: 'https://dav.example.com/dav', username: 'u@example.com', password: 'TOP-SECRET-DAV' })
    const before = await invoke('connector:webdav:get') as { success: boolean; data: Record<string, unknown> }
    expect(before.data).toMatchObject({ configured: true, hasPassword: true })

    const revoked = await invoke('connector:webdav:revoke') as { success: boolean; data: Record<string, unknown> }
    expect(revoked.success).toBe(true)
    expect(revoked.data).not.toHaveProperty('password')
    expect(revoked.data).toMatchObject({ hasPassword: false, configured: false })
    // store 内存已清，后续 get 也是未配置
    expect(WebDavConfigStore.getInstance().get()).toEqual({})
    const after = await invoke('connector:webdav:get') as { success: boolean; data: Record<string, unknown> }
    expect(after.data).toMatchObject({ hasPassword: false, configured: false })
  })
})