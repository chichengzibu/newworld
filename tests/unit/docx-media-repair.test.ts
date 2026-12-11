// @vitest-environment node
/**
 * docxMediaRepair 单元测试（inc-101）
 * ═══════════════════════════════════════════════════════════════
 * 这个文件守的是什么：docx GIF 媒体部件的最小后处理——
 *   · 只改名为真实 GIF 魔数的部件，PNG/JPEG 部件不动；
 *   · rels 引用与 [Content_Types].xml Default 同步、恰好一次；
 *   · 包内无 GIF 部件时原样返回入参 buffer（逐字节一致、不重压缩）；
 *   · 改名冲突、目标已存在、缺 </Types> 失败关闭抛错。
 * 端到端（真实 Packer 产出 → 修复 → 包结构与关系可解析）由
 * office-artifact-image.test.ts IA12 守护。
 */
import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { repairDocxGifMedia } from '../../electron/agent/artifacts/docxMediaRepair'
import { createTestGif, createTestPng } from './mediaFixtures'

const PNG = createTestPng(8, 8)
const GIF = createTestGif(8, 8)

const CT_BASE = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="png" ContentType="image/png"/>' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>'

function relsXml(targets: string[]): string {
  const items = targets
    .map((t, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${t}"/>`)
    .join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + items + '</Relationships>'
}

async function buildZip(files: Record<string, Buffer | string>): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('repairDocxGifMedia', () => {
  it('DR1 混合媒体包：只改 GIF 魔数部件，rels 与 content type 同步，PNG 部件不动', async () => {
    const input = await buildZip({
      '[Content_Types].xml': CT_BASE,
      'word/document.xml': '<w:document/>',
      'word/_rels/document.xml.rels': relsXml(['media/a.png', 'media/b.png']),
      'word/media/a.png': PNG,
      'word/media/b.png': GIF, // 模拟 docx 8.5 的「.png 名字 + GIF 内容」
    })
    const result = await repairDocxGifMedia(input)
    expect(result.renamed).toEqual([{ from: 'word/media/b.png', to: 'word/media/b.gif' }])
    const zip = await JSZip.loadAsync(result.buffer)
    const finalNames = Object.keys(zip.files)
    expect(finalNames).toContain('word/media/b.gif')
    expect(finalNames).not.toContain('word/media/b.png')
    expect(finalNames).toContain('word/media/a.png')
    expect((await zip.file('word/media/b.gif')!.async('nodebuffer')).equals(GIF)).toBe(true)
    expect((await zip.file('word/media/a.png')!.async('nodebuffer')).equals(PNG)).toBe(true)
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string')
    expect(rels).toContain('Target="media/b.gif"')
    expect(rels).toContain('Target="media/a.png"')
    expect(rels).not.toContain('media/b.png')
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct.split('Extension="gif"').length - 1).toBe(1)
    expect(ct).toContain('image/gif')
  })

  it('DR2 无 GIF 部件包：原样返回入参 buffer（逐字节一致、不重压缩）', async () => {
    const input = await buildZip({
      '[Content_Types].xml': CT_BASE,
      'word/_rels/document.xml.rels': relsXml(['media/a.png']),
      'word/media/a.png': PNG,
    })
    const result = await repairDocxGifMedia(input)
    expect(result.renamed).toEqual([])
    expect(result.buffer).toBe(input)
  })

  it('DR3 content types 已有 gif Default：不重复插入', async () => {
    const ct = CT_BASE.replace('<Default Extension="rels"', '<Default Extension="gif" ContentType="image/gif"/><Default Extension="rels"')
    const input = await buildZip({
      '[Content_Types].xml': ct,
      'word/_rels/document.xml.rels': relsXml(['media/a.png']),
      'word/media/a.png': GIF,
    })
    const result = await repairDocxGifMedia(input)
    const zip = await JSZip.loadAsync(result.buffer)
    const out = await zip.file('[Content_Types].xml')!.async('string')
    expect(out.split('Extension="gif"').length - 1).toBe(1)
    expect(Object.keys(zip.files)).toContain('word/media/a.gif')
  })

  it('DR4 [Content_Types].xml 缺 </Types>：失败关闭抛错', async () => {
    const input = await buildZip({
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      'word/_rels/document.xml.rels': relsXml(['media/a.png']),
      'word/media/a.png': GIF,
    })
    await expect(repairDocxGifMedia(input)).rejects.toThrow(/无法声明 image\/gif/)
  })

  it('DR5 改名目标部件已存在：失败关闭，不覆盖真实部件', async () => {
    const input = await buildZip({
      '[Content_Types].xml': CT_BASE,
      'word/_rels/document.xml.rels': relsXml(['media/a.png', 'media/a.gif']),
      'word/media/a.png': GIF,
      'word/media/a.gif': PNG,
    })
    await expect(repairDocxGifMedia(input)).rejects.toThrow(/已存在/)
  })

  it('DR6 GIF87a 魔数同样识别改名', async () => {
    const gif87 = Buffer.concat([Buffer.from('GIF87a', 'ascii'), GIF.subarray(6)])
    const input = await buildZip({
      '[Content_Types].xml': CT_BASE,
      'word/_rels/document.xml.rels': relsXml(['media/a.png']),
      'word/media/a.png': gif87,
    })
    const result = await repairDocxGifMedia(input)
    const zip = await JSZip.loadAsync(result.buffer)
    expect(Object.keys(zip.files)).toContain('word/media/a.gif')
    expect((await zip.file('word/media/a.gif')!.async('nodebuffer')).equals(gif87)).toBe(true)
  })
})
