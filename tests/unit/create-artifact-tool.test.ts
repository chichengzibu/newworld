/**
 * create_artifact 真实成品交付回归
 *
 * [ROUTE] 这里守的是"模型说已生成"和"磁盘上真有一个合法文件"的差别：
 *   - 三种格式都必须是合法 OOXML（ZIP 魔数 PK\x03\x04）
 *   - artifact 的 path/size 必须来自 stat，不是拼出来的字符串
 *   - 写操作必须过 ToolGate：无确认桥时拒绝，绝不静默写盘
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import { ToolGate } from '../../electron/agent/ToolGate'
import {
  CreateArtifactTool,
  CreateArtifactToolMetadata,
  parseCsvCell,
} from '../../electron/agent/tools/CreateArtifactTool'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

describe('create_artifact 真实成品交付', () => {
  const tool = new CreateArtifactTool()

  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })

  afterEach(() => {
    for (const f of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, f), { force: true, recursive: true })
    }
  })

  it('CA1 document → 真 .docx（ZIP 魔数 + stat 大小 + 真实路径）', async () => {
    const r = await tool.execute({
      type: 'document',
      filename: '验收报告',
      content: '# 验收报告\n\n## 结论\n- 通过\n正文段落',
    })
    expect(r.ok).toBe(true)
    expect(r.error).toBeUndefined()
    expect(r.artifacts).toHaveLength(1)

    const a = r.artifacts![0]
    expect(a.name).toBe('验收报告.docx')
    expect(a.kind).toBe('document')
    expect(a.mimeType).toContain('wordprocessingml.document')
    expect(a.path).toBe(path.join(WORKSPACE, '验收报告.docx'))

    const buf = fs.readFileSync(a.path)
    expect(buf.subarray(0, 4)).toEqual(ZIP_MAGIC)
    expect(buf.length).toBeGreaterThan(0)
    expect(a.size).toBe(buf.length)
  })

  it('CA2 spreadsheet → 真 .xlsx（CSV 表头落地）', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '清单',
      content: '名称,数量\n苹果,3\n香蕉,5',
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    expect(a.name).toBe('清单.xlsx')
    expect(a.kind).toBe('spreadsheet')
    expect(fs.readFileSync(a.path).subarray(0, 4)).toEqual(ZIP_MAGIC)
    expect(a.size).toBe(fs.statSync(a.path).size)
  })

  it('CA2b spreadsheet keeps numbers and percentages calculable', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '计算表',
      content: '项目,预算,完成率\n文档,120,91.7%\n编号,00123,0%',
    })
    expect(r.ok).toBe(true)

    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]

    expect(ws.getCell('B2').value).toBe(120)
    expect(ws.getCell('C2').value).toBeCloseTo(0.917)
    expect(ws.getCell('C2').numFmt).toBe('0.0%')
    expect(ws.getCell('B3').value).toBe('00123')
    expect(ws.getCell('C3').value).toBe(0)
    expect(ws.getCell('C3').numFmt).toBe('0%')
  })

  it('CA2c CSV cell parser handles signed, decimal and grouped numbers', () => {
    expect(parseCsvCell('-12.5')).toEqual({ value: -12.5, numberFormat: '0.########' })
    expect(parseCsvCell('1,234.50')).toEqual({ value: 1234.5, numberFormat: '0.########' })
    expect(parseCsvCell('1e3')).toEqual({ value: 1000, numberFormat: '0.########' })
    expect(parseCsvCell('SKU-001')).toEqual({ value: 'SKU-001' })
  })

  it('CA2d spreadsheet 多行引号字段与转义引号内容保真(RFC 4180)', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '多行字段',
      content: '名称,备注\n苹果,"第一行\n第二行"\n香蕉,"他说""好"",真的"',
    })
    expect(r.ok).toBe(true)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    expect(ws.getCell('A2').value).toBe('苹果')
    expect(ws.getCell('B2').value).toBe('第一行\n第二行')
    expect(ws.getCell('B3').value).toBe('他说"好",真的')
  })

  it('CA2e spreadsheet 剥离 BOM,首列表头不带 BOM 字符', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '带BOM',
      content: '\uFEFF名称,数量\n苹果,3',
    })
    expect(r.ok).toBe(true)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    expect(ws.getCell('A1').value).toBe('名称')
    expect(ws.getCell('B1').value).toBe('数量')
  })

  it('CA2f spreadsheet title → 跨表头合并标题行,表头/数据/筛选整体下移一行', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '标题表',
      title: 'Q3 销售汇总',
      content: '名称,数量,单价\n苹果,3,5.5\n香蕉,5,3.2',
    })
    expect(r.ok).toBe(true)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    // 标题行:值 + 合并范围 + 加粗
    expect(ws.getCell('A1').value).toBe('Q3 销售汇总')
    expect(ws.model.merges).toContain('A1:C1')
    expect(ws.getCell('A1').font?.bold).toBe(true)
    // 表头与数据整体下移一行
    expect(ws.getCell('A2').value).toBe('名称')
    expect(ws.getCell('B3').value).toBe(3)
    expect(ws.getCell('C3').value).toBe(5.5)
    expect(ws.getCell('C4').value).toBe(3.2)
    // 冻结窗格:标题 + 表头两行冻结
    expect(ws.views[0].ySplit).toBe(2)
    // OOXML 层核对:筛选区/条件格式/表格引用都从第 2 行开始
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(sheetXml).toContain('autoFilter ref="A2:C4"')
    expect(sheetXml).toContain('sqref="B3:B4"')
    expect(sheetXml).toContain('sqref="C3:C4"')
    const tableXml = await zip.file('xl/tables/table1.xml')!.async('string')
    expect(tableXml).toContain('ref="A2:C4"')
  })

  it('CA2g spreadsheet 不带 title → 行为不变(回归守卫)', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      filename: '无标题表',
      content: '名称,数量\n苹果,3\n香蕉,5',
    })
    expect(r.ok).toBe(true)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    expect(ws.getCell('A1').value).toBe('名称')
    expect(ws.model.merges).toHaveLength(0)
    expect(ws.views[0].ySplit).toBe(1)
    const zip = await JSZip.loadAsync(fs.readFileSync(r.artifacts![0].path))
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(sheetXml).toContain('autoFilter ref="A1:B3"')
    const tableXml = await zip.file('xl/tables/table1.xml')!.async('string')
    expect(tableXml).toContain('ref="A1:B3"')
  })

  it('CA2h title 契约:仅 spreadsheet 接受、空标题拒绝、不落盘', async () => {
    const doc = await tool.execute({ type: 'document', filename: '标题文档', title: 'T', content: '# 标题' })
    expect(doc.ok).toBe(false)
    expect(doc.error).toContain('spreadsheet')
    expect(fs.existsSync(path.join(WORKSPACE, '标题文档.docx'))).toBe(false)

    const emptyTitle = await tool.execute({ type: 'spreadsheet', filename: '空标题', title: '   ', content: '名称\n苹果' })
    expect(emptyTitle.ok).toBe(false)
    expect(emptyTitle.error).toContain('不能为空')
    expect(fs.existsSync(path.join(WORKSPACE, '空标题.xlsx'))).toBe(false)
  })

  it('CA3 presentation → 真 .pptx（空行分页）', async () => {
    const r = await tool.execute({
      type: 'presentation',
      filename: '汇报',
      content: '第一页\n- 要点一\n- 要点二\n\n第二页\n- 收尾',
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    expect(a.name).toBe('汇报.pptx')
    expect(a.kind).toBe('presentation')
    expect(fs.readFileSync(a.path).subarray(0, 4)).toEqual(ZIP_MAGIC)
    expect(a.size).toBeGreaterThan(0)
  })

  it('CA4 非法 type / 空 content 直接拒绝，不落空壳文件', async () => {
    const bad = await tool.execute({ type: 'pdf', filename: 'x', content: 'something' })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('type')
    expect(fs.existsSync(path.join(WORKSPACE, 'x.pdf'))).toBe(false)

    const empty = await tool.execute({ type: 'document', filename: 'empty', content: '   ' })
    expect(empty.ok).toBe(false)
    expect(empty.error).toContain('不能为空')
    expect(fs.existsSync(path.join(WORKSPACE, 'empty.docx'))).toBe(false)
  })

  it('CA5 文件名只取 basename 并清洗 —— 路径穿越逃不出 workspace', async () => {
    const r = await tool.execute({
      type: 'document',
      filename: '../../evil<>:name',
      content: '内容',
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    expect(a.name).not.toContain('/')
    expect(a.name).not.toContain('\\')
    expect(a.name.endsWith('.docx')).toBe(true)
    expect(a.path.startsWith(WORKSPACE + path.sep)).toBe(true)
  })

  it('CA6 写操作必须确认：无确认桥 / headless 一律拒绝', async () => {
    expect(CreateArtifactToolMetadata.name).toBe('create_artifact')
    expect(CreateArtifactToolMetadata.requiresPermission).toBe(true)

    const noBridge = await ToolGate.check(
      tool, { type: 'document', filename: 'a', content: 'x' }, { contextKind: 'ui' },
    )
    expect(noBridge.allowed).toBe(false)
    expect(noBridge.permission).toBe('confirm')

    const headless = await ToolGate.check(
      tool, { type: 'document', filename: 'a', content: 'x' }, { contextKind: 'headless' },
      { requestConfirmation: async () => true },
    )
    expect(headless.allowed).toBe(false)

    const confirm = vi.fn().mockResolvedValue(true)
    const d = await ToolGate.check(
      tool, { type: 'document', filename: '报告', content: 'x' }, { contextKind: 'ui' },
      { requestConfirmation: confirm },
    )
    expect(d.allowed).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][1]).toContain('报告')
  })
})
