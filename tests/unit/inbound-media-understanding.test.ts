import { describe, it, expect } from 'vitest'
import {
  describeInboundMediaFacts,
  collectInboundReplyImages,
  INBOUND_REPLY_IMAGE_MAX_COUNT,
} from '../../electron/channel/InboundMediaUnderstanding'

/**
 * inc-324: 入站媒体理解面单元测试 —— 事实行文本化 + 视觉图片采集。
 * 对标 openclaw agent-turn-attachments 取证(.tmp-build-logs/inc324-*):
 * 纯媒体消息照常分派; 图片 base64 直达; 非图片/读取失败诚实跳过。
 */
describe('inc-324: describeInboundMediaFacts 事实行', () => {
  it('空/非数组/全非对象 → 空串(诚实不编造)', () => {
    expect(describeInboundMediaFacts(undefined)).toBe('')
    expect(describeInboundMediaFacts('media')).toBe('')
    expect(describeInboundMediaFacts([])).toBe('')
    expect(describeInboundMediaFacts([null, 3, 'x'])).toBe('')
  })

  it('单事实 → [入站媒体] 种类 标签(状态)', () => {
    expect(describeInboundMediaFacts([{ kind: 'image', fileName: 'a.png', path: '/tmp/a.png' }]))
      .toBe('[入站媒体] 图片 a.png(已下载)')
    expect(describeInboundMediaFacts([{ kind: 'audio', key: 'aud_1' }]))
      .toBe('[入站媒体] 语音 aud_1(待下载)')
  })

  it('多事实 → / 连接; 未知种类回落 资源; 标签回落链 fileName → key → 未知资源', () => {
    expect(describeInboundMediaFacts([
      { kind: 'image', fileName: 'a.png' },
      { kind: 'video', key: 'vid_9' },
      { kind: 'weird' },
    ])).toBe('[入站媒体] 图片 a.png(待下载) / 视频 vid_9(待下载) / 资源 未知资源(待下载)')
  })

  it('空白 path 诚实视为待下载', () => {
    expect(describeInboundMediaFacts([{ kind: 'image', fileName: 'a.png', path: '  ' }]))
      .toBe('[入站媒体] 图片 a.png(待下载)')
  })
})

describe('inc-324: collectInboundReplyImages 视觉采集', () => {
  const okRead = async (p: { root: string; filePath: string }) => ({
    success: true as const,
    data: { dataUrl: 'data:image/png;base64,AAA', mime: 'image/png', size: 3 },
  })
  const failRead = async () => ({ success: false as const, error: 'nope' })

  it('root 缺位 → 空数组(根守卫必填, 不放任 cwd)', async () => {
    const r = await collectInboundReplyImages({ media: [{ kind: 'image', path: '/a.png' }], read: okRead })
    expect(r).toEqual([])
  })

  it('image + path → dataUrl 采集; 非图片/缺 path 诚实跳过', async () => {
    const r = await collectInboundReplyImages({
      root: '/root',
      read: okRead,
      media: [
        { kind: 'document', path: '/root/a.pdf' },
        { kind: 'image' },
        { kind: 'image', path: '  ' },
        { kind: 'image', path: '/root/a.png' },
      ],
    })
    expect(r).toEqual([{ dataUrl: 'data:image/png;base64,AAA' }])
  })

  it('读取失败诚实跳过(不抛不编造)', async () => {
    const r = await collectInboundReplyImages({
      root: '/root',
      read: failRead,
      media: [{ kind: 'image', path: '/root/a.png' }],
    })
    expect(r).toEqual([])
  })

  it('张数封顶: 缺省 2; 显式更大值仍封顶(防上下文爆炸)', async () => {
    expect(INBOUND_REPLY_IMAGE_MAX_COUNT).toBe(2)
    const media = [1, 2, 3].map((i) => ({ kind: 'image', path: '/root/' + i + '.png' }))
    expect(await collectInboundReplyImages({ root: '/root', read: okRead, media })).toHaveLength(2)
    expect(await collectInboundReplyImages({ root: '/root', read: okRead, media, maxCount: 9 })).toHaveLength(2)
    expect(await collectInboundReplyImages({ root: '/root', read: okRead, media, maxCount: 1 })).toHaveLength(1)
  })

  it('非数组 media / 非对象项 → 安全空结果', async () => {
    expect(await collectInboundReplyImages({ root: '/root', read: okRead, media: undefined })).toEqual([])
    expect(await collectInboundReplyImages({ root: '/root', read: okRead, media: [null, 3] })).toEqual([])
  })
})
