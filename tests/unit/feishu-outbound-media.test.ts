import { describe, it, expect } from 'vitest'
import {
  resolveOutboundMediaKind,
  FEISHU_MAX_IMAGE_UPLOAD_BYTES,
} from '../../electron/channel/FeishuOutboundMedia'

/**
 * inc-325: 飞书出站媒体种类路由单元测试 —— openclaw sendMediaFeishu 路由纪律等价。
 * 取证: .tmp-build-logs/inc321-openclaw-feishu-media.ts(resolveFeishuOutboundMediaKind + 10MB 图片上限)。
 */
describe('inc-325: resolveOutboundMediaKind', () => {
  it('栅格图片扩展名 → image(白名单全量 + 大小写不敏感)', () => {
    for (const name of ['a.png', 'b.jpg', 'c.jpeg', 'd.gif', 'e.webp', 'f.bmp', 'g.ico', 'h.tiff', 'i.tif']) {
      expect(resolveOutboundMediaKind({ fileName: name }).msgType, name).toBe('image')
    }
    expect(resolveOutboundMediaKind({ fileName: 'PHOTO.PNG' }).msgType).toBe('image')
  })

  it('svg 不内联(与 inc-323 入站白名单同口径)', () => {
    expect(resolveOutboundMediaKind({ fileName: 'vector.svg' })).toEqual({ msgType: 'file', fileType: 'stream' })
  })

  it('contentType image/* 兜底(扩展名缺位/未知); svg mime 除外; 大小写不敏感', () => {
    expect(resolveOutboundMediaKind({ fileName: 'blob', contentType: 'image/png' }).msgType).toBe('image')
    expect(resolveOutboundMediaKind({ fileName: 'x', contentType: 'IMAGE/JPEG' }).msgType).toBe('image')
    expect(resolveOutboundMediaKind({ fileName: 'x', contentType: 'image/svg+xml' })).toEqual({ msgType: 'file', fileType: 'stream' })
  })

  it('文档扩展名 → 飞书预览 file_type 映射', () => {
    const cases: Array<[string, string]> = [
      ['a.pdf', 'pdf'], ['a.doc', 'doc'], ['a.docx', 'doc'],
      ['a.xls', 'xls'], ['a.xlsx', 'xls'], ['a.ppt', 'ppt'], ['a.pptx', 'ppt'],
      ['a.mp4', 'mp4'], ['a.mp3', 'mp3'], ['a.opus', 'opus'], ['a.ogg', 'opus'],
    ]
    for (const [name, fileType] of cases) {
      const kind = resolveOutboundMediaKind({ fileName: name })
      expect(kind.msgType, name).toBe('file')
      expect(kind.fileType, name).toBe(fileType)
    }
  })

  it('未知扩展名/缺位 → file + stream 缺省', () => {
    expect(resolveOutboundMediaKind({ fileName: 'a.txt' })).toEqual({ msgType: 'file', fileType: 'stream' })
    expect(resolveOutboundMediaKind({})).toEqual({ msgType: 'file', fileType: 'stream' })
    expect(resolveOutboundMediaKind({ fileName: 42, contentType: 7 })).toEqual({ msgType: 'file', fileType: 'stream' })
  })

  it('图片上限常量钉死(10MB, openclaw 等价)', () => {
    expect(FEISHU_MAX_IMAGE_UPLOAD_BYTES).toBe(10 * 1024 * 1024)
  })
})
