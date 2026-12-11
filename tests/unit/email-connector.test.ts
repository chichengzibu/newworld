/**
 * EmailConnector 测试（inc-39）
 *
 * 【这个测试守的是什么】
 * 与 CalendarConnector 同一底线：未配置/未接入的 verb 必须显式 ok:false，
 * 绝不返回伪造邮件数据；配置了账号也读写分界 —— send_message 走 SMTP
 * （inc-42），search_messages 走 IMAP UID SEARCH（inc-53 只读搜索），
 * delete/mark_read 如实声明状态变更边界，不含糊其辞。
 * inc-58 起 download_attachment 按索引提取附件字节 —— Buffer 仅进程内流转，连接器不写盘。
 * 另守两条 inc-39 新增纪律：
 *   · 连接参数（host/username/password）确实从加密 store 传入会话层；
 *   · 口令绝不出现在任何返回给上层的结果/错误消息里。
 *
 * ImapClient / SmtpClient 均经构造器注入假会话，全程无真实网络。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
}))

vi.mock('../../electron/connector/EmailConfigStore', () => ({
  EmailConfigStore: {
    getInstance: () => ({
      get: () => mocks.config,
    }),
  },
  isEmailConfigured: (c: Record<string, unknown>): boolean => !!(c.host && c.username && c.password),
}))

import type {
  ImapConnect,
  ImapSession,
  ImapSessionOptions,
  SmtpConnect,
  SmtpConnectOptions,
  SmtpSession,
} from '../../electron/connector/EmailConnector'

const { EmailConnector } = await import('../../electron/connector/EmailConnector')

const ACCOUNT = {
  host: 'imap.example.com',
  port: 993,
  username: 'u@example.com',
  password: 'auth-code-secret',
  mailbox: 'INBOX',
}

const RAW_EMAIL = Buffer.from(
  'Subject: =?UTF-8?B?5L2g5aW9?=\r\n' +
  'From: zhang@example.com\r\n' +
  'To: me@example.com\r\n' +
  'Date: Tue, 09 Dec 2026 10:00:00 +0800\r\n' +
  'Content-Type: text/plain; charset=UTF-8\r\n' +
  '\r\n' +
  '你好，世界\r\n',
  'utf8',
)

const HTML_ONLY_EMAIL = Buffer.from(
  'Subject: hi\r\nFrom: a@b.c\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<p>hello</p>',
  'utf8',
)

/** inc-54：multipart/mixed 正文 + 文本附件的原始消息 */
const RAW_WITH_ATTACHMENT = Buffer.from(
  'Subject: 附件测试\r\nFrom: a@x.cn\r\nTo: me@y.cn\r\nDate: Tue, 09 Dec 2026 10:00:00 +0800\r\n' +
  'Content-Type: multipart/mixed; boundary="B"\r\n\r\n' +
  '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n正文\r\n' +
  '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="note.txt"\r\n\r\n附件内容\r\n' +
  '--B--\r\n',
  'utf8',
)

/** inc-58：multipart/mixed 正文 + 二进制附件（base64，xlsx zip 魔数开头）的原始消息 */
const BIN_ATTACHMENT_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10])
const RAW_BIN_ATTACHMENT = Buffer.from(
  'Subject: 二进制附件\r\nFrom: a@x.cn\r\nTo: me@y.cn\r\nDate: Tue, 09 Dec 2026 10:00:00 +0800\r\n' +
  'Content-Type: multipart/mixed; boundary="B"\r\n\r\n' +
  '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n正文\r\n' +
  '--B\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\nContent-Disposition: attachment; filename="report.xlsx"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
  BIN_ATTACHMENT_BYTES.toString('base64') + '\r\n' +
  '--B--\r\n',
  'latin1',
)

interface SessionStub extends ImapSession {
  selectMailbox: ReturnType<typeof vi.fn>
  listRecent: ReturnType<typeof vi.fn>
  fetchRaw: ReturnType<typeof vi.fn>
  searchMessages: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

function makeSession(overrides: Partial<Record<'selectMailbox' | 'listRecent' | 'fetchRaw' | 'searchMessages', unknown>> = {}): SessionStub {
  return {
    selectMailbox: vi.fn(async () => ({ exists: 3 })),
    listRecent: vi.fn(async () => [
      { uid: '101', subject: '你好', from: 'zhang@example.com', date: '2026-12-09T02:00:00.000Z' },
    ]),
    fetchRaw: vi.fn(async () => RAW_EMAIL),
    searchMessages: vi.fn(async () => []),
    close: vi.fn(),
    ...(overrides as object),
  } as SessionStub
}

function connectWith(session: ImapSession | Error, captured: Record<string, unknown>): ImapConnect {
  return (async (opts: ImapSessionOptions) => {
    Object.assign(captured, opts)
    if (session instanceof Error) throw session
    return session
  }) as ImapConnect
}

const ctx = { userId: 'u1' } as never

describe('EmailConnector 未配置时', () => {
  afterEach(() => {
    mocks.config = {}
  })

  const verbs = ['list_inbox', 'read_message', 'send_message', 'search_messages', 'delete_message', 'mark_read', 'download_attachment'] as const

  for (const verb of verbs) {
    it(`${verb} → 显式失败，不返回任何数据`, async () => {
      const connector = new EmailConnector()
      const r = await connector.execute({ verb, args: {} } as never, ctx)
      expect(r.ok, `${verb} 未配置时必须 ok:false`).toBe(false)
      expect(r.data, `${verb} 不得返回伪造数据`).toBeUndefined()
      expect(r.error).toContain('邮件未接入')
      expect(r.error).toContain('设置')
    })
  }

  it('enabled:false → 同样按未接入处理', async () => {
    mocks.config = { ...ACCOUNT, enabled: false }
    const connector = new EmailConnector()
    const r = await connector.execute({ verb: 'list_inbox', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('邮件未接入')
  })

  it('未知 verb 仍然报错', async () => {
    const connector = new EmailConnector()
    const r = await connector.execute({ verb: 'nonsense', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('unknown verb')
  })
})

describe('EmailConnector 配置账号后（inc-39 只读 v1）', () => {
  afterEach(() => {
    mocks.config = {}
  })

  it('list_inbox：SELECT 校验 + listRecent，返回 mailbox/messages 形状', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession()
    const captured: Record<string, unknown> = {}
    const connector = new EmailConnector(connectWith(session, captured))
    const r = await connector.execute({ verb: 'list_inbox', args: {} } as never, ctx)
    expect(r.ok).toBe(true)
    expect(r.data).toEqual({
      mailbox: 'INBOX',
      messages: [
        { uid: '101', subject: '你好', from: 'zhang@example.com', date: '2026-12-09T02:00:00.000Z' },
      ],
    })
    expect(session.selectMailbox).toHaveBeenCalled()
    expect(session.close).toHaveBeenCalled()
    // 连接参数确实来自加密 store
    expect(captured.host).toBe('imap.example.com')
    expect(captured.username).toBe('u@example.com')
    expect(captured.password).toBe('auth-code-secret')
    expect(captured.port).toBe(993)
  })

  it('list_inbox limit 归一：缺省 10、上限 50、原样传递', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession()
    const connector = new EmailConnector(connectWith(session, {}))
    await connector.execute({ verb: 'list_inbox', args: {} } as never, ctx)
    expect(session.listRecent).toHaveBeenCalledWith(10)
    await connector.execute({ verb: 'list_inbox', args: { limit: 3 } } as never, ctx)
    expect(session.listRecent).toHaveBeenLastCalledWith(3)
    await connector.execute({ verb: 'list_inbox', args: { limit: 999 } } as never, ctx)
    expect(session.listRecent).toHaveBeenLastCalledWith(50)
  })

  it('list_inbox：SELECT 失败 → ok:false 带真实原因，且会话被关闭', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({ selectMailbox: vi.fn(async () => { throw new Error('无法打开邮箱 GHOST') }) })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'list_inbox', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('读取收件箱失败')
    expect(r.error).toContain('无法打开邮箱 GHOST')
    expect(session.close).toHaveBeenCalled()
  })

  it('连接失败 → ok:false；口令不出现在错误消息里', async () => {
    mocks.config = { ...ACCOUNT }
    const connector = new EmailConnector(connectWith(new Error('getaddrinfo ENOTFOUND'), {}))
    const r = await connector.execute({ verb: 'list_inbox', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('ENOTFOUND')
    expect(r.error).not.toContain('auth-code-secret')
  })

  it('read_message：返回 uid + 解码后的邮件视图', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession()
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'read_message', args: { uid: '101' } } as never, ctx)
    expect(r.ok).toBe(true)
    expect(r.data).toEqual({
      uid: '101',
      subject: '你好',
      from: 'zhang@example.com',
      to: 'me@example.com',
      date: '2026-12-09T02:00:00.000Z',
      text: '你好，世界\n',
    })
    expect(session.close).toHaveBeenCalled()
  })

  it('read_message：HTML-only → 转纯文本并标注来源（inc-64）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({ fetchRaw: vi.fn(async () => HTML_ONLY_EMAIL) })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'read_message', args: { uid: '101' } } as never, ctx)
    expect(r.ok).toBe(true)
    const view = r.data as { text: string; convertedFromHtml?: boolean }
    expect(view.text).toContain('hello')
    expect(view.convertedFromHtml).toBe(true)
  })

  it('read_message：缺 uid → 参数错误，且不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const connectSpy = vi.fn()
    const connector = new EmailConnector((async (opts: ImapSessionOptions) => {
      connectSpy(opts)
      return makeSession()
    }) as ImapConnect)
    const r = await connector.execute({ verb: 'read_message', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('uid')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('read_message：附件随消息视图透出（inc-54）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({ fetchRaw: vi.fn(async () => RAW_WITH_ATTACHMENT) })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'read_message', args: { uid: '101' } } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as { uid: string; text: string; attachments?: Array<{ filename: string; text?: string }> }
    expect(data.uid).toBe('101')
    expect(data.text).toBe('正文\n')
    expect(data.attachments).toHaveLength(1)
    expect(data.attachments?.[0].filename).toBe('note.txt')
    expect(data.attachments?.[0].text).toBe('附件内容\n')
    expect(session.close).toHaveBeenCalled()
  })

  it('状态变更 verb（delete/mark_read）：配置了账号也如实声明只读边界', async () => {
    mocks.config = { ...ACCOUNT }
    const connector = new EmailConnector()
    for (const verb of ['delete_message', 'mark_read'] as const) {
      const r = await connector.execute({ verb, args: {} } as never, ctx)
      expect(r.ok).toBe(false)
      expect(r.error).toContain('只读')
      expect(r.error).toContain(verb)
      expect(r.error).toContain('暂未接入')
    }
  })
})

describe('EmailConnector download_attachment（inc-58 附件字节提取）', () => {
  afterEach(() => {
    mocks.config = {}
  })

  it('下载成功：按索引提取解码字节，Buffer 随 data 透出，会话关闭', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({ fetchRaw: vi.fn(async () => RAW_BIN_ATTACHMENT) })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'download_attachment', args: { uid: '101', index: 0 } } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as { uid: string; index: number; filename: string; contentType: string; size: number; bytes: Buffer }
    expect(data.uid).toBe('101')
    expect(data.index).toBe(0)
    expect(data.filename).toBe('report.xlsx')
    expect(data.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(data.size).toBe(BIN_ATTACHMENT_BYTES.length)
    expect(Buffer.isBuffer(data.bytes)).toBe(true)
    expect(data.bytes).toEqual(BIN_ATTACHMENT_BYTES)
    expect(session.fetchRaw).toHaveBeenCalledWith('101')
    expect(session.close).toHaveBeenCalled()
  })

  it('缺 uid / 非法 index → 显式参数错误，且不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const connectSpy = vi.fn()
    const connector = new EmailConnector((async (opts: ImapSessionOptions) => {
      connectSpy(opts)
      return makeSession()
    }) as ImapConnect)
    const noUid = await connector.execute({ verb: 'download_attachment', args: { index: 0 } } as never, ctx)
    expect(noUid.ok).toBe(false)
    expect(noUid.error).toContain('uid')
    const badIndex = await connector.execute({ verb: 'download_attachment', args: { uid: '101', index: 1.5 } } as never, ctx)
    expect(badIndex.ok).toBe(false)
    expect(badIndex.error).toContain('index')
    const negIndex = await connector.execute({ verb: 'download_attachment', args: { uid: '101', index: -1 } } as never, ctx)
    expect(negIndex.ok).toBe(false)
    expect(negIndex.error).toContain('index')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('提取失败（fetchRaw 抛错）→ ok:false 带真实原因，会话被关闭，口令不泄露', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({ fetchRaw: vi.fn(async () => { throw new Error('FETCH 命令失败') }) })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'download_attachment', args: { uid: '101', index: 0 } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('下载邮件附件失败')
    expect(r.error).toContain('FETCH 命令失败')
    expect(r.error).not.toContain('auth-code-secret')
    expect(session.close).toHaveBeenCalled()
  })
})
describe('EmailConnector send_message（inc-42 写入路径）', () => {
  afterEach(() => {
    mocks.config = {}
  })

  /** IMAP connect：send_message 不得发起 IMAP 连接，触到即抛错显形 */
  const forbidImap: ImapConnect = async () => {
    throw new Error('send_message 不应发起 IMAP 连接')
  }

  interface SmtpStub extends SmtpSession {
    sendMail: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
  }

  function makeSmtp(): SmtpStub {
    return {
      sendMail: vi.fn(async () => ({ accepted: [] as string[], messageId: '<stub@newworld>' })),
      close: vi.fn(),
    } as unknown as SmtpStub
  }

  function smtpConnectWith(session: SmtpSession | Error, captured: Record<string, unknown>): SmtpConnect {
    return (async (opts: SmtpConnectOptions) => {
      Object.assign(captured, opts)
      if (session instanceof Error) throw session
      return session
    }) as SmtpConnect
  }

  it('发送成功：SMTP 目标由 imap 前缀推导，连接参数来自 store，会话关闭', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    session.sendMail.mockResolvedValue({ accepted: ['a@x.com'], messageId: '<m1@newworld>' })
    const captured: Record<string, unknown> = {}
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, captured))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', subject: '周报', text: '正文' } } as never,
      ctx,
    )
    expect(r.ok).toBe(true)
    expect(r.data).toEqual({ accepted: ['a@x.com'], messageId: '<m1@newworld>' })
    expect(captured.host).toBe('smtp.example.com')
    expect(captured.port).toBe(465)
    expect(captured.username).toBe('u@example.com')
    expect(captured.password).toBe('auth-code-secret')
    const mailInput = session.sendMail.mock.calls[0][0] as Record<string, unknown>
    expect(mailInput.from).toBe('u@example.com')
    expect(mailInput.to).toEqual(['a@x.com'])
    expect(mailInput.subject).toBe('周报')
    expect(mailInput.text).toBe('正文')
    expect(session.close).toHaveBeenCalled()
  })

  it('send_message 带 attachments：形状校验后透传 sendMail（inc-59）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const bytes = Buffer.from('hello')
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x', attachments: [{ filename: 'a.txt', contentType: 'text/plain', bytes }] } } as never,
      ctx,
    )
    expect(r.ok).toBe(true)
    const mailInput = session.sendMail.mock.calls[0][0] as Record<string, unknown>
    expect(mailInput.attachments).toEqual([{ filename: 'a.txt', contentType: 'text/plain', bytes }])
    expect(session.close).toHaveBeenCalled()
  })

  it('send_message 带 html：非空字符串透传 sendMail（inc-62）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x', html: '<p>hi</p>' } } as never,
      ctx,
    )
    expect(r.ok).toBe(true)
    const mailInput = session.sendMail.mock.calls[0][0] as Record<string, unknown>
    expect(mailInput.html).toBe('<p>hi</p>')
    expect(session.close).toHaveBeenCalled()
  })

  it('send_message html 为空串/非字符串 → 归一 undefined 透传，不产生 HTML 正文（inc-62）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    await connector.execute({ verb: 'send_message', args: { to: 'a@x.com', text: 'x', html: '' } } as never, ctx)
    await connector.execute({ verb: 'send_message', args: { to: 'a@x.com', text: 'x', html: 123 } } as never, ctx)
    expect((session.sendMail.mock.calls[0][0] as Record<string, unknown>).html).toBeUndefined()
    expect((session.sendMail.mock.calls[1][0] as Record<string, unknown>).html).toBeUndefined()
  })


  it('attachments 形状非法（非数组/缺 filename/缺 bytes）→ 显式失败，不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const cases: Array<{ args: Record<string, unknown>; expect: string }> = [
      { args: { to: 'a@x.com', text: 'x', attachments: 'not-array' }, expect: '数组' },
      { args: { to: 'a@x.com', text: 'x', attachments: [{ contentType: 'text/plain', bytes: Buffer.from('x') }] }, expect: 'filename' },
      { args: { to: 'a@x.com', text: 'x', attachments: [{ filename: 'a.txt', contentType: 'text/plain' }] }, expect: 'bytes' },
    ]
    for (const c of cases) {
      const r = await connector.execute({ verb: 'send_message', args: c.args } as never, ctx)
      expect(r.ok).toBe(false)
      expect(r.error).toContain(c.expect)
    }
    expect(session.sendMail).not.toHaveBeenCalled()
  })

  it('attachments 超纪律（>5 个 / 单文件 >8MB / 合计 >16MB）→ 显式失败，不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const one = { filename: 'a.txt', contentType: 'text/plain', bytes: Buffer.from('x') }
    const many = Array.from({ length: 6 }, (_, i) => ({ ...one, filename: 'a' + i + '.txt' }))
    let r = await connector.execute({ verb: 'send_message', args: { to: 'a@x.com', text: 'x', attachments: many } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('数量超过上限')
    r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x', attachments: [{ ...one, bytes: Buffer.alloc(8 * 1024 * 1024 + 1) }] } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('单文件上限')
    // 单文件都恰好 8MB（合规），3 个合计 24MB 超 16MB 合计上限
    r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x', attachments: [
        { ...one, bytes: Buffer.alloc(8 * 1024 * 1024) },
        { ...one, filename: 'b.txt', bytes: Buffer.alloc(8 * 1024 * 1024) },
        { ...one, filename: 'c.txt', bytes: Buffer.alloc(8 * 1024 * 1024) },
      ] } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('合计体积超过上限')
    expect(session.sendMail).not.toHaveBeenCalled()
  })

  it('多收件人：中英文逗号/分号、trim、去重', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com，b@y.com; a@x.com , c@z.cn', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(true)
    expect(session.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['a@x.com', 'b@y.com', 'c@z.cn'] }),
    )
    expect(r.data).toMatchObject({ accepted: ['a@x.com', 'b@y.com', 'c@z.cn'] })
  })

  it('非法收件人 → 显式失败，不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'not-an-email', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('收件人地址非法')
    expect(session.sendMail).not.toHaveBeenCalled()
  })

  it('缺 to → 显式缺少收件人', async () => {
    mocks.config = { ...ACCOUNT }
    const connector = new EmailConnector(forbidImap, smtpConnectWith(makeSmtp(), {}))
    const r = await connector.execute({ verb: 'send_message', args: { text: 'x' } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('缺少收件人')
  })

  it('账号不是有效邮件地址 → 无法作为发件人，不发起连接', async () => {
    mocks.config = { ...ACCOUNT, username: 'not-an-address' }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('无法作为发件人')
    expect(session.sendMail).not.toHaveBeenCalled()
  })

  it('IMAP 主机推不出且未配 smtpHost → 如实报无法确定 SMTP 服务器', async () => {
    mocks.config = { ...ACCOUNT, host: 'mail.example.com' }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('无法确定 SMTP 服务器')
    expect(session.sendMail).not.toHaveBeenCalled()
  })

  it('显式 smtpHost/smtpPort 优先于推导', async () => {
    mocks.config = { ...ACCOUNT, smtpHost: 'smtp.custom.org', smtpPort: 587 }
    const session = makeSmtp()
    const captured: Record<string, unknown> = {}
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, captured))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(true)
    expect(captured.host).toBe('smtp.custom.org')
    expect(captured.port).toBe(587)
  })

  it('连接失败 → ok:false 带真实原因；口令不出现在错误消息里', async () => {
    mocks.config = { ...ACCOUNT }
    const connector = new EmailConnector(forbidImap, smtpConnectWith(new Error('connect ECONNREFUSED'), {}))
    const r = await connector.execute(
      { verb: 'send_message', args: { to: 'a@x.com', text: 'x' } } as never,
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('发送邮件失败')
    expect(r.error).toContain('ECONNREFUSED')
    expect(r.error).not.toContain('auth-code-secret')
  })

  it('空正文放行（连接器层不拦，工具层拦）', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSmtp()
    const connector = new EmailConnector(forbidImap, smtpConnectWith(session, {}))
    const r = await connector.execute({ verb: 'send_message', args: { to: 'a@x.com' } } as never, ctx)
    expect(r.ok).toBe(true)
    const mailInput = session.sendMail.mock.calls[0][0] as Record<string, unknown>
    expect(mailInput.text).toBe('')
    expect(mailInput.subject).toBe('')
  })
})

describe('EmailConnector search_messages（inc-53 只读搜索）', () => {
  afterEach(() => {
    mocks.config = {}
  })

  it('条件解析 + searchMessages 透传，返回 mailbox/messages 形状', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({
      searchMessages: vi.fn(async () => [
        { uid: '102', subject: 'Weekly report', from: 'zhang@example.com', date: '2026-12-08T01:30:00.000Z' },
      ]),
    })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'search_messages', args: { from: ' zhang ', limit: 3 } } as never, ctx)
    expect(r.ok).toBe(true)
    expect(r.data).toEqual({
      mailbox: 'INBOX',
      messages: [
        { uid: '102', subject: 'Weekly report', from: 'zhang@example.com', date: '2026-12-08T01:30:00.000Z' },
      ],
    })
    expect(session.searchMessages).toHaveBeenCalledWith({ from: 'zhang' }, 3)
    expect(session.selectMailbox).toHaveBeenCalled()
    expect(session.close).toHaveBeenCalled()
  })

  it('search_messages limit 归一：缺省 10、上限 50', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession()
    const connector = new EmailConnector(connectWith(session, {}))
    await connector.execute({ verb: 'search_messages', args: { unseen: true } } as never, ctx)
    expect(session.searchMessages).toHaveBeenCalledWith({ unseen: true }, 10)
    await connector.execute({ verb: 'search_messages', args: { unseen: true, limit: 999 } } as never, ctx)
    expect(session.searchMessages).toHaveBeenLastCalledWith({ unseen: true }, 50)
  })

  it('缺条件 → 显式失败，且不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const connectSpy = vi.fn()
    const connector = new EmailConnector((async (opts: ImapSessionOptions) => {
      connectSpy(opts)
      return makeSession()
    }) as ImapConnect)
    const r = await connector.execute({ verb: 'search_messages', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('需要至少一个条件')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('条件类型非法 → 显式失败，且不发起连接', async () => {
    mocks.config = { ...ACCOUNT }
    const connectSpy = vi.fn()
    const connector = new EmailConnector((async (opts: ImapSessionOptions) => {
      connectSpy(opts)
      return makeSession()
    }) as ImapConnect)
    const r1 = await connector.execute({ verb: 'search_messages', args: { from: 123 } } as never, ctx)
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('from 参数必须是字符串')
    const r2 = await connector.execute({ verb: 'search_messages', args: { unseen: 'yes' } } as never, ctx)
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('unseen 参数必须是布尔值')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('会话失败 → ok:false 带真实原因，会话被关闭', async () => {
    mocks.config = { ...ACCOUNT }
    const session = makeSession({
      searchMessages: vi.fn(async () => { throw new Error('IMAP 响应异常') }),
    })
    const connector = new EmailConnector(connectWith(session, {}))
    const r = await connector.execute({ verb: 'search_messages', args: { from: 'x' } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('搜索邮件失败')
    expect(session.close).toHaveBeenCalled()
  })

  it('未配置 → 邮件未接入（优先于条件校验）', async () => {
    mocks.config = {}
    const connector = new EmailConnector()
    const r = await connector.execute({ verb: 'search_messages', args: { from: 'x' } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('邮件未接入')
  })
})
