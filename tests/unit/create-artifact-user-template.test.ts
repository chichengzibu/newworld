/**
 * create_artifact × 用户模板集成回归
 * 盯的是「目录里的模板真的影响生成」:用户模板字体真实落进 docx、
 * 未知模板 id 拒绝且错误信息列出全部可用模板、内置模板不受用户目录
 * 影响(保留 id 的用户文件无效)、metadata 枚举/描述动态含用户模板。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import {
  CreateArtifactTool,
  CreateArtifactToolMetadata,
} from '../../electron/agent/tools/CreateArtifactTool'
import { UserTemplateCatalog } from '../../electron/agent/artifacts/userTemplates'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')

function brandManifest(id = 'brandx'): Record<string, unknown> {
  return {
    id,
    label: '品牌模板',
    description: '品牌色与字体',
    fontFamily: 'BrandSans',
    titleFontFamily: 'BrandSerif',
    primary: '123456',
    primaryDark: '654321',
    accent: 'ABCDEF',
    highlight: '111111',
    surface: '222222',
    surfaceAlt: '333333',
    text: '444444',
    muted: '555555',
    border: '666666',
  }
}

let dir: string

beforeEach(() => {
  setHost(new TestHost())
  fs.mkdirSync(WORKSPACE, { recursive: true })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-artifact-tpl-'))
})

afterEach(() => {
  for (const f of fs.readdirSync(WORKSPACE)) {
    fs.rmSync(path.join(WORKSPACE, f), { force: true, recursive: true })
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

async function docxParts(filePath: string): Promise<{ documentXml: string; stylesXml: string }> {
  const zip = await JSZip.loadAsync(fs.readFileSync(filePath))
  const doc = zip.file('word/document.xml')
  const styles = zip.file('word/styles.xml')
  expect(doc, 'docx 应含 word/document.xml').toBeTruthy()
  expect(styles, 'docx 应含 word/styles.xml').toBeTruthy()
  return { documentXml: await doc!.async('string'), stylesXml: await styles!.async('string') }
}

describe('create_artifact × 用户模板', () => {
  it('用户模板的字体真实落进 docx', async () => {
    fs.writeFileSync(path.join(dir, 'brandx.json'), JSON.stringify(brandManifest()), 'utf-8')
    const catalog = UserTemplateCatalog.createForTest(dir)
    const tool = new CreateArtifactTool(catalog)
    const r = await tool.execute({
      type: 'document',
      filename: '品牌文档',
      template: 'brandx',
      content: '# 品牌文档\n\n正文段落',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.result).toContain('品牌模板')
    expect(r.result).toContain('brandx')

    // 与 golden 测试同口径:字体在 word/styles.xml,正文色令牌在 document.xml
    const { documentXml, stylesXml } = await docxParts(r.artifacts![0].path)
    expect(stylesXml).toContain('BrandSans')
    expect(stylesXml).toContain('BrandSerif')
    expect(documentXml).toContain('444444')
  })

  it('未知模板 id 拒绝,错误信息列出内置与用户模板', async () => {
    fs.writeFileSync(path.join(dir, 'brandx.json'), JSON.stringify(brandManifest()), 'utf-8')
    const catalog = UserTemplateCatalog.createForTest(dir)
    const tool = new CreateArtifactTool(catalog)
    const r = await tool.execute({
      type: 'document', filename: 'x', template: 'ghost', content: '内容',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('professional')
    expect(r.error).toContain('minimal')
    expect(r.error).toContain('brandx')
    expect(fs.existsSync(path.join(WORKSPACE, 'x.docx'))).toBe(false)
  })

  it('用户目录里的保留 id 无效,内置模板不受影响', async () => {
    fs.writeFileSync(
      path.join(dir, 'professional.json'),
      JSON.stringify(brandManifest('professional')),
      'utf-8',
    )
    const catalog = UserTemplateCatalog.createForTest(dir)
    const tool = new CreateArtifactTool(catalog)
    await catalog.ensureScanned()
    expect(catalog.ids()).toEqual([])
    expect(catalog.view().errors[0].error).toContain('保留')

    const r = await tool.execute({
      type: 'document', filename: '内置', template: 'professional', content: '内容',
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toContain('专业商务')
  })

  it('metadata 枚举/描述动态含用户模板(单例目录扫描后)', async () => {
    const tplDir = path.join(TEST_USER_DATA, 'office-templates')
    fs.mkdirSync(tplDir, { recursive: true })
    fs.writeFileSync(path.join(tplDir, 'brandx.json'), JSON.stringify(brandManifest()), 'utf-8')
    try {
      const catalog = UserTemplateCatalog.getInstance()
      await catalog.refresh()

      const props = (CreateArtifactToolMetadata.parametersJson as Record<string, any>).properties
      expect(props.template.enum).toContain('professional')
      expect(props.template.enum).toContain('minimal')
      expect(props.template.enum).toContain('brandx')
      expect(CreateArtifactToolMetadata.description).toContain('brandx')
    } finally {
      fs.rmSync(tplDir, { recursive: true, force: true })
      await UserTemplateCatalog.getInstance().refresh()
    }
  })
})
