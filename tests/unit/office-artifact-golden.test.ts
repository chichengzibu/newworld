// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { setHost } from '../../electron/platform/runtime'
import { TestHost, TEST_USER_DATA } from './test-host'
import { CreateArtifactTool } from '../../electron/agent/tools/CreateArtifactTool'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const tool = new CreateArtifactTool()
const GOLDEN_OUTPUT = process.env.NW_OFFICE_GOLDEN_OUTPUT

function preserveArtifact(result: { artifacts?: Array<{ path: string }> }): void {
  if (!GOLDEN_OUTPUT || !result.artifacts?.[0]) return
  fs.mkdirSync(GOLDEN_OUTPUT, { recursive: true })
  const source = result.artifacts[0].path
  fs.copyFileSync(source, path.join(GOLDEN_OUTPUT, path.basename(source)))
}

async function readZip(filePath: string): Promise<JSZip> {
  return JSZip.loadAsync(fs.readFileSync(filePath))
}

function xmlText(xml: string): string {
  return xml
    .replace(/<a:br\/>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('Office artifact golden samples', () => {
  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })

  afterEach(() => {
    for (const name of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, name), { recursive: true, force: true })
    }
  })

  it('keeps DOCX headings, Chinese prose and bullets editable', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '中文办公验收报告',
      content: '# 中文办公验收报告\n\n## 结论\n文档可以打开并继续编辑。\n- 标题层级保留\n- 中文正文保留',
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const zip = await readZip(result.artifacts![0].path)
    expect(zip.file('[Content_Types].xml')).not.toBeNull()
    const documentXml = await zip.file('word/document.xml')!.async('string')
    const text = xmlText(documentXml)

    expect(text).toContain('中文办公验收报告')
    expect(text).toContain('文档可以打开并继续编辑')
    expect(text).toContain('标题层级保留')
    expect(documentXml).toContain('w:numPr')
  })

  it('长文档版面保真:标题孤行控制 + 段落 widow 控制 + 表格跨页表头 + 行不拆分', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '版面一致性压力样本',
      content: [
        '# 第一章 概述',
        '',
        '这是第一段正文,用于验证段落 widow/orphan 控制。',
        '',
        '## 1.1 背景',
        '',
        '- 要点一',
        '- 要点二',
        '',
        '### 1.1.1 细节',
        '',
        '| 名称 | 数量 |',
        '| --- | --- |',
        '| 苹果 | 3 |',
        '| 香蕉 | 5 |',
        '',
        '这是最后一段正文。',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const zip = await readZip(result.artifacts![0].path)
    const documentXml = await zip.file('word/document.xml')!.async('string')

    // 标题孤行控制:3 个标题(H1/H2/H3)各带 keepNext + keepLines
    expect((documentXml.match(/<w:keepNext\b/g) || [])).toHaveLength(3)
    expect((documentXml.match(/<w:keepLines\b/g) || [])).toHaveLength(3)
    // 段落/项目符号 widow 控制:2 段正文 + 2 条要点(表格单元格段落不计)
    expect((documentXml.match(/<w:widowControl\b/g) || [])).toHaveLength(4)
    // 表格跨页保真:表头重复 + 行不拆分(1 表 3 行)
    // 仅表头行启用重复(<w:tblHeader/>),正文行显式标记为非表头
    expect((documentXml.match(/<w:tblHeader\/>/g) || [])).toHaveLength(1)
    expect((documentXml.match(/<w:cantSplit\b/g) || [])).toHaveLength(3)
  })

  it('keeps XLSX values typed and filterable after export', async () => {
    const result = await tool.execute({
      type: 'spreadsheet',
      filename: '中文数据验收',
      content: '项目,预算,实际,完成率\n文档生成,120,110,91.7%\n编号,00123,0,0%',
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(result.artifacts![0].path))
    const ws = wb.worksheets[0]

    expect(ws.name).toBe('Sheet1')
    expect(ws.getCell('A1').value).toBe('项目')
    expect(ws.getCell('B2').value).toBe(120)
    expect(ws.getCell('C2').value).toBe(110)
    expect(ws.getCell('D2').value).toBeCloseTo(0.917)
    expect(ws.getCell('D2').numFmt).toBe('0.0%')
    expect(ws.getCell('B3').value).toBe('00123')
    expect(ws.getCell('D3').value).toBe(0)
    expect(ws.autoFilter).toBeDefined()
    expect(ws.views[0].state).toBe('frozen')
  })

  it('keeps PPTX slides and Chinese text editable', async () => {
    const result = await tool.execute({
      type: 'presentation',
      filename: '平台能力验收',
      content: [
        'New World 平台能力验收',
        '- Windows 本地优先',
        '- 中文办公成品交付',
        '',
        '当前可交付边界',
        '- 内部 alpha 可用',
        '- 公开 beta 仍受安全与签名门禁约束',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const zip = await readZip(result.artifacts![0].path)
    const slideNames = Object.keys(zip.files)
      .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort()
    expect(slideNames).toHaveLength(2)

    const firstSlide = xmlText(await zip.file(slideNames[0])!.async('string'))
    const secondSlide = xmlText(await zip.file(slideNames[1])!.async('string'))
    expect(firstSlide).toContain('New World 平台能力验收')
    expect(firstSlide).toContain('中文办公成品交付')
    expect(secondSlide).toContain('公开 beta 仍受安全与签名门禁约束')
    expect(zip.file('ppt/presentation.xml')).not.toBeNull()
  })

  it('applies the professional DOCX template with an editable table and pagination', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '经营简报黄金样本',
      template: 'professional',
      content: [
        '# 经营简报',
        '',
        '## 关键指标',
        '',
        '| 指标 | 实际 | 目标 |',
        '| --- | ---: | ---: |',
        '| 收入 | 120 | 100 |',
        '| 成本 | 80 | 75 |',
        '',
        '### 结论',
        '- 收入达到目标',
        '- 成本仍需优化',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.result).toContain('professional')
    preserveArtifact(result)

    const zip = await readZip(result.artifacts![0].path)
    const documentXml = await zip.file('word/document.xml')!.async('string')
    const stylesXml = await zip.file('word/styles.xml')!.async('string')
    const headerXml = await zip.file('word/header1.xml')!.async('string')
    const footerXml = await zip.file('word/footer1.xml')!.async('string')
    const text = xmlText(documentXml)

    expect(text).toContain('经营简报')
    expect(text).toContain('收入')
    expect(text).toContain('成本仍需优化')
    expect(documentXml).toContain('<w:tbl>')
    expect(documentXml).toContain('<w:tblHeader/>')
    expect(documentXml).toContain('<w:shd')
    expect(stylesXml).toContain('Microsoft YaHei')
    expect(stylesXml).toContain('1F3A5F')
    expect(xmlText(headerXml)).toContain('专业商务')
    expect(footerXml).toContain('PAGE')
    expect(footerXml).toContain('NUMPAGES')
  })

  it('applies the professional XLSX template with table, conditional format and print setup', async () => {
    const result = await tool.execute({
      type: 'spreadsheet',
      filename: '经营数据黄金样本',
      template: 'professional',
      content: [
        '项目,一季度,二季度,完成率',
        '收入,120,156,86.7%',
        '成本,80,92,91.2%',
        '回款,100,142,78.4%',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const output = fs.readFileSync(result.artifacts![0].path)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(output)
    const ws = wb.worksheets[0]
    const zip = await readZip(result.artifacts![0].path)
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')

    expect(ws.getTables()).toHaveLength(1)
    expect(ws.getTable('NW_Data')).toBeDefined()
    expect(ws.pageSetup.fitToPage).toBe(true)
    expect(ws.pageSetup.fitToWidth).toBe(1)
    expect(ws.headerFooter.oddFooter).toContain('&P')
    expect(ws.getColumn(1).width).toBeGreaterThanOrEqual(10)
    expect(sheetXml).toContain('<dataBar')
    expect(ws.autoFilter).toBeDefined()
    expect(ws.views[0].state).toBe('frozen')
  })

  it('applies the professional PPTX template with master, editable table and native chart', async () => {
    const result = await tool.execute({
      type: 'presentation',
      filename: '经营分析黄金样本',
      template: 'professional',
      content: [
        '经营概览',
        '| 指标 | 一季度 | 二季度 |',
        '| --- | ---: | ---: |',
        '| 收入 | 120 | 156 |',
        '| 成本 | 80 | 92 |',
        '',
        '下一步',
        '- 聚焦高毛利客户',
        '- 控制交付成本',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)
    preserveArtifact(result)

    const zip = await readZip(result.artifacts![0].path)
    const slideNames = Object.keys(zip.files)
      .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort()
    expect(slideNames).toHaveLength(2)
    expect(zip.file('ppt/slideMasters/slideMaster1.xml')).not.toBeNull()
    expect(zip.file('ppt/theme/theme1.xml')).not.toBeNull()
    expect(zip.file('ppt/charts/chart1.xml')).not.toBeNull()

    const firstSlide = await zip.file(slideNames[0])!.async('string')
    const secondSlide = await zip.file(slideNames[1])!.async('string')
    const themeXml = await zip.file('ppt/theme/theme1.xml')!.async('string')
    expect(firstSlide).toContain('<a:tbl>')
    expect(firstSlide).toContain('经营概览')
    expect(firstSlide).toContain('收入')
    expect(secondSlide).toContain('聚焦高毛利客户')
    expect(themeXml).toContain('Microsoft YaHei')
  })

  it('rejects unknown templates without writing a misleading artifact', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '非法模板',
      template: 'unknown',
      content: '# 不应落盘',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('template')
    expect(fs.existsSync(path.join(WORKSPACE, '非法模板.docx'))).toBe(false)
  })
})
