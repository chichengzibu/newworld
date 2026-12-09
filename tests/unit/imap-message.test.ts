import { describe, expect, it } from 'vitest'
import {
  MAX_ATTACHMENT_TEXT_CHARS,
  MAX_HTML_CHARS,
  MAX_MESSAGE_BYTES,
  MAX_MIME_PARTS,
  MAX_TEXT_CHARS,
  buildEmailMessage,
  decodeBase64Bytes,
  decodeBytes,
  decodeQuotedPrintableBytes,
  decodeRfc2047Words,
  extractAttachment,
  normalizeCharset,
  normalizeEmailDate,
  parseMimeMessage,
} from '../../electron/connector/imap/ImapMessage'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const GBK_NIHAO = Buffer.from([0xc4, 0xe3, 0xba, 0xc3])
const GBK_ZHUTI = Buffer.from([0xd6, 0xf7, 0xcc, 0xe2])

describe('ImapMessage - RFC 2047', () => {
  it('B 编码（UTF-8）解码', () => {
    expect(decodeRfc2047Words('=?utf-8?B?' + b64('测试') + '?= 测试')).toBe('测试 测试')
  })

  it('Q 编码：下划线为空格、=XX 为字节', () => {
    expect(decodeRfc2047Words('=?utf-8?q?hello_world?=')).toBe('hello world')
    expect(decodeRfc2047Words('=?utf-8?q?=E4=B8=AD=E6=96=87?=')).toBe('中文')
  })

  it('B 编码（GBK）解码', () => {
    const word = '=?gbk?B?' + GBK_ZHUTI.toString('base64') + '?='
    expect(decodeRfc2047Words(word)).toBe('主题')
  })

  it('相邻编码字之间的空白被删除', () => {
    const s = '=?utf-8?B?' + b64('你好') + '?= =?utf-8?B?' + b64('世界') + '?='
    expect(decodeRfc2047Words(s)).toBe('你好世界')
  })

  it('编码字与普通文本之间的空白保留', () => {
    expect(decodeRfc2047Words('Re: =?utf-8?B?' + b64('报告') + '?= 请阅')).toBe('Re: 报告 请阅')
  })

  it('畸形编码字原样保留（未知编码 / 坏 base64）', () => {
    expect(decodeRfc2047Words('=?utf-8?X?zz?=')).toBe('=?utf-8?X?zz?=')
    expect(decodeRfc2047Words('=?utf-8?B?!!!not-base64???=')).toBe('=?utf-8?B?!!!not-base64???=')
  })

  it('无编码字的纯文本原样返回', () => {
    expect(decodeRfc2047Words('plain ascii')).toBe('plain ascii')
    expect(decodeRfc2047Words('')).toBe('')
  })
})

describe('ImapMessage - 字符集', () => {
  it('normalizeCharset：GBK 系归一到 gb18030，未知回退 utf-8', () => {
    expect(normalizeCharset('GBK')).toBe('gb18030')
    expect(normalizeCharset('gb2312')).toBe('gb18030')
    expect(normalizeCharset('Big5')).toBe('big5')
    expect(normalizeCharset('unknown-xyz')).toBe('utf-8')
    expect(normalizeCharset(undefined)).toBe('utf-8')
  })

  it('decodeBytes：gb18030 字节正确解码', () => {
    expect(decodeBytes(GBK_ZHUTI, 'gbk')).toBe('主题')
    expect(decodeBytes(GBK_NIHAO, 'gb2312')).toBe('你好')
  })

  it('decodeBytes：非法 UTF-8 字节不抛错（替换字符）', () => {
    const out = decodeBytes(Buffer.from([0xff, 0xfe, 0x41]), 'utf-8')
    expect(out).toContain('A')
  })
})

describe('ImapMessage - quoted-printable / base64', () => {
  it('QP：软换行删除、=XX 解码', () => {
    expect(decodeQuotedPrintableBytes(Buffer.from('abc=\r\ndef', 'latin1')).toString('utf8')).toBe('abcdef')
    expect(decodeQuotedPrintableBytes(Buffer.from('a=\nbc', 'latin1')).toString('utf8')).toBe('abc')
    expect(decodeQuotedPrintableBytes(Buffer.from('=E4=B8=AD', 'latin1')).toString('utf8')).toBe('中')
  })

  it('QP：畸形 =XY 与孤立 = 原样保留', () => {
    expect(decodeQuotedPrintableBytes(Buffer.from('=ZZ ok', 'latin1')).toString('latin1')).toBe('=ZZ ok')
    expect(decodeQuotedPrintableBytes(Buffer.from('end=', 'latin1')).toString('latin1')).toBe('end=')
  })

  it('base64：容忍换行/空白', () => {
    const src = Buffer.from('hello 世界', 'utf8')
    const withBreaks = src.toString('base64').replace(/(.{4})/, '$1\r\n')
    expect(decodeBase64Bytes(Buffer.from(withBreaks, 'latin1')).toString('utf8')).toBe('hello 世界')
  })

  it('base64：非法字符抛错', () => {
    expect(() => decodeBase64Bytes(Buffer.from('not*base64!', 'latin1'))).toThrow(/非法字符/)
  })

  it('base64：超体积抛错（失败关闭）', () => {
    const big = Buffer.alloc(100).toString('base64')
    expect(() => decodeBase64Bytes(Buffer.from(big, 'latin1'), 10)).toThrow(/体积上限/)
  })
})

describe('ImapMessage - MIME 解析', () => {
  it('单部件 7bit：头/体/日期正确组装', () => {
    const raw = Buffer.from(
      'From: a@x.cn\r\nTo: b@y.cn\r\nSubject: hello\r\nDate: Tue, 1 Sep 2026 10:00:00 +0800\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody line1\r\nbody line2\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.subject).toBe('hello')
    expect(msg.from).toBe('a@x.cn')
    expect(msg.to).toBe('b@y.cn')
    expect(msg.date).toBe('2026-09-01T02:00:00.000Z')
    expect(msg.text).toBe('body line1\nbody line2\n')
  })

  it('折叠头（folding）正确 unfold', () => {
    const raw = Buffer.from(
      'Subject: very long\r\n subject here\r\nContent-Type: text/plain\r\n\r\nx\r\n',
      'utf8',
    )
    expect(buildEmailMessage(raw).subject).toBe('very long subject here')
  })

  it('quoted-printable 正文解码', () => {
    const raw = Buffer.from(
      'Subject: qp\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n=E4=B8=AD=E6=96=87\r\n',
      'latin1',
    )
    expect(buildEmailMessage(raw).text).toBe('中文\n')
  })

  it('base64 正文解码', () => {
    const raw = Buffer.from(
      'Subject: b64\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64('base64 正文') + '\r\n',
      'latin1',
    )
    expect(buildEmailMessage(raw).text).toBe('base64 正文')
  })

  it('multipart/alternative：优先 text/plain，忽略 text/html', () => {
    const raw = Buffer.from(
      'Subject: alt\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>html</html>\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain wins\r\n' +
        '--B--\r\n',
      'utf8',
    )
    expect(buildEmailMessage(raw).text).toBe('plain wins\n')
  })

  it('嵌套 multipart（mixed > alternative）找到内层 plain', () => {
    const raw = Buffer.from(
      'Subject: nested\r\nContent-Type: multipart/mixed; boundary="OUT"\r\n\r\n' +
        '--OUT\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nouter note\r\n' +
        '--OUT\r\nContent-Type: multipart/alternative; boundary="IN"\r\n\r\n' +
        '--IN\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>h</html>\r\n' +
        '--IN\r\nContent-Type: text/plain; charset=utf-8\r\n\r\ninner plain\r\n' +
        '--IN--\r\n' +
        '--OUT--\r\n',
      'utf8',
    )
    // 遍历序：先 outer note（第一个 text/plain），如实返回最先出现的纯文本部件
    expect(buildEmailMessage(raw).text).toBe('outer note\n')
  })

  it('multipart 缺 boundary：如实按无纯文本处理（不猜）', () => {
    const raw = Buffer.from(
      'Subject: nobound\r\nContent-Type: multipart/mixed\r\n\r\nopaque body\r\n',
      'utf8',
    )
    expect(buildEmailMessage(raw).text).toBe('')
  })

  it('HTML-only 消息转换为纯文本并标注 convertedFromHtml（inc-64）', () => {
    const raw = Buffer.from(
      'Subject: html\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>only</p><script>x=1</script></body></html>\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('only')
    expect(msg.convertedFromHtml).toBe(true)
  })

  it('text/plain 正常时不标注 convertedFromHtml（inc-64 形状稳定）', () => {
    const raw = Buffer.from(
      'Subject: plain\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain body\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toContain('plain body')
    expect(msg.convertedFromHtml).toBeUndefined()
  })

  it('multipart/alternative 纯文本为空白时回退 HTML 并标注（inc-64）', () => {
    const raw = Buffer.from(
      'Subject: althtml\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n   \r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>fallback</p>\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('fallback')
    expect(msg.convertedFromHtml).toBe(true)
  })

  it('multipart/alternative 仅 HTML 也转纯文本（inc-64）', () => {
    const raw = Buffer.from(
      'Subject: htmlalt\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>h</html>\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('h')
    expect(msg.convertedFromHtml).toBe(true)
  })

  it('明文非 ASCII 头（未编码的 GBK Subject）按消息字符集重解码', () => {
    const head = Buffer.concat([
      Buffer.from('Subject: ', 'latin1'),
      GBK_ZHUTI,
      Buffer.from('\r\nFrom: a@x.cn\r\nContent-Type: text/plain; charset=gbk\r\n\r\nok\r\n', 'latin1'),
    ])
    const msg = buildEmailMessage(head)
    expect(msg.subject).toBe('主题')
  })

  it('部件级 charset 优先于消息级（multipart 内 GBK 正文）', () => {
    const raw = Buffer.from(
      'Subject: partcs\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>h</html>\r\n' +
        '--B\r\nContent-Type: text/plain; charset=gbk\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        GBK_NIHAO.toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    expect(buildEmailMessage(raw).text).toBe('你好')
  })

  it('部件数超上限失败关闭', () => {
    let body = ''
    for (let i = 0; i <= MAX_MIME_PARTS; i++) {
      body += '--B\r\nContent-Type: text/plain\r\n\r\npart' + i + '\r\n'
    }
    body += '--B--\r\n'
    const raw = Buffer.from('Subject: many\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' + body, 'utf8')
    expect(() => parseMimeMessage(raw)).toThrow(/部件超过上限/)
  })

  it('消息超体积上限失败关闭', () => {
    expect(() => buildEmailMessage(Buffer.alloc(MAX_MESSAGE_BYTES + 1))).toThrow(/体积上限/)
  })

  it('正文超字符上限带标记截断（如实告知）', () => {
    const big = 'x'.repeat(MAX_TEXT_CHARS + 50)
    const raw = Buffer.from('Subject: big\r\nContent-Type: text/plain\r\n\r\n' + big, 'utf8')
    const msg = buildEmailMessage(raw)
    expect(msg.text).toContain('已截断')
    expect(msg.text.length).toBeGreaterThan(MAX_TEXT_CHARS)
  })
})

describe('ImapMessage - 附件（inc-54）', () => {
  it('multipart/mixed：正文 + 文本附件，附件内容被提取', () => {
    const raw = Buffer.from(
      'Subject: with-att\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n正文内容\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="note.txt"\r\n\r\n附件文本\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('正文内容\n')
    expect(msg.attachments).toHaveLength(1)
    expect(msg.attachments![0].filename).toBe('note.txt')
    expect(msg.attachments![0].contentType).toBe('text/plain')
    expect(msg.attachments![0].text).toBe('附件文本\n')
    // size 是解码后原始体字节数（保留传输 CRLF），text 是归一化视图 —— 二者口径不同是有意区分
    expect(msg.attachments![0].size).toBe(Buffer.byteLength('附件文本\r\n', 'utf8'))
  })

  it('二进制附件只列元数据（无 text 字段），size 为解码后字节数', () => {
    const payload = Buffer.from('hello world', 'utf8')
    const raw = Buffer.from(
      'Subject: bin\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="data.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        payload.toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments).toHaveLength(1)
    expect(msg.attachments![0].filename).toBe('data.bin')
    expect(msg.attachments![0].contentType).toBe('application/octet-stream')
    expect(msg.attachments![0].size).toBe(11)
    expect(msg.attachments![0].text).toBeUndefined()
  })

  it('RFC 2231 filename*（UTF-8 百分号编码）解码为中文文件名', () => {
    const raw = Buffer.from(
      'Subject: r2231\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        "--B\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E8%A1%A8.xlsx\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
        Buffer.from('x').toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments![0].filename).toBe('报表.xlsx')
  })

  it('RFC 2047 编码 filename 解码', () => {
    const enc = '=?utf-8?B?' + Buffer.from('中文说明.txt', 'utf8').toString('base64') + '?='
    const raw = Buffer.from(
      'Subject: r2047\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="' + enc + '"\r\n\r\n内容\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments![0].filename).toBe('中文说明.txt')
  })

  it('Content-Type name 参数兜底文件名', () => {
    const raw = Buffer.from(
      'Subject: ctname\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: application/pdf; name="report.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        Buffer.from('%PDF-1.4').toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments).toHaveLength(1)
    expect(msg.attachments![0].filename).toBe('report.pdf')
    expect(msg.attachments![0].contentType).toBe('application/pdf')
  })

  it('multipart/alternative 正文变体不算附件', () => {
    const raw = Buffer.from(
      'Subject: alt\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>h</html>\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain\r\n' +
        '--B--\r\n',
      'utf8',
    )
    expect(buildEmailMessage(raw).attachments).toBeUndefined()
  })

  it('multipart/related 内联图片不算附件', () => {
    const raw = Buffer.from(
      'Subject: related\r\nContent-Type: multipart/mixed; boundary="OUT"\r\n\r\n' +
        '--OUT\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--OUT\r\nContent-Type: multipart/related; boundary="IN"\r\n\r\n' +
        '--IN\r\nContent-Type: image/png\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') + '\r\n' +
        '--IN--\r\n' +
        '--OUT--\r\n',
      'latin1',
    )
    expect(buildEmailMessage(raw).attachments).toBeUndefined()
  })

  it('HTML-only 带附件：转换正文与附件列表并存（inc-64）', () => {
    const raw = Buffer.from(
      'Subject: htmlatt\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>only</html>\r\n' +
        '--B\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="f.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        Buffer.from('abc').toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('only')
    expect(msg.convertedFromHtml).toBe(true)
    expect(msg.attachments).toHaveLength(1)
    expect(msg.attachments![0].filename).toBe('f.bin')
  })

  it('文本附件超上限带标记截断', () => {
    const big = 'x'.repeat(MAX_ATTACHMENT_TEXT_CHARS + 50)
    const raw = Buffer.from(
      'Subject: bigatt\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="big.txt"\r\n\r\n' + big + '\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments![0].textTruncated).toBe(true)
    expect(msg.attachments![0].text!.length).toBe(MAX_ATTACHMENT_TEXT_CHARS)
  })

  it('无附件消息不占用 attachments 字段', () => {
    const raw = Buffer.from('Subject: plain\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n', 'utf8')
    expect(buildEmailMessage(raw).attachments).toBeUndefined()
  })

  it('坏 base64 附件如实回退（原始字节数、无内容、不抛错）', () => {
    const raw = Buffer.from(
      'Subject: badatt\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="bad.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\nnot*valid*base64!!!\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.attachments).toHaveLength(1)
    expect(msg.attachments![0].filename).toBe('bad.bin')
    expect(msg.attachments![0].text).toBeUndefined()
    expect(msg.attachments![0].size).toBeGreaterThan(0)
  })
})

describe('ImapMessage - 附件下载提取（inc-58）', () => {
  it('文本附件按索引提取：文件名/类型/原始字节（保留传输 CRLF）', () => {
    const raw = Buffer.from(
      'Subject: att0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n正文\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="note.txt"\r\n\r\n附件文本\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const att = extractAttachment(raw, 0)
    expect(att.filename).toBe('note.txt')
    expect(att.contentType).toBe('text/plain')
    // 与附件清单 size 同口径：解码后原始体字节（不伪造、不归一化 CRLF）
    expect(att.bytes).toEqual(Buffer.from('附件文本\r\n', 'utf8'))
  })

  it('二进制附件 base64 解码回原始字节（含非 ASCII 字节）', () => {
    const payload = Buffer.from([0x00, 0xff, 0x10, 0x42, 0x7f, 0xa3])
    const raw = Buffer.from(
      'Subject: att1\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="data.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        payload.toString('base64') + '\r\n' +
        '--B--\r\n',
      'latin1',
    )
    const att = extractAttachment(raw, 0)
    expect(att.filename).toBe('data.bin')
    expect(att.contentType).toBe('application/octet-stream')
    expect(att.bytes).toEqual(payload)
  })

  it('索引非法/越界显式抛错（不伪造字节）', () => {
    const raw = Buffer.from(
      'Subject: att2\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="a.txt"\r\n\r\nA\r\n' +
        '--B--\r\n',
      'utf8',
    )
    expect(() => extractAttachment(raw, 1)).toThrow(/附件索引越界：该消息共 1 个附件/)
    expect(() => extractAttachment(raw, -1)).toThrow(/非负整数/)
    expect(() => extractAttachment(raw, 1.5)).toThrow(/非负整数/)
  })

  it('无附件消息：索引 0 即越界（共 0 个附件）', () => {
    const raw = Buffer.from('Subject: plain\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbody\r\n', 'utf8')
    expect(() => extractAttachment(raw, 0)).toThrow(/附件索引越界：该消息共 0 个附件/)
  })
})
describe('ImapMessage - 日期', () => {
  it('RFC 5322 日期归一为 ISO', () => {
    expect(normalizeEmailDate('Tue, 1 Sep 2026 10:00:00 +0800')).toBe('2026-09-01T02:00:00.000Z')
  })

  it('非法日期保留原文（不伪造时间）', () => {
    expect(normalizeEmailDate('not a date')).toBe('not a date')
    expect(normalizeEmailDate(undefined)).toBe('')
    expect(normalizeEmailDate('  ')).toBe('')
  })
})

describe('ImapMessage - HTML 正文透出（inc-66）', () => {
  it('HTML-only 消息透出原始 HTML Markup（不转换、不执行）并保留 convertedFromHtml 标注', () => {
    const raw = Buffer.from(
      'Subject: html\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>only</p><script>x=1</script></body></html>\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.convertedFromHtml).toBe(true)
    expect(msg.html).toContain('<script>x=1</script>')
    expect(msg.html).toContain('<p>only</p>')
    expect(msg.htmlTruncated).toBeUndefined()
  })

  it('multipart/alternative 双部件：text 走 plain，html 同时透出原始 Markup', () => {
    const raw = Buffer.from(
      'Subject: alt\r\nContent-Type: multipart/alternative; boundary="B"\r\n\r\n' +
        '--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><b>rich</b></html>\r\n' +
        '--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain wins\r\n' +
        '--B--\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.text).toBe('plain wins\n')
    expect(msg.convertedFromHtml).toBeUndefined()
    expect(msg.html).toContain('<b>rich</b>')
  })

  it('纯 text/plain 消息不透出 html 字段（形状稳定）', () => {
    const raw = Buffer.from(
      'Subject: plain\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain body\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.html).toBeUndefined()
    expect(msg.htmlTruncated).toBeUndefined()
  })

  it('html CRLF 归一为 LF', () => {
    const raw = Buffer.from(
      'Subject: crlf\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>\r\n<p>a</p>\r\n</html>\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.html).toBeDefined()
    expect(msg.html!.includes('\r')).toBe(false)
  })

  it('html 超上限带标记截断并如实标注 htmlTruncated', () => {
    const big = '<p>' + 'a'.repeat(MAX_HTML_CHARS + 100) + '</p>'
    const raw = Buffer.from(
      'Subject: big\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' + big + '\r\n',
      'utf8',
    )
    const msg = buildEmailMessage(raw)
    expect(msg.htmlTruncated).toBe(true)
    expect(msg.html!.length).toBeLessThan(big.length)
    expect(msg.html).toContain('已截断')
  })
})
