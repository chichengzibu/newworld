/**
 * Office 长文档压力验证(inc-75)。
 *
 * 【盯什么】golden 样本盯结构保真,本文件盯规模完整性:大表/长文/多页
 * 在真实管线(CreateArtifactTool → 渲染器 → 落盘)下能完整产出、读回
 * 一致,且耗时在预算内。预算按实测基线放宽一个数量级,只用于捕获灾难性
 * 回归(渲染器在规模下的意外退化),不是性能调优目标。
 *
 * 【口径】断言只依赖确定性事实(行数/样本单元/页数/结构存在),不依赖
 * 字体度量与分页位置;耗时打一行 [stress] 日志供全量输出追溯。
 */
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

/** 单用例显式超时:全局 15s 不够压力规模,预算断言另在体内收紧。 */
const STRESS_TIMEOUT_MS = 120_000
/** 耗时预算(毫秒):按实测基线(xlsx/docx/pptx 各秒级)放宽一个数量级的回归绊线。 */
const BUDGET_MS = 30_000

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

describe('Office 长文档压力验证', () => {
  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })

  afterEach(() => {
    for (const name of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, name), { recursive: true, force: true })
    }
  })

  it('XLSX 3000 行大表:类型保留、头/中/尾样本一致、筛选视图完整', async () => {
    const header = '序号,名称,数量,单价,金额,状态,日期,备注'
    const lines = [header]
    for (let i = 1; i <= 2999; i++) {
      lines.push(`${i},条目-${i},${i % 100},${i % 13},${i * 2},${i % 2 === 0 ? '正常' : '暂停'},2026-01-${String((i % 28) + 1).padStart(2, '0')},备注-${i}`)
    }
    const started = Date.now()
    const result = await tool.execute({
      type: 'spreadsheet',
      filename: '压力测试大表',
      content: lines.join('\n'),
    })
    const durationMs = Date.now() - started
    console.log(`[stress] xlsx 3000x8 渲染+落盘: ${durationMs}ms`)
    expect(result.ok, result.error).toBe(true)
    expect(durationMs).toBeLessThan(BUDGET_MS)

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(fs.readFileSync(result.artifacts![0].path))
    const worksheet = workbook.worksheets[0]
    expect(worksheet.name).toBe('Sheet1')
    expect(worksheet.rowCount).toBeGreaterThanOrEqual(3000)
    // 表头与头/中/尾样本单元与输入一致
    expect(worksheet.getCell('A1').value).toBe('序号')
    expect(worksheet.getCell('A2').value).toBe(1)
    expect(worksheet.getCell('A1501').value).toBe(1500)
    expect(worksheet.getCell('A3000').value).toBe(2999)
    expect(worksheet.getCell('B3000').value).toBe('条目-2999')
    expect(worksheet.getCell('H3000').value).toBe('备注-2999')
    // 数值列是真实数字,不是字符串
    expect(typeof worksheet.getCell('C2').value).toBe('number')
    expect(typeof worksheet.getCell('E2').value).toBe('number')
    // 筛选与冻结视图在大表上仍然成立
    expect(worksheet.autoFilter).toBeDefined()
    expect(worksheet.views[0].state).toBe('frozen')
  }, STRESS_TIMEOUT_MS)

  it('DOCX 20 节长文 + 100 行表格:段落与表格行完整、首尾内容可读', async () => {
    const sections: string[] = []
    for (let s = 1; s <= 20; s++) {
      const paras = Array.from(
        { length: 8 },
        (_, p) => `第 ${s} 节第 ${p + 1} 段：这是用于长文档压力验证的正文内容，段落编号 ${s}-${p + 1}。`,
      )
      sections.push(`## 第 ${s} 节\n\n${paras.join('\n\n')}\n\n- 要点一\n- 要点二\n- 要点三`)
    }
    const tableLines = ['| 列A | 列B | 列C | 列D | 列E |', '| --- | --- | --- | --- | --- |']
    for (let r = 1; r <= 100; r++) {
      tableLines.push(`| a${r} | b${r} | c${r} | d${r} | e${r} |`)
    }
    const content = [
      '# 长文档压力样本',
      ...sections,
      '## 大表格',
      tableLines.join('\n'),
      '## 代码块',
      '```ts\nconst stress = true\nconsole.log(stress)\n```',
    ].join('\n\n')

    const started = Date.now()
    const result = await tool.execute({ type: 'document', filename: '压力测试长文', content })
    const durationMs = Date.now() - started
    console.log(`[stress] docx 20节+100行表格 渲染+落盘: ${durationMs}ms`)
    expect(result.ok, result.error).toBe(true)
    expect(durationMs).toBeLessThan(BUDGET_MS)

    const zip = await readZip(result.artifacts![0].path)
    expect(zip.file('[Content_Types].xml')).not.toBeNull()
    const documentXml = await zip.file('word/document.xml')!.async('string')
    // 表格行:表头 + 100 数据行
    const trCount = (documentXml.match(/<w:tr[ >]/g) ?? []).length
    expect(trCount).toBeGreaterThanOrEqual(100)
    // 段落规模:20 节 × (标题+8 段+3 要点) + 表格单元格段落 + 其余 ≈ 750,下限 600
    const pCount = (documentXml.match(/<w:p[/> ]/g) ?? []).length
    expect(pCount).toBeGreaterThanOrEqual(600)
    // 首尾内容与表格样本可读
    const text = xmlText(documentXml)
    expect(text).toContain('第 1 节第 1 段')
    expect(text).toContain('第 20 节第 8 段')
    expect(text).toContain('a100')
    expect(text).toContain('e100')
  }, STRESS_TIMEOUT_MS)

  it('PPTX 60 页:页数精确、首页与末页内容完整', async () => {
    const slides = Array.from(
      { length: 60 },
      (_, i) => `# 第 ${i + 1} 页\n- 第 ${i + 1} 页要点一\n- 第 ${i + 1} 页要点二`,
    )
    const started = Date.now()
    const result = await tool.execute({
      type: 'presentation',
      filename: '压力测试多页',
      content: slides.join('\n\n'),
    })
    const durationMs = Date.now() - started
    console.log(`[stress] pptx 60 页 渲染+落盘: ${durationMs}ms`)
    expect(result.ok, result.error).toBe(true)
    expect(durationMs).toBeLessThan(BUDGET_MS)

    const zip = await readZip(result.artifacts![0].path)
    const slideNames = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    expect(slideNames).toHaveLength(60)
    const firstSlide = xmlText(await zip.file('ppt/slides/slide1.xml')!.async('string'))
    expect(firstSlide).toContain('第 1 页')
    expect(firstSlide).toContain('第 1 页要点二')
    const lastSlide = xmlText(await zip.file('ppt/slides/slide60.xml')!.async('string'))
    expect(lastSlide).toContain('第 60 页')
    expect(zip.file('ppt/presentation.xml')).not.toBeNull()
  }, STRESS_TIMEOUT_MS)
})