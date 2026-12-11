/**
 * New World - officeContent 单测(inc-165:.xlsx/.docx 附件内容提取,主进程侧)
 *
 * 真实 zip/xlsx fixture:docx 用 JSZip 构造 word/document.xml,xlsx 用 exceljs
 * writeBuffer,经 base64 wire 走 extractOfficeContent 全路径(与渲染端
 * FileReader→IPC→主进程的真实链路同构);预算核验 planOfficeArchiveBudget
 * 用合成中央目录映射钉扎条目数/声明大小/总量/未知大小各失败关闭分支。
 */
import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import {
  extractOfficeContent,
  planOfficeArchiveBudget,
  OFFICE_CONTENT_EXTENSIONS,
  MAX_OFFICE_CONTENT_BYTES,
} from '../../electron/utils/officeContent'

async function makeXlsxBase64(): Promise<string> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet 一')
  ws.addRow(['名称', '数量'])
  ws.addRow(['苹果', 3])
  ws.addRow(['香蕉', 5])
  wb.addWorksheet('空工作表')
  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf).toString('base64')
}

function docxXml(paragraphs: string[][]): string {
  const body = paragraphs
    .map(
      (runs) =>
        '<w:p>' +
        runs.map((t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`).join('') +
        '</w:p>'
    )
    .join('')
  return (
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' + body + '</w:body></w:document>'
  )
}

async function makeDocxBase64(xml: string): Promise<string> {
  const zip = new JSZip()
  zip.file('word/document.xml', xml)
  const buf = await zip.generateAsync({ type: 'nodebuffer' })
  return Buffer.from(buf).toString('base64')
}

describe('officeContent: 受理范围与上限钉扎', () => {
  it('OFFICE_CONTENT_EXTENSIONS 仅覆盖 .xlsx/.docx', () => {
    expect([...OFFICE_CONTENT_EXTENSIONS].sort()).toEqual(['.docx', '.xlsx'])
    for (const ext of ['.pdf', '.xls', '.doc', '.ico', '.txt', '']) {
      expect(OFFICE_CONTENT_EXTENSIONS.has(ext)).toBe(false)
    }
  })

  it('MAX_OFFICE_CONTENT_BYTES 为 20MB 压缩尺寸', () => {
    expect(MAX_OFFICE_CONTENT_BYTES).toBe(20 * 1024 * 1024)
  })
})

describe('officeContent: .docx 提取', () => {
  it('多段落与多 run 按换行拼接', async () => {
    const base64 = await makeDocxBase64(docxXml([['Hello'], ['A', 'B', 'C']]))
    const result = await extractOfficeContent({ ext: '.docx', base64 })
    expect(result).toEqual({ ok: true, text: 'Hello\nABC' })
  })

  it('表格单元格内段落文本按文档序收集', async () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body>' +
      '<w:p><w:r><w:t>before</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc>' +
      '<w:p><w:r><w:t>cell1</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>cell2</w:t></w:r></w:p>' +
      '</w:tc></w:tr></w:tbl>' +
      '<w:p><w:r><w:t>after</w:t></w:r></w:p>' +
      '</w:body></w:document>'
    const result = await extractOfficeContent({ ext: '.docx', base64: await makeDocxBase64(xml) })
    expect(result).toEqual({ ok: true, text: 'before\ncell1\ncell2\nafter' })
  })

  it('w:tab 与 w:br 转为制表符与换行', async () => {
    const xml =
      '<w:document><w:body><w:p>' +
      '<w:r><w:t>col1</w:t></w:r><w:r><w:tab/><w:t>col2</w:t></w:r>' +
      '<w:br/><w:r><w:t>line2</w:t></w:r>' +
      '</w:p></w:body></w:document>'
    const result = await extractOfficeContent({ ext: '.docx', base64: await makeDocxBase64(xml) })
    expect(result).toEqual({ ok: true, text: 'col1\tcol2\nline2' })
  })

  it('XML 实体解码(命名/十进制/十六进制,&amp; 最后)', async () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>a &amp; b &lt;c&gt; &quot;q&quot; &apos;apos&apos; &#20013; &#x4E2D;</w:t></w:r></w:p></w:body></w:document>'
    const result = await extractOfficeContent({ ext: '.docx', base64: await makeDocxBase64(xml) })
    expect(result).toEqual({ ok: true, text: "a & b <c> \"q\" 'apos' 中 中" })
  })

  it('缺少 word/document.xml 失败关闭', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<x/>')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const result = await extractOfficeContent({ ext: '.docx', base64: buf.toString('base64') })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('缺少 word/document.xml')
  })

  it('无可提取文本失败关闭(含损坏 xml 无段落形态)', async () => {
    const empty = await makeDocxBase64(docxXml([[''], ['   ']]))
    const result1 = await extractOfficeContent({ ext: '.docx', base64: empty })
    expect(result1.ok).toBe(false)
    if (!result1.ok) expect(result1.error).toContain('无可提取文本')

    const corrupt = await makeDocxBase64('<w:document><w:body><unclosed>')
    const result2 = await extractOfficeContent({ ext: '.docx', base64: corrupt })
    expect(result2.ok).toBe(false)
    if (!result2.ok) expect(result2.error).toContain('无可提取文本')
  })
})

describe('officeContent: .xlsx 提取', () => {
  it('工作表名与单元格文本按行制表拼接,数字转文本,空工作表显式标注', async () => {
    const result = await extractOfficeContent({ ext: '.xlsx', base64: await makeXlsxBase64() })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.text).toContain('[工作表] Sheet 一')
    expect(result.text).toContain('名称\t数量')
    expect(result.text).toContain('苹果\t3')
    expect(result.text).toContain('香蕉\t5')
    expect(result.text).toContain('[工作表] 空工作表\n(空工作表)')
  })

  it('垃圾字节失败关闭(预算预检先于 exceljs,消息更明确)', async () => {
    const result = await extractOfficeContent({ ext: '.xlsx', base64: Buffer.from([1, 2, 3, 4, 5]).toString('base64') })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('不是有效的 zip 容器')
  })

  it('无工作表失败关闭', async () => {
    const wb = new ExcelJS.Workbook()
    const buf = await wb.xlsx.writeBuffer()
    const result = await extractOfficeContent({ ext: '.xlsx', base64: Buffer.from(buf).toString('base64') })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('未找到工作表')
  })
})

describe('officeContent: 入参与预算失败关闭', () => {
  it('不支持的扩展名拒绝', async () => {
    const result = await extractOfficeContent({ ext: '.pdf', base64: 'x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('不支持的 office 格式')
  })

  it('空内容拒绝', async () => {
    const result = await extractOfficeContent({ ext: '.docx', base64: '' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('文件内容为空')
  })

  it('base64 长度先行预检超限拒绝(免整串解码)', async () => {
    const maxBase64Length = Math.ceil((MAX_OFFICE_CONTENT_BYTES / 3) * 4) + 8
    const result = await extractOfficeContent({ ext: '.docx', base64: 'A'.repeat(maxBase64Length + 1) })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('超过内容解析大小上限')
  })

  it('预算核验:空容器/条目数/未知声明大小/总量上限/单部件上限', () => {
    const empty = planOfficeArchiveBudget(new Map(), '.xlsx')
    expect(empty.ok).toBe(false)

    const manyEntries = new Map(Array.from({ length: 8193 }, (_, i) => [`e${i}`, 10]))
    const tooMany = planOfficeArchiveBudget(manyEntries, '.xlsx')
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) expect(tooMany.error).toContain('容器条目超过')

    const unknown = new Map([['xl/worksheets/sheet1.xml', null]])
    const unknownResult = planOfficeArchiveBudget(unknown, '.xlsx')
    expect(unknownResult.ok).toBe(false)
    if (!unknownResult.ok) expect(unknownResult.error).toContain('无法确认')

    const hugeTotal = new Map([
      ['xl/worksheets/sheet1.xml', 30 * 1024 * 1024],
      ['xl/worksheets/sheet2.xml', 21 * 1024 * 1024],
    ])
    const totalResult = planOfficeArchiveBudget(hugeTotal, '.xlsx')
    expect(totalResult.ok).toBe(false)
    if (!totalResult.ok) expect(totalResult.error).toContain('解压总量声明')

    const okTotal = new Map([['xl/worksheets/sheet1.xml', 1024]])
    expect(planOfficeArchiveBudget(okTotal, '.xlsx').ok).toBe(true)

    const bigDocXml = new Map([['word/document.xml', 21 * 1024 * 1024]])
    const docResult = planOfficeArchiveBudget(bigDocXml, '.docx')
    expect(docResult.ok).toBe(false)
    if (!docResult.ok) expect(docResult.error).toContain('document.xml 声明解压大小')

    // docx 声明大小未知(流式 zip)降级放行,由解压后复核兜底
    expect(planOfficeArchiveBudget(new Map([['word/document.xml', null]]), '.docx').ok).toBe(true)
    expect(planOfficeArchiveBudget(new Map([['[Content_Types].xml', 100]]), '.docx').ok).toBe(true)
  })
})
