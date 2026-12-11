/**
 * connector:email IPC 测试（inc-39）
 *
 * 守的是「口令脱敏 + 保存合并 + 测试不回显」三条安全底线：
 *   · get/save 回渲染端一律脱敏（hasPassword/configured 标志），明文口令不出主进程；
 *   · 完整账号编辑留空口令时保留已存口令；仅开关保存不清空账号（防误删凭据）；
 *   · test 只回消息数，失败不回显口令、不落日志；会话必然关闭。
 *
 * ImapClient 模块级 mock（test 用例不触真实网络）；EmailConfigStore 用真实现
 * （TEST_USER_DATA 每用例清空，验证真实加密落盘与脱敏链路）。
 */
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailConfigStore } from '../../electron/connector/EmailConfigStore'
import { registerConnectorConfigIpc } from '../../electron/ipc/connector-config'

const imapMocks = vi.hoisted(() => ({
  connect: vi.fn(),
}))

vi.mock('../../electron/connector/imap/ImapClient', () => ({
  ImapClient: {
    connect: (opts: unknown): Promise<unknown> => imapMocks.connect(opts) as Promise<unknown>,
  },
}))

describe('connector:email IPC', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
    imapMocks.connect.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function fakeSession(exists = 7): { selectMailbox: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
    return {
      selectMailbox: vi.fn(async () => ({ exists })),
      close: vi.fn(),
    }
  }

  function register() {
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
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
    await invoke('connector:email:set', {
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'TOP-SECRET-AUTH-CODE',
      mailbox: 'INBOX',
    })
    const got = await invoke('connector:email:get') as {
      success: boolean
      data: Record<string, unknown>
    }
    expect(got.success).toBe(true)
    expect(got.data).not.toHaveProperty('password')
    expect(got.data).toMatchObject({
      host: 'imap.qq.com',
      username: 'u@qq.com',
      mailbox: 'INBOX',
      hasPassword: true,
      configured: true,
    })
  })

  it('get 未配置：configured=false，无 hasPassword', async () => {
    const { invoke } = register()
    const got = await invoke('connector:email:get') as { success: boolean; data: Record<string, unknown> }
    expect(got.success).toBe(true)
    expect(got.data).toMatchObject({ hasPassword: false, configured: false })
  })

  it('set 口令合并：留空保留已存口令，新值替换；仅开关保存不清空账号', async () => {
    const { invoke } = register()
    const store = EmailConfigStore.getInstance()
    await invoke('connector:email:set', { host: 'imap.qq.com', username: 'u@qq.com', password: 'OLD-PASS' })
    expect(store.get().password).toBe('OLD-PASS')
    // 完整账号编辑但口令留空 → 保留 OLD-PASS
    await invoke('connector:email:set', { host: 'imap.qq.com', username: 'u@qq.com', mailbox: 'Archive' })
    expect(store.get().password).toBe('OLD-PASS')
    expect(store.get().mailbox).toBe('Archive')
    // 新口令 → 替换
    await invoke('connector:email:set', { host: 'imap.qq.com', username: 'u@qq.com', password: 'NEW-PASS' })
    expect(store.get().password).toBe('NEW-PASS')
    // 仅开关保存（无账号字段）→ 账号与凭据完整保留
    await invoke('connector:email:set', { enabled: false })
    expect(store.get()).toMatchObject({ enabled: false, host: 'imap.qq.com', password: 'NEW-PASS' })
    await invoke('connector:email:set', { enabled: true })
    expect(store.get().password).toBe('NEW-PASS')
  })

  it('set 半套账号 → 失败关闭（错误如实，不落半套配置）', async () => {
    const { invoke } = register()
    const bad = await invoke('connector:email:set', { host: 'imap.qq.com' }) as { success: boolean; error?: string }
    expect(bad.success).toBe(false)
    expect(bad.error).toContain('缺少 username')
    expect(EmailConfigStore.getInstance().get()).not.toHaveProperty('host')
  })

  it('test：连接成功回 messageCount；会话关闭；连接参数来自加密 store', async () => {
    const { invoke } = register()
    await invoke('connector:email:set', {
      host: 'imap.qq.com',
      port: 993,
      username: 'u@qq.com',
      password: 'AUTH-CODE-XYZ',
    })
    const session = fakeSession(7)
    imapMocks.connect.mockResolvedValue(session)
    const ok = await invoke('connector:email:test', {}) as { success: boolean; data?: { messageCount: number } }
    expect(ok).toMatchObject({ success: true, data: { messageCount: 7 } })
    expect(session.close).toHaveBeenCalled()
    const connectOpts = imapMocks.connect.mock.calls[0][0] as Record<string, unknown>
    expect(connectOpts).toMatchObject({ host: 'imap.qq.com', port: 993, username: 'u@qq.com', password: 'AUTH-CODE-XYZ' })
  })

  it('test：连接失败 → success:false；口令不进错误与日志', async () => {
    const { invoke, log } = register()
    await invoke('connector:email:set', {
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'SECRET-IN-STORE',
    })
    imapMocks.connect.mockRejectedValue(new Error('IMAP 登录失败：请核对邮箱账号与授权码/密码'))
    const bad = await invoke('connector:email:test', {}) as { success: boolean; error?: string }
    expect(bad.success).toBe(false)
    expect(bad.error).toContain('IMAP 登录失败')
    expect(bad.error).not.toContain('SECRET-IN-STORE')
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('SECRET-IN-STORE')
  })

  it('test：未配置账号 → 显式失败，不发起连接', async () => {
    const { invoke } = register()
    const bad = await invoke('connector:email:test', {}) as { success: boolean; error?: string }
    expect(bad.success).toBe(false)
    expect(bad.error).toContain('未配置完整')
    expect(imapMocks.connect).not.toHaveBeenCalled()
  })

  it('set/get：smtpHost/smtpPort 透传脱敏视图（inc-42）', async () => {
    const { invoke } = register()
    const set = await invoke('connector:email:set', {
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'AUTH-CODE',
      smtpHost: 'smtp.qq.com',
      smtpPort: 465,
    }) as { success: boolean; data: Record<string, unknown> }
    expect(set.success).toBe(true)
    expect(set.data).toMatchObject({ host: 'imap.qq.com', smtpHost: 'smtp.qq.com', smtpPort: 465 })
    expect(set.data).not.toHaveProperty('password')
    const got = await invoke('connector:email:get') as { data: Record<string, unknown> }
    expect(got.data).toMatchObject({ smtpHost: 'smtp.qq.com', smtpPort: 465 })
  })

  it('仅开关保存不清空 smtpHost/smtpPort（inc-42）', async () => {
    const { invoke } = register()
    const store = EmailConfigStore.getInstance()
    await invoke('connector:email:set', {
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'P',
      smtpHost: 'smtp.qq.com',
      smtpPort: 587,
    })
    await invoke('connector:email:set', { enabled: false })
    expect(store.get()).toMatchObject({ enabled: false, smtpHost: 'smtp.qq.com', smtpPort: 587 })
  })

  it('revoke 撤销授权（inc-63）：清除凭据并回空视图（configured=false），后续 get 未配置', async () => {
    const { invoke } = register()
    await invoke('connector:email:set', { host: 'imap.qq.com', username: 'u@qq.com', password: 'TOP-SECRET-REVOKE' })
    const before = await invoke('connector:email:get') as { success: boolean; data: Record<string, unknown> }
    expect(before.data).toMatchObject({ configured: true, hasPassword: true })

    const revoked = await invoke('connector:email:revoke') as { success: boolean; data: Record<string, unknown> }
    expect(revoked.success).toBe(true)
    expect(revoked.data).not.toHaveProperty('password')
    expect(revoked.data).toMatchObject({ hasPassword: false, configured: false })
    // store 内存已清，后续 get 也是未配置
    expect(EmailConfigStore.getInstance().get()).toEqual({})
    const after = await invoke('connector:email:get') as { success: boolean; data: Record<string, unknown> }
    expect(after.data).toMatchObject({ hasPassword: false, configured: false })
  })
})