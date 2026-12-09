/**
 * Office 母版导入测试(OOXML 主题提取 v1)
 * 盯的是 fail-closed:容器/部件/槽位/字体任一不合格都整包拒绝并如实说明;
 * 映射口径固定(7 槽直接映射 + muted/border 派生公式);id 派生确定性回退
 * 且占用时报错不造重复;导入走目录服务全链路(存档 masters/、写清单、
 * 重扫收录、删除连原件一起清理);真实 pptx/xlsx 生成物可以原样导回。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
import ExcelJS from 'exceljs'
import {
  MAX_IMPORT_FILE_BYTES,
  deriveMasterLabel,
  deriveMasterTemplateId,
  detectOfficeMasterFormat,
  parseOfficeThemeXml,
  readOfficeMasterThemeFromFile,
  sanitizeImportedFrom,
} from '../../electron/agent/artifacts/officeMasterImport'
import {
  UserTemplateCatalog,
  parseUserTemplateManifest,
  resolveArtifactTemplate,
} from '../../electron/agent/artifacts/userTemplates'

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`

function officeThemeXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`
}

async function buildZip(
  entries: Record<string, string>,
  options?: { compression?: 'DEFLATE' | 'STORE' },
): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(entries)) zip.file(name, content)
  return zip.generateAsync({ type: 'nodebuffer', compression: options?.compression ?? 'DEFLATE' })
}

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-office-master-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function writeFixture(fileName: string, content: Buffer | string): string {
  const filePath = path.join(dir, fileName)
  fs.writeFileSync(filePath, content)
  return filePath
}

describe('detectOfficeMasterFormat', () => {
  it('识别三种格式的 OOXML 扩展名(大小写不敏感)', () => {
    expect(detectOfficeMasterFormat('a.docx')).toBe('word')
    expect(detectOfficeMasterFormat('B.DOTX')).toBe('word')
    expect(detectOfficeMasterFormat('c.xlsx')).toBe('spreadsheet')
    expect(detectOfficeMasterFormat('d.pptx')).toBe('presentation')
    expect(detectOfficeMasterFormat('e.potm')).toBe('presentation')
  })

  it('拒绝非 OOXML 扩展名', () => {
    expect(detectOfficeMasterFormat('a.doc')).toBeNull()
    expect(detectOfficeMasterFormat('a.txt')).toBeNull()
    expect(detectOfficeMasterFormat('noext')).toBeNull()
  })
})

describe('parseOfficeThemeXml 映射口径', () => {
  it('Office 默认主题 → 固定映射 + 派生公式', () => {
    const r = parseOfficeThemeXml(officeThemeXml())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.tokens.primary).toBe('4472C4')
    expect(r.tokens.primaryDark).toBe('44546A')
    expect(r.tokens.accent).toBe('ED7D31')
    expect(r.tokens.highlight).toBe('A5A5A5')
    expect(r.tokens.surface).toBe('FFFFFF')
    expect(r.tokens.surfaceAlt).toBe('E7E6E6')
    expect(r.tokens.text).toBe('000000')
    // muted = mix(000000, FFFFFF, 0.5) = 808080;border = mix(..., 0.25) = 404040
    expect(r.tokens.muted).toBe('808080')
    expect(r.tokens.border).toBe('404040')
    expect(r.tokens.fontFamily).toBe('Calibri')
    expect(r.tokens.titleFontFamily).toBe('Cambria')
  })

  it('颜色统一为大写 6 位 hex', () => {
    const xml = officeThemeXml().replace('val="4472C4"', 'val="4472c4"')
    const r = parseOfficeThemeXml(xml)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.tokens.primary).toBe('4472C4')
  })

  it('缺必需槽位 / 缺配色方案 / 缺字体方案都整包拒绝', () => {
    const noAccent3 = officeThemeXml().replace(/<a:accent3>[\s\S]*?<\/a:accent3>/, '')
    const r1 = parseOfficeThemeXml(noAccent3)
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('accent3')

    const noClr = officeThemeXml().replace(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/, '')
    expect(parseOfficeThemeXml(noClr).ok).toBe(false)

    const noFont = officeThemeXml().replace(/<a:fontScheme[\s\S]*?<\/a:fontScheme>/, '')
    expect(parseOfficeThemeXml(noFont).ok).toBe(false)

    expect(parseOfficeThemeXml('').ok).toBe(false)
  })

  it('非法颜色值 / 无 lastClr 的系统色拒绝', () => {
    const badHex = officeThemeXml().replace('val="4472C4"', 'val="GGGGGG"')
    const r1 = parseOfficeThemeXml(badHex)
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('非法')

    const noLastClr = officeThemeXml().replace('<a:sysClr val="window" lastClr="FFFFFF"/>', '<a:sysClr val="window"/>')
    const r2 = parseOfficeThemeXml(noLastClr)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('lt1')
  })

  it('字体级联:latin → ea → Hans;+ 占位引用跳过', () => {
    // latin 为空 → 用 ea
    const eaOnly = officeThemeXml()
      .replace('<a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>',
        '<a:majorFont><a:latin typeface=""/><a:ea typeface="方正清刻本悦宋"/><a:cs typeface=""/></a:majorFont>')
    const r1 = parseOfficeThemeXml(eaOnly)
    expect(r1.ok).toBe(true)
    if (r1.ok) expect(r1.tokens.titleFontFamily).toBe('方正清刻本悦宋')

    // latin 是 + 占位引用 → 跳过 → Hans 脚本字体
    const plusLatin = officeThemeXml()
      .replace('<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>',
        '<a:minorFont><a:latin typeface="+mn-lt"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hans" typeface="等线"/></a:minorFont>')
    const r2 = parseOfficeThemeXml(plusLatin)
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.tokens.fontFamily).toBe('等线')

    // 全部为空 → 拒绝
    const noFonts = officeThemeXml()
      .replace('<a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>',
        '<a:majorFont><a:latin typeface=""/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>')
    const r3 = parseOfficeThemeXml(noFonts)
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.error).toContain('标题字体')
  })

  it('字体名含控制字符拒绝', () => {
    const badFont = officeThemeXml().replace('typeface="Calibri"', 'typeface="Bad\u0007Font"')
    const r = parseOfficeThemeXml(badFont)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('控制字符')
  })
})

describe('deriveMasterTemplateId / label / importedFrom', () => {
  const reserved = ['professional', 'minimal']

  it('ASCII 文件名 → 小写连字符 id', () => {
    const r = deriveMasterTemplateId('Corporate Brand.potx', () => false, reserved)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.id).toBe('corporate-brand')
  })

  it('中英混合只保留 ASCII 部分', () => {
    const r = deriveMasterTemplateId('A品牌B.pptx', () => false, reserved)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.id).toBe('a-b')
  })

  it('纯中文文件名 → 确定性回退 master-N', () => {
    const r1 = deriveMasterTemplateId('中文模板.docx', () => false, reserved)
    expect(r1.ok).toBe(true)
    if (r1.ok) expect(r1.id).toBe('master-1')

    const r2 = deriveMasterTemplateId('中文模板.docx', id => id === 'master-1', reserved)
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.id).toBe('master-2')
  })

  it('撞内置保留字也走回退', () => {
    const r = deriveMasterTemplateId('professional.potx', () => false, reserved)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.id).toBe('master-1')
  })

  it('派生出的 id 已被占用 → 如实报错,不静默造重复', () => {
    const r = deriveMasterTemplateId('corporate.pptx', id => id === 'corporate', reserved)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('已存在')
  })

  it('label 保留中文并截断,importedFrom 取 basename', () => {
    expect(deriveMasterLabel('公司品牌模板.potx')).toBe('公司品牌模板')
    expect(deriveMasterLabel('a'.repeat(50) + '.docx')).toHaveLength(40)
    expect(deriveMasterLabel('Bad\u0007Name.docx')).toBe('BadName')
    expect(sanitizeImportedFrom(path.join('x', 'y', '来源.docx'))).toBe('来源.docx')
    expect(sanitizeImportedFrom('b'.repeat(200) + '.docx')).toHaveLength(120)
  })
})

describe('readOfficeMasterThemeFromFile 容器预算', () => {
  it('合法 docx 容器 → 主题令牌', async () => {
    const buf = await buildZip({
      '[Content_Types].xml': CONTENT_TYPES,
      'word/theme/theme1.xml': officeThemeXml(),
      'word/document.xml': '<w:document/>',
    })
    const filePath = writeFixture('brand.docx', buf)
    const r = await readOfficeMasterThemeFromFile(filePath)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.format).toBe('word')
      expect(r.tokens.primary).toBe('4472C4')
    }
  })

  it('STORE(不压缩)条目同样可读', async () => {
    const buf = await buildZip(
      { '[Content_Types].xml': CONTENT_TYPES, 'xl/theme/theme1.xml': officeThemeXml() },
      { compression: 'STORE' },
    )
    const r = await readOfficeMasterThemeFromFile(writeFixture('sheet.xlsx', buf))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.format).toBe('spreadsheet')
  })

  it('非 zip / 缺 [Content_Types].xml / 缺主题部件都拒绝', async () => {
    const notZip = writeFixture('fake.docx', 'this is not a zip file at all')
    const r1 = await readOfficeMasterThemeFromFile(notZip)
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('OOXML')

    const noTypes = writeFixture('no-types.docx', await buildZip({ 'word/theme/theme1.xml': officeThemeXml() }))
    const r2 = await readOfficeMasterThemeFromFile(noTypes)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('[Content_Types].xml')

    const noTheme = writeFixture('no-theme.docx', await buildZip({ '[Content_Types].xml': CONTENT_TYPES }))
    const r3 = await readOfficeMasterThemeFromFile(noTheme)
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.error).toContain('未找到主题部件')
  })

  it('扩展名与内容不符 → 报错并列出实际主题部件', async () => {
    const buf = await buildZip({
      '[Content_Types].xml': CONTENT_TYPES,
      'ppt/theme/theme1.xml': officeThemeXml(),
    })
    const r = await readOfficeMasterThemeFromFile(writeFixture('mislabelled.docx', buf))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('ppt/theme/theme1.xml')
      expect(r.error).toContain('扩展名可能与内容不符')
    }
  })

  it('不支持的扩展名 / 不存在的文件 / 空文件 / 目录都拒绝', async () => {
    const r1 = await readOfficeMasterThemeFromFile(writeFixture('a.txt', 'x'))
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('不支持的文件类型')

    const r2 = await readOfficeMasterThemeFromFile(path.join(dir, 'missing.docx'))
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('不存在')

    const r3 = await readOfficeMasterThemeFromFile(writeFixture('empty.docx', ''))
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.error).toContain('为空')

    // 目录但带合法扩展名 → 走到「不是普通文件」分支
    const nestedDir = path.join(dir, 'nested.docx')
    fs.mkdirSync(nestedDir)
    const r4 = await readOfficeMasterThemeFromFile(nestedDir)
    expect(r4.ok).toBe(false)
    if (!r4.ok) expect(r4.error).toContain('不是普通文件')
  })

  it('解压炸弹防护:声明解压大小超 4 MiB 在解压前拦截', async () => {
    const huge = officeThemeXml().replace('</a:theme>', `<a:padding>${'A'.repeat(4 * 1024 * 1024)}</a:padding></a:theme>`)
    const buf = await buildZip({ '[Content_Types].xml': CONTENT_TYPES, 'word/theme/theme1.xml': huge })
    // 重复 'A' 压缩后很小,但声明的解压大小超限
    expect(buf.length).toBeLessThan(MAX_IMPORT_FILE_BYTES)
    const r = await readOfficeMasterThemeFromFile(writeFixture('bomb.docx', buf))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('超过上限')
  })
})

describe('UserTemplateCatalog.importMasterFromFile 全链路', () => {
  function validWordZip(): Promise<Buffer> {
    return buildZip({
      '[Content_Types].xml': CONTENT_TYPES,
      'word/theme/theme1.xml': officeThemeXml(),
    })
  }

  it('导入 → 存档原件 + 写清单 + 收录 + 可解析 + 可删除', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    const source = writeFixture('Corporate Brand.docx', await validWordZip())

    const result = await catalog.importMasterFromFile(source)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.entry.id).toBe('corporate-brand')
    expect(result.entry.importedFormat).toBe('word')
    expect(result.entry.importedFrom).toBe('Corporate Brand.docx')

    // 原件按原样存档
    const masterCopy = path.join(dir, 'masters', 'corporate-brand.docx')
    expect(fs.existsSync(masterCopy)).toBe(true)
    expect(fs.readFileSync(masterCopy).equals(fs.readFileSync(source))).toBe(true)

    // 清单被扫描收录,视图带溯源字段
    const view = catalog.view()
    const entry = view.user.find(item => item.id === 'corporate-brand')
    expect(entry).toBeDefined()
    expect(entry?.importedFrom).toBe('Corporate Brand.docx')
    expect(view.errors).toHaveLength(0)

    // 生成端可解析,令牌与纯解析一致
    const resolved = resolveArtifactTemplate('corporate-brand', catalog)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.theme.primary).toBe('4472C4')
      expect(resolved.theme.titleFontFamily).toBe('Cambria')
    }

    // 删除 → 清单与原件一起清理
    const removed = await catalog.remove('corporate-brand')
    expect(removed.ok).toBe(true)
    expect(fs.existsSync(path.join(dir, 'corporate-brand.json'))).toBe(false)
    expect(fs.existsSync(masterCopy)).toBe(false)
    expect(resolveArtifactTemplate('corporate-brand', catalog).ok).toBe(false)
  })

  it('同 id 重复导入 → 报错不造重复', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    const source = writeFixture('brand.docx', await validWordZip())
    expect((await catalog.importMasterFromFile(source)).ok).toBe(true)
    const second = await catalog.importMasterFromFile(source)
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.error).toContain('已存在')
  })

  it('纯中文文件名 → master-1 回退,label 保留原文', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    const source = writeFixture('公司品牌模板.docx', await validWordZip())
    const result = await catalog.importMasterFromFile(source)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.entry.id).toBe('master-1')
    expect(result.entry.label).toBe('公司品牌模板')
  })

  it('源文件不存在 / 路径无效 → 如实报错', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    const r1 = await catalog.importMasterFromFile(path.join(dir, 'missing.docx'))
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('不存在')
    const r2 = await catalog.importMasterFromFile('')
    expect(r2.ok).toBe(false)
  })

  it('损坏容器 → 报错且不留半套状态', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    const source = writeFixture('broken.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xff]))
    const r = await catalog.importMasterFromFile(source)
    expect(r.ok).toBe(false)
    expect(fs.existsSync(path.join(dir, 'masters'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'broken.json'))).toBe(false)
  })

  it('真实 pptxgenjs 生成物可导回(字体来自主题设置)', async () => {
    const pptx = new PptxGenJS()
    pptx.layout = 'LAYOUT_WIDE'
    pptx.theme = { headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei' }
    const slide = pptx.addSlide()
    slide.addText('hello', { x: 1, y: 1 })
    const buf = await pptx.write({ outputType: 'nodebuffer' })
    const source = writeFixture('generated.pptx', Buffer.isBuffer(buf) ? buf : Buffer.from(buf as ArrayBuffer))

    const catalog = UserTemplateCatalog.createForTest(dir)
    const result = await catalog.importMasterFromFile(source)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const resolved = resolveArtifactTemplate(result.entry.id, catalog)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.theme.fontFamily).toBe('Microsoft YaHei')
      expect(resolved.theme.titleFontFamily).toBe('Microsoft YaHei')
      // pptxgenjs 写入 Office 默认配色(accent1 = 4472C4)
      expect(resolved.theme.primary).toBe('4472C4')
    }
  })

  it('真实 exceljs 生成物可导回(Office 经典配色)', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('S1')
    ws.getCell('A1').value = 'x'
    const buf = await wb.xlsx.writeBuffer()
    const source = writeFixture('generated.xlsx', Buffer.from(buf as ArrayBuffer))

    const catalog = UserTemplateCatalog.createForTest(dir)
    const result = await catalog.importMasterFromFile(source)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const resolved = resolveArtifactTemplate(result.entry.id, catalog)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.theme.titleFontFamily).toBe('Cambria')
      expect(resolved.theme.primary).toBe('4F81BD')
    }
  })
})

describe('清单 schema 扩展(importedFrom / importedFormat)', () => {
  function validManifest(id = 'brandx'): Record<string, unknown> {
    return {
      id,
      label: '品牌模板',
      fontFamily: 'BrandSans',
      titleFontFamily: 'BrandSans Bold',
      primary: '1F3A5F',
      primaryDark: '14263D',
      accent: '0F766E',
      highlight: 'D97706',
      surface: 'F4F7FA',
      surfaceAlt: 'E9EFF5',
      text: '172033',
      muted: '64748B',
      border: 'CBD5E1',
    }
  }

  it('接受合法的母版溯源字段', () => {
    const manifest = { ...validManifest(), importedFrom: '公司.potx', importedFormat: 'presentation' }
    const r = parseUserTemplateManifest(manifest, 'brandx.json')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.importedFrom).toBe('公司.potx')
      expect(r.importedFormat).toBe('presentation')
    }
  })

  it('拒绝非法的 importedFormat / importedFrom', () => {
    const badFormat = { ...validManifest(), importedFormat: 'keynote' }
    expect(parseUserTemplateManifest(badFormat, 'brandx.json').ok).toBe(false)

    const emptyFrom = { ...validManifest(), importedFrom: '   ' }
    expect(parseUserTemplateManifest(emptyFrom, 'brandx.json').ok).toBe(false)

    const controlFrom = { ...validManifest(), importedFrom: 'a\u0007b.docx' }
    expect(parseUserTemplateManifest(controlFrom, 'brandx.json').ok).toBe(false)

    const longFrom = { ...validManifest(), importedFrom: 'x'.repeat(121) }
    expect(parseUserTemplateManifest(longFrom, 'brandx.json').ok).toBe(false)
  })
})