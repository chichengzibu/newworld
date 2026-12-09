/**
 * connector:email:list / read IPC 测试（inc-66 邮箱查看）
 *
 * 守的是「只读纪律 + 诚实失败 + 会话必关」三条底线：
 *   · 未配置账号时 list/read 显式失败「邮件未接入」，不伪造空列表，且不建立连接；
 *   · 连接失败如实回错（ECONNREFUSED 透传），不吞错不假成功；
 *   · limit 钳制到连接器同界（最大 50）；read 缺 uid 失败关闭；
 *   · 正常路径会话必然 close；read 视图透出 html 原始正文（展示层消毒责任在消费边界）。
 *
 * ImapClient 模块级 mock（不触真实网络）；EmailConfigStore 用真实现
 * （TEST_USER_DATA 每用例清空，验证真实加密落盘链路）。
 */
import { ipcMain } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailConfigStore } from '../../electron/connector/EmailConfigStore'
import { registerConnectorConfigIpc } from '../../electron/ipc/connector-config'
import { registerConnectorMailIpc } from '../../electron/ipc/connector-mail'

const imapMocks = vi.hoisted(() => ({
  connect: vi.fn(),
}))

vi.mock('../../electron/connector/imap/ImapClient', () => ({
  ImapClient: {
    connect: (opts: unknown): Promise<unknown> => imapMocks.connect(opts) as Promise<unknown>,
  },
}))

const HTML_RAW = Buffer.from(
  'Subject: hi\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>hello</p></body></html>\r\n',
  'utf8',
)

describe('connector:email:list / read IPC（inc-66）', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
    imapMocks.connect.mockReset()
  })

  function fakeSession() {
    return {
      selectMailbox: vi.fn(async () => ({ exists: 3 })),
      listRecent: vi.fn(async () => [
        { uid: '101', subject: 's1', from: 'a@x', date: '2026-12-01' },
      ]),
      fetchRaw: vi.fn(async () => HTML_RAW),
      searchMessages: vi.fn(async () => [
        { uid: '301', subject: 're: project', from: 'c@x', date: '2026-12-02' },
      ]),
      close: vi.fn(),
    }
  }

  function register() {
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    registerConnectorConfigIpc({ log } as never)
    registerConnectorMailIpc({ log } as never)
    const invoke = (channel: string, ...args: unknown[]): unknown => {
      const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
      if (!call) throw new Error('missing IPC handler: ' + channel)
      return (call[1] as (event: unknown, ...args: unknown[]) => unknown)({}, ...args)
    }
    return { invoke, log }
  }

  async function configure(invoke: (channel: string, ...args: unknown[]) => unknown) {
    await invoke('connector:email:set', {
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'TOP-SECRET-AUTH-CODE',
      mailbox: 'INBOX',
    })
  }

  it('list 未配置：显式失败「邮件未接入」，不建立连接', async () => {
    const { invoke } = register()
    const got = await invoke('connector:email:list') as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('邮件未接入')
    expect(imapMocks.connect).not.toHaveBeenCalled()
  })

  it('list 已配置：回摘要视图，limit 钳制到 50，会话关闭', async () => {
    const session = fakeSession()
    imapMocks.connect.mockResolvedValue(session)
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:list', { limit: 999 }) as {
      success: boolean
      data: { mailbox: string; messages: Array<{ uid: string }> }
    }
    expect(got.success).toBe(true)
    expect(got.data.mailbox).toBe('INBOX')
    expect(got.data.messages[0].uid).toBe('101')
    expect(session.listRecent).toHaveBeenCalledWith(50)
    expect(session.close).toHaveBeenCalled()
  })

  it('list 连接失败：如实回错，不伪造空列表', async () => {
    imapMocks.connect.mockRejectedValue(new Error('ECONNREFUSED'))
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:list') as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('ECONNREFUSED')
  })

  it('read：回正文视图并透出 html 原始正文，会话关闭', async () => {
    const session = fakeSession()
    imapMocks.connect.mockResolvedValue(session)
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:read', { uid: '101' }) as {
      success: boolean
      data: Record<string, unknown>
    }
    expect(got.success).toBe(true)
    expect(got.data.uid).toBe('101')
    expect(String(got.data.html)).toContain('<p>hello</p>')
    expect(got.data.convertedFromHtml).toBe(true)
    expect(session.close).toHaveBeenCalled()
  })

  it('read 缺 uid：失败关闭，不建立连接', async () => {
    const { invoke } = register()
    const got = await invoke('connector:email:read', {}) as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(imapMocks.connect).not.toHaveBeenCalled()
  })

  it('read 未配置：显式失败「邮件未接入」', async () => {
    const { invoke } = register()
    const got = await invoke('connector:email:read', { uid: '101' }) as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('邮件未接入')
  })

  // ===== inc-67 搜索 =====

  it('search 已配置：回匹配摘要，criteria 透传，会话关闭', async () => {
    const session = fakeSession()
    imapMocks.connect.mockResolvedValue(session)
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:search', { from: 'project', limit: 5 }) as {
      success: boolean
      data: { mailbox: string; messages: Array<{ uid: string }> }
    }
    expect(got.success).toBe(true)
    expect(got.data.messages[0].uid).toBe('301')
    expect(session.searchMessages).toHaveBeenCalledWith({ from: 'project' }, 5)
    expect(session.close).toHaveBeenCalled()
  })

  it('search 无条件：连接器如实拒绝「至少一个条件」', async () => {
    const session = fakeSession()
    imapMocks.connect.mockResolvedValue(session)
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:search', { limit: 10 }) as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('至少一个条件')
  })

  it('search 未配置：显式失败「邮件未接入」，不建立连接', async () => {
    const { invoke } = register()
    const got = await invoke('connector:email:search', { from: 'x' }) as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('邮件未接入')
    expect(imapMocks.connect).not.toHaveBeenCalled()
  })

  it('search 连接失败：如实回错', async () => {
    imapMocks.connect.mockRejectedValue(new Error('ETIMEDOUT'))
    const { invoke } = register()
    await configure(invoke)
    const got = await invoke('connector:email:search', { subject: '周报' }) as { success: boolean; error?: string }
    expect(got.success).toBe(false)
    expect(got.error).toContain('ETIMEDOUT')
  })
})
