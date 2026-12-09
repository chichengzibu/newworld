/**
 * SmtpClient 测试（inc-42）
 *
 * 【这个测试守的是什么】
 *   · 发件全流程确定性回放：greeting（含多行续行）→ EHLO → AUTH LOGIN
 *     （334 挑战 → base64 用户名 → 334 → base64 口令 → 235）→ MAIL/RCPT/DATA → 250；
 *   · 认证拒绝（534/535）回固定文案，绝不回显服务器文本，绝不泄露口令；
 *   · 非预期状态码 → SmtpCommandError（带 code 与原文行）；
 *   · 超时、体积上限、socket 错误/断开都显式失败，绝不挂起、绝不伪造；
 *   · DATA 终止符恰好 <CRLF>.<CRLF> 无多余字节；QUIT 幂等；
 *   · smtpTargetOf 推导：显式 smtpHost 优先、imap.*→smtp.*、推不出给 null。
 *
 * socket 经 socketFactory 注入（FakeSocket，与 imap-client.test.ts 同款模式），全程无真实网络。
 */
import { describe, expect, it } from 'vitest'
import {
  SmtpClient,
  SmtpCommandError,
  smtpTargetOf,
  type SmtpClientOptions,
  type SmtpLogger,
  type SmtpSocket,
} from '../../electron/connector/smtp/SmtpClient'

const SECRET = 'SecretP@ss"w0rd'
const GREETING = Buffer.from('220 smtp.example.com ESMTP NewWorld\r\n', 'latin1')

const silentLog: SmtpLogger = { info: () => {}, warn: () => {}, error: () => {} }

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

type ScriptStep = { match: RegExp; respond: (cmd: string) => string | Buffer }

/** 假 SmtpSocket：记录写入、按脚本应答、可主动 emit data/error/close */
class FakeSocket implements SmtpSocket {
  public writes: string[] = []
  public destroyed = false
  public destroyCount = 0
  private steps: ScriptStep[]
  private dataHandlers: Array<(chunk: Buffer) => void> = []
  private errorHandlers: Array<(err: Error) => void> = []
  private closeHandlers: Array<() => void> = []

  constructor(steps: ScriptStep[] = []) {
    this.steps = steps
  }

  public write(data: string): void {
    this.writes.push(data)
    for (const step of this.steps) {
      if (step.match.test(data)) {
        const out = step.respond(data)
        const buf = Buffer.isBuffer(out) ? out : Buffer.from(out, 'latin1')
        setTimeout(() => this.emitData(buf), 0)
        break
      }
    }
  }

  public destroy(): void {
    this.destroyed = true
    this.destroyCount++
  }

  public on(event: string, cb: (...args: any[]) => void): void {
    if (event === 'data') this.dataHandlers.push(cb)
    else if (event === 'error') this.errorHandlers.push(cb)
    else if (event === 'close') this.closeHandlers.push(cb)
  }

  public off(event: string, cb: (...args: any[]) => void): void {
    const list = event === 'data' ? this.dataHandlers : event === 'error' ? this.errorHandlers : this.closeHandlers
    const idx = list.indexOf(cb)
    if (idx >= 0) list.splice(idx, 1)
  }

  public emitData(chunk: Buffer): void {
    for (const cb of [...this.dataHandlers]) cb(chunk)
  }

  public emitError(err: Error): void {
    for (const cb of [...this.errorHandlers]) cb(err)
  }

  public emitClose(): void {
    for (const cb of [...this.closeHandlers]) cb()
  }
}

const USER_B64 = Buffer.from('u@example.com', 'utf8').toString('base64')
const PASS_B64 = Buffer.from(SECRET, 'utf8').toString('base64')
/** 字面量转正则（base64 可能含 + 等正则元字符，防御性转义） */
const rxEsc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 完整发件脚本：EHLO 多行 → AUTH LOGIN 挑战 → MAIL/RCPT → DATA → 消息终止 */
function fullScript(overrides: Partial<Record<'rcpt' | 'data' | 'msgDone', string>> = {}): ScriptStep[] {
  return [
    { match: /^EHLO/, respond: () => '250-smtp.example.com\r\n250 AUTH LOGIN\r\n' },
    { match: /^AUTH LOGIN/, respond: () => '334 VXNlcm5hbWU6\r\n' },
    { match: new RegExp('^' + rxEsc(USER_B64) + '\\r\\n$'), respond: () => '334 UGFzc3dvcmQ6\r\n' },
    { match: new RegExp('^' + rxEsc(PASS_B64) + '\\r\\n$'), respond: () => '235 2.7.0 Accepted\r\n' },
    { match: /^MAIL FROM/, respond: () => '250 2.1.0 Ok\r\n' },
    { match: /^RCPT TO/, respond: () => overrides.rcpt ?? '250 2.1.5 Ok\r\n' },
    { match: /^DATA\r\n$/, respond: () => overrides.data ?? '354 Go ahead\r\n' },
    { match: /\.\r\n$/, respond: () => overrides.msgDone ?? '250 2.0.0 Ok: queued as ABC123\r\n' },
  ]
}

/** 认证失败脚本：535/534 由调用方指定 */
function authFailScript(code: number, text: string): ScriptStep[] {
  return [
    { match: /^EHLO/, respond: () => '250 smtp.example.com\r\n' },
    { match: /^AUTH LOGIN/, respond: () => '334 VXNlcm5hbWU6\r\n' },
    { match: new RegExp('^' + rxEsc(USER_B64) + '\\r\\n$'), respond: () => '334 UGFzc3dvcmQ6\r\n' },
    { match: new RegExp('^' + rxEsc(PASS_B64) + '\\r\\n$'), respond: () => code + ' ' + text + '\r\n' },
  ]
}

async function boot(socket: FakeSocket, opts: Partial<SmtpClientOptions> = {}): Promise<Promise<SmtpClient>> {
  return SmtpClient.connect({
    host: 'smtp.example.com',
    username: 'u@example.com',
    password: SECRET,
    socketFactory: async () => socket,
    timeoutMs: 2000,
    log: silentLog,
    ...opts,
  })
}

/** greeting → EHLO → AUTH LOGIN → 返回已登录客户端 */
async function bootClient(socket: FakeSocket, opts: Partial<SmtpClientOptions> = {}): Promise<SmtpClient> {
  const p = boot(socket, opts)
  await tick()
  socket.emitData(GREETING)
  return await p
}

describe('SmtpClient 发件全流程', () => {
  it('greeting → EHLO → AUTH LOGIN → MAIL/RCPT/DATA → 250；写入序列精确', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    const result = await client.sendMail({
      from: 'u@example.com',
      to: ['a@x.com', 'b@y.com'],
      subject: '周报',
      text: '正文内容',
      date: new Date(2026, 11, 9, 10, 30, 45),
      messageId: '<fixed@newworld>',
    })
    expect(result.accepted).toEqual(['a@x.com', 'b@y.com'])
    expect(result.messageId).toBe('<fixed@newworld>')
    expect(socket.writes.slice(0, 8)).toEqual([
      'EHLO newworld\r\n',
      'AUTH LOGIN\r\n',
      USER_B64 + '\r\n',
      PASS_B64 + '\r\n',
      'MAIL FROM:<u@example.com>\r\n',
      'RCPT TO:<a@x.com>\r\n',
      'RCPT TO:<b@y.com>\r\n',
      'DATA\r\n',
    ])
    const msgWrite = socket.writes[8]
    expect(msgWrite.startsWith('Date: Wed, 09 Dec 2026 10:30:45 +0800\r\n')).toBe(true)
    expect(msgWrite).toContain('From: u@example.com\r\n')
    expect(msgWrite).toContain('To: a@x.com, b@y.com\r\n')
    expect(msgWrite).toContain('Subject: =?UTF-8?B?5ZGo5oql?=\r\n')
    expect(msgWrite).toContain('Message-ID: <fixed@newworld>\r\n')
    // DATA 终止符：恰好 <CRLF>.<CRLF>，无多余字节
    expect(msgWrite.endsWith('\r\n.\r\n')).toBe(true)
    expect(msgWrite.endsWith('\r\n.\r\n\r\n')).toBe(false)
    client.close()
    expect(socket.writes[9]).toBe('QUIT\r\n')
  })

  it('sendMail 带附件：消息组装为 multipart/mixed，附件头与 base64 在 DATA 写入中（inc-59）', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    await client.sendMail({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 't',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', bytes: Buffer.from('hello') }],
    })
    // 单收件人：EHLO/AUTH×3/MAIL/RCPT/DATA 共 7 条，消息写入在索引 7
    const msgWrite = socket.writes[7]
    expect(msgWrite).toContain('Content-Type: multipart/mixed; boundary="')
    expect(msgWrite).toContain('Content-Disposition: attachment; filename="a.txt"')
    expect(msgWrite).toContain(Buffer.from('hello').toString('base64'))
    // DATA 终止符不变量不受附件影响
    expect(msgWrite.endsWith('\r\n.\r\n')).toBe(true)
    client.close()
  })

  it('sendMail 带 html：消息组装为 multipart/alternative，text/html 头与 base64 在 DATA 写入中（inc-62）', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    await client.sendMail({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: '纯文本',
      html: '<p>富文本</p>',
    })
    // 单收件人：EHLO/AUTH×3/MAIL/RCPT/DATA 共 7 条，消息写入在索引 7
    const msgWrite = socket.writes[7]
    expect(msgWrite).toContain('Content-Type: multipart/alternative; boundary="')
    expect(msgWrite).toContain('Content-Type: text/html; charset=UTF-8')
    expect(msgWrite).toContain(Buffer.from('<p>富文本</p>', 'utf8').toString('base64'))
    // DATA 终止符不变量不受 html 影响
    expect(msgWrite.endsWith('\r\n.\r\n')).toBe(true)
    client.close()
  })


  it('多行 greeting 续行（220-x 续行 / 220 末行）解析正确', async () => {
    const socket = new FakeSocket(fullScript())
    const p = boot(socket)
    await tick()
    socket.emitData(Buffer.from('220-smtp.example.com ESMTP\r\n220 Ready\r\n', 'latin1'))
    const client = await p
    expect(client).toBeDefined()
    client.close()
  })

  it('缺省 Message-ID 为 <uuid@newworld> 形态', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    await client.sendMail({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' })
    const msgWrite = socket.writes.find((w) => w.endsWith('\r\n.\r\n'))
    expect(msgWrite).toBeDefined()
    expect(msgWrite).toMatch(/Message-ID: <[0-9a-f-]{36}@newworld>\r\n/)
    client.close()
  })

  it('sendMail 空收件人列表 → 显式报错', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    await expect(
      client.sendMail({ from: 'u@example.com', to: [], subject: 's', text: 't' }),
    ).rejects.toThrow('需要至少一个收件人')
    client.close()
  })

  it('close 后 sendMail → 显式「会话已关闭」', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    client.close()
    await expect(
      client.sendMail({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' }),
    ).rejects.toThrow('SMTP 会话已关闭')
  })

  it('close 幂等：QUIT 只发一次，重复调用无害', async () => {
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket)
    client.close()
    client.close()
    expect(socket.writes.filter((w) => w === 'QUIT\r\n')).toHaveLength(1)
    expect(socket.destroyCount).toBe(1)
  })
})

describe('SmtpClient 失败分支', () => {
  it('535 认证拒绝 → 固定文案，不回显服务器文本，连接已销毁', async () => {
    const socket = new FakeSocket(authFailScript(535, '5.7.8 Authentication failed'))
    const err = await bootClient(socket).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('SMTP 认证失败：请核对邮箱账号与授权码/密码')
    expect((err as Error).message).not.toContain('5.7.8')
    expect((err as Error).message).not.toContain(SECRET)
    expect((err as Error).message).not.toContain(PASS_B64)
    expect(socket.destroyed).toBe(true)
    expect(socket.writes).toContain('QUIT\r\n')
  })

  it('534 同走固定文案', async () => {
    const socket = new FakeSocket(authFailScript(534, '5.7.0 Username and password not accepted'))
    const err = await bootClient(socket).catch((e: unknown) => e)
    expect((err as Error).message).toBe('SMTP 认证失败：请核对邮箱账号与授权码/密码')
  })

  it('RCPT 550 → SmtpCommandError 带 code 与原文行', async () => {
    const socket = new FakeSocket(fullScript({ rcpt: '550 5.1.1 User unknown\r\n' }))
    const client = await bootClient(socket)
    const err = await client
      .sendMail({ from: 'u@example.com', to: ['ghost@x.com'], subject: 's', text: 't' })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SmtpCommandError)
    expect((err as SmtpCommandError).code).toBe('550')
    expect((err as SmtpCommandError).lines).toEqual(['550 5.1.1 User unknown'])
    client.close()
  })

  it('DATA 非预期码（451）→ SmtpCommandError', async () => {
    const socket = new FakeSocket(fullScript({ data: '451 4.3.0 Try later\r\n' }))
    const client = await bootClient(socket)
    const err = await client
      .sendMail({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SmtpCommandError)
    expect((err as SmtpCommandError).code).toBe('451')
    client.close()
  })

  it('消息写入后非 250 → SmtpCommandError', async () => {
    const socket = new FakeSocket(fullScript({ msgDone: '552 5.3.4 Message too large\r\n' }))
    const client = await bootClient(socket)
    const err = await client
      .sendMail({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SmtpCommandError)
    expect((err as SmtpCommandError).code).toBe('552')
    client.close()
  })

  it('响应超时 → 显式「等待 SMTP 服务器响应超时」，连接销毁', async () => {
    const socket = new FakeSocket([]) // 全程无应答
    const p = boot(socket, { timeoutMs: 50 })
    await tick()
    socket.emitData(GREETING)
    await expect(p).rejects.toThrow('等待 SMTP 服务器响应超时')
    expect(socket.destroyed).toBe(true)
  })

  it('响应体积超限 → 显式失败', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket, { maxResponseBytes: 64 })
    await tick()
    socket.emitData(GREETING) // 37 字节 < 64 → 正常解析
    await tick() // 等 connect 推进到 EHLO 等待
    socket.emitData(Buffer.from('y'.repeat(100), 'latin1')) // 超限
    await expect(p).rejects.toThrow('体积上限')
  })

  it('socket error → 等待中的命令显式失败', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket)
    await tick()
    socket.emitData(GREETING)
    await tick()
    socket.emitError(new Error('socket hang up'))
    await expect(p).rejects.toThrow('socket hang up')
  })

  it('socket close → 等待中的命令显式失败', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket)
    await tick()
    socket.emitData(GREETING)
    await tick()
    socket.emitClose()
    await expect(p).rejects.toThrow('连接已关闭')
  })
})

describe('SmtpClient 口令纪律', () => {
  it('口令（原文与 base64）绝不进日志', async () => {
    const logs: string[] = []
    const recLog: SmtpLogger = {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
    }
    const socket = new FakeSocket(fullScript())
    const client = await bootClient(socket, { log: recLog })
    expect(logs.some((m) => m.includes('session ready'))).toBe(true)
    await client.sendMail({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' })
    client.close()
    const all = logs.join('\n')
    expect(all).not.toContain(SECRET)
    expect(all).not.toContain(PASS_B64)
  })

  it('认证失败错误消息不含口令或其 base64', async () => {
    const socket = new FakeSocket(authFailScript(535, '5.7.8 bad'))
    const err = await bootClient(socket).catch((e: unknown) => e)
    expect((err as Error).message).not.toContain(SECRET)
    expect((err as Error).message).not.toContain(PASS_B64)
  })
})

describe('smtpTargetOf', () => {
  it('imap.* 前缀 → smtp.* 推导，端口缺省 465', () => {
    expect(smtpTargetOf({ host: 'imap.qq.com' })).toEqual({ host: 'smtp.qq.com', port: 465 })
    expect(smtpTargetOf({ host: 'IMAP.example.com' })).toEqual({ host: 'smtp.example.com', port: 465 })
  })

  it('smtpPort 覆盖缺省端口', () => {
    expect(smtpTargetOf({ host: 'imap.163.com', smtpPort: 587 })).toEqual({ host: 'smtp.163.com', port: 587 })
  })

  it('显式 smtpHost 优先且 trim', () => {
    expect(smtpTargetOf({ host: 'imap.qq.com', smtpHost: ' smtp.custom.org ' })).toEqual({
      host: 'smtp.custom.org',
      port: 465,
    })
    expect(smtpTargetOf({ smtpHost: 'smtp.other.org' })).toEqual({ host: 'smtp.other.org', port: 465 })
  })

  it('推不出 → null（调用方必须如实报错，绝不猜地址）', () => {
    expect(smtpTargetOf({ host: 'mail.example.com' })).toBeNull()
    expect(smtpTargetOf({ host: 'imapx.example.com' })).toBeNull()
    expect(smtpTargetOf({})).toBeNull()
  })
})
