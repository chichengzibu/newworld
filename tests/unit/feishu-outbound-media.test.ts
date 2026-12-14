import { describe, it, expect } from 'vitest'
import {
  resolveOutboundMediaKind,
  FEISHU_MAX_IMAGE_UPLOAD_BYTES,
  FEISHU_TRANSCODABLE_AUDIO_EXTS,
  FEISHU_VOICE_FILE_NAME,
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
      ['a.mp3', 'mp3'], ['a.opus', 'opus'], ['a.ogg', 'opus'],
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

describe('inc-339: 容器嗅探与转码白名单(openclaw media-runtime 融合)', () => {
  function synthOggOpusBuffer(): Buffer {
    const buffer = Buffer.alloc(28 + 24)
    buffer.write('OggS', 0, 4, 'latin1')
    buffer[26] = 1
    buffer.write('OpusHead', 28, 8, 'latin1')
    return buffer
  }

  it('原生 ogg/opus 头部缓冲 → audio + opus(恒走语音气泡, 无需门控)', () => {
    expect(resolveOutboundMediaKind({ fileName: 'voice.bin', buffer: synthOggOpusBuffer() })).toEqual({
      msgType: 'audio',
      fileType: 'opus',
    })
  })

  it('扩展名图片白名单先行(inc-325 契约保留): .png 带缓冲仍 image', () => {
    expect(resolveOutboundMediaKind({ fileName: 'a.png', buffer: synthOggOpusBuffer() }).msgType).toBe('image')
  })

  it('非 ogg 缓冲 → 不走 audio(诚实退化既有映射不变)', () => {
    expect(resolveOutboundMediaKind({ fileName: 'a.mp3', buffer: Buffer.from('ID3') }).msgType).toBe('file')
    expect(resolveOutboundMediaKind({ fileName: 'a.mp3' })).toEqual({ msgType: 'file', fileType: 'mp3' })
  })

  it('转码白名单 12 项与语音文件名钉死(openclaw 逐项等价)', () => {
    expect(FEISHU_TRANSCODABLE_AUDIO_EXTS.size).toBe(12)
    expect([...FEISHU_TRANSCODABLE_AUDIO_EXTS].sort()).toEqual([
      '.aac', '.aiff', '.alac', '.amr', '.caf', '.flac',
      '.m4a', '.mp3', '.oga', '.wav', '.webm', '.wma',
    ].sort())
    expect(FEISHU_VOICE_FILE_NAME).toBe('voice.ogg')
  })
})

describe('inc-340: 视频路由 → media(openclaw resolveFeishuOutboundMediaKind video 分支等价)', () => {
  it('.mp4/.mov/.avi 扩展名 → media + mp4', () => {
    for (const name of ['a.mp4', 'b.mov', 'c.avi']) {
      const kind = resolveOutboundMediaKind({ fileName: name })
      expect(kind.msgType, name).toBe('media')
      expect(kind.fileType, name).toBe('mp4')
    }
  })

  it('video mime(mp4/quicktime/x-msvideo) → media + mp4', () => {
    for (const contentType of ['video/mp4', 'video/quicktime', 'video/x-msvideo']) {
      expect(resolveOutboundMediaKind({ fileName: 'x', contentType })).toEqual({
        msgType: 'media',
        fileType: 'mp4',
      })
    }
  })

  it('非视频 mime 不误入 media(openclaw 口径诚实)', () => {
    expect(resolveOutboundMediaKind({ fileName: 'x', contentType: 'video/avi' }).msgType).toBe('file')
    expect(resolveOutboundMediaKind({ fileName: 'a.txt' }).msgType).toBe('file')
  })
})
