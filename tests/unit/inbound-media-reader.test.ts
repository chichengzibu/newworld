import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  readInboundMediaFile,
  resolveInboundMediaPath,
  mimeFromInboundMediaPath,
  INBOUND_MEDIA_INLINE_MAX_BYTES,
} from '../../electron/channel/InboundMediaReader'

/**
 * inc-323: 入站媒体内联预览读取单元测试 —— 根守卫 / 扩展名白名单 / 尺寸上限 / dataUrl 形态。
 * 对标 openclaw UI 附件面取证(.tmp-build-logs/inc323-openclaw-ui-attachment-payload-store.ts):
 * 附件读取守卫纪律(尺寸上限 + 类型守卫), 本方以根守卫防任意文件读取为主安全面。
 */
describe('inc-323: readInboundMediaFile 根守卫与白名单', () => {
  let root = ''

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc323-'))
  })

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('根内 png → success + data:image/png;base64 dataUrl + size', async () => {
    const file = path.join(root, 'photo.png')
    const bytes = Buffer.from('fake-png-bytes')
    await writeFile(file, bytes)
    const r = await readInboundMediaFile({ root, filePath: file })
    expect(r.success).toBe(true)
    if (!r.success) return
    expect(r.data.mime).toBe('image/png')
    expect(r.data.size).toBe(bytes.length)
    expect(r.data.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(Buffer.from(r.data.dataUrl.slice('data:image/png;base64,'.length), 'base64').equals(bytes)).toBe(true)
  })

  it('根外路径拒绝(防任意文件读取)', async () => {
    const r = await readInboundMediaFile({ root, filePath: path.join(os.tmpdir(), 'outside.png') })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error).toContain('outside')
  })

  it('.. 穿越拒绝(解析后落在根外)', async () => {
    const r = await readInboundMediaFile({ root, filePath: path.join(root, '..', 'escape.png') })
    expect(r.success).toBe(false)
  })

  it('空路径拒绝', async () => {
    const r = await readInboundMediaFile({ root, filePath: '   ' })
    expect(r.success).toBe(false)
  })

  it('svg 不内联(脚本面, 白名单外拒绝)', async () => {
    const file = path.join(root, 'vector.svg')
    await writeFile(file, '<svg></svg>')
    const r = await readInboundMediaFile({ root, filePath: file })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error).toContain('unsupported')
  })

  it('无扩展名 / 非图片扩展名拒绝', async () => {
    const noExt = path.join(root, 'blob')
    await writeFile(noExt, 'x')
    expect((await readInboundMediaFile({ root, filePath: noExt })).success).toBe(false)
    const exe = path.join(root, 'tool.exe')
    await writeFile(exe, 'x')
    expect((await readInboundMediaFile({ root, filePath: exe })).success).toBe(false)
  })

  it('目录拒绝(not a regular file)', async () => {
    const dir = path.join(root, 'subdir.png')
    await mkdir(dir)
    const r = await readInboundMediaFile({ root, filePath: dir })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error).toContain('regular file')
  })

  it('缺文件拒绝(不可读, 不抛)', async () => {
    const r = await readInboundMediaFile({ root, filePath: path.join(root, 'missing.png') })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error).toContain('not readable')
  })

  it('超过 5MB 上限拒绝', async () => {
    const file = path.join(root, 'huge.webp')
    await writeFile(file, Buffer.alloc(INBOUND_MEDIA_INLINE_MAX_BYTES + 1))
    const r = await readInboundMediaFile({ root, filePath: file })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error).toContain('size limit')
  })

  it('mimeFromInboundMediaPath: 大小写不敏感 + 白名单外 undefined', () => {
    expect(mimeFromInboundMediaPath('a.PNG')).toBe('image/png')
    expect(mimeFromInboundMediaPath('a.JpEg')).toBe('image/jpeg')
    expect(mimeFromInboundMediaPath('a.svg')).toBeUndefined()
    expect(mimeFromInboundMediaPath('a')).toBeUndefined()
  })

  it('resolveInboundMediaPath: 根内通过 / 根外 undefined / 根自身通过', () => {
    expect(resolveInboundMediaPath(root, path.join(root, 'a.png'))).toBe(path.resolve(path.join(root, 'a.png')))
    expect(resolveInboundMediaPath(root, root)).toBe(path.resolve(root))
    expect(resolveInboundMediaPath(root, path.join(os.tmpdir(), 'x.png'))).toBeUndefined()
  })
})
