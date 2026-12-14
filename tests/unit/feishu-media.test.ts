/**
 * inc-321: 飞书入站媒体管道测试 —— FeishuMedia + FeishuExternalKey
 * (openclaw bot-content.ts resolveFeishuMediaList + media.ts saveMessageResourceFeishu 融合等价)
 *
 * 锁住红线:
 *  ① 键归一守卫(.. 路径穿越 / 斜杠 / 控制字符 / 512 上限);
 *  ② 媒体类型映射(image/document/audio/video; 缺省 document);
 *  ③ parseFeishuMediaResource 类型化键选取(image→image_key; video/media→file_key||image_key; 其余→file_key);
 *  ④ Content-Disposition 文件名解码(filename* UTF-8 优先 → quoted → latin1→UTF-8 东亚恢复);
 *  ⑤ 下载编排(maxBytes 超限抛 / 502 file→media 重试 / 重试失败抛原错误 / 无效键抛 / 非 Buffer 载荷抛);
 *  ⑥ 资源清单(白名单; post kind:key 去重 + kind 映射; 无键 → [{kind}] 诚实降级);
 *  ⑦ resolveFeishuMediaFacts(无下载 → 键事实; 成功 → path+contentType; 失败 → 键事实保留)。
 *  ⑧ resolveFeishuMediaFactsFromKeys(inc-322 facts 基编排: type 推导 + 逐资源降级同 ⑦)。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  FEISHU_MEDIA_HTTP_TIMEOUT_MS,
  collectFeishuMediaResources,
  decodeContentDispositionFileName,
  downloadFeishuMessageResource,
  parseFeishuMediaResource,
  readHeaderValue,
  recoverUtf8FileNameFromLatin1Header,
  resolveFeishuMediaFactWithFallback,
  resolveFeishuMediaFacts,
  resolveFeishuMediaFactsFromKeys,
  resolveFeishuMediaKeyFacts,
  resolveFeishuMediaKind,
} from '../../electron/channel/FeishuMedia'
import { normalizeFeishuExternalKey } from '../../electron/channel/FeishuExternalKey'

describe('FeishuExternalKey —— 键归一守卫(openclaw external-keys.ts 等价)', () => {
  it('合法键: trim + 模式通过', () => {
    expect(normalizeFeishuExternalKey('img_x')).toBe('img_x')
    expect(normalizeFeishuExternalKey('  img_x  ')).toBe('img_x')
    expect(normalizeFeishuExternalKey('a b')).toBe('a b')
    expect(normalizeFeishuExternalKey('x'.repeat(512))).toBe('x'.repeat(512))
  })

  it('非法键: 非字符串 / 空 / 路径穿越 / 斜杠 / 控制字符 / 超长 → undefined', () => {
    expect(normalizeFeishuExternalKey(undefined)).toBeUndefined()
    expect(normalizeFeishuExternalKey(42)).toBeUndefined()
    expect(normalizeFeishuExternalKey('')).toBeUndefined()
    expect(normalizeFeishuExternalKey('   ')).toBeUndefined()
    expect(normalizeFeishuExternalKey('..')).toBeUndefined()
    expect(normalizeFeishuExternalKey('a..b')).toBeUndefined()
    expect(normalizeFeishuExternalKey('a/b')).toBeUndefined()
    expect(normalizeFeishuExternalKey('a\\b')).toBeUndefined()
    expect(normalizeFeishuExternalKey('a\u0001b')).toBeUndefined()
    expect(normalizeFeishuExternalKey('x'.repeat(513))).toBeUndefined()
  })
})

describe('FeishuMedia —— 类型映射与资源解析', () => {
  it('resolveFeishuMediaKind 映射(openclaw 等价)', () => {
    expect(resolveFeishuMediaKind('image')).toBe('image')
    expect(resolveFeishuMediaKind('file')).toBe('document')
    expect(resolveFeishuMediaKind('audio')).toBe('audio')
    expect(resolveFeishuMediaKind('video')).toBe('video')
    expect(resolveFeishuMediaKind('media')).toBe('video')
    expect(resolveFeishuMediaKind('sticker')).toBe('document')
  })

  it('parseFeishuMediaResource 类型化键选取 + file_name trim', () => {
    expect(parseFeishuMediaResource(JSON.stringify({ image_key: 'img_1' }), 'image')).toEqual({ key: 'img_1' })
    expect(parseFeishuMediaResource(JSON.stringify({ file_key: 'file_1', image_key: 'img_1' }), 'video')).toEqual({ key: 'file_1' })
    expect(parseFeishuMediaResource(JSON.stringify({ image_key: 'img_1' }), 'media')).toEqual({ key: 'img_1' })
    expect(parseFeishuMediaResource(JSON.stringify({ image_key: 'img_1', file_key: 'file_1' }), 'file')).toEqual({ key: 'file_1' })
    expect(parseFeishuMediaResource(JSON.stringify({ image_key: 'img_1' }), 'file')).toEqual({})
    expect(parseFeishuMediaResource(JSON.stringify({ file_key: 'file_1', file_name: '  a.pdf  ' }), 'file')).toEqual({ key: 'file_1', fileName: 'a.pdf' })
  })

  it('parseFeishuMediaResource 失败形态 → {}(坏 JSON / 非对象 / 键守卫拒绝)', () => {
    expect(parseFeishuMediaResource('{broken', 'image')).toEqual({})
    expect(parseFeishuMediaResource('[1,2]', 'image')).toEqual({})
    expect(parseFeishuMediaResource('"str"', 'image')).toEqual({})
    expect(parseFeishuMediaResource(JSON.stringify({ image_key: '../evil' }), 'image')).toEqual({})
  })
})

describe('FeishuMedia —— Content-Disposition 文件名解码', () => {
  it('filename* UTF-8 优先', () => {
    expect(decodeContentDispositionFileName('attachment; filename*=UTF-8\'\'%E6%8A%A5%E5%91%8A.pdf')).toBe('报告.pdf')
  })

  it('quoted filename + 转义反转义', () => {
    expect(decodeContentDispositionFileName('attachment; filename="a.pdf"')).toBe('a.pdf')
    const backslash = String.fromCharCode(92)
    expect(decodeContentDispositionFileName('attachment; filename="a' + backslash + '"b.pdf"')).toBe('a"b.pdf')
  })

  it('plain filename(无引号无分号)', () => {
    expect(decodeContentDispositionFileName('attachment; filename=a.pdf')).toBe('a.pdf')
  })

  it('latin1 → UTF-8 东亚恢复; 非东亚 → 原样', () => {
    const latin1 = Buffer.from([0xE6, 0x8A, 0xA5, 0xE5, 0x91, 0x8A]).toString('latin1')
    expect(recoverUtf8FileNameFromLatin1Header(latin1)).toBe('报告')
    expect(recoverUtf8FileNameFromLatin1Header('plain.pdf')).toBe('plain.pdf')
    expect(decodeContentDispositionFileName('attachment; filename=' + latin1)).toBe('报告')
  })

  it('无 filename 参数 → undefined; filename* 非法 percent → catch 分支返原值', () => {
    expect(decodeContentDispositionFileName('attachment')).toBeUndefined()
    expect(decodeContentDispositionFileName('attachment; filename*=UTF-8\'\'%E6')).toBe('%E6')
  })
})

describe('FeishuMedia —— 响应头读取', () => {
  it('大小写不敏感 + 数组首个非空 + 缺位', () => {
    expect(readHeaderValue({ 'Content-Type': 'image/png' }, 'content-type')).toBe('image/png')
    expect(readHeaderValue({ 'content-disposition': ['', '  a.pdf  '] }, 'content-disposition')).toBe('a.pdf')
    expect(readHeaderValue(undefined, 'content-type')).toBeUndefined()
    expect(readHeaderValue({ other: 'x' }, 'content-type')).toBeUndefined()
  })
})

describe('FeishuMedia —— 下载编排(可注入传输接缝)', () => {
  const MAX = 1024

  it('成功: bytes + contentType + disposition 文件名 + fetcher 参数', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      headers: { 'content-type': 'image/png', 'content-disposition': 'attachment; filename="x.png"' },
      bytes: Buffer.from('png-bytes'),
    })
    const result = await downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'img_1', type: 'image', maxBytes: MAX })
    expect(result.bytes.toString()).toBe('png-bytes')
    expect(result.contentType).toBe('image/png')
    expect(result.fileName).toBe('x.png')
    expect(fetcher).toHaveBeenCalledWith({ messageId: 'om_1', fileKey: 'img_1', type: 'image' })
  })

  it('originalFilename latin1 恢复回落', async () => {
    const latin1 = Buffer.from([0xE6, 0x8A, 0xA5]).toString('latin1')
    const fetcher = vi.fn().mockResolvedValue({ bytes: Buffer.from('x') })
    const result = await downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'file_1', type: 'file', maxBytes: MAX, originalFilename: latin1 })
    expect(result.fileName).toBe('报')
  })

  it('maxBytes 超限 → 抛', async () => {
    const fetcher = vi.fn().mockResolvedValue({ bytes: Buffer.alloc(MAX + 1) })
    await expect(downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'img_1', type: 'image', maxBytes: MAX })).rejects.toThrow(/byte limit/)
  })

  it('无效 file_key(守卫拒绝) → 抛 invalid file_key(fetcher 不调用)', async () => {
    const fetcher = vi.fn()
    await expect(downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: '../evil', type: 'image', maxBytes: MAX })).rejects.toThrow(/invalid file_key/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('502 重试: type file → media 成功(fetcher 两次)', async () => {
    const error502 = Object.assign(new Error('bad gateway'), { status: 502 })
    const fetcher = vi.fn()
      .mockRejectedValueOnce(error502)
      .mockResolvedValueOnce({ headers: { 'content-type': 'video/mp4' }, bytes: Buffer.from('mp4') })
    const result = await downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'file_1', type: 'file', maxBytes: MAX })
    expect(result.contentType).toBe('video/mp4')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][0]).toMatchObject({ type: 'media' })
  })

  it('502 重试也失败 → 抛原错误; type image 502 → 不重试', async () => {
    const first = Object.assign(new Error('first'), { status: 502 })
    const second = Object.assign(new Error('second'), { status: 500 })
    const fetcher = vi.fn().mockRejectedValueOnce(first).mockRejectedValueOnce(second)
    await expect(downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'file_1', type: 'file', maxBytes: MAX })).rejects.toBe(first)
    const imageErr = Object.assign(new Error('img 502'), { status: 502 })
    const fetcher2 = vi.fn().mockRejectedValue(imageErr)
    await expect(downloadFeishuMessageResource({ fetcher: fetcher2, messageId: 'om_1', fileKey: 'img_1', type: 'image', maxBytes: MAX })).rejects.toBe(imageErr)
    expect(fetcher2).toHaveBeenCalledTimes(1)
  })

  it('error.response.status 形态亦识别(openclaw readHttpStatusFromError 等价)', async () => {
    const err = Object.assign(new Error('nested'), { response: { status: 502 } })
    const fetcher = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce({ bytes: Buffer.from('ok') })
    const result = await downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'file_1', type: 'file', maxBytes: MAX })
    expect(result.bytes.toString()).toBe('ok')
  })

  it('无效载荷(非 Buffer) → 抛', async () => {
    const fetcher = vi.fn().mockResolvedValue({ bytes: 'not-buffer' })
    await expect(downloadFeishuMessageResource({ fetcher, messageId: 'om_1', fileKey: 'img_1', type: 'image', maxBytes: MAX })).rejects.toThrow(/invalid payload/)
  })
})

describe('FeishuMedia —— 资源清单与媒体事实', () => {
  it('FEISHU_MEDIA_HTTP_TIMEOUT_MS 与 openclaw 一致', () => {
    expect(FEISHU_MEDIA_HTTP_TIMEOUT_MS).toBe(120_000)
  })

  it('非媒体类型 → 空清单', () => {
    expect(collectFeishuMediaResources('sticker', '{}')).toEqual([])
    expect(resolveFeishuMediaKeyFacts('sticker', '{}')).toEqual([])
  })

  it('直连媒体类型 → 键事实; 坏 content → [{kind}] 诚实降级(无键)', () => {
    expect(resolveFeishuMediaKeyFacts('image', JSON.stringify({ image_key: 'img_1' }))).toEqual([{ kind: 'image', key: 'img_1' }])
    expect(resolveFeishuMediaKeyFacts('image', '{broken')).toEqual([{ kind: 'image' }])
    expect(resolveFeishuMediaKeyFacts('file', JSON.stringify({ file_key: 'file_1', file_name: 'a.pdf' }))).toEqual([{ kind: 'document', key: 'file_1', fileName: 'a.pdf' }])
  })

  it('post 内嵌附件: kind:key 去重 + kind 映射(image→image / top-level→document / 内嵌文件→video)', () => {
    const content = JSON.stringify({
      title: 'T',
      content: [[
        { tag: 'img', image_key: 'img_1' },
        { tag: 'img', image_key: 'img_1' },
        { tag: 'media', file_key: 'file_1', file_name: 'v.mp4' },
      ]],
      files: [
        { file_key: 'file_top', file_name: 'top.pdf' },
        { file_key: 'file_1' },
        { file_key: 'folder_1', is_folder: true },
      ],
    })
    const facts = resolveFeishuMediaKeyFacts('post', content)
    expect(facts).toEqual([
      { kind: 'image', key: 'img_1' },
      { kind: 'video', key: 'file_1', fileName: 'v.mp4' },
      { kind: 'document', key: 'file_top', fileName: 'top.pdf' },
    ])
  })

  it('post 无附件 → 空清单', () => {
    expect(resolveFeishuMediaKeyFacts('post', JSON.stringify({ title: 'T', content: [[{ tag: 'text', text: 'x' }]] }))).toEqual([])
  })

  it('resolveFeishuMediaFacts: 无 download → 键事实', async () => {
    const facts = await resolveFeishuMediaFacts({ messageType: 'image', content: JSON.stringify({ image_key: 'img_1' }) })
    expect(facts).toEqual([{ kind: 'image', key: 'img_1' }])
  })

  it('resolveFeishuMediaFacts: 下载成功 → path + contentType', async () => {
    const fetcher = vi.fn().mockResolvedValue({ headers: { 'content-type': 'image/png' }, bytes: Buffer.from('png') })
    const save = vi.fn().mockReturnValue('/media/img_1.png')
    const facts = await resolveFeishuMediaFacts({
      messageType: 'image',
      content: JSON.stringify({ image_key: 'img_1' }),
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([{ kind: 'image', key: 'img_1', path: '/media/img_1.png', contentType: 'image/png' }])
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('resolveFeishuMediaFacts: 下载失败 → 键事实保留(openclaw 保留 kind 纪律 + key 更信息量)', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('network'))
    const save = vi.fn()
    const facts = await resolveFeishuMediaFacts({
      messageType: 'image',
      content: JSON.stringify({ image_key: 'img_1' }),
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([{ kind: 'image', key: 'img_1' }])
    expect(save).not.toHaveBeenCalled()
  })

  it('resolveFeishuMediaFacts: 无键项不下载(fetcher 不调用)', async () => {
    const fetcher = vi.fn()
    const save = vi.fn()
    const facts = await resolveFeishuMediaFacts({
      messageType: 'image',
      content: '{broken',
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([{ kind: 'image' }])
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('inc-322: resolveFeishuMediaFactsFromKeys —— facts 基下载编排(FeishuInboundMediaStore 真实接线面)', () => {
  it('type 推导: kind image → image; document/audio/video → file', async () => {
    const fetcher = vi.fn().mockResolvedValue({ bytes: Buffer.from('x'), headers: {} })
    const save = vi.fn().mockReturnValue('/tmp/p')
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [
        { kind: 'image', key: 'img_1' },
        { kind: 'document', key: 'file_1' },
        { kind: 'audio', key: 'aud_1' },
        { kind: 'video', key: 'vid_1' },
      ],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(fetcher.mock.calls.map((call) => call[0].type)).toEqual(['image', 'file', 'file', 'file'])
    expect(facts.map((f) => f.path)).toEqual(['/tmp/p', '/tmp/p', '/tmp/p', '/tmp/p'])
  })

  it('成功 → path + contentType; 键事实原样保留', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      bytes: Buffer.from('abc'),
      headers: { 'content-type': 'image/png' },
    })
    const save = vi.fn().mockResolvedValue('C:/media/om_1/1-a.png')
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [{ kind: 'image', key: 'img_1', fileName: 'a.png' }],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([
      { kind: 'image', key: 'img_1', fileName: 'a.png', path: 'C:/media/om_1/1-a.png', contentType: 'image/png' },
    ])
    expect(fetcher).toHaveBeenCalledWith({ messageId: 'om_1', fileKey: 'img_1', type: 'image' })
  })

  it('fetch 失败 → 事实原样保留(逐资源降级纪律)', async () => {
    const fetcher = vi.fn().mockRejectedValue(Object.assign(new Error('HTTP 500'), { status: 500 }))
    const save = vi.fn()
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [{ kind: 'document', key: 'file_1' }],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([{ kind: 'document', key: 'file_1' }])
    expect(save).not.toHaveBeenCalled()
  })

  it('save 失败 → 事实原样保留', async () => {
    const fetcher = vi.fn().mockResolvedValue({ bytes: Buffer.from('abc'), headers: {} })
    const save = vi.fn().mockRejectedValue(new Error('disk'))
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [{ kind: 'image', key: 'img_1' }],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(facts).toEqual([{ kind: 'image', key: 'img_1' }])
  })

  it('无键事实 → 原样保留不触发下载', async () => {
    const fetcher = vi.fn()
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [{ kind: 'image' }],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save: vi.fn() },
    })
    expect(facts).toEqual([{ kind: 'image' }])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('502 重试纪律随 facts 编排生效(file 端点 → media 端点)', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 502'), { status: 502 }))
      .mockResolvedValueOnce({ bytes: Buffer.from('abc'), headers: { 'content-type': 'video/mp4' } })
    const save = vi.fn().mockReturnValue('/tmp/v')
    const facts = await resolveFeishuMediaFactsFromKeys({
      facts: [{ kind: 'video', key: 'vid_1' }],
      download: { fetcher, messageId: 'om_1', maxBytes: 1024, save },
    })
    expect(fetcher.mock.calls.map((call) => call[0].type)).toEqual(['file', 'media'])
    expect(facts[0].path).toBe('/tmp/v')
  })
})
