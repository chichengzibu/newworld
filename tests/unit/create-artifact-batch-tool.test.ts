/**
 * create_artifact_batch 批量套版回归
 *
 * [ROUTE] 这里守的是「批量」与「诚实」:
 *   - N 条数据 → N 份真实文件(ZIP 魔数 + stat 大小),不是字符串承诺
 *   - 每条独立成败:缺字段的条目失败并说明原因,其余照常交付
 *   - 结果文本永远如实报告 成功 X / Y,失败逐条列出
 *   - 同批重名不互相覆盖;路径穿越逃不出 workspace
 *   - 写操作必须过 ToolGate:无确认桥时拒绝,绝不静默写盘
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import { ToolGate } from '../../electron/agent/ToolGate'
import {
  CreateArtifactBatchTool,
  CreateArtifactBatchToolMetadata,
  MAX_BATCH_ITEMS,
} from '../../electron/agent/tools/CreateArtifactBatchTool'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

describe('create_artifact_batch 批量套版', () => {
  const tool = new CreateArtifactBatchTool()

  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })

  afterEach(() => {
    for (const f of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, f), { force: true, recursive: true })
    }
  })

  it('CB1 document 3 条 → 3 份真 .docx,结果如实报告 3/3', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '# 通知\n\n{{姓名}}:请于 {{日期}} 前提交 {{事项}}。',
      items: [
        { 姓名: '张三', 日期: '12-10', 事项: '周报' },
        { 姓名: '李四', 日期: '12-11', 事项: '月报' },
        { 姓名: '王五', 日期: '12-12', 事项: '复盘' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.error).toBeUndefined()
    expect(r.artifacts).toHaveLength(3)
    expect(r.result).toContain('成功 3/3')

    for (let i = 0; i < 3; i++) {
      const a = r.artifacts![i]
      expect(a.name).toBe(`item-${i + 1}.docx`)
      expect(a.kind).toBe('document')
      expect(a.mimeType).toContain('wordprocessingml.document')
      expect(a.path).toBe(path.join(WORKSPACE, a.name))
      const buf = fs.readFileSync(a.path)
      expect(buf.subarray(0, 4)).toEqual(ZIP_MAGIC)
      expect(a.size).toBe(buf.length)
    }
  })

  it('CB2 spreadsheet 占位符替换落进单元格(数字可计算)', async () => {
    const r = await tool.execute({
      type: 'spreadsheet',
      content: '姓名,金额,完成率\n{{姓名}},{{金额}},{{完成率}}',
      items: [{ 姓名: '张三', 金额: 120, 完成率: '91.7%' }],
    })
    expect(r.ok).toBe(true)

    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(fs.readFileSync(r.artifacts![0].path))
    const ws = wb.worksheets[0]
    expect(ws.getCell('A2').value).toBe('张三')
    expect(ws.getCell('B2').value).toBe(120)
    expect(ws.getCell('C2').value).toBeCloseTo(0.917)
  })

  it('CB3 每条独立成败:缺字段的失败,其余交付,结果列失败原因', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}的工资条',
      items: [
        { 姓名: '张三' },
        { 日期: '12-10' },
        { 姓名: '王五' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts).toHaveLength(2)
    expect(r.result).toContain('成功 2/3')
    expect(r.result).toContain('缺少字段 姓名')
    expect(r.result).toContain('第 2 条')
    expect(fs.existsSync(path.join(WORKSPACE, 'item-2.docx'))).toBe(false)
    expect(fs.existsSync(path.join(WORKSPACE, 'item-1.docx'))).toBe(true)
    expect(fs.existsSync(path.join(WORKSPACE, 'item-3.docx'))).toBe(true)
  })

  it('CB4 全部失败 → ok=false,无 artifacts,错误如实汇总', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}',
      items: [{ 日期: 'x' }, { 金额: 1 }],
    })
    expect(r.ok).toBe(false)
    expect(r.artifacts).toBeUndefined()
    expect(r.error).toContain('0/2')
    expect(r.error).toContain('姓名')
  })

  it('CB5 filenameTemplate 给每份文件不同文件名', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}',
      filenameTemplate: '工资条-{{姓名}}',
      items: [{ 姓名: '张三' }, { 姓名: '李四' }],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts!.map(a => a.name)).toEqual(['工资条-张三.docx', '工资条-李四.docx'])
  })

  it('CB6 filenameField 指定作文件名的字段', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}',
      filenameField: '姓名',
      items: [{ 姓名: '张三' }],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts![0].name).toBe('张三.docx')
  })

  it('CB7 同批重名不互相覆盖,加序号区分', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}',
      filenameField: '姓名',
      items: [{ 姓名: '张三' }, { 姓名: '张三' }, { 姓名: '张三' }],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts!.map(a => a.name)).toEqual(['张三.docx', '张三-2.docx', '张三-3.docx'])
    for (const a of r.artifacts!) expect(fs.existsSync(a.path)).toBe(true)
  })

  it('CB8 参数边界:非法 type / 空 content / 空 items / 超上限直接拒绝,不落文件', async () => {
    const badType = await tool.execute({ type: 'pdf', content: 'x', items: [{}] })
    expect(badType.ok).toBe(false)
    expect(badType.error).toContain('type')

    const emptyContent = await tool.execute({ type: 'document', content: '  ', items: [{}] })
    expect(emptyContent.ok).toBe(false)
    expect(emptyContent.error).toContain('不能为空')

    const emptyItems = await tool.execute({ type: 'document', content: 'x', items: [] })
    expect(emptyItems.ok).toBe(false)
    expect(emptyItems.error).toContain('items')

    const noItems = await tool.execute({ type: 'document', content: 'x' })
    expect(noItems.ok).toBe(false)

    const tooMany = await tool.execute({
      type: 'document',
      content: 'x',
      items: Array.from({ length: MAX_BATCH_ITEMS + 1 }, (_, i) => ({ i })),
    })
    expect(tooMany.ok).toBe(false)
    expect(tooMany.error).toContain(String(MAX_BATCH_ITEMS))

    expect(fs.readdirSync(WORKSPACE)).toHaveLength(0)
  })

  it('CB9 非对象条目只失败那一条', async () => {
    const r = await tool.execute({
      type: 'document',
      content: '{{姓名}}',
      items: ['不是对象', { 姓名: '张三' }],
    })
    expect(r.ok).toBe(true)
    expect(r.artifacts).toHaveLength(1)
    expect(r.result).toContain('键值对象')
    expect(r.result).toContain('第 1 条')
  })

  it('CB10 写操作必须确认:无确认桥 / headless 拒绝,UI 确认预览如实报份数', async () => {
    expect(CreateArtifactBatchToolMetadata.name).toBe('create_artifact_batch')
    expect(CreateArtifactBatchToolMetadata.requiresPermission).toBe(true)

    const noBridge = await ToolGate.check(
      tool, { type: 'document', content: 'x', items: [{}] }, { contextKind: 'ui' },
    )
    expect(noBridge.allowed).toBe(false)
    expect(noBridge.permission).toBe('confirm')

    const headless = await ToolGate.check(
      tool, { type: 'document', content: 'x', items: [{}] }, { contextKind: 'headless' },
      { requestConfirmation: async () => true },
    )
    expect(headless.allowed).toBe(false)

    const confirm = vi.fn().mockResolvedValue(true)
    const d = await ToolGate.check(
      tool,
      {
        type: 'document',
        content: '{{姓名}}的报告',
        items: [{ 姓名: 'a' }, { 姓名: 'b' }, { 姓名: 'c' }],
      },
      { contextKind: 'ui' },
      { requestConfirmation: confirm },
    )
    expect(d.allowed).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][1]).toContain('3 份')
    expect(confirm.mock.calls[0][1]).toContain('姓名')
  })

  it('CB11 filenameField 路径穿越逃不出 workspace', async () => {
    const r = await tool.execute({
      type: 'document',
      content: 'x',
      filenameField: '名字',
      items: [{ 名字: '../../evil<>:name' }],
    })
    expect(r.ok).toBe(true)
    const a = r.artifacts![0]
    expect(a.name).not.toContain('/')
    expect(a.name).not.toContain('\\')
    expect(a.path.startsWith(WORKSPACE + path.sep)).toBe(true)
  })
})
