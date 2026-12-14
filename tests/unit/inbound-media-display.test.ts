import { describe, it, expect } from 'vitest'
import {
  mediaKindLabel,
  mediaFactLabel,
  mediaFactState,
  canInlinePreview,
  describeInboundMediaFacts,
  summarizeInboundMedia,
} from '../../src/utils/inboundMediaDisplay'

/**
 * inc-323: 入站媒体展示映射单元测试 —— 内容列摘要 + chip 面板事实推导。
 * 对标 openclaw UI 附件消费面取证(.tmp-build-logs/inc323-openclaw-ui-*): 缺位不编造,
 * 摘要与状态由事实推导。
 */
describe('inc-290 同族: inboundMediaDisplay 纯函数', () => {
  it('mediaKindLabel: 四态中文标签 + 未知回落 资源', () => {
    expect(mediaKindLabel('image')).toBe('图片')
    expect(mediaKindLabel('document')).toBe('文件')
    expect(mediaKindLabel('audio')).toBe('语音')
    expect(mediaKindLabel('video')).toBe('视频')
    expect(mediaKindLabel('whatever')).toBe('资源')
    expect(mediaKindLabel(undefined)).toBe('资源')
  })

  it('mediaFactLabel: fileName trim 优先 → key 回落 → 未知资源', () => {
    expect(mediaFactLabel({ fileName: ' photo.png ', key: 'img_1' })).toBe('photo.png')
    expect(mediaFactLabel({ fileName: '  ', key: ' img_1 ' })).toBe('img_1')
    expect(mediaFactLabel({})).toBe('未知资源')
  })

  it('mediaFactState: path 有值 已下载, 否则 待下载', () => {
    expect(mediaFactState({ path: '/tmp/a.png' })).toBe('已下载')
    expect(mediaFactState({ path: '  ' })).toBe('待下载')
    expect(mediaFactState({})).toBe('待下载')
  })

  it('canInlinePreview: 仅图片且有本地文件', () => {
    expect(canInlinePreview({ kind: 'image', path: '/tmp/a.png' })).toBe(true)
    expect(canInlinePreview({ kind: 'document', path: '/tmp/a.pdf' })).toBe(false)
    expect(canInlinePreview({ kind: 'image' })).toBe(false)
    expect(canInlinePreview({ kind: 'image', path: ' ' })).toBe(false)
  })

  it('describeInboundMediaFacts: 非数组 → []; 非对象项跳过', () => {
    expect(describeInboundMediaFacts(undefined)).toEqual([])
    expect(describeInboundMediaFacts('media')).toEqual([])
    expect(describeInboundMediaFacts([null, 3, 'x'])).toEqual([])
  })

  it('describeInboundMediaFacts: 事实 → 描述符(kind/label/state/canPreview/path/fileName)', () => {
    const views = describeInboundMediaFacts([
      { kind: 'image', fileName: 'a.png', path: '/tmp/a.png', contentType: 'image/png' },
      { kind: 'audio', key: 'aud_1' },
    ])
    expect(views).toHaveLength(2)
    expect(views[0]).toEqual({ kind: 'image', label: 'a.png', state: '已下载', canPreview: true, path: '/tmp/a.png', fileName: 'a.png' })
    expect(views[1]).toEqual({ kind: 'audio', label: 'aud_1', state: '待下载', canPreview: false, path: undefined, fileName: undefined })
  })

  it('describeInboundMediaFacts: 空白 path/fileName 诚实缺位(undefined)', () => {
    const views = describeInboundMediaFacts([{ kind: 'image', fileName: '  ', path: '  ' }])
    expect(views[0].path).toBeUndefined()
    expect(views[0].fileName).toBeUndefined()
    expect(views[0].canPreview).toBe(false)
  })

  it('summarizeInboundMedia: 空 → 空串; 计数 + 已下载数', () => {
    expect(summarizeInboundMedia([])).toBe('')
    expect(summarizeInboundMedia(undefined)).toBe('')
    const views = describeInboundMediaFacts([
      { kind: 'image', path: '/tmp/a.png' },
      { kind: 'document' },
    ])
    expect(summarizeInboundMedia(views)).toBe('2 项媒体(已下载 1)')
    expect(summarizeInboundMedia(describeInboundMediaFacts([{ kind: 'image' }]))).toBe('1 项媒体')
  })
})
