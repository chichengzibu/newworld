/**
 * 用户 Office 模板目录测试(template catalog v1)
 * 盯的是 fail-closed:清单不合格不静默回退,记为 error 条目如实列出;
 * 内置 id 保留、id 必须与文件名一致、原型污染键拒绝、remove 不碰内置
 * 且无路径穿越面;目录不存在是诚实空态,不抛异常。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  parseUserTemplateManifest,
  resolveArtifactTemplate,
  UserTemplateCatalog,
} from '../../electron/agent/artifacts/userTemplates'

const COLOR_TOKENS = [
  'primary', 'primaryDark', 'accent', 'highlight',
  'surface', 'surfaceAlt', 'text', 'muted', 'border',
]

function validManifest(id = 'brandx'): Record<string, unknown> {
  return {
    id,
    label: '品牌模板',
    description: '官方品牌色与字体',
    author: '品牌组',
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

function writeTemplate(fileName: string, content: unknown): string {
  const filePath = path.join(dir, fileName)
  fs.writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf-8')
  return filePath
}

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-user-templates-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('parseUserTemplateManifest fail-closed', () => {
  it('接受合格清单', () => {
    const r = parseUserTemplateManifest(validManifest(), 'brandx.json')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.theme.id).toBe('brandx')
    expect(r.theme.label).toBe('品牌模板')
    expect(r.theme.fontFamily).toBe('BrandSans')
    expect(r.theme.primary).toBe('1F3A5F')
    expect(r.author).toBe('品牌组')
  })

  it('拒绝非对象与数组', () => {
    expect(parseUserTemplateManifest(null, 'brandx.json').ok).toBe(false)
    expect(parseUserTemplateManifest('x', 'brandx.json').ok).toBe(false)
    expect(parseUserTemplateManifest([], 'brandx.json').ok).toBe(false)
  })

  it('拒绝原型污染键', () => {
    // 文件来源是 JSON.parse,__proto__ 会成为自有属性
    const polluted: Record<string, unknown> = JSON.parse('{"__proto__": {"x": 1}}')
    expect(Object.keys(polluted)).toContain('__proto__')
    Object.assign(polluted, validManifest())
    const r = parseUserTemplateManifest(polluted, 'brandx.json')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('原型污染')
  })

  it('拒绝非法 id / 保留内置 id / id 与文件名不一致', () => {
    const upper = validManifest('BrandX')
    expect(parseUserTemplateManifest(upper, 'BrandX.json').ok).toBe(false)

    const traversal = validManifest('../evil')
    expect(parseUserTemplateManifest(traversal, '../evil.json').ok).toBe(false)

    const reserved = validManifest('professional')
    const r = parseUserTemplateManifest(reserved, 'professional.json')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('保留')

    const mismatch = validManifest('brandx')
    const m = parseUserTemplateManifest(mismatch, 'other.json')
    expect(m.ok).toBe(false)
    if (!m.ok) expect(m.error).toContain('不一致')

    const missing = validManifest()
    delete missing.id
    expect(parseUserTemplateManifest(missing, 'brandx.json').ok).toBe(false)
  })

  it('每个颜色令牌缺失或非法都整包拒绝', () => {
    for (const token of COLOR_TOKENS) {
      const missing = validManifest()
      delete missing[token]
      expect(parseUserTemplateManifest(missing, 'brandx.json').ok, `缺 ${token} 应拒绝`).toBe(false)

      const bad = validManifest()
      bad[token] = 'zzzzzz'
      expect(parseUserTemplateManifest(bad, 'brandx.json').ok, `${token} 非法应拒绝`).toBe(false)
    }
  })

  it('字体缺失 / 超长 / 含控制字符都拒绝', () => {
    const missing = validManifest()
    delete missing.fontFamily
    expect(parseUserTemplateManifest(missing, 'brandx.json').ok).toBe(false)

    const long = validManifest()
    long.fontFamily = 'A'.repeat(81)
    expect(parseUserTemplateManifest(long, 'brandx.json').ok).toBe(false)

    const control = validManifest()
    control.titleFontFamily = 'Bad' + String.fromCharCode(7) + 'Font'
    expect(parseUserTemplateManifest(control, 'brandx.json').ok).toBe(false)
  })

  it('label / description / author 超限拒绝', () => {
    const longLabel = validManifest()
    longLabel.label = 'L'.repeat(41)
    expect(parseUserTemplateManifest(longLabel, 'brandx.json').ok).toBe(false)

    const longDesc = validManifest()
    longDesc.description = 'D'.repeat(121)
    expect(parseUserTemplateManifest(longDesc, 'brandx.json').ok).toBe(false)

    const longAuthor = validManifest()
    longAuthor.author = 'A'.repeat(61)
    expect(parseUserTemplateManifest(longAuthor, 'brandx.json').ok).toBe(false)
  })

  it('description / author 可省略', () => {
    const m = validManifest()
    delete m.description
    delete m.author
    const r = parseUserTemplateManifest(m, 'brandx.json')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.theme.description).toBe('')
    expect(r.author).toBeUndefined()
  })
})

describe('UserTemplateCatalog 生命周期', () => {
  it('目录不存在 → 诚实空态,不抛异常', async () => {
    const catalog = UserTemplateCatalog.createForTest(path.join(dir, 'not-exists'))
    await catalog.ensureScanned()
    expect(catalog.isScanned()).toBe(true)
    expect(catalog.ids()).toEqual([])
    const view = catalog.view()
    expect(view.builtin.map(t => t.id)).toEqual(['professional', 'minimal'])
    expect(view.user).toEqual([])
    expect(view.errors).toEqual([])
  })

  it('扫描合格模板并与内置并列', async () => {
    writeTemplate('brandx.json', validManifest())
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()
    expect(catalog.ids()).toEqual(['brandx'])
    expect(catalog.get('brandx')?.fontFamily).toBe('BrandSans')
    const view = catalog.view()
    expect(view.user).toHaveLength(1)
    expect(view.user[0]).toMatchObject({ id: 'brandx', label: '品牌模板', fileName: 'brandx.json' })
    expect(view.errors).toEqual([])
  })

  it('无效清单记为 error,不静默丢弃', async () => {
    writeTemplate('bad.json', '{ not json')
    writeTemplate('reserved.json', validManifest('professional'))
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()
    expect(catalog.ids()).toEqual([])
    const errors = catalog.view().errors
    expect(errors).toHaveLength(2)
    expect(errors.map(e => e.fileName).sort()).toEqual(['bad.json', 'reserved.json'])
  })

  it('refresh 能发现新增文件', async () => {
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()
    expect(catalog.ids()).toEqual([])
    writeTemplate('brandx.json', validManifest())
    await catalog.refresh()
    expect(catalog.ids()).toEqual(['brandx'])
  })

  it('remove 只删目标文件;内置 / 非法 id / 不存在都拒绝', async () => {
    writeTemplate('brandx.json', validManifest())
    writeTemplate('other.json', validManifest('other'))
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()

    const builtin = await catalog.remove('professional')
    expect(builtin.ok).toBe(false)
    const badId = await catalog.remove('../evil')
    expect(badId.ok).toBe(false)
    const missing = await catalog.remove('ghost')
    expect(missing.ok).toBe(false)

    const gone = await catalog.remove('brandx')
    expect(gone.ok).toBe(true)
    expect(fs.existsSync(path.join(dir, 'brandx.json'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'other.json'))).toBe(true)
    expect(catalog.ids()).toEqual(['other'])
  })

  it('超大文件如实记录并拒绝', async () => {
    const huge = validManifest()
    huge.description = 'x'.repeat(17 * 1024)
    writeTemplate('huge.json', huge)
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()
    expect(catalog.ids()).toEqual([])
    expect(catalog.view().errors[0].error).toContain('16384')
  })

  it('文件数超过上限时截断并如实记录', async () => {
    for (let i = 0; i < 65; i++) {
      const id = `t${String(i).padStart(3, '0')}`
      writeTemplate(`${id}.json`, validManifest(id))
    }
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()
    expect(catalog.ids()).toHaveLength(64)
    expect(catalog.view().errors.some(e => e.error.includes('超过 64'))).toBe(true)
  })
})

describe('resolveArtifactTemplate 统一解析', () => {
  it('省略用内置默认;内置优先;用户模板可用;未知 id 报错列出全部可用', async () => {
    writeTemplate('brandx.json', validManifest())
    const catalog = UserTemplateCatalog.createForTest(dir)
    await catalog.ensureScanned()

    const omitted = resolveArtifactTemplate(undefined, catalog)
    expect(omitted.ok).toBe(true)
    if (omitted.ok) expect(omitted.theme.id).toBe('professional')

    const builtin = resolveArtifactTemplate('minimal', catalog)
    expect(builtin.ok).toBe(true)
    if (builtin.ok) expect(builtin.theme.id).toBe('minimal')

    const user = resolveArtifactTemplate('brandx', catalog)
    expect(user.ok).toBe(true)
    if (user.ok) expect(user.theme.fontFamily).toBe('BrandSans')

    const bad = resolveArtifactTemplate('ghost', catalog)
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.error).toContain('professional')
      expect(bad.error).toContain('minimal')
      expect(bad.error).toContain('brandx')
    }
  })
})
