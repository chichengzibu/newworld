// @vitest-environment node
/**
 * 图片占位 → 真实成品回归(集成)。
 * 盯的是「图片真的落进 docx」与 fail-closed:
 *   - document 的 ![alt](src) → docx 包内真实媒体字节与源图一致
 *   - 等比缩放不变形;缺图/坏图/越界 → 整份失败,不落半成品
 *   - presentation 图片占位 → 真实嵌入(每页一张),表格同页时以表格为准,缺图整份失败
 *   - spreadsheet 图片列 → 真实嵌入(表头「图片」/image/img),空单元格跳过,缺图整份失败
 *   - GIF:三类成品均落真实 .gif 部件与 content type(document 经 inc-101 zip 后处理修复)
 *   - 批量套版 × 图片:逐份嵌入各自数据图;某条缺图只失败那一条
 *   - 纯文本渲染零回归
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import { CreateArtifactTool } from '../../electron/agent/tools/CreateArtifactTool'
import { CreateArtifactBatchTool } from '../../electron/agent/tools/CreateArtifactBatchTool'
import { createTestGif, createTestPng } from './mediaFixtures'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

describe('图片占位 → 真实成品', () => {
  const tool = new CreateArtifactTool()
  const batchTool = new CreateArtifactBatchTool()

  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })
  afterEach(() => {
    for (const f of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, f), { force: true, recursive: true })
    }
  })

  async function mediaEntries(artifactPath: string, prefix: string): Promise<Buffer[]> {
    const zip = await JSZip.loadAsync(fs.readFileSync(artifactPath))
    const out: Buffer[] = []
    for (const name of Object.keys(zip.files)) {
      if (name.startsWith(prefix) && !zip.files[name].dir) {
        out.push(await zip.files[name].async('nodebuffer'))
      }
    }
    return out
  }

  it('IA1 document 图片占位 → docx 包内真实媒体字节与源图一致', async () => {
    const png = createTestPng(64, 48)
    fs.writeFileSync(path.join(WORKSPACE, 'logo.png'), png)
    const r = await tool.execute({
      type: 'document',
      filename: '带图报告',
      content: '# 报告\n\n![公司logo](logo.png)\n\n正文段落',
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    expect(fs.readFileSync(a.path).subarray(0, 4)).toEqual(ZIP_MAGIC)

    const media = await mediaEntries(a.path, 'word/media/')
    expect(media.length).toBeGreaterThanOrEqual(1)
    expect(media.some(m => m.equals(png))).toBe(true)

    const zip = await JSZip.loadAsync(fs.readFileSync(a.path))
    const docXml = await zip.file('word/document.xml')!.async('string')
    expect(docXml).toContain('<w:drawing>')
  })

  it('IA2 等比缩放:宽图保持源图比例(2:1),不放大', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'wide.png'), createTestPng(2000, 1000))
    const r = await tool.execute({
      type: 'document',
      filename: '宽图',
      content: '![wide](wide.png)',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const docXml = await zip.file('word/document.xml')!.async('string')
    const extent = /wp:extent[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(docXml)
    expect(extent).not.toBeNull()
    const cx = Number(extent![1])
    const cy = Number(extent![2])
    expect(cx / cy).toBeCloseTo(2, 1)
    expect(cx).toBeLessThanOrEqual(480 * 9525 + 1)
  })

  it('IA3 缺图 → 整份失败,不落半成品', async () => {
    const r = await tool.execute({
      type: 'document',
      filename: '缺图',
      content: '![missing](nope.png)',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不存在')
    expect(fs.existsSync(path.join(WORKSPACE, '缺图.docx'))).toBe(false)
  })

  it('IA4 越界图片路径 → 失败', async () => {
    const r = await tool.execute({
      type: 'document',
      filename: '越界',
      content: '![evil](../../secret.png)',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('工作区')
  })

  it('IA5 非图片文件 → 按文件头失败', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'fake.png'), 'not a png')
    const r = await tool.execute({
      type: 'document',
      filename: '假图',
      content: '![fake](fake.png)',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('PNG/JPEG')
  })

  it('IA6 纯文本渲染零回归(无图片内容不产生媒体)', async () => {
    const r = await tool.execute({
      type: 'document',
      filename: '纯文本',
      content: '# 标题\n\n- 要点一\n- 要点二\n\n段落',
    })
    expect(r.ok).toBe(true)
    const media = await mediaEntries(r.artifacts![0].path, 'word/media/')
    expect(media).toHaveLength(0)
  })

  it('IA7 presentation 图片占位 → pptx 包内真实媒体字节与源图一致,要点保留', async () => {
    const png = createTestPng(10, 10)
    fs.writeFileSync(path.join(WORKSPACE, 'logo.png'), png)
    const r = await tool.execute({
      type: 'presentation',
      filename: '带图页',
      content: '第一页\n![logo](logo.png)\n- 要点',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const slideXml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(slideXml).toContain('<p:pic>')
    expect(slideXml).toContain('要点')
    expect(slideXml).not.toContain('图片未嵌入')
    const media = await mediaEntries(r.artifacts![0].path, 'ppt/media/')
    expect(media).toHaveLength(1)
    expect(media[0].equals(png)).toBe(true)
  })

  it('IA8 批量套版 × 图片:数据字段给图片路径,逐份嵌入各自图', async () => {
    const pngA = createTestPng(20, 20)
    const pngB = createTestPng(30, 30)
    fs.writeFileSync(path.join(WORKSPACE, 'a.png'), pngA)
    fs.writeFileSync(path.join(WORKSPACE, 'b.png'), pngB)
    const r = await batchTool.execute({
      type: 'document',
      content: '![图]({{图片}})\n{{姓名}} 的报告',
      items: [
        { 姓名: '张三', 图片: 'a.png' },
        { 姓名: '李四', 图片: 'b.png' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts).toHaveLength(2)
    const mediaA = await mediaEntries(r.artifacts![0].path, 'word/media/')
    const mediaB = await mediaEntries(r.artifacts![1].path, 'word/media/')
    expect(mediaA.some(m => m.equals(pngA))).toBe(true)
    expect(mediaB.some(m => m.equals(pngB))).toBe(true)
  })

  it('IA9 批量套版中某条图片缺失 → 只失败那一条', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'ok.png'), createTestPng(20, 20))
    const r = await batchTool.execute({
      type: 'document',
      content: '![图]({{图片}})',
      items: [
        { 图片: 'ok.png' },
        { 图片: 'missing.png' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts).toHaveLength(1)
    expect(r.result).toContain('成功 1/2')
    expect(r.result).toContain('不存在')
  })

  it('IA10 presentation 表格与图片同页 → 以表格为准,图片降级为占位说明不静默丢弃', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'logo.png'), createTestPng(10, 10))
    const r = await tool.execute({
      type: 'presentation',
      filename: '表图同页',
      content: '数据页\n| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 3 |\n![图](logo.png)',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const slideXml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(slideXml).toContain('苹果')
    expect(slideXml).toContain('图片未嵌入')
    expect(slideXml).toContain('与表格同页时以表格为准')
    expect(slideXml).not.toContain('<p:pic>')
    const media = await mediaEntries(r.artifacts![0].path, 'ppt/media/')
    expect(media).toHaveLength(0)
  })

  it('IA11 presentation 图片缺失 → 整份失败,不落半成品', async () => {
    const r = await tool.execute({
      type: 'presentation',
      filename: '缺图页',
      content: '第一页\n![logo](missing.png)',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不存在')
  })

  it('IS1 spreadsheet 图片列 → xlsx 包内真实媒体字节与源图一致,单元格文本清空', async () => {
    const pngA = createTestPng(40, 30)
    const pngB = createTestPng(50, 20)
    fs.writeFileSync(path.join(WORKSPACE, 'a.png'), pngA)
    fs.writeFileSync(path.join(WORKSPACE, 'b.png'), pngB)
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '产品清单',
      content: '名称,图片,数量\n苹果,a.png,3\n香蕉,b.png,5',
    })
    expect(r.ok).toBe(true)
    const media = await mediaEntries(r.artifacts![0].path, 'xl/media/')
    expect(media.some(m => m.equals(pngA))).toBe(true)
    expect(media.some(m => m.equals(pngB))).toBe(true)

    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    expect(ws.getImages()).toHaveLength(2)
    expect(String(ws.getCell('B2').value ?? '')).toBe('')
    expect(ws.getCell('A2').value).toBe('苹果')
  })

  it('IS2 spreadsheet 图片列缺图 → 整份失败,不落半成品并报行号', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '坏图清单',
      content: '名称,图片\n苹果,missing.png',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('图片')
    expect(r.error).toContain('不存在')
  })

  it('IS3 spreadsheet 空图片单元格跳过,非图片列的路径文本不嵌入', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '空图清单',
      content: '名称,图片,备注\n苹果,,a.png\n香蕉,,b.png',
    })
    expect(r.ok).toBe(true)
    const media = await mediaEntries(r.artifacts![0].path, 'xl/media/')
    expect(media).toHaveLength(0)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    expect(wb.worksheets[0].getCell('C2').value).toBe('a.png')
  })

  it('IS4 spreadsheet 表头 image(ASCII)同样识别为图片列', async () => {
    const png = createTestPng(20, 20)
    fs.writeFileSync(path.join(WORKSPACE, 'a.png'), png)
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: 'ascii清单',
      content: 'Name,Image,Qty\nApple,a.png,3',
    })
    expect(r.ok).toBe(true)
    const media = await mediaEntries(r.artifacts![0].path, 'xl/media/')
    expect(media.some(m => m.equals(png))).toBe(true)
  })

  it('IA12 document GIF → 落真实 .gif 媒体部件、content type 声明、字节一致且关系可解析（inc-101）', async () => {
    const gif = createTestGif(32, 32)
    fs.writeFileSync(path.join(WORKSPACE, 'anim.gif'), gif)
    const r = await tool.execute({
      type: 'document',
      filename: 'GIF文档',
      content: '# 报告\n\n![动画](anim.gif)\n',
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    const zip = await JSZip.loadAsync(fs.readFileSync(a.path))
    const gifNames = Object.keys(zip.files).filter((name) => name.startsWith('word/media/') && name.endsWith('.gif'))
    expect(gifNames).toHaveLength(1)
    expect((await zip.file(gifNames[0])!.async('nodebuffer')).equals(gif)).toBe(true)
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct).toContain('Extension="gif"')
    expect(ct).toContain('image/gif')
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string')
    for (const m of rels.matchAll(/Target="media\/([^"]+)"/g)) {
      expect(zip.file('word/media/' + m[1])).toBeTruthy()
    }
  })
  it('IG1 presentation GIF → pptx 包内真实 .gif 媒体部件且字节一致,content type 声明', async () => {
    const gif = createTestGif(24, 24)
    fs.writeFileSync(path.join(WORKSPACE, 'anim.gif'), gif)
    const r = await tool.execute({
      type: 'presentation',
      filename: 'GIF页',
      content: '第一页\n![动画](anim.gif)\n- 要点',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const gifNames = Object.keys(zip.files).filter(n => n.startsWith('ppt/media/') && n.endsWith('.gif'))
    expect(gifNames).toHaveLength(1)
    expect((await zip.file(gifNames[0])!.async('nodebuffer')).equals(gif)).toBe(true)
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct).toContain('Extension="gif"')
    expect(ct).toContain('image/gif')
  })

  it('IG2 spreadsheet GIF 列 → xlsx 包内真实 .gif 部件与 content type,锚点可回读', async () => {
    const gif = createTestGif(40, 30)
    fs.writeFileSync(path.join(WORKSPACE, 'anim.gif'), gif)
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: 'GIF清单',
      content: '名称,图片\n苹果,anim.gif',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const gifNames = Object.keys(zip.files).filter(n => n.startsWith('xl/media/') && n.endsWith('.gif'))
    expect(gifNames).toHaveLength(1)
    expect((await zip.file(gifNames[0])!.async('nodebuffer')).equals(gif)).toBe(true)
    const ct = await zip.file('[Content_Types].xml')!.async('string')
    expect(ct).toContain('Extension="gif"')
    expect(ct).toContain('image/gif')
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    expect(wb.worksheets[0].getImages()).toHaveLength(1)
  })

  it('IG3 同一 xlsx 混合 PNG+GIF → 各按自身格式落部件', async () => {
    const png = createTestPng(20, 20)
    const gif = createTestGif(30, 30)
    fs.writeFileSync(path.join(WORKSPACE, 'a.png'), png)
    fs.writeFileSync(path.join(WORKSPACE, 'a.gif'), gif)
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '混合清单',
      content: '名称,图片\n苹果,a.png\n香蕉,a.gif',
    })
    expect(r.ok).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const pngNames = Object.keys(zip.files).filter(n => n.startsWith('xl/media/') && n.endsWith('.png'))
    const gifNames = Object.keys(zip.files).filter(n => n.startsWith('xl/media/') && n.endsWith('.gif'))
    expect(pngNames).toHaveLength(1)
    expect(gifNames).toHaveLength(1)
    expect((await zip.file(pngNames[0])!.async('nodebuffer')).equals(png)).toBe(true)
    expect((await zip.file(gifNames[0])!.async('nodebuffer')).equals(gif)).toBe(true)
  })
})
