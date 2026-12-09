/**
 * New World - 用户 Office 模板目录(template catalog v1)
 *
 * 【要补的短板】此前只有 professional / minimal 两套内置主题,用户无法定义
 * 自己的品牌模板。本模块加一层:用户模板 = 放在 userData/office-templates/
 * 下的单个 JSON 文件(纯数据:字体 + 颜色令牌,不含任何可执行代码),扫描
 * 校验合格后与内置模板并列进入目录,供 create_artifact 选用。
 *
 * 【fail-closed】清单校验不合格不静默回退:记为 error 条目如实列出,生成
 * 端拒绝使用。上限:单文件 ≤16 KiB、目录 ≤64 个文件、id 必须与文件名一致、
 * 内置 id 保留、颜色必须 6 位十六进制、字体禁止控制字符、原型污染键拒绝。
 *
 * 【信任模型】用户模板是惰性数据,不执行代码、不加载模块,风险面远小于
 * 插件 SDK;remove 只删模板目录下的单个 JSON 文件,内置模板不可删除。
 *
 * 【母版导入 v1】importMasterFromFile() 读取真实 OOXML 模板文件
 * (.docx/.pptx/.xlsx 等,解析见 officeMasterImport),提取主题部件的
 * 配色与字体方案派生出用户模板;原始母版按原样存档到 masters/ 子目录
 * 供溯源,删除模板时一并清理。导入全程 fail-closed,任一步失败都不留
 * 半套状态。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'
import { LogManager } from '../../core/LogManager'
import {
  DEFAULT_OFFICE_TEMPLATE,
  OFFICE_TEMPLATE_IDS,
  listOfficeTemplates,
  resolveOfficeTemplate,
  type OfficeRenderTheme,
} from './officeTemplates'
import {
  MAX_IMPORTED_FROM_LEN,
  OFFICE_MASTER_FORMATS,
  OFFICE_MASTER_FORMAT_LABELS,
  deriveMasterLabel,
  deriveMasterTemplateId,
  readOfficeMasterThemeFromFile,
  sanitizeImportedFrom,
  type OfficeMasterFormat,
} from './officeMasterImport'

export const USER_TEMPLATE_DIRNAME = 'office-templates'

const MAX_MANIFEST_BYTES = 16 * 1024
const MAX_FILE_COUNT = 64
const MAX_ID_LEN = 64
const MAX_LABEL_LEN = 40
const MAX_DESCRIPTION_LEN = 120
const MAX_FONT_LEN = 80
const MAX_AUTHOR_LEN = 60
const ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/
const COLOR_PATTERN = /^[0-9A-Fa-f]{6}$/
/** 字体名禁止控制字符(C0 + DEL);用码位判断,不引入 control-regex */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
/** 母版原件存档子目录(目录扫描只看顶层 JSON,子目录天然被忽略) */
export const MASTERS_DIRNAME = 'masters'

const FONT_TOKENS = ['fontFamily', 'titleFontFamily'] as const
const COLOR_TOKENS = [
  'primary', 'primaryDark', 'accent', 'highlight',
  'surface', 'surfaceAlt', 'text', 'muted', 'border',
] as const

export interface UserTemplateRecord {
  source: 'user'
  theme: OfficeRenderTheme
  /** 清单可选作者(展示用,不参与渲染) */
  author?: string
  /** 母版导入来源文件名(展示 + 溯源) */
  importedFrom?: string
  /** 母版格式(仅母版导入条目有) */
  importedFormat?: OfficeMasterFormat
  fileName: string
  filePath: string
}

export interface UserTemplateError {
  fileName: string
  error: string
}

/** 目录视图条目(IPC / preload / 渲染层类型共用形状) */
export interface OfficeTemplateCatalogEntry {
  id: string
  label: string
  description: string
  author?: string
  fileName?: string
  /** 母版导入来源文件名(仅母版导入条目有) */
  importedFrom?: string
  /** 母版格式(仅母版导入条目有) */
  importedFormat?: OfficeMasterFormat
}

export interface OfficeTemplateCatalogErrorView {
  fileName: string
  error: string
}

export interface OfficeTemplateCatalogView {
  builtin: OfficeTemplateCatalogEntry[]
  user: OfficeTemplateCatalogEntry[]
  errors: OfficeTemplateCatalogErrorView[]
}

export type UserTemplateManifestParseResult =
  | {
      ok: true
      theme: OfficeRenderTheme
      author?: string
      importedFrom?: string
      importedFormat?: OfficeMasterFormat
    }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * fail-closed 清单校验:任何一项不合格都整包拒绝。
 * fileName 用于与 id 交叉核对(两者必须一致),防止「文件内容与文件名不符」。
 */
export function parseUserTemplateManifest(
  raw: unknown,
  fileName: string,
): UserTemplateManifestParseResult {
  if (!isPlainObject(raw)) return { ok: false, error: 'manifest 必须是 JSON 对象' }
  for (const key of Object.keys(raw)) {
    if (BLOCKED_KEYS.has(key)) return { ok: false, error: `原型污染键被拒绝: ${key}` }
  }

  const id = raw.id
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LEN || !ID_PATTERN.test(id)) {
    return { ok: false, error: 'id 必须是 1-64 位小写字母/数字/点/连字符,且以字母或数字开头' }
  }
  const stem = fileName.replace(/\.json$/i, '')
  if (stem !== id) {
    return { ok: false, error: `id 与文件名不一致: 文件是 ${stem},manifest 声明 ${id}` }
  }
  if ((OFFICE_TEMPLATE_IDS as readonly string[]).includes(id)) {
    return { ok: false, error: `内置模板 id 保留: ${id}` }
  }

  const label = raw.label
  if (typeof label !== 'string' || !label.trim() || label.trim().length > MAX_LABEL_LEN) {
    return { ok: false, error: `label 必须是 1-${MAX_LABEL_LEN} 字符` }
  }

  let description = ''
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || raw.description.length > MAX_DESCRIPTION_LEN) {
      return { ok: false, error: `description 必须是不超过 ${MAX_DESCRIPTION_LEN} 字符的字符串` }
    }
    description = raw.description
  }

  let author: string | undefined
  if (raw.author !== undefined) {
    if (typeof raw.author !== 'string' || raw.author.length > MAX_AUTHOR_LEN) {
      return { ok: false, error: `author 必须是不超过 ${MAX_AUTHOR_LEN} 字符的字符串` }
    }
    author = raw.author
  }

  let importedFrom: string | undefined
  if (raw.importedFrom !== undefined) {
    if (
      typeof raw.importedFrom !== 'string' || !raw.importedFrom.trim() ||
      raw.importedFrom.length > MAX_IMPORTED_FROM_LEN || hasControlChar(raw.importedFrom)
    ) {
      return {
        ok: false,
        error: `importedFrom 必须是不超过 ${MAX_IMPORTED_FROM_LEN} 字符的非空文件名,禁止控制字符`,
      }
    }
    importedFrom = raw.importedFrom
  }
  let importedFormat: OfficeMasterFormat | undefined
  if (raw.importedFormat !== undefined) {
    if (
      typeof raw.importedFormat !== 'string' ||
      !(OFFICE_MASTER_FORMATS as readonly string[]).includes(raw.importedFormat)
    ) {
      return { ok: false, error: 'importedFormat 必须是 word / spreadsheet / presentation 之一' }
    }
    importedFormat = raw.importedFormat as OfficeMasterFormat
  }

  const fontValues: Record<string, string> = {}
  for (const token of FONT_TOKENS) {
    const value = raw[token]
    if (
      typeof value !== 'string' || !value.trim() ||
      value.length > MAX_FONT_LEN || hasControlChar(value)
    ) {
      return { ok: false, error: `${token} 必须是不超过 ${MAX_FONT_LEN} 字符的非空字体名,禁止控制字符` }
    }
    fontValues[token] = value
  }

  const colorValues: Record<string, string> = {}
  for (const token of COLOR_TOKENS) {
    const value = raw[token]
    if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) {
      return { ok: false, error: `${token} 必须是 6 位十六进制颜色(如 1F3A5F)` }
    }
    colorValues[token] = value
  }

  const theme: OfficeRenderTheme = {
    id,
    label: label.trim(),
    description,
    fontFamily: fontValues.fontFamily,
    titleFontFamily: fontValues.titleFontFamily,
    primary: colorValues.primary,
    primaryDark: colorValues.primaryDark,
    accent: colorValues.accent,
    highlight: colorValues.highlight,
    surface: colorValues.surface,
    surfaceAlt: colorValues.surfaceAlt,
    text: colorValues.text,
    muted: colorValues.muted,
    border: colorValues.border,
  }
  return {
    ok: true,
    theme,
    ...(author !== undefined ? { author } : {}),
    ...(importedFrom !== undefined ? { importedFrom } : {}),
    ...(importedFormat !== undefined ? { importedFormat } : {}),
  }
}

export class UserTemplateCatalog {
  private static instance: UserTemplateCatalog | null = null
  private log = LogManager.getInstance()
  private readonly dir: string
  private scanned = false
  private records = new Map<string, UserTemplateRecord>()
  private errors: UserTemplateError[] = []

  constructor(dir?: string) {
    this.dir = dir ?? path.join(getHost().getPath('userData'), USER_TEMPLATE_DIRNAME)
  }

  static getInstance(): UserTemplateCatalog {
    if (!UserTemplateCatalog.instance) UserTemplateCatalog.instance = new UserTemplateCatalog()
    return UserTemplateCatalog.instance
  }

  /** 测试注入:直接指向临时目录,避开宿主单例 */
  static createForTest(dir: string): UserTemplateCatalog {
    return new UserTemplateCatalog(dir)
  }

  get dirPath(): string {
    return this.dir
  }

  isScanned(): boolean {
    return this.scanned
  }

  /** 首次扫描(幂等);后续手动增量用 refresh() */
  async ensureScanned(): Promise<void> {
    if (this.scanned) return
    await this.scanOnce()
  }

  /** 强制重扫(用户手动增删文件后、或 remove 之后) */
  async refresh(): Promise<void> {
    await this.scanOnce()
  }

  private async scanOnce(): Promise<void> {
    const records = new Map<string, UserTemplateRecord>()
    const errors: UserTemplateError[] = []
    try {
      const entries = await fs.readdir(this.dir, { withFileTypes: true })
      const jsonFiles = entries
        .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b))
      if (jsonFiles.length > MAX_FILE_COUNT) {
        errors.push({ fileName: '(目录)', error: `模板文件超过 ${MAX_FILE_COUNT} 个,只处理前 ${MAX_FILE_COUNT} 个` })
        jsonFiles.length = MAX_FILE_COUNT
      }
      for (const fileName of jsonFiles) {
        const filePath = path.join(this.dir, fileName)
        try {
          const stat = await fs.stat(filePath)
          if (stat.size > MAX_MANIFEST_BYTES) {
            errors.push({ fileName, error: `manifest 超过 ${MAX_MANIFEST_BYTES} 字节` })
            continue
          }
          const text = await fs.readFile(filePath, 'utf-8')
          let raw: unknown
          try {
            raw = JSON.parse(text)
          } catch {
            errors.push({ fileName, error: 'JSON 解析失败' })
            continue
          }
          const parsed = parseUserTemplateManifest(raw, fileName)
          if (!parsed.ok) {
            errors.push({ fileName, error: parsed.error })
            continue
          }
          if (records.has(parsed.theme.id)) {
            errors.push({ fileName, error: `id 重复: ${parsed.theme.id}` })
            continue
          }
          records.set(parsed.theme.id, {
            source: 'user',
            theme: parsed.theme,
            ...(parsed.author !== undefined ? { author: parsed.author } : {}),
            ...(parsed.importedFrom !== undefined ? { importedFrom: parsed.importedFrom } : {}),
            ...(parsed.importedFormat !== undefined ? { importedFormat: parsed.importedFormat } : {}),
            fileName,
            filePath,
          })
        } catch (error) {
          errors.push({
            fileName,
            error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
      }
    } catch (error) {
      // 目录不存在是正常空态;其它失败如实记录,不抛出
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        this.log.warn('[UserTemplates] 目录扫描失败(非致命):', error)
        errors.push({
          fileName: '(目录)',
          error: `扫描失败: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    this.records = records
    this.errors = errors
    this.scanned = true
  }

  /** 目录视图:内置 + 合格用户模板 + 无效条目(如实列出) */
  view(): OfficeTemplateCatalogView {
    return {
      builtin: listOfficeTemplates().map(t => ({
        id: t.id,
        label: t.label,
        description: t.description,
      })),
      user: Array.from(this.records.values()).map(record => ({
        id: record.theme.id,
        label: record.theme.label,
        description: record.theme.description,
        ...(record.author ? { author: record.author } : {}),
        ...(record.importedFrom ? { importedFrom: record.importedFrom } : {}),
        ...(record.importedFormat ? { importedFormat: record.importedFormat } : {}),
        fileName: record.fileName,
      })),
      errors: this.errors.map(e => ({ fileName: e.fileName, error: e.error })),
    }
  }

  /** 合格用户模板 id(扫描完成后才有;首次扫描前为空) */
  ids(): string[] {
    return Array.from(this.records.keys()).sort()
  }

  get(id: string): OfficeRenderTheme | null {
    return this.records.get(id)?.theme ?? null
  }

  /** 删除用户模板(单个 JSON 文件)。内置不可删;id 必须匹配文件名模式,无路径穿越面。 */
  async remove(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
    await this.ensureScanned()
    if ((OFFICE_TEMPLATE_IDS as readonly string[]).includes(id)) {
      return { ok: false, error: `内置模板不可删除: ${id}` }
    }
    if (id.length === 0 || id.length > MAX_ID_LEN || !ID_PATTERN.test(id)) {
      return { ok: false, error: 'id 不合法' }
    }
    const target = path.join(this.dir, `${id}.json`)
    try {
      await fs.unlink(target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') return { ok: false, error: `模板不存在: ${id}` }
      return { ok: false, error: `删除失败: ${error instanceof Error ? error.message : String(error)}` }
    }
    await this.removeMasterFiles(id)
    await this.scanOnce()
    return { ok: true }
  }

  /** 清理某 id 的母版原件(masters/<id>.*);目录不存在是正常空态,其它失败只告警不阻断 */
  private async removeMasterFiles(id: string): Promise<void> {
    const mastersDir = path.join(this.dir, MASTERS_DIRNAME)
    try {
      const entries = await fs.readdir(mastersDir, { withFileTypes: true })
      const prefix = `${id}.`
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) continue
        await fs.unlink(path.join(mastersDir, entry.name))
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') this.log.warn('[UserTemplates] 母版原件清理失败(非致命):', error)
    }
  }

  /**
   * 导入真实 OOXML 母版:解析主题部件 → 派生 id → 原件存档 masters/ →
   * 写 JSON 清单 → 重扫收录。任一步失败都尽力回滚已写入的文件,不留
   * 半套状态;导入出的模板与手工 JSON 模板同权:可预览、可生成、可删除。
   */
  async importMasterFromFile(
    sourcePath: string,
  ): Promise<{ ok: true; entry: OfficeTemplateCatalogEntry } | { ok: false; error: string }> {
    const rawPath = String(sourcePath ?? '')
    const sourceName = path.basename(rawPath)
    if (!sourceName || sourceName === '.' || sourceName === '..') {
      return { ok: false, error: '源文件路径无效' }
    }
    const absolute = path.resolve(rawPath)
    await this.ensureScanned()

    const idResult = deriveMasterTemplateId(sourceName, id => this.records.has(id), OFFICE_TEMPLATE_IDS)
    if (!idResult.ok) return idResult
    const id = idResult.id

    const readResult = await readOfficeMasterThemeFromFile(absolute)
    if (!readResult.ok) return readResult

    const importedFrom = sanitizeImportedFrom(sourceName)
    if (!importedFrom) return { ok: false, error: '无法从源文件名派生来源名(全是控制字符?)' }
    const label = deriveMasterLabel(sourceName)
    const description = `母版导入(${OFFICE_MASTER_FORMAT_LABELS[readResult.format]}):${importedFrom}`
      .slice(0, MAX_DESCRIPTION_LEN)
    const ext = path.extname(sourceName).toLowerCase()
    const mastersDir = path.join(this.dir, MASTERS_DIRNAME)
    const manifestPath = path.join(this.dir, `${id}.json`)
    const tokens = readResult.tokens

    try {
      await fs.mkdir(mastersDir, { recursive: true })
      // 同 id 重导入:先清掉旧原件,避免孤儿叠加
      await this.removeMasterFiles(id)
      await fs.copyFile(absolute, path.join(mastersDir, `${id}${ext}`))
      const manifest = {
        id,
        label,
        description,
        fontFamily: tokens.fontFamily,
        titleFontFamily: tokens.titleFontFamily,
        primary: tokens.primary,
        primaryDark: tokens.primaryDark,
        accent: tokens.accent,
        highlight: tokens.highlight,
        surface: tokens.surface,
        surfaceAlt: tokens.surfaceAlt,
        text: tokens.text,
        muted: tokens.muted,
        border: tokens.border,
        importedFrom,
        importedFormat: readResult.format,
      }
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
    } catch (error) {
      await this.removeMasterFiles(id)
      return { ok: false, error: `导入失败: ${error instanceof Error ? error.message : String(error)}` }
    }

    await this.refresh()
    const record = this.records.get(id)
    if (!record) {
      // 清单被自己的扫描拒绝(理论上不会发生):回滚,不把半套状态留给用户
      const errorEntry = this.errors.find(item => item.fileName === `${id}.json`)
      await this.removeMasterFiles(id)
      await fs.unlink(manifestPath).catch(() => undefined)
      return { ok: false, error: `导入后清单被拒绝: ${errorEntry?.error ?? '未知原因'}` }
    }
    return {
      ok: true,
      entry: {
        id,
        label: record.theme.label,
        description: record.theme.description,
        ...(record.importedFrom ? { importedFrom: record.importedFrom } : {}),
        ...(record.importedFormat ? { importedFormat: record.importedFormat } : {}),
        fileName: record.fileName,
      },
    }
  }
}

/**
 * create_artifact 的统一解析入口:内置优先,其次用户模板。
 * 调用前须先 ensureScanned(),否则查不到用户模板。
 */
export function resolveArtifactTemplate(
  raw: unknown,
  catalog: UserTemplateCatalog,
): { ok: true; theme: OfficeRenderTheme } | { ok: false; error: string } {
  const builtinResult = resolveOfficeTemplate(raw)
  if (builtinResult.ok) return { ok: true, theme: builtinResult.template }
  if (typeof raw !== 'string') return builtinResult
  const userTheme = catalog.get(raw)
  if (userTheme) return { ok: true, theme: userTheme }
  const available = [...OFFICE_TEMPLATE_IDS, ...catalog.ids()]
  return {
    ok: false,
    error: `template 必须是 ${available.join(' / ')} 之一;省略时使用 ${DEFAULT_OFFICE_TEMPLATE}`,
  }
}
