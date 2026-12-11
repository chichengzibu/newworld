/**
 * WebDavClient 测试（inc-44）
 *
 * 【这个测试守的是什么】
 * 协议层纪律：URL 构造（origin + basePath、尾斜杠规整）、逐段 percent-encoding
 * （中文/空格安全）、'..' 目录穿越拒绝（含反斜杠变体）、Basic 凭据只进
 * Authorization 头（绝不进 URL 与错误消息）、状态码纪律（401 固定文案 / 403 /
 * 404 / 其它 HTTP / PROPFIND 期望 207）、有界读体（content-length 预检拒绝 +
 * 流式超限取消）、超时与连接失败如实文案。
 * fetchImpl 注入、真实 Response 对象回放状态码与流，全程无真实网络。
 */
import { describe, expect, it } from 'vitest'
import {
  WebDavClient,
  relativizeHref,
  type WebDavClientOptions,
  type WebDavFetch,
} from '../../electron/connector/webdav/WebDavClient'

const ACCOUNT = {
  serverUrl: 'https://dav.example.com/dav',
  username: 'u@example.com',
  password: 'webdav-secret',
}
const BASIC = 'Basic ' + Buffer.from('u@example.com:webdav-secret', 'utf8').toString('base64')

interface CapturedCall {
  url: string
  init: RequestInit
}

function capturingFetch(
  impl: (url: string, init: RequestInit) => Response | Promise<Response>,
): { calls: CapturedCall[]; fetchImpl: WebDavFetch } {
  const calls: CapturedCall[] = []
  const fetchImpl: WebDavFetch = async (url, init) => {
    calls.push({ url, init })
    return impl(url, init)
  }
  return { calls, fetchImpl }
}

function clientWith(fetchImpl: WebDavFetch, overrides: Partial<WebDavClientOptions> = {}): WebDavClient {
  return new WebDavClient({ ...ACCOUNT, fetchImpl, ...overrides })
}

/** 构造 PROPFIND multistatus 样例 */
function propfind(entries: Array<{ href: string; collection?: boolean; size?: number }>): string {
  const parts = entries.map((e) => {
    const resType = e.collection
      ? '<D:resourcetype><D:collection/></D:resourcetype>'
      : '<D:resourcetype/>'
    const len = e.size !== undefined ? '<D:getcontentlength>' + e.size + '</D:getcontentlength>' : ''
    return (
      '<D:response><D:href>' + e.href + '</D:href>' +
      '<D:prop>' + resType + len + '</D:prop></D:response>'
    )
  })
  return '<D:multistatus xmlns:D="DAV:">' + parts.join('') + '</D:multistatus>'
}

describe('WebDavClient.listFolder', () => {
  it('根目录：URL/method/Depth:1/Authorization，自我条目过滤，路径相对化', async () => {
    const xml = propfind([
      { href: '/dav/', collection: true },
      { href: '/dav/docs/', collection: true },
      { href: '/dav/notes.txt', size: 12 },
    ])
    const { calls, fetchImpl } = capturingFetch(async () => new Response(xml, { status: 207 }))
    const entries = await clientWith(fetchImpl).listFolder()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://dav.example.com/dav/')
    expect(calls[0].init.method).toBe('PROPFIND')
    expect(calls[0].init.redirect).toBe('follow')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BASIC)
    expect(headers.Depth).toBe('1')
    expect(calls[0].url).not.toContain('webdav-secret')
    expect(calls[0].url).not.toContain(BASIC)
    // 自我条目（/dav/）被过滤；其余条目 path 相对基础路径
    expect(entries.map((e) => e.path)).toEqual(['docs', 'notes.txt'])
    expect(entries.find((e) => e.path === 'docs')?.isCollection).toBe(true)
    const notes = entries.find((e) => e.path === 'notes.txt')
    expect(notes?.isCollection).toBe(false)
    expect(notes?.size).toBe(12)
  })

  it('子目录：URL 拼接与自我条目过滤（带尾斜杠的集合 href）', async () => {
    const xml = propfind([
      { href: '/dav/docs/', collection: true },
      { href: '/dav/docs/a.md', size: 3 },
    ])
    const { calls, fetchImpl } = capturingFetch(async () => new Response(xml, { status: 207 }))
    const entries = await clientWith(fetchImpl).listFolder('docs')
    expect(calls[0].url).toBe('https://dav.example.com/dav/docs')
    expect(entries).toHaveLength(1)
    // path 口径：相对 serverUrl 基础路径（非相对被列举目录），可直接续读
    expect(entries[0].path).toBe('docs/a.md')
    expect(entries[0].name).toBe('a.md')
  })

  it('路径安全：.. 段拒绝且不发请求（含反斜杠变体）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('', { status: 207 }))
    const client = clientWith(fetchImpl)
    await expect(client.listFolder('../etc')).rejects.toThrow('目录穿越防护')
    await expect(client.listFolder('docs/../../x')).rejects.toThrow('目录穿越防护')
    await expect(client.listFolder('a\\..\\b')).rejects.toThrow('目录穿越防护')
    expect(calls).toHaveLength(0)
  })

  it('逐段 percent-encoding：空格与中文安全，自我条目（编码 href）过滤', async () => {
    const xml = propfind([
      { href: '/dav/my%20docs/', collection: true },
      { href: '/dav/my%20docs/%E4%BC%9A%E8%AE%AE%20%E7%BA%AA%E8%A6%81.md' },
    ])
    const { calls, fetchImpl } = capturingFetch(async () => new Response(xml, { status: 207 }))
    const entries = await clientWith(fetchImpl).listFolder('my docs')
    expect(calls[0].url).toBe('https://dav.example.com/dav/my%20docs')
    expect(entries).toHaveLength(1)
    expect(entries[0].name).toBe('会议 纪要.md')
    expect(entries[0].path).toBe('my docs/会议 纪要.md')
  })

  it('PROPFIND 返回 200 同样接受（部分服务器不给 207）', async () => {
    const xml = propfind([{ href: '/dav/', collection: true }, { href: '/dav/ok.txt' }])
    const { fetchImpl } = capturingFetch(async () => new Response(xml, { status: 200 }))
    const entries = await clientWith(fetchImpl).listFolder()
    expect(entries.map((e) => e.path)).toEqual(['ok.txt'])
  })

  it('PROPFIND 返回 201（ok 但非 207/200）：显式报期望 207', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    await expect(clientWith(fetchImpl).listFolder()).rejects.toThrow('期望 207')
  })
})

describe('WebDavClient 状态码与错误纪律', () => {
  it('401：固定文案，不回显服务器文本，不泄露凭据', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('server secret detail', { status: 401 }))
    const err = await clientWith(fetchImpl).listFolder().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令')
    expect((err as Error).message).not.toContain('server secret detail')
    expect((err as Error).message).not.toContain('webdav-secret')
    expect((err as Error).message).not.toContain(BASIC)
  })

  it('403/404/500：各状态码显式报错', async () => {
    const c403 = capturingFetch(async () => new Response(null, { status: 403 }))
    await expect(clientWith(c403.fetchImpl).listFolder()).rejects.toThrow('拒绝访问')
    const c404 = capturingFetch(async () => new Response(null, { status: 404 }))
    await expect(clientWith(c404.fetchImpl).listFolder()).rejects.toThrow('路径不存在')
    const c500 = capturingFetch(async () => new Response(null, { status: 500 }))
    await expect(clientWith(c500.fetchImpl).listFolder()).rejects.toThrow('HTTP 500')
  })

  it('超时：AbortSignal.timeout 触发，如实报超时文案', async () => {
    const fetchImpl: WebDavFetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('signal aborted')
          err.name = 'TimeoutError'
          reject(err)
        })
      })
    const client = new WebDavClient({ ...ACCOUNT, timeoutMs: 50, fetchImpl })
    await expect(client.listFolder()).rejects.toThrow('WebDAV 请求超时（50ms）')
  })

  it('AbortError 同样按超时文案处理', async () => {
    const fetchImpl: WebDavFetch = async () => {
      const err = new Error('aborted')
      err.name = 'AbortError'
      throw err
    }
    await expect(clientWith(fetchImpl).listFolder()).rejects.toThrow('WebDAV 请求超时（15000ms）')
  })

  it('连接失败：TypeError 如实带原始消息', async () => {
    const { fetchImpl } = capturingFetch(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(clientWith(fetchImpl).listFolder()).rejects.toThrow('WebDAV 请求失败：fetch failed')
  })
})

describe('WebDavClient.getFile', () => {
  it('GET 下载：URL/method，body 与 contentType 完整返回', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response('你好，云盘', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
    )
    const file = await clientWith(fetchImpl).getFile('docs/a.txt')
    expect(calls[0].init.method).toBe('GET')
    expect(calls[0].url).toBe('https://dav.example.com/dav/docs/a.txt')
    expect(file.body.toString('utf8')).toBe('你好，云盘')
    expect(file.contentType).toBe('text/plain; charset=utf-8')
  })

  it('size 取 content-length 头', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response('hello', { status: 200, headers: { 'content-length': '5' } }),
    )
    const file = await clientWith(fetchImpl).getFile('a.txt')
    expect(file.size).toBe(5)
  })

  it('空路径：根目录不是文件，显式抛错且不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 200 }))
    const client = clientWith(fetchImpl)
    await expect(client.getFile('')).rejects.toThrow('文件路径不能为空')
    await expect(client.getFile('/')).rejects.toThrow('文件路径不能为空')
    expect(calls).toHaveLength(0)
  })

  it('有界读体：content-length 超限在读取前即拒', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response(null, { status: 200, headers: { 'content-length': '999' } }),
    )
    const client = new WebDavClient({ ...ACCOUNT, maxFileBytes: 10, fetchImpl })
    await expect(client.getFile('a.txt')).rejects.toThrow('文件下载响应超过大小上限 10 字节')
  })

  it('有界读体：流式超限取消并显式失败', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]))
        controller.enqueue(new Uint8Array([6, 7, 8, 9, 10]))
      },
      cancel() {
        cancelled = true
      },
    })
    const { fetchImpl } = capturingFetch(async () => new Response(stream, { status: 200 }))
    const client = new WebDavClient({ ...ACCOUNT, maxFileBytes: 8, fetchImpl })
    await expect(client.getFile('a.txt')).rejects.toThrow('超过大小上限 8 字节')
    expect(cancelled).toBe(true)
  })
})

describe('WebDavClient 构造与 URL 纪律', () => {
  it('非 http(s) 地址、非法 URL、缺凭据均显式抛错', () => {
    expect(() => new WebDavClient({ ...ACCOUNT, serverUrl: 'ftp://dav.example.com' })).toThrow('http(s) URL')
    expect(() => new WebDavClient({ ...ACCOUNT, serverUrl: 'http://ex ample.com' })).toThrow('不是合法 URL')
    expect(() => new WebDavClient({ ...ACCOUNT, username: '' })).toThrow('需要账号与口令')
    expect(() => new WebDavClient({ ...ACCOUNT, password: '' })).toThrow('需要账号与口令')
  })

  it('URL 构造：serverUrl 带/不带基础路径、尾斜杠规整', async () => {
    const xml = propfind([{ href: '/dav/', collection: true }])
    const a = capturingFetch(async () => new Response(xml, { status: 207 }))
    await clientWith(a.fetchImpl).listFolder()
    expect(a.calls[0].url).toBe('https://dav.example.com/dav/')

    const b = capturingFetch(async () =>
      new Response(propfind([{ href: 'https://root.example.com/', collection: true }]), { status: 207 }),
    )
    await new WebDavClient({ ...ACCOUNT, serverUrl: 'https://root.example.com', fetchImpl: b.fetchImpl }).listFolder()
    expect(b.calls[0].url).toBe('https://root.example.com/')

    const c = capturingFetch(async () => new Response(xml, { status: 207 }))
    await new WebDavClient({ ...ACCOUNT, serverUrl: 'https://dav.example.com/dav/', fetchImpl: c.fetchImpl }).listFolder()
    expect(c.calls[0].url).toBe('https://dav.example.com/dav/')
  })
})

describe('relativizeHref', () => {
  it('基础路径前缀命中：相对路径且去尾斜杠', () => {
    expect(relativizeHref('/dav/docs/a.md', '/dav')).toBe('docs/a.md')
    expect(relativizeHref('/dav/docs/', '/dav')).toBe('docs')
    expect(relativizeHref('/dav/', '/dav')).toBe('')
  })

  it('完整 URL href：取 pathname 再相对化', () => {
    expect(relativizeHref('https://dav.example.com/dav/b.txt', '/dav')).toBe('b.txt')
  })

  it('前缀不匹配：如实回退 href 路径（去首斜杠）', () => {
    expect(relativizeHref('/other/x.txt', '/dav')).toBe('other/x.txt')
  })

  it('无基础路径：去首斜杠如实返回', () => {
    expect(relativizeHref('/x/y', '')).toBe('x/y')
  })
})
describe('WebDavClient.putFile', () => {
  it('成功：PUT 方法/编码 URL/Content-Type/体透传，凭据只进 Authorization', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    const body = Buffer.from('周报正文', 'utf8')
    await clientWith(fetchImpl).putFile('报告/周报.txt', body, 'text/plain; charset=utf-8')
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe('PUT')
    expect(calls[0].url).toBe('https://dav.example.com/dav/' + encodeURIComponent('报告') + '/' + encodeURIComponent('周报.txt'))
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BASIC)
    expect(headers['Content-Type']).toBe('text/plain; charset=utf-8')
    expect(Buffer.isBuffer(calls[0].init.body)).toBe(true)
    expect((calls[0].init.body as Buffer).toString('utf8')).toBe('周报正文')
    expect(calls[0].url).not.toContain('webdav-secret')
    expect(calls[0].url).not.toContain(BASIC)
  })

  it('缺省 contentType：不带 Content-Type 头', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 204 }))
    await clientWith(fetchImpl).putFile('a.txt', Buffer.from('x'))
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()
  })

  it('路径安全：.. 段拒绝且不发请求；空路径拒绝', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    const client = clientWith(fetchImpl)
    await expect(client.putFile('../etc/x', Buffer.from('x'))).rejects.toThrow('目录穿越防护')
    await expect(client.putFile('', Buffer.from('x'))).rejects.toThrow('路径不能为空')
    expect(calls).toHaveLength(0)
  })

  it('体积超限：读取前即拒，不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    const client = clientWith(fetchImpl, { maxFileBytes: 10 })
    await expect(client.putFile('big.txt', Buffer.alloc(11))).rejects.toThrow('超过大小上限 10 字节')
    expect(calls).toHaveLength(0)
  })

  it('401：固定文案，不回显服务器文本，不泄露凭据', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('server secret detail', { status: 401 }))
    const err = await clientWith(fetchImpl).putFile('a.txt', Buffer.from('x')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令')
    expect((err as Error).message).not.toContain('server secret detail')
    expect((err as Error).message).not.toContain('webdav-secret')
  })

  it('404/500：各状态码显式报错', async () => {
    const c404 = capturingFetch(async () => new Response(null, { status: 404 }))
    await expect(clientWith(c404.fetchImpl).putFile('missing.txt', Buffer.from('x'))).rejects.toThrow('路径不存在')
    const c500 = capturingFetch(async () => new Response(null, { status: 500 }))
    await expect(clientWith(c500.fetchImpl).putFile('a.txt', Buffer.from('x'))).rejects.toThrow('HTTP 500')
  })
})

describe('WebDavClient.deleteFile / statFile（inc-60）', () => {
  it('deleteFile：DELETE 方法/编码 URL/凭据只进 Authorization，204 成功', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 204 }))
    await clientWith(fetchImpl).deleteFile('报告/旧周报.txt')
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe('DELETE')
    expect(calls[0].url).toBe('https://dav.example.com/dav/' + encodeURIComponent('报告') + '/' + encodeURIComponent('旧周报.txt'))
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BASIC)
    expect(calls[0].url).not.toContain('webdav-secret')
  })

  it('deleteFile：空路径拒绝；.. 穿越拒绝；都不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 204 }))
    const client = clientWith(fetchImpl)
    await expect(client.deleteFile('')).rejects.toThrow('路径不能为空')
    await expect(client.deleteFile('../etc/x')).rejects.toThrow('目录穿越防护')
    expect(calls).toHaveLength(0)
  })

  it('deleteFile：404/403/500 各状态码显式报错', async () => {
    const c404 = capturingFetch(async () => new Response(null, { status: 404 }))
    await expect(clientWith(c404.fetchImpl).deleteFile('missing.txt')).rejects.toThrow('路径不存在')
    const c403 = capturingFetch(async () => new Response(null, { status: 403 }))
    await expect(clientWith(c403.fetchImpl).deleteFile('a.txt')).rejects.toThrow('403')
    const c500 = capturingFetch(async () => new Response(null, { status: 500 }))
    await expect(clientWith(c500.fetchImpl).deleteFile('a.txt')).rejects.toThrow('HTTP 500')
  })

  it('statFile：PROPFIND Depth:0，返回含 isCollection 的条目（文件/目录都如实）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(propfind([{ href: '/dav/报告/旧周报.txt' }]), { status: 207 }))
    const stat = await clientWith(fetchImpl).statFile('报告/旧周报.txt')
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe('PROPFIND')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Depth).toBe('0')
    expect(stat.name).toBe('旧周报.txt')
    expect(stat.isCollection).toBe(false)
    expect(stat.path).toBe('报告/旧周报.txt')

    const c2 = capturingFetch(async () => new Response(propfind([{ href: '/dav/报告/', collection: true }]), { status: 207 }))
    const stat2 = await clientWith(c2.fetchImpl).statFile('报告')
    expect(stat2.isCollection).toBe(true)
  })

  it('statFile：空路径拒绝；非 207/200 显式报期望 207；畸形响应显式抛错', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 207 }))
    const client = clientWith(fetchImpl)
    await expect(client.statFile('')).rejects.toThrow('路径不能为空')
    expect(calls).toHaveLength(0)
    const c201 = capturingFetch(async () => new Response('<D:multistatus/>', { status: 201 }))
    await expect(clientWith(c201.fetchImpl).statFile('a.txt')).rejects.toThrow('期望 207')
    const cbad = capturingFetch(async () => new Response('<html>not multistatus</html>', { status: 207 }))
    await expect(clientWith(cbad.fetchImpl).statFile('a.txt')).rejects.toThrow('multistatus')
  })
})

describe('WebDavClient.mkdir（inc-61）', () => {
  it('mkdir：MKCOL 方法/编码 URL/凭据只进 Authorization，201 成功', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    await clientWith(fetchImpl).mkdir('报告/2026')
    expect(calls).toHaveLength(1)
    expect(calls[0].init.method).toBe('MKCOL')
    expect(calls[0].url).toBe('https://dav.example.com/dav/' + encodeURIComponent('报告') + '/' + encodeURIComponent('2026'))
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BASIC)
    expect(calls[0].url).not.toContain('webdav-secret')
  })

  it('mkdir：空路径拒绝；.. 穿越拒绝；都不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response(null, { status: 201 }))
    const client = clientWith(fetchImpl)
    await expect(client.mkdir('')).rejects.toThrow('路径不能为空')
    await expect(client.mkdir('../etc/x')).rejects.toThrow('目录穿越防护')
    expect(calls).toHaveLength(0)
  })

  it('mkdir：404/403/405/500 各状态码显式报错（405 = 目录已存在，如实透传）', async () => {
    const c404 = capturingFetch(async () => new Response(null, { status: 404 }))
    await expect(clientWith(c404.fetchImpl).mkdir('missing/parent/x')).rejects.toThrow('路径不存在')
    const c403 = capturingFetch(async () => new Response(null, { status: 403 }))
    await expect(clientWith(c403.fetchImpl).mkdir('a')).rejects.toThrow('403')
    const c405 = capturingFetch(async () => new Response(null, { status: 405 }))
    await expect(clientWith(c405.fetchImpl).mkdir('a')).rejects.toThrow('HTTP 405')
    const c500 = capturingFetch(async () => new Response(null, { status: 500 }))
    await expect(clientWith(c500.fetchImpl).mkdir('a')).rejects.toThrow('HTTP 500')
  })
})