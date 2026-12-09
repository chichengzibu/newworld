/**
 * New World - create_artifact_batch 工具(批量套版 mail-merge)
 *
 * 【要补的短板】
 * 中文办公的经典批量场景:一份模板 + 一批数据 → N 份个性化成品
 * (工资条、通知单、客户报告、邀请函)。此前只有单份 create_artifact,
 * 批量只能逐份手调 —— 慢,且漏一份都没人知道。
 *
 * 【语义】
 * - 占位符 {{key}} 在内容字符串上逐条替换,发生在渲染器解析之前 ——
 *   Markdown / CSV / 幻灯片文本三种格式零改动共用同一套替换。
 * - 每条数据独立成败:某条缺字段只失败那一条,其余照常交付。
 * - 结果文本永远如实报告「成功 X / Y」并逐条列出失败原因,不粉饰。
 *
 * 【安全】
 * 与 create_artifact 同源:requiresPermission:true → ToolGate confirm,
 * headless 无确认桥拒绝;文件名经 safeFileName 清洗,路径固定
 * userData/workspace;单次上限 MAX_BATCH_ITEMS,防一次跑飞写爆磁盘。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'
import { LogManager } from '../../core/LogManager'
import type {
  PiPiTool,
  ToolExecResult,
  ProducedArtifact,
  ToolPermissionPreparation,
} from './Tool'
import {
  type ArtifactType,
  isArtifactType,
  OFFICE_TEMPLATE_IDS,
} from '../artifacts/officeTemplates'
import {
  resolveArtifactTemplate,
  UserTemplateCatalog,
} from '../artifacts/userTemplates'
import {
  renderDocumentArtifact,
  renderPresentationArtifact,
  renderSpreadsheetArtifact,
  type OfficeRenderInput,
} from '../artifacts/officeArtifactRenderer'
import { EXT_BY_TYPE, MIME_BY_TYPE, safeFileName } from '../artifacts/artifactFiles'
import {
  extractPlaceholders,
  renderFilename,
  resolveItemContent,
  type BatchRecord,
} from '../artifacts/batchMerge'

const log = LogManager.getInstance()

/** 单次批量上限:防一次跑飞写爆磁盘;超了直接拒绝,让模型分批 */
export const MAX_BATCH_ITEMS = 200

/** 结果文本里成功清单的展示上限(失败清单不截断 —— 要让用户能逐条修数据) */
const RESULT_LIST_LIMIT = 20

const TYPE_LABELS: Record<ArtifactType, string> = {
  document: '文档',
  spreadsheet: '表格',
  presentation: '演示文稿',
}

/** 当前可选模板 id:内置 + 目录中已扫描的用户模板(与 create_artifact 同口径) */
function currentTemplateIds(): string[] {
  try {
    return [...OFFICE_TEMPLATE_IDS, ...UserTemplateCatalog.getInstance().ids()]
  } catch {
    return [...OFFICE_TEMPLATE_IDS]
  }
}

export const CreateArtifactBatchToolMetadata = {
  name: 'create_artifact_batch',
  get description(): string {
    return (
      '批量套版:用一份模板 + 一批数据生成 N 份个性化成品文件(真实 docx/xlsx/pptx)。' +
      '当用户要求"按名单批量出通知单/工资条/客户报告""用模板 + 数据批量生成文件"时调用。' +
      'content 是带 {{key}} 占位符的模板:document 用 Markdown、spreadsheet 用 CSV(首行为表头)、' +
      'presentation 用幻灯片文本(空行分页)。items 是数据数组,每条对象的字段值替换对应 {{key}},' +
      '数字/文本按类型自动转换。filenameTemplate 可含 {{key}} 给每份文件不同文件名,' +
      'filenameField 指定作文件名的字段(同时给时 filenameTemplate 优先);都不给则按 item-1、item-2 依次命名。' +
      `template 可选 ${currentTemplateIds().join(' / ')},对全部成品统一生效,省略时使用 professional。` +
      '每条数据独立成败:缺字段的条目失败并说明原因,其余照常生成;结果如实报告成功/失败清单。' +
      `单次最多 ${MAX_BATCH_ITEMS} 条。返回真实文件路径,用户可在对话中点击打开。`
    )
  },
  parametersJson: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['document', 'spreadsheet', 'presentation'] },
      content: {
        type: 'string',
        description: '模板内容,用 {{key}} 占位;按 type 使用 Markdown / CSV / 幻灯片文本',
      },
      items: {
        type: 'array',
        description: '数据数组,每条对象需包含模板用到的全部 {{key}}',
        items: { type: 'object' },
      },
      filenameTemplate: {
        type: 'string',
        description: '文件名模板,可含 {{key}},如「工资条-{{姓名}}」(不含扩展名也可)',
      },
      filenameField: {
        type: 'string',
        description: '用作文件名的字段名(与 filenameTemplate 二选一,同时给时 filenameTemplate 优先)',
      },
      template: {
        type: 'string',
        get enum(): string[] {
          return currentTemplateIds()
        },
        description: '视觉模板;对全部成品统一生效;省略时使用 professional',
      },
    },
    required: ['type', 'content', 'items'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'deliverable',
}

export class CreateArtifactBatchTool implements PiPiTool {
  metadata = CreateArtifactBatchToolMetadata

  /** 模板目录(测试注入;生产走单例,execute 时才触碰宿主) */
  private readonly templateCatalog: UserTemplateCatalog | null

  constructor(templateCatalog?: UserTemplateCatalog) {
    this.templateCatalog = templateCatalog ?? null
  }

  private catalog(): UserTemplateCatalog {
    return this.templateCatalog ?? UserTemplateCatalog.getInstance()
  }

  /**
   * 确认预览:只读 args 报告「几份 + 什么类型 + 什么模板 + 哪些占位符」,
   * 不碰磁盘 —— ToolGate 在用户点确认前调用,空预览会被拒绝。
   */
  async preparePermission(
    args: Record<string, unknown>,
  ): Promise<ToolPermissionPreparation> {
    const items = Array.isArray(args?.items) ? args.items : []
    const rawType = args?.type
    const typeText = isArtifactType(rawType) ? TYPE_LABELS[rawType] : '成品'
    const templateText =
      typeof args?.template === 'string' && args.template.trim()
        ? args.template
        : 'professional'
    const content = typeof args?.content === 'string' ? args.content : ''
    const keys = content.trim() ? extractPlaceholders(content) : []
    const keyText = keys.length > 0 ? `,占位符 ${keys.join('、')}` : ''
    return {
      prompt: `将按模板 ${templateText} 批量生成 ${items.length} 份${typeText}${keyText},每份一个文件,写入工作区。`,
    }
  }

  async execute(args: Record<string, unknown>): Promise<ToolExecResult> {
    // ---- 参数校验(fail-closed:校验不过不落任何文件) ----
    const rawType = args?.type
    if (!isArtifactType(rawType)) {
      return { ok: false, result: '', error: 'type 必须是 document / spreadsheet / presentation' }
    }
    const type = rawType as ArtifactType
    const content = String(args?.content ?? '')
    if (!content.trim()) {
      return { ok: false, result: '', error: 'content 不能为空 —— 模板是批量套版的核心' }
    }
    const rawItems = args?.items
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return { ok: false, result: '', error: 'items 必须是非空数组 —— 每条数据生成一份成品' }
    }
    if (rawItems.length > MAX_BATCH_ITEMS) {
      return {
        ok: false,
        result: '',
        error: `items 单次最多 ${MAX_BATCH_ITEMS} 条(收到 ${rawItems.length} 条),请分批调用`,
      }
    }

    // ---- 模板解析(与 create_artifact 同口径) ----
    const templateCatalog = this.catalog()
    try {
      await templateCatalog.ensureScanned()
    } catch {
      // 目录扫描失败非致命:退回内置模板
    }
    const templateResult = resolveArtifactTemplate(args?.template, templateCatalog)
    if (!templateResult.ok) {
      return { ok: false, result: '', error: templateResult.error }
    }

    const targetDir = path.join(getHost().getPath('userData'), 'workspace')
    await fs.mkdir(targetDir, { recursive: true })

    // ---- 逐条渲染:每条独立成败,单条异常不拖垮整批 ----
    const artifacts: ProducedArtifact[] = []
    const failures: string[] = []
    const usedNames = new Set<string>()
    let index = 0
    for (const item of rawItems) {
      index += 1
      const label = `第 ${index} 条`
      // 1) 数据必须是普通对象(键值对)
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        const got = item === null ? 'null' : Array.isArray(item) ? '数组' : typeof item
        failures.push(`${label}:数据必须是键值对象,收到 ${got}`)
        continue
      }
      const record = item as BatchRecord
      // 2) 内容替换 —— 缺 key / 值为 null → 该条失败并报缺失清单
      const resolved = resolveItemContent(content, record)
      if (!resolved.ok) {
        failures.push(`${label}:缺少字段 ${resolved.missing.join('、')}`)
        continue
      }
      // 3) 文件名:filenameTemplate > filenameField > item-N
      let rawName: string
      if (typeof args?.filenameTemplate === 'string' && args.filenameTemplate.trim()) {
        const rendered = renderFilename(args.filenameTemplate, record)
        if (!rendered.ok) {
          failures.push(`${label}:文件名模板缺少字段 ${rendered.missing.join('、')}`)
          continue
        }
        rawName = rendered.value
      } else if (typeof args?.filenameField === 'string' && args.filenameField.trim()) {
        const value = record[args.filenameField]
        if (value === undefined || value === null || String(value).trim() === '') {
          failures.push(`${label}:文件名字段 ${args.filenameField} 缺失或为空`)
          continue
        }
        rawName = String(value)
      } else {
        rawName = `item-${index}`
      }
      // 4) 清洗 + 同批重名防护:重名会让后一份覆盖前一份,加序号区分
      const ext = EXT_BY_TYPE[type]
      const stem = path.basename(safeFileName(rawName, type), ext)
      let safe = `${stem}${ext}`
      let variant = index
      while (usedNames.has(safe.toLowerCase())) {
        safe = `${stem}-${variant}${ext}`
        variant += 1
      }
      usedNames.add(safe.toLowerCase())
      // 5) 渲染 + 落盘(异常 → 该条失败,不拖垮整批)
      const target = path.join(targetDir, safe)
      try {
        const renderInput: OfficeRenderInput = {
          content: resolved.value,
          filenameStem: stem,
          theme: templateResult.theme,
        }
        const buffer = await this.render(type, renderInput)
        await fs.writeFile(target, buffer)
        const stat = await fs.stat(target)
        artifacts.push({
          path: target,
          name: path.basename(target),
          mimeType: MIME_BY_TYPE[type],
          size: stat.size,
          kind: type,
        })
      } catch (e) {
        failures.push(`${label}:生成失败 ${(e as Error).message}`)
      }
    }

    // ---- 结果汇总:永远如实报告成功/失败,部分成功也算交付 ----
    const total = rawItems.length
    const succeeded = artifacts.length
    if (succeeded === 0) {
      const summary = failures.join(';')
      log.error('[CreateArtifactBatch]', `全部 ${total} 条失败 —— ${summary}`)
      return {
        ok: false,
        result: '',
        error: `批量套版全部失败(0/${total}):${summary}`,
      }
    }
    const lines: string[] = [
      `批量套版完成:成功 ${succeeded}/${total} 份${TYPE_LABELS[type]}` +
      `(模板:${templateResult.theme.label} ${templateResult.theme.id})。`,
    ]
    if (failures.length > 0) {
      lines.push(`以下 ${failures.length} 条失败:`)
      lines.push(...failures.map(f => `- ${f}`))
    }
    lines.push(`成功清单(${succeeded} 份):`)
    lines.push(...artifacts.slice(0, RESULT_LIST_LIMIT).map(a => `- ${a.name}(${a.size} bytes)`))
    if (succeeded > RESULT_LIST_LIMIT) {
      lines.push(`- 等共 ${succeeded} 份,完整文件在:${targetDir}`)
    }
    log.info(
      '[CreateArtifactBatch]',
      `批量套版 成功 ${succeeded}/${total} template=${templateResult.theme.id} -> ${targetDir}`,
    )
    return { ok: true, result: lines.join('\n'), artifacts }
  }

  private render(type: ArtifactType, input: OfficeRenderInput): Promise<Buffer> {
    if (type === 'document') return renderDocumentArtifact(input)
    if (type === 'spreadsheet') return renderSpreadsheetArtifact(input)
    return renderPresentationArtifact(input)
  }
}
