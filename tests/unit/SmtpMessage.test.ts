/**
 * SmtpMessage 测试（inc-42）
 *
 * 【这个测试守的是什么】
 * 发件消息构建是纯函数，底线是「所见即所发」：
 *   · 头字段 CR/LF 清洗 —— 主题/收件人里的换行不能变成新头字段（头部注入防护）；
 *   · 非 ASCII 头走 RFC 2047 B 编码、ASCII 原样，base64 可往返解码；
 *   · 正文 base64 按 75 字符折行且末行无尾随空行，消息整体纯 ASCII（字符串写入安全）；
 *   · bytes 与 text 字节一致（latin1 == utf8）；Message-ID 缺省 randomUUID、可注入、可清洗。
 *   · inc-59 带附件：multipart/mixed 结构（boundary 头/正文 part/附件 part/关闭边界无尾随 CRLF）、
 *     附件字节 base64 折行可往返、中文文件名 RFC 2231、文件名清洗不破坏头结构。
 *   · inc-62 带 HTML：multipart/alternative（无附件）/ 嵌套进 multipart/mixed（有附件），
 *     text/plain 回退在前、text/html 在后，两层 boundary 不碰撞；空 html 退化单 part。
 */
import { describe, expect, it } from 'vitest'
import {
  encodeHeaderValue,
  formatRfc5322Date,
  buildSmtpMessage,
} from '../../electron/connector/smtp/SmtpMessage'

const FIXED_DATE = new Date(2026, 11, 9, 10, 30, 45)

describe('encodeHeaderValue', () => {
  it('纯可打印 ASCII 原样通过', () => {
    expect(encodeHeaderValue('Weekly report')).toBe('Weekly report')
    expect(encodeHeaderValue('Re: draft v1.2')).toBe('Re: draft v1.2')
  })

  it('CR/LF 清洗：头部注入防护，换行去除而非替换', () => {
    expect(encodeHeaderValue('hi\r\nX-Evil: injected')).toBe('hiX-Evil: injected')
    expect(encodeHeaderValue('a\nb')).toBe('ab')
    expect(encodeHeaderValue('a\r\rb')).toBe('ab')
  })

  it('非 ASCII → RFC 2047 B 编码，base64 可往返解码', () => {
    const encoded = encodeHeaderValue('你好')
    expect(encoded).toBe('=?UTF-8?B?' + Buffer.from('你好', 'utf8').toString('base64') + '?=')
    expect(encoded).toBe('=?UTF-8?B?5L2g5aW9?=')
    const b64 = encoded.slice('=?UTF-8?B?'.length, -'?='.length)
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('你好')
  })

  it('中英混合与控制字符也走 B 编码', () => {
    expect(encodeHeaderValue('Re: 周报')).toMatch(/^=\?UTF-8\?B\?.+\?=$/)
    expect(encodeHeaderValue('a\tb')).toMatch(/^=\?UTF-8\?B\?.+\?=$/)
  })
})

describe('formatRfc5322Date', () => {
  it('RFC 5322 格式：星期、日、月、本地时区偏移', () => {
    // 本机时区 Asia/Shanghai（UTC+8）；2026-12-09 为星期三
    expect(formatRfc5322Date(FIXED_DATE)).toBe('Wed, 09 Dec 2026 10:30:45 +0800')
  })

  it('零填充：个位日/时/分/秒', () => {
    expect(formatRfc5322Date(new Date(2026, 0, 5, 9, 5, 3))).toBe('Mon, 05 Jan 2026 09:05:03 +0800')
  })
})

describe('buildSmtpMessage', () => {
  it('头顺序与形态：Date/From/To/Subject/Message-ID/MIME/编码头', () => {
    const msg = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com', 'b@y.com'],
      subject: '周报',
      text: '正文',
      date: FIXED_DATE,
      messageId: '<fixed@newworld>',
    })
    const lines = msg.text.split('\r\n')
    expect(lines[0]).toBe('Date: Wed, 09 Dec 2026 10:30:45 +0800')
    expect(lines[1]).toBe('From: u@example.com')
    expect(lines[2]).toBe('To: a@x.com, b@y.com')
    expect(lines[3]).toBe('Subject: =?UTF-8?B?5ZGo5oql?=')
    expect(lines[4]).toBe('Message-ID: <fixed@newworld>')
    expect(lines[5]).toBe('MIME-Version: 1.0')
    expect(lines[6]).toBe('Content-Type: text/plain; charset=UTF-8')
    expect(lines[7]).toBe('Content-Transfer-Encoding: base64')
    expect(lines[8]).toBe('')
  })

  it('正文 base64、中文往返可解码；消息整体纯 ASCII', () => {
    const text = '你好，世界\n第二行'
    const msg = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 'hi',
      text,
      messageId: '<m@newworld>',
    })
    const body = msg.text.split('\r\n\r\n')[1]
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe(text)
    expect(msg.text.split('').every((ch) => ch.charCodeAt(0) < 128)).toBe(true)
  })

  it('bytes 与 text 字节一致（纯 ASCII 下 latin1 == utf8）', () => {
    const msg = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: '周报',
      text: '正文',
      messageId: '<m@newworld>',
    })
    expect(msg.bytes.equals(Buffer.from(msg.text, 'latin1'))).toBe(true)
    expect(msg.bytes.equals(Buffer.from(msg.text, 'utf8'))).toBe(true)
  })

  it('Message-ID 缺省 <randomUUID@newworld>，可注入', () => {
    const a = buildSmtpMessage({ from: 'u@example.com', to: ['a@x.com'], subject: 's', text: 't' })
    expect(a.messageId).toMatch(/^<[0-9a-f-]{36}@newworld>$/)
    expect(a.text).toContain('Message-ID: ' + a.messageId)
    const b = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 't',
      messageId: '<custom@newworld>',
    })
    expect(b.messageId).toBe('<custom@newworld>')
  })

  it('Message-ID 注入防护：全空白落缺省，CR/LF 去除', () => {
    const blank = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 't',
      messageId: '   ',
    })
    expect(blank.messageId).toMatch(/^<[0-9a-f-]{36}@newworld>$/)
    const injected = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 't',
      messageId: '<x@y>\r\nX-Evil: b',
    })
    expect(injected.messageId).toBe('<x@y>X-Evil: b')
    expect(injected.text).toContain('Message-ID: <x@y>X-Evil: b\r\n')
  })

  it('From/To 同样经过 CR/LF 清洗', () => {
    const msg = buildSmtpMessage({
      from: 'u@example.com\r\nX-Evil: f',
      to: ['a@x.com\r\nX-Evil: t'],
      subject: 's',
      text: 't',
      messageId: '<m@newworld>',
    })
    expect(msg.text).toContain('From: u@example.comX-Evil: f\r\n')
    expect(msg.text).toContain('To: a@x.comX-Evil: t\r\n')
  })

  it('base64 正文按 75 字符折行，末行无尾随空行', () => {
    // 'x'×225 → base64 恰 300 字符 = 4×75，修复前会留下尾随空行
    const msg = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 'x'.repeat(225),
      messageId: '<m@newworld>',
    })
    const body = msg.text.split('\r\n\r\n')[1]
    const bodyLines = body.split('\r\n')
    expect(bodyLines).toHaveLength(4)
    expect(bodyLines.every((l) => l.length === 75)).toBe(true)
    expect(msg.text.endsWith('\r\n')).toBe(false)
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe('x'.repeat(225))
    // 非 75 整数倍：单行不折
    const short = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: 'hello',
      messageId: '<m@newworld>',
    })
    expect(short.text.split('\r\n\r\n')[1]).toBe('aGVsbG8=')
  })

  it('空正文：消息止于头空行，无多余字节', () => {
    const msg = buildSmtpMessage({
      from: 'u@example.com',
      to: ['a@x.com'],
      subject: 's',
      text: '',
      messageId: '<m@newworld>',
    })
    expect(msg.text.endsWith('Content-Transfer-Encoding: base64\r\n\r\n')).toBe(true)
    expect(msg.text.split('\r\n\r\n')[1]).toBe('')
  })
})

describe('buildSmtpMessage 带附件（inc-59）', () => {
  const ATT = (filename: string, contentType: string, bytes: Buffer) => ({ filename, contentType, bytes })

  it('带附件：multipart/mixed 结构 —— boundary 头、正文 part、附件 part、关闭边界无尾随 CRLF', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: '正文',
      attachments: [ATT('note.txt', 'text/plain', Buffer.from('附件内容', 'utf8'))],
      date: FIXED_DATE, messageId: '<fixed@newworld>',
    })
    expect(msg.text).toContain('Content-Type: multipart/mixed; boundary="')
    const boundary = msg.text.match(/boundary="([^"]+)"/)![1]
    expect(boundary.length).toBeGreaterThan(10)
    // 正文 part 与附件 part 都以 boundary 分隔线开始
    expect(msg.text).toContain('--' + boundary + '\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64')
    expect(msg.text).toContain('--' + boundary + '\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="note.txt"\r\nContent-Transfer-Encoding: base64')
    // 关闭边界收尾，且无尾随 CRLF（SmtpClient 的 DATA 终止符不变量）
    expect(msg.text.endsWith('--' + boundary + '--')).toBe(true)
    // 附件字节 base64 原样在消息里（短内容不折行），整体纯 ASCII
    expect(msg.text).toContain(Buffer.from('附件内容', 'utf8').toString('base64'))
    expect(/[\x80-\xFF]/.test(msg.text)).toBe(false)
    expect(msg.bytes).toEqual(Buffer.from(msg.text, 'latin1'))
  })

  it('中文文件名走 RFC 2231 filename*=UTF-8\'\'，百分号解码回原名', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: 't',
      attachments: [ATT('报表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('x'))],
      date: FIXED_DATE, messageId: '<f@newworld>',
    })
    expect(msg.text).toContain("Content-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E8%A1%A8.xlsx")
    expect(decodeURIComponent('%E6%8A%A5%E8%A1%A8.xlsx')).toBe('报表.xlsx')
  })

  it('多附件：各自 Content-Disposition 与字节独立；ASCII 文件名走 filename="..."', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: 't',
      attachments: [
        ATT('a.txt', 'text/plain', Buffer.from('AAA')),
        ATT('b.bin', 'application/octet-stream', Buffer.from([0x00, 0xff, 0x10])),
      ],
      date: FIXED_DATE, messageId: '<f@newworld>',
    })
    const dispositions = msg.text.match(/Content-Disposition: attachment;[^\r\n]+/g)
    expect(dispositions).toHaveLength(2)
    expect(dispositions![0]).toBe('Content-Disposition: attachment; filename="a.txt"')
    expect(dispositions![1]).toBe('Content-Disposition: attachment; filename="b.bin"')
    expect(msg.text).toContain(Buffer.from([0x00, 0xff, 0x10]).toString('base64'))
  })

  it('文件名清洗：引号/路径分隔/换行被替换，不产生注入头、不破坏头结构', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: 't',
      attachments: [ATT('we"ird/name\r\nX-Injected: yes.txt', 'text/plain', Buffer.from('x'))],
      date: FIXED_DATE, messageId: '<f@newworld>',
    })
    expect(msg.text.split('\r\n').filter((l) => /^X-Injected/.test(l))).toHaveLength(0)
    const dispositionLine = msg.text.split('\r\n').find((l) => l.startsWith('Content-Disposition'))!
    expect(dispositionLine).toContain('we_ird_name')
    expect(dispositionLine).not.toContain('"we"')
  })
})

describe('buildSmtpMessage 带 HTML 正文（inc-62）', () => {
  const ATT = (filename: string, contentType: string, bytes: Buffer) => ({ filename, contentType, bytes })

  it('有 html 无附件：multipart/alternative —— text/plain 回退在前、text/html 在后，关闭边界无尾随 CRLF', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: '纯文本回退',
      html: '<p>富文本正文</p>', date: FIXED_DATE, messageId: '<f@newworld>',
    })
    expect(msg.text).toContain('Content-Type: multipart/alternative; boundary="')
    expect(msg.text).not.toContain('multipart/mixed')
    const boundary = msg.text.match(/boundary="([^"]+)"/)![1]
    expect(boundary.length).toBeGreaterThan(10)
    // 两个 part 都以 boundary 分隔线开始，且 text/plain 在 text/html 之前（RFC 2046 回退顺序）
    expect(msg.text).toContain('--' + boundary + '\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64')
    expect(msg.text).toContain('--' + boundary + '\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64')
    expect(msg.text.indexOf('text/plain')).toBeLessThan(msg.text.indexOf('text/html'))
    // 两个正文 base64 往返可解码
    expect(msg.text).toContain(Buffer.from('纯文本回退', 'utf8').toString('base64'))
    expect(msg.text).toContain(Buffer.from('<p>富文本正文</p>', 'utf8').toString('base64'))
    // 关闭边界收尾、无尾随 CRLF；整体纯 ASCII；bytes 与 text 一致
    expect(msg.text.endsWith('--' + boundary + '--')).toBe(true)
    expect(/[\x80-\xFF]/.test(msg.text)).toBe(false)
    expect(msg.bytes).toEqual(Buffer.from(msg.text, 'latin1'))
  })

  it('有 html 有附件：multipart/mixed 嵌套 multipart/alternative —— 两层 boundary 不碰撞，附件在 alternative 之后', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: '纯文本',
      html: '<b>粗体</b>',
      attachments: [ATT('a.txt', 'text/plain', Buffer.from('AAA'))],
      date: FIXED_DATE, messageId: '<f@newworld>',
    })
    const mixedBoundary = msg.text.match(/multipart\/mixed; boundary="([^"]+)"/)![1]
    const altBoundary = msg.text.match(/multipart\/alternative; boundary="([^"]+)"/)![1]
    expect(mixedBoundary).not.toBe(altBoundary)
    // mixed 首 part 是嵌套的 alternative 容器（自带 Content-Type 与空行）
    expect(msg.text).toContain('--' + mixedBoundary + '\r\nContent-Type: multipart/alternative; boundary="' + altBoundary + '"\r\n\r\n')
    // alternative 内部：text/plain 与 text/html 两个 part，用 altBoundary 分隔
    expect(msg.text).toContain('--' + altBoundary + '\r\nContent-Type: text/plain; charset=UTF-8')
    expect(msg.text).toContain('--' + altBoundary + '\r\nContent-Type: text/html; charset=UTF-8')
    expect(msg.text.indexOf('text/plain')).toBeLessThan(msg.text.indexOf('text/html'))
    // 附件 part 用 mixedBoundary，且在嵌套 alternative 关闭之后
    const attMarker = '--' + mixedBoundary + '\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="a.txt"'
    expect(msg.text).toContain(attMarker)
    expect(msg.text.indexOf('--' + altBoundary + '--')).toBeLessThan(msg.text.indexOf(attMarker))
    // 关闭边界收尾；三段正文都在；整体纯 ASCII
    expect(msg.text.endsWith('--' + mixedBoundary + '--')).toBe(true)
    expect(msg.text).toContain(Buffer.from('纯文本', 'utf8').toString('base64'))
    expect(msg.text).toContain(Buffer.from('<b>粗体</b>', 'utf8').toString('base64'))
    expect(msg.text).toContain(Buffer.from('AAA').toString('base64'))
    expect(/[\x80-\xFF]/.test(msg.text)).toBe(false)
    expect(msg.bytes).toEqual(Buffer.from(msg.text, 'latin1'))
  })

  it('空 html 串退化单 part：不产生 multipart/alternative，与无 html 形态一致', () => {
    const msg = buildSmtpMessage({
      from: 'u@x.com', to: ['a@y.com'], subject: 's', text: 't', html: '', messageId: '<f@newworld>',
    })
    expect(msg.text).toContain('Content-Type: text/plain; charset=UTF-8')
    expect(msg.text).not.toContain('multipart/alternative')
    expect(msg.text).not.toContain('text/html')
    expect(msg.text.endsWith('\r\n')).toBe(false)
  })
})