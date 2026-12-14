import { describe, it, expect, beforeEach } from 'vitest'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  resolveAttachAllowedRoots,
  isPathWithinRoots,
  createAttachDelivery,
  ATTACH_MAX_PER_MESSAGE,
} from '../../electron/channel/AttachDelivery'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import type { UploadArgs } from '../../electron/channel/FileTransferManager'

/**
 * inc-326: 附件投递编排单元测试 —— 根守卫 / 平台映射 / 封顶 / 失败诚实回报。
 * openclaw 出站媒体按通道族分派纪律等价。
 */
beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
})

describe('inc-326: 允许根与根守卫', () => {
  it('resolveAttachAllowedRoots: 主根恒在列 + 配置扩展 + 非字符串丢弃', () => {
    const roots = resolveAttachAllowedRoots('/primary', { attachAllowedRoots: ['/extra', 42, '  ', '/another'] })
    expect(roots).toEqual([path.resolve('/primary'), path.resolve('/extra'), path.resolve('/another')])
  })

  it('resolveAttachAllowedRoots: 配置缺位 → 仅主根', () => {
    expect(resolveAttachAllowedRoots('/primary', undefined)).toEqual([path.resolve('/primary')])
    expect(resolveAttachAllowedRoots('/primary', {})).toEqual([path.resolve('/primary')])
  })

  it('isPathWithinRoots: 根内/等于根通过; 根外/同前缀目录/空拒绝', () => {
    const roots = [path.resolve('/data/media')]
    expect(isPathWithinRoots('/data/media/a.png', roots)).toBe(true)
    expect(isPathWithinRoots('/data/media', roots)).toBe(true)
    expect(isPathWithinRoots('/data/other/a.png', roots)).toBe(false)
    expect(isPathWithinRoots('/data/media-evil/a.png', roots)).toBe(false)
    expect(isPathWithinRoots('  ', roots)).toBe(false)
  })
})

describe('inc-326: createAttachDelivery 投递编排', () => {
  const okResult = { ok: true, platform: 'im-feishu' as const, durationMs: 1, fileSize: 1, stub: false }

  it('根内路径 → 平台映射上传(im-lark → im-feishu)+ apiBaseUrl 透传', async () => {
    IMConfigStore.getInstance().set('im-lark', { appId: 'a', appSecret: 's', enabled: true, apiBaseUrl: 'https://open.larksuite.com' })
    const seen: UploadArgs[] = []
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async (args) => { seen.push(args); return { ...okResult, messageId: 'msg-1' } }
    })
    const outcomes = await delivery({
      channelKind: 'im-lark', channelId: 'im-lark', targetUserId: 'u1',
      paths: [path.join('/data/media', 'a.png')],
    })
    expect(outcomes).toEqual([{ path: path.join('/data/media', 'a.png'), ok: true, messageId: 'msg-1' }])
    expect(seen).toHaveLength(1)
    expect(seen[0].platform).toBe('im-feishu')
    expect(seen[0].apiBaseUrl).toBe('https://open.larksuite.com')
  })

  it('根外路径诚实丢弃(不触上传)', async () => {
    let called = 0
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: ['/etc/passwd'],
    })
    expect(outcomes[0]).toMatchObject({ ok: false, error: 'path is outside allowed roots' })
    expect(called).toBe(0)
  })

  it('无上传面通道(im-qq)诚实跳过不假装发送', async () => {
    const delivery = createAttachDelivery({ resolveRoot: () => '/data/media', upload: async () => okResult })
    const outcomes = await delivery({
      channelKind: 'im-qq', channelId: 'im-qq', targetUserId: 'u1',
      paths: ['/data/media/a.png'],
    })
    expect(outcomes[0]).toMatchObject({ ok: false })
  })

  it('张数封顶: 4 路径仅投递前 ' + ATTACH_MAX_PER_MESSAGE + ' 个', async () => {
    let called = 0
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    const paths = [1, 2, 3, 4].map((i) => path.join('/data/media', i + '.png'))
    const outcomes = await delivery({ channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1', paths })
    expect(called).toBe(ATTACH_MAX_PER_MESSAGE)
    expect(outcomes).toHaveLength(ATTACH_MAX_PER_MESSAGE)
  })

  it('上传抛错 → 诚实回报不抛; 上传失败 → ok:false + error', async () => {
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { throw new Error('boom') },
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: [path.join('/data/media', 'a.png')],
    })
    expect(outcomes[0]).toMatchObject({ ok: false })
    expect(outcomes[0].error).toContain('boom')
  })
})

describe('inc-341: 远程 URL 面(mediaUrl 透传)', () => {
  const okResult = { ok: true, platform: 'im-feishu' as const, durationMs: 1, fileSize: 1, stub: false }
  it('http/https URL → filePath 空串 + mediaUrl 透传(trim/保序)', async () => {
    const seen: UploadArgs[] = []
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async (args) => { seen.push(args); return { ...okResult, messageId: 'msg-9' } },
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: ['https://x.example/a.jpg', ' http://y.example/b.mp4 '],
    })
    expect(outcomes).toEqual([
      { path: 'https://x.example/a.jpg', ok: true, messageId: 'msg-9' },
      { path: ' http://y.example/b.mp4 ', ok: true, messageId: 'msg-9' },
    ])
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ platform: 'im-feishu', filePath: '', mediaUrl: 'https://x.example/a.jpg' })
    expect(seen[1].mediaUrl).toBe('http://y.example/b.mp4')
  })

  it('非 http 协议(ftp/file)→ 根守卫诚实拒绝, 不触上传', async () => {
    let called = 0
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: ['ftp://x.example/a.jpg', 'file:///etc/passwd'],
    })
    expect(outcomes.every((o) => o.ok === false && o.error === 'path is outside allowed roots')).toBe(true)
    expect(called).toBe(0)
  })

  it('本地+远程混合 → 本地走 filePath 解析, 远程走 mediaUrl(apiBaseUrl 透传)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { appId: 'a', appSecret: 's', enabled: true, apiBaseUrl: 'https://open.feishu.cn' })
    const seen: UploadArgs[] = []
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async (args) => { seen.push(args); return okResult },
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: [path.join('/data/media', 'a.png'), 'https://x.example/b.jpg'],
    })
    expect(outcomes.every((o) => o.ok)).toBe(true)
    expect(seen[0].filePath).toBe(path.resolve(path.join('/data/media', 'a.png')))
    expect(seen[0].mediaUrl).toBeUndefined()
    expect(seen[1].filePath).toBe('')
    expect(seen[1].mediaUrl).toBe('https://x.example/b.jpg')
    expect(seen[1].apiBaseUrl).toBe('https://open.feishu.cn')
  })

  it('远程 URL 上传失败 → ok:false + error 透传', async () => {
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => ({ ...okResult, ok: false, error: 'remote media HTTP 404' }),
    })
    const outcomes = await delivery({
      channelKind: 'im-feishu', channelId: 'im-feishu', targetUserId: 'u1',
      paths: ['https://x.example/gone.jpg'],
    })
    expect(outcomes[0]).toMatchObject({ ok: false, error: 'remote media HTTP 404' })
  })
})
