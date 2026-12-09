/**
 * ImapClient 测试（inc-39）
 *
 * 守的底线：
 *   · 响应扫描器必须字面量感知：{N} 字面量按字节数精确消费，内部 CRLF、
 *     类 tag 文本与同行剩余 ')' 都不得被误判为新行；
 *   · 口令绝不进日志、错误消息（含服务器 NO 文本回显）与返回值；
 *   · 超时、体积上限、socket 错误/断开都要显式失败，绝不挂起、绝不伪造。
 *
 * socket 经 socketFactory 注入（FakeSocket），全程无真实网络。
 */
import { describe, expect, it } from 'vitest'
import {
  buildImapSearchCommand,
  ImapClient,
  parseResponseUnits,
  quoteIMapString,
  type ImapClientOptions,
  type ImapLogger,
  type ImapSocket,
} from '../../electron/connector/imap/ImapClient'

const SECRET = 'SecretP@ss"w0rd'
const GREETING = Buffer.from('* OK IMAP4rev1 Service ready\r\n', 'latin1')

const silentLog: ImapLogger = { info: () => {}, warn: () => {}, error: () => {} }

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const tagOf = (cmd: string): string => cmd.trim().split(' ')[0]

type ScriptStep = { match: RegExp; respond: (cmd: string) => string | Buffer }

/** 假 ImapSocket：记录写入、按脚本应答、可主动 emit data/error/close */
class FakeSocket implements ImapSocket {
  public writes: string[] = []
  public destroyed = false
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

/** 构造 FETCH 头块响应（多项字面量 + 带标签完成行） */
function headerFetchResponse(tag: string, items: Array<{ uid: string; headers: string }>): Buffer {
  const parts: Buffer[] = []
  for (const item of items) {
    const body = Buffer.from(item.headers, 'utf8')
    parts.push(Buffer.from('* ' + item.uid + ' FETCH (UID ' + item.uid + ' BODY[HEADER.FIELDS (SUBJECT FROM DATE)] {' + body.length + '}\r\n', 'latin1'))
    parts.push(body)
    parts.push(Buffer.from(')\r\n', 'latin1'))
  }
  parts.push(Buffer.from(tag + ' OK FETCH completed\r\n', 'latin1'))
  return Buffer.concat(parts)
}

/** 构造整条消息 FETCH 响应（BODY[] 字面量） */
function rawFetchResponse(tag: string, uid: string, raw: Buffer): Buffer {
  const head = Buffer.from('* ' + uid + ' FETCH (UID ' + uid + ' BODY[] {' + raw.length + '}\r\n', 'latin1')
  const tail = Buffer.from(')\r\n' + tag + ' OK FETCH completed\r\n', 'latin1')
  return Buffer.concat([head, raw, tail])
}

const HEADERS_101 = 'Subject: =?UTF-8?B?5L2g5aW9?=\r\nFrom: Zhang <z@example.com>\r\nDate: Tue, 09 Dec 2026 10:00:00 +0800\r\n\r\n'
const HEADERS_102 = 'Subject: Weekly report\r\nFrom: Li <l@example.com>\r\nDate: Mon, 08 Dec 2026 09:30:00 +0800\r\n\r\n'

function listScript(items: Array<{ uid: string; headers: string }>): ScriptStep[] {
  return [
    { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK LOGIN completed\r\n' },
    { match: /SELECT/, respond: (cmd) => '* 3 EXISTS\r\n' + tagOf(cmd) + ' OK SELECT completed\r\n' },
    { match: /SEARCH/, respond: (cmd) => '* SEARCH 101 102 103\r\n' + tagOf(cmd) + ' OK SEARCH completed\r\n' },
    { match: /FETCH/, respond: (cmd) => headerFetchResponse(tagOf(cmd), items) },
  ]
}

async function boot(socket: FakeSocket, opts: Partial<ImapClientOptions> = {}): Promise<Promise<ImapClient>> {
  return ImapClient.connect({
    host: 'imap.example.com',
    username: 'user@example.com',
    password: SECRET,
    socketFactory: async () => socket,
    timeoutMs: 2000,
    log: silentLog,
    ...opts,
  })
}

/** greeting →（脚本内 LOGIN 应答）→ 返回已登录客户端 */
async function bootClient(socket: FakeSocket, opts: Partial<ImapClientOptions> = {}): Promise<ImapClient> {
  const p = boot(socket, opts)
  await tick()
  socket.emitData(GREETING)
  return await p
}

describe('parseResponseUnits（纯函数）', () => {
  it('解析 untagged 与 tagged 行，遇到带标签行即停', () => {
    const buf = Buffer.from('* OK ready\r\nA0001 OK done\r\n* extra untagged\r\n', 'latin1')
    const r = parseResponseUnits(buf)
    expect(r.complete).toBe(true)
    expect(r.consumed).toBe(Buffer.byteLength('* OK ready\r\nA0001 OK done\r\n', 'latin1'))
    expect(r.units).toHaveLength(2)
    expect(r.units[0]).toMatchObject({ tag: null, line: 'OK ready' })
    expect(r.units[1]).toMatchObject({ tag: 'A0001', status: 'OK' })
  })

  it('行不完整（无 CRLF）时等待更多数据', () => {
    const r = parseResponseUnits(Buffer.from('* OK partial', 'latin1'))
    expect(r.complete).toBe(false)
    expect(r.units).toHaveLength(0)
    expect(r.consumed).toBe(0)
  })

  it('字面量按字节数精确消费，同行剩余 ")" 不误判为新行', () => {
    const buf = Buffer.from('* 1 FETCH (UID 7 BODY[] {5}\r\nhello)\r\nA0002 OK done\r\n', 'latin1')
    const r = parseResponseUnits(buf)
    expect(r.complete).toBe(true)
    expect(r.consumed).toBe(buf.length)
    expect(r.units).toHaveLength(2)
    expect(r.units[0].literal?.toString('latin1')).toBe('hello')
    expect(r.units[1]).toMatchObject({ tag: 'A0002', status: 'OK' })
  })

  it('字面量内部 CRLF 与类 tag 文本不被误判', () => {
    const inner = 'x\r\nA0001 NO ' // 恰好 12 字节
    expect(Buffer.byteLength(inner, 'latin1')).toBe(12)
    const buf = Buffer.from('* 1 FETCH (UID 7 BODY[] {12}\r\n' + inner + ')\r\nA0002 OK done\r\n', 'latin1')
    const r = parseResponseUnits(buf)
    expect(r.complete).toBe(true)
    expect(r.units).toHaveLength(2)
    expect(r.units[0].literal?.toString('latin1')).toBe(inner)
    expect(r.units[1].tag).toBe('A0002')
  })

  it('字面量跨 chunk：前半等待，补全后完整解析', () => {
    const chunk1 = Buffer.from('* 1 FETCH (UID 7 BODY[] {12}\r\nx\r\nA00', 'latin1')
    const partial = parseResponseUnits(chunk1)
    expect(partial.complete).toBe(false)
    expect(partial.units).toHaveLength(0)
    const chunk2 = Buffer.from('01 NO )\r\nA0002 OK done\r\n', 'latin1')
    const full = parseResponseUnits(Buffer.concat([chunk1, chunk2]))
    expect(full.complete).toBe(true)
    expect(full.units[0].literal?.toString('latin1')).toBe('x\r\nA0001 NO ')
  })

  it('"+ " 续行提示按 untagged 单元处理', () => {
    const r = parseResponseUnits(Buffer.from('+ id\r\nA0001 OK\r\n', 'latin1'))
    expect(r.units[0]).toMatchObject({ tag: null, line: '+ id' })
    expect(r.complete).toBe(true)
  })

  it('tagged BAD 状态字解析', () => {
    const r = parseResponseUnits(Buffer.from('A0001 BAD syntax error\r\n', 'latin1'))
    expect(r.units[0]).toMatchObject({ tag: 'A0001', status: 'BAD' })
  })
})

describe('quoteIMapString', () => {
  it('转义反斜杠与双引号', () => {
    expect(quoteIMapString('a"b\\c')).toBe('"a\\"b\\\\c"')
  })
})

describe('ImapClient 会话（FakeSocket 注入）', () => {
  it('listRecent：greeting→LOGIN→SELECT→SEARCH→FETCH 全流程返回解码摘要', async () => {
    const socket = new FakeSocket(listScript([
      { uid: '101', headers: HEADERS_101 },
      { uid: '102', headers: HEADERS_102 },
    ]))
    const client = await bootClient(socket)
    const summaries = await client.listRecent(10)
    expect(summaries).toHaveLength(2)
    expect(summaries[0]).toEqual({
      uid: '101',
      subject: '你好',
      from: 'Zhang <z@example.com>',
      date: '2026-12-09T02:00:00.000Z',
    })
    expect(summaries[1].subject).toBe('Weekly report')
    client.close()
    expect(socket.writes.some((w) => w.includes('LOGOUT'))).toBe(true)
  })

  it('listRecent 按 limit 取尾部 N 封（SEARCH 回 3 封只 FETCH 最后 1 封）', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /SELECT/, respond: (cmd) => '* 3 EXISTS\r\n' + tagOf(cmd) + ' OK\r\n' },
      { match: /SEARCH/, respond: (cmd) => '* SEARCH 101 102 103\r\n' + tagOf(cmd) + ' OK\r\n' },
      { match: /FETCH/, respond: (cmd) => headerFetchResponse(tagOf(cmd), [{ uid: '103', headers: HEADERS_102 }]) },
    ])
    const client = await bootClient(socket)
    const summaries = await client.listRecent(1)
    expect(summaries).toHaveLength(1)
    expect(summaries[0].uid).toBe('103')
    const fetchCmd = socket.writes.find((w) => w.includes('UID FETCH'))
    expect(fetchCmd).toContain('103')
    expect(fetchCmd).not.toContain('101')
    client.close()
  })

  it('fetchRaw：返回完整字节（字面量内部 CRLF 与伪标记不受影响）', async () => {
    const raw = Buffer.from('Subject: hi\r\nFrom: a@b.c\r\n\r\nbody line\r\nUID 999 BODY[] {5}\r\n', 'utf8')
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /UID FETCH/, respond: (cmd) => rawFetchResponse(tagOf(cmd), '101', raw) },
    ])
    const client = await bootClient(socket)
    const got = await client.fetchRaw('101')
    expect(Buffer.compare(got, raw)).toBe(0)
    client.close()
  })

  it('fetchRaw：服务器未回字面量 → 显式报错', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /UID FETCH/, respond: (cmd) => tagOf(cmd) + ' OK FETCH completed\r\n' },
    ])
    const client = await bootClient(socket)
    await expect(client.fetchRaw('101')).rejects.toThrow('服务器未返回邮件内容（UID 101）')
    client.close()
  })

  it('LOGIN NO → 固定错误，不回显服务器文本、不含口令', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' NO [AUTHENTICATIONFAILED] Invalid credentials for user@example.com\r\n' },
    ])
    const p = boot(socket)
    await tick()
    socket.emitData(GREETING)
    let caught: Error | null = null
    await p.catch((e: Error) => { caught = e })
    expect(caught).toBeInstanceOf(Error)
    expect(caught!.message).toBe('IMAP 登录失败：请核对邮箱账号与授权码/密码')
    expect(caught!.message).not.toContain(SECRET)
    expect(caught!.message).not.toContain('Invalid credentials')
  })

  it('SELECT 失败 → 错误含邮箱名与服务器文本', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /SELECT/, respond: (cmd) => tagOf(cmd) + ' NO Mailbox does not exist\r\n' },
    ])
    const client = await bootClient(socket)
    await expect(client.selectMailbox('GHOST')).rejects.toThrow('无法打开邮箱 GHOST')
    client.close()
  })

  it('命令超时无响应 → 显式拒绝', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket, { timeoutMs: 60 })
    await tick()
    socket.emitData(GREETING)
    await expect(p).rejects.toThrow(/命令超时/)
  })

  it('greeting 超时 → 显式拒绝', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket, { timeoutMs: 60 })
    await expect(p).rejects.toThrow(/greeting 超时/)
  })

  it('响应超过体积上限 → 显式拒绝', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket, { maxResponseBytes: 64 })
    await tick()
    socket.emitData(GREETING)
    await tick() // 等 LOGIN 发出、进入命令等待
    socket.emitData(Buffer.alloc(200, 0x41))
    await expect(p).rejects.toThrow(/体积上限/)
  })

  it('socket error → 命令以原始错误拒绝', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket)
    await tick()
    socket.emitData(GREETING)
    await tick()
    socket.emitError(new Error('ECONNRESET boom'))
    await expect(p).rejects.toThrow('ECONNRESET boom')
  })

  it('socket close → 连接已关闭错误', async () => {
    const socket = new FakeSocket([])
    const p = boot(socket)
    await tick()
    socket.emitData(GREETING)
    await tick()
    socket.emitClose()
    await expect(p).rejects.toThrow('与服务器的连接已关闭')
  })

  it('close()：LOGOUT 只写一次且幂等，socket 被销毁', async () => {
    const socket = new FakeSocket([{ match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' }])
    const client = await bootClient(socket)
    client.close()
    client.close()
    const logouts = socket.writes.filter((w) => w.includes('LOGOUT'))
    expect(logouts).toHaveLength(1)
    expect(logouts[0]).toContain('A9999')
    expect(socket.destroyed).toBe(true)
  })

  it('口令绝不进日志：全流程 logger 记录不含口令', async () => {
    const logs: string[] = []
    const logger: ImapLogger = {
      info: (m: string) => { logs.push(String(m)) },
      warn: (m: string) => { logs.push(String(m)) },
      error: (m: string) => { logs.push(String(m)) },
    }
    const socket = new FakeSocket(listScript([{ uid: '101', headers: HEADERS_101 }]))
    const client = await bootClient(socket, { log: logger })
    await client.listRecent(5)
    client.close()
    const joined = logs.join('\n')
    expect(joined).not.toContain(SECRET)
    expect(joined).not.toContain('P@ss')
    expect(logs.some((m) => m.includes('LOGIN') && m.includes('user@example.com'))).toBe(true)
  })
})
describe('buildImapSearchCommand（纯函数，inc-53）', () => {
  it('固定顺序 FROM/SUBJECT/UNSEEN/SINCE，since 转 IMAP 日期格式', () => {
    expect(buildImapSearchCommand({ from: 'boss', subject: '周报', unseen: true, since: '2026-12-09' }))
      .toBe('UID SEARCH FROM "boss" SUBJECT "周报" UNSEEN SINCE 09-Dec-2026')
  })

  it('空条件（缺省 / 纯空白 / unseen:false）→ 抛错', () => {
    expect(() => buildImapSearchCommand({})).toThrow('至少需要')
    expect(() => buildImapSearchCommand({ from: '   ', unseen: false })).toThrow('至少需要')
  })

  it('since 非法格式与溢出日期 → 抛错', () => {
    expect(() => buildImapSearchCommand({ since: 'abc' })).toThrow('since 日期无效')
    expect(() => buildImapSearchCommand({ since: '2026-13-01' })).toThrow('since 日期无效')
    expect(() => buildImapSearchCommand({ since: '2026-02-30' })).toThrow('since 日期无效')
  })

  it('闰日合法（2024-02-29）', () => {
    expect(buildImapSearchCommand({ since: '2024-02-29' })).toBe('UID SEARCH SINCE 29-Feb-2024')
  })

  it('检索词转义引号与反斜杠', () => {
    expect(buildImapSearchCommand({ from: 'a"b\\c' })).toBe('UID SEARCH FROM "a\\"b\\\\c"')
  })

  it('控制字符（CRLF 注入）→ 抛错', () => {
    expect(() => buildImapSearchCommand({ from: 'a\r\nBCC evil@x.com' })).toThrow('含非法字符')
  })

  it('仅 unseen', () => {
    expect(buildImapSearchCommand({ unseen: true })).toBe('UID SEARCH UNSEEN')
  })

  it('类型守卫：非字符串 / 非布尔 → 抛错', () => {
    expect(() => buildImapSearchCommand({ from: 123 as unknown as string })).toThrow('必须是字符串')
    expect(() => buildImapSearchCommand({ unseen: 'yes' as unknown as boolean })).toThrow('必须是布尔值')
  })
})

describe('ImapClient searchMessages（FakeSocket 注入，inc-53）', () => {
  it('SEARCH 命中 → 按 UID 顺序取最近 N 封拉头块摘要', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /SEARCH/, respond: (cmd) => '* SEARCH 101 102 103\r\n' + tagOf(cmd) + ' OK SEARCH completed\r\n' },
      { match: /FETCH/, respond: (cmd) => headerFetchResponse(tagOf(cmd), [
        { uid: '102', headers: HEADERS_102 },
        { uid: '103', headers: HEADERS_101 },
      ]) },
    ])
    const client = await bootClient(socket)
    const summaries = await client.searchMessages({ from: 'zhang' }, 2)
    expect(summaries.map((s) => s.uid)).toEqual(['102', '103'])
    expect(summaries.map((s) => s.subject)).toEqual(['Weekly report', '你好'])
    const searchCmd = socket.writes.find((w) => w.includes('UID SEARCH'))
    expect(searchCmd).toContain('FROM "zhang"')
    const fetchCmd = socket.writes.find((w) => w.includes('UID FETCH'))
    expect(fetchCmd).toContain('102,103')
    client.close()
  })

  it('SEARCH 空结果 → 返回 []，不发起 FETCH', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /SEARCH/, respond: (cmd) => '* SEARCH\r\n' + tagOf(cmd) + ' OK SEARCH completed\r\n' },
    ])
    const client = await bootClient(socket)
    const summaries = await client.searchMessages({ subject: '不存在' }, 10)
    expect(summaries).toEqual([])
    expect(socket.writes.some((w) => w.includes('UID FETCH'))).toBe(false)
    client.close()
  })

  it('SEARCH 服务器拒绝（NO）→ 显式失败，不伪造空结果', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
      { match: /SEARCH/, respond: (cmd) => tagOf(cmd) + ' NO Search unavailable\r\n' },
    ])
    const client = await bootClient(socket)
    await expect(client.searchMessages({ from: 'x' }, 10)).rejects.toThrow('搜索邮件失败')
    client.close()
  })

  it('since 非法 → 命令构建期抛错，不发出 SEARCH', async () => {
    const socket = new FakeSocket([
      { match: /LOGIN/, respond: (cmd) => tagOf(cmd) + ' OK\r\n' },
    ])
    const client = await bootClient(socket)
    await expect(client.searchMessages({ since: '2026-13-01' }, 10)).rejects.toThrow('since 日期无效')
    expect(socket.writes.some((w) => w.includes('UID SEARCH'))).toBe(false)
    client.close()
  })
})
