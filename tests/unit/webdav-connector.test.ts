/**
 * WebDavConnector 测试（inc-44）
 *
 * 【这个测试守的是什么】
 * 与 EmailConnector/CalendarConnector 同一底线：未配置时所有 verb 必须显式
 * ok:false（「云盘未接入」），绝不返回伪造的云盘数据；配置了账号也读写分界 ——
 * upload_file 已实装（inc-47，文本上传），delete_file 已实装（inc-60，仅文件、目录确认前置），
 * mkdir 已实装（inc-61，仅一层），search 仍如实声明「暂未接入」，不含糊其辞。
 * 另守 inc-44 三条新增纪律：
 *   · 列表排序（目录优先、同类按名称 ordinal 序）与 200 条上限（count 为总数、
 *     truncated 如实声明）；
 *   · read_file 的 UTF-8 有效性校验（二进制显式报错不假转换）与 256KB 上限
 *     （显式报错不静默截断）；
 *   · 口令只进协议层，绝不出现在任何返回给上层的结果/错误消息里。
 *
 * WebDavClient 经构造器注入假实现，全程无真实网络。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
}))

vi.mock('../../electron/connector/WebDavConfigStore', () => ({
  WebDavConfigStore: {
    getInstance: () => ({
      get: () => mocks.config,
    }),
  },
  isWebDavConfigured: (c: Record<string, unknown>): boolean => !!(c.serverUrl && c.username && c.password),
}))

const { WebDavConnector, WEBDAV_LIST_MAX_ENTRIES, WEBDAV_TEXT_READ_LIMIT, WEBDAV_TEXT_UPLOAD_LIMIT } =
  await import('../../electron/connector/WebDavConnector')

const ACCOUNT = {
  enabled: true,
  serverUrl: 'https://dav.example.com/dav',
  username: 'u@example.com',
  password: 'webdav-secret',
}

interface ClientStub {
  listFolder: ReturnType<typeof vi.fn>
  getFile: ReturnType<typeof vi.fn>
  putFile: ReturnType<typeof vi.fn>
  statFile: ReturnType<typeof vi.fn>
  deleteFile: ReturnType<typeof vi.fn>
  mkdir: ReturnType<typeof vi.fn>
}

function makeClient(): ClientStub {
  return {
    listFolder: vi.fn(async () => []),
    getFile: vi.fn(async () => ({ body: Buffer.from('') })),
    putFile: vi.fn(async () => undefined),
    statFile: vi.fn(async () => entry('x')),
    deleteFile: vi.fn(async () => undefined),
    mkdir: vi.fn(async () => undefined),
  }
}

function entry(name: string, opts: { path?: string; isCollection?: boolean; size?: number } = {}) {
  return {
    href: '/dav/' + name,
    name,
    isCollection: opts.isCollection ?? false,
    path: opts.path ?? name,
    ...(opts.size !== undefined ? { size: opts.size } : {}),
  }
}

const ALL_VERBS = ['list_files', 'read_file', 'upload_file', 'delete_file', 'mkdir', 'search_files']

describe('WebDavConnector', () => {
  it('未配置：所有 verb 显式「云盘未接入」，客户端工厂不触发', async () => {
    mocks.config = {}
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    for (const verb of ALL_VERBS) {
      const res = await connector.execute({ verb, args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('云盘未接入')
      expect(res.error).toContain(verb)
    }
    expect(client.listFolder).not.toHaveBeenCalled()
    expect(client.getFile).not.toHaveBeenCalled()
  })

  it('enabled: false（账号齐全）：仍「云盘未接入」', async () => {
    mocks.config = { ...ACCOUNT, enabled: false }
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    for (const verb of ALL_VERBS) {
      const res = await connector.execute({ verb, args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('云盘未接入')
    }
    expect(client.listFolder).not.toHaveBeenCalled()
  })

  it('未知 verb：显式 unknown verb', async () => {
    mocks.config = {}
    const res = await new WebDavConnector(() => makeClient()).execute({ verb: 'rm_rf', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toBe('unknown verb: rm_rf')
  })

  it('list_files：目录优先 + ordinal 排序、视图形状与 folder 归一', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listFolder.mockResolvedValueOnce([
      entry('b.txt', { size: 10 }),
      entry('docs', { isCollection: true }),
      entry('A.md'),
    ])
    const connector = new WebDavConnector(() => client)
    const res = await connector.execute({ verb: 'list_files', args: {} }, {})
    expect(res.ok).toBe(true)
    const data = res.data as {
      folder: string
      count: number
      truncated: boolean
      entries: Array<{ name: string; path: string; isCollection: boolean; size?: number }>
    }
    expect(data.folder).toBe('')
    expect(data.count).toBe(3)
    expect(data.truncated).toBe(false)
    expect(data.entries.map((e) => e.name)).toEqual(['docs', 'A.md', 'b.txt'])
    expect(data.entries.map((e) => e.isCollection)).toEqual([true, false, false])
    expect(data.entries[2].size).toBe(10)
    // args.path trim 后透传协议层（供后续 read_file 续读）
    await connector.execute({ verb: 'list_files', args: { path: '  docs  ' } }, {})
    expect(client.listFolder).toHaveBeenLastCalledWith('docs')
  })

  it('list_files：超过上限截断如实声明（count 为总数、entries 封顶）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const many = Array.from({ length: WEBDAV_LIST_MAX_ENTRIES + 1 }, (_, i) => entry('f' + i))
    client.listFolder.mockResolvedValueOnce(many)
    const res = await new WebDavConnector(() => client).execute({ verb: 'list_files', args: {} }, {})
    expect(res.ok).toBe(true)
    const data = res.data as { count: number; truncated: boolean; entries: unknown[] }
    expect(data.count).toBe(WEBDAV_LIST_MAX_ENTRIES + 1)
    expect(data.truncated).toBe(true)
    expect(data.entries).toHaveLength(WEBDAV_LIST_MAX_ENTRIES)
  })

  it('list_files：协议层失败透传包装为「读取云盘目录失败」', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listFolder.mockRejectedValueOnce(
      new Error('WebDAV 路径不存在：https://dav.example.com/dav/nope'),
    )
    const res = await new WebDavConnector(() => client).execute({ verb: 'list_files', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toBe('读取云盘目录失败：WebDAV 路径不存在：https://dav.example.com/dav/nope')
    expect(res.error).not.toContain('webdav-secret')
  })

  it('read_file：缺 path 显式报缺少参数，不请求文件', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    const r1 = await connector.execute({ verb: 'read_file', args: {} }, {})
    expect(r1.ok).toBe(false)
    expect(r1.error).toBe('read_file 缺少 path 参数（文件路径）')
    const r2 = await connector.execute({ verb: 'read_file', args: { path: '   ' } }, {})
    expect(r2.error).toBe('read_file 缺少 path 参数（文件路径）')
    expect(client.getFile).not.toHaveBeenCalled()
  })

  it('read_file：文本读取成功形状（size 为真实字节数、contentType 透传）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getFile.mockResolvedValueOnce({
      contentType: 'text/plain; charset=utf-8',
      size: 999, // 故意与真实字节不一致 —— 连接器以 body 实际长度为准
      body: Buffer.from('你好，云盘', 'utf8'),
    })
    const res = await new WebDavConnector(() => client).execute(
      { verb: 'read_file', args: { path: 'docs/a.txt' } },
      {},
    )
    expect(res.ok).toBe(true)
    const data = res.data as { path: string; size: number; text: string; contentType?: string }
    expect(data.path).toBe('docs/a.txt')
    expect(data.text).toBe('你好，云盘')
    expect(data.size).toBe(Buffer.from('你好，云盘', 'utf8').length)
    expect(data.contentType).toBe('text/plain; charset=utf-8')
  })

  it('read_file：二进制/非法 UTF-8 显式失败，不假转换', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getFile.mockResolvedValueOnce({ body: Buffer.from([0xff, 0xfe, 0xfd]) })
    const res = await new WebDavConnector(() => client).execute(
      { verb: 'read_file', args: { path: 'a.bin' } },
      {},
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('不是有效 UTF-8 文本')
  })

  it('read_file：超过 256KB 显式报错，不静默截断', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getFile.mockResolvedValueOnce({ body: Buffer.alloc(WEBDAV_TEXT_READ_LIMIT + 1, 0x61) })
    const res = await new WebDavConnector(() => client).execute(
      { verb: 'read_file', args: { path: 'big.txt' } },
      {},
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('超过文本读取上限')
    expect(res.error).toContain('未做静默截断')
  })

  it('read_file：协议层失败透传包装为「读取云盘文件失败」', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getFile.mockRejectedValueOnce(new Error('WebDAV 请求超时（15000ms）'))
    const res = await new WebDavConnector(() => client).execute(
      { verb: 'read_file', args: { path: 'a.txt' } },
      {},
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('读取云盘文件失败：WebDAV 请求超时（15000ms）')
  })

  it('配置了账号但 search_files 未接入：显式「暂未接入」', async () => {
    mocks.config = { ...ACCOUNT }
    const connector = new WebDavConnector(() => makeClient())
    for (const verb of ['search_files']) {
      const res = await connector.execute({ verb, args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('暂未接入')
      expect(res.error).toContain(verb)
    }
  })

  it('upload_file：文本→UTF-8 体透传 putFile，结果含路径与字节数', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    const res = await connector.execute(
      { verb: 'upload_file', args: { path: '报告/周报.txt', text: '周报正文', contentType: 'text/plain' } },
      {},
    )
    expect(res.ok).toBe(true)
    expect(client.putFile).toHaveBeenCalledTimes(1)
    const [putPath, putBody, putType] = client.putFile.mock.calls[0]
    expect(putPath).toBe('报告/周报.txt')
    expect(Buffer.isBuffer(putBody)).toBe(true)
    expect(putBody.toString('utf8')).toBe('周报正文')
    expect(putType).toBe('text/plain')
    expect(res.data).toEqual({ path: '报告/周报.txt', size: Buffer.byteLength('周报正文') })
  })

  it('upload_file：缺 path / 缺 text 在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    const noPath = await connector.execute({ verb: 'upload_file', args: { text: 'x' } }, {})
    expect(noPath.ok).toBe(false)
    expect(noPath.error).toContain('path')
    const noText = await connector.execute({ verb: 'upload_file', args: { path: 'a.txt' } }, {})
    expect(noText.ok).toBe(false)
    expect(noText.error).toContain('text')
    expect(client.putFile).not.toHaveBeenCalled()
  })

  it('upload_file：超过文本上限显式报错，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    const big = 'x'.repeat(WEBDAV_TEXT_UPLOAD_LIMIT + 1)
    const res = await connector.execute({ verb: 'upload_file', args: { path: 'big.txt', text: big } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('超过文本上限')
    expect(client.putFile).not.toHaveBeenCalled()
  })

  it('upload_file：客户端失败如实包装，口令不入错误', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.putFile.mockRejectedValueOnce(new Error('disk full'))
    const connector = new WebDavConnector(() => client)
    const res = await connector.execute({ verb: 'upload_file', args: { path: 'a.txt', text: 'x' } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('上传云盘文件失败')
    expect(res.error).toContain('disk full')
    expect(res.error).not.toContain('webdav-secret')
  })

  it('upload_file：未配置「云盘未接入」，客户端工厂不触发', async () => {
    mocks.config = {}
    const client = makeClient()
    const connector = new WebDavConnector(() => client)
    const res = await connector.execute({ verb: 'upload_file', args: { path: 'a.txt', text: 'x' } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('云盘未接入')
    expect(client.putFile).not.toHaveBeenCalled()
  })

  describe('delete_file（inc-60）', () => {
    it('删除成功：statFile 确认文件后 deleteFile 透传，结果含路径与文件名', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      client.statFile.mockResolvedValue(entry('旧周报.txt'))
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'delete_file', args: { path: '报告/旧周报.txt' } }, {})
      expect(res.ok).toBe(true)
      expect(res.data).toEqual({ path: '报告/旧周报.txt', name: '旧周报.txt' })
      expect(client.statFile).toHaveBeenCalledWith('报告/旧周报.txt')
      expect(client.deleteFile).toHaveBeenCalledWith('报告/旧周报.txt')
    })

    it('目标是目录：显式拒绝（v1 仅文件），deleteFile 不触发', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      client.statFile.mockResolvedValue(entry('报告', { isCollection: true }))
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'delete_file', args: { path: '报告' } }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('不支持删除目录')
      expect(client.deleteFile).not.toHaveBeenCalled()
    })

    it('缺 path：显式报缺少参数，不触客户端', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'delete_file', args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('path')
      expect(client.statFile).not.toHaveBeenCalled()
      expect(client.deleteFile).not.toHaveBeenCalled()
    })

    it('客户端失败（404 等）如实包装，口令不入错误', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      client.statFile.mockRejectedValue(new Error('WebDAV 路径不存在：https://dav.example.com/dav/ghost.txt'))
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'delete_file', args: { path: 'ghost.txt' } }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('删除云盘文件失败')
      expect(res.error).toContain('路径不存在')
      expect(res.error).not.toContain('webdav-secret')
      expect(client.deleteFile).not.toHaveBeenCalled()
    })
  })
  describe('mkdir（inc-61）', () => {
    it('创建成功：mkdir 透传，结果含路径与目录名', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'mkdir', args: { path: '报告/2026' } }, {})
      expect(res.ok).toBe(true)
      expect(res.data).toEqual({ path: '报告/2026', name: '2026' })
      expect(client.mkdir).toHaveBeenCalledWith('报告/2026')
    })

    it('缺 path：显式报缺少参数，不触客户端', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'mkdir', args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('path')
      expect(client.mkdir).not.toHaveBeenCalled()
    })

    it('客户端失败（405 目录已存在等）如实包装，口令不入错误', async () => {
      mocks.config = { ...ACCOUNT }
      const client = makeClient()
      client.mkdir.mockRejectedValueOnce(new Error('WebDAV 服务器返回 HTTP 405：https://dav.example.com/dav/报告'))
      const connector = new WebDavConnector(() => client)
      const res = await connector.execute({ verb: 'mkdir', args: { path: '报告' } }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('创建云盘目录失败')
      expect(res.error).toContain('405')
      expect(res.error).not.toContain('webdav-secret')
    })
  })
  it('凭据卫生：口令不出现在任何结果/错误消息里', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listFolder.mockRejectedValueOnce(new Error('boom'))
    client.getFile.mockResolvedValueOnce({ body: Buffer.from('hello') })
    const connector = new WebDavConnector(() => client)
    const results = [
      await connector.execute({ verb: 'list_files', args: {} }, {}),
      await connector.execute({ verb: 'read_file', args: { path: 'a.txt' } }, {}),
    ]
    for (const res of results) {
      expect(JSON.stringify(res)).not.toContain('webdav-secret')
    }
  })
})