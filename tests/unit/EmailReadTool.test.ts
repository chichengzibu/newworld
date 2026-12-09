import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/EmailConnector', () => ({
  EmailConnector: class {
    execute = mocks.execute
  },
}))

import { EmailReadTool } from '../../electron/agent/tools/EmailReadTool'

describe('EmailReadTool', () => {
  const tool = new EmailReadTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：只读声明（免权限门、无副作用、connector 域）', () => {
    expect(tool.metadata.name).toBe('read_email')
    expect(tool.metadata.requiresPermission).toBe(false)
    expect(tool.metadata.sideEffect).toBe(false)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('非法 action 拒绝且不触连接器', async () => {
    const r = await tool.execute({ action: 'send_message' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('list_inbox / read_message')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('read_message 缺 uid 在工具层拦截', async () => {
    const r = await tool.execute({ action: 'read_message' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('uid')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list_inbox：verb/limit 透传，摘要行含 uid 供后续读取', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        mailbox: 'INBOX',
        messages: [
          { uid: '101', subject: '周报提醒', from: 'zhang@example.com', date: '2026-12-09 10:00' },
          { uid: '102', subject: '会议邀请', from: 'li@example.com', date: '2026-12-08 15:30' },
        ],
      },
    })
    const r = await tool.execute({ action: 'list_inbox', limit: 20 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'list_inbox', args: { limit: 20 } },
      {},
    )
    expect(r.result).toContain('INBOX')
    expect(r.result).toContain('- [uid=101] 2026-12-09 10:00 | zhang@example.com | 周报提醒')
    expect(r.result).toContain('会议邀请')
  })

  it('list_inbox：空收件箱如实提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { mailbox: 'INBOX', messages: [] } })
    const r = await tool.execute({ action: 'list_inbox' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('当前没有最近邮件')
  })

  it('read_message：主题/发件人/正文格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        uid: '101',
        subject: '周报提醒',
        from: 'zhang@example.com',
        to: 'u@qq.com',
        date: '2026-12-09 10:00',
        text: '请记得今天下班前提交周报。',
      },
    })
    const r = await tool.execute({ action: 'read_message', uid: '101' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'read_message', args: { uid: '101' } },
      {},
    )
    expect(r.result).toContain('主题: 周报提醒')
    expect(r.result).toContain('发件人: zhang@example.com')
    expect(r.result).toContain('请记得今天下班前提交周报。')
  })

  it('read_message：附件清单格式化（文本附内容、二进制只列元数据，inc-54）', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        uid: '101',
        subject: '附件测试',
        from: 'a@x.cn',
        to: 'me@y.cn',
        date: '2026-12-09 10:00',
        text: '正文',
        attachments: [
          { filename: 'note.txt', contentType: 'text/plain', size: 12, text: '附件内容\n' },
          { filename: 'data.bin', contentType: 'application/octet-stream', size: 2048 },
        ],
      },
    })
    const r = await tool.execute({ action: 'read_message', uid: '101' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('附件 (2):')
    expect(r.result).toContain('- note.txt | text/plain | 12 B:')
    expect(r.result).toContain('  附件内容')
    expect(r.result).toContain('- data.bin | application/octet-stream | 2.0 KB | 二进制附件（未展开内容）')
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '邮件未接入：无法执行 list_inbox。请在设置中配置邮箱账号后重试。',
    })
    const r = await tool.execute({ action: 'list_inbox' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('邮件未接入')
  })
})

describe('EmailReadTool search_messages（inc-53）', () => {
  const tool = new EmailReadTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('search_messages：条件透传连接器，摘要行含 uid 供后续读取', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        mailbox: 'INBOX',
        messages: [
          { uid: '102', subject: '周报提醒', from: 'zhang@example.com', date: '2026-12-08 09:30' },
        ],
      },
    })
    const r = await tool.execute({ action: 'search_messages', from: 'zhang', limit: 5 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'search_messages', args: { from: 'zhang', limit: 5 } },
      {},
    )
    expect(r.result).toContain('搜索到的邮件，最近 1 封')
    expect(r.result).toContain('- [uid=102] 2026-12-08 09:30 | zhang@example.com | 周报提醒')
  })

  it('缺条件在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({ action: 'search_messages' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('需要至少一个条件')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('无匹配如实提示，不伪造内容', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { mailbox: 'INBOX', messages: [] } })
    const r = await tool.execute({ action: 'search_messages', unseen: true })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('未找到匹配的邮件')
  })
})
