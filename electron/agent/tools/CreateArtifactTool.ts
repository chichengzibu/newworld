/**
 * New World - create_artifact 工具（成品交付闭环）
 *
 * 【要补的短板】
 * 此前 agent 只能改已有文本或跑命令；唯一真 docx 生成器锁在 OpenClawGateway 里，
 * 且会话导出的 word/pdf 实际写 .html 却上报 .docx/.pdf —— 典型假交付。
 * 本工具用真实库生成合法 docx / xlsx / pptx 并落盘，返回 stat 得到的真实路径与大小。
 *
 * 【安全】
 * 写操作 → requiresPermission:true，ToolGate 标 confirm；headless 无确认桥时拒绝。
 * 文件名只取 basename 并清洗，路径固定落在 userData/workspace，不接受任意目录。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'
import { LogManager } from '../../core/LogManager'
import type { PiPiTool, ToolExecResult, ProducedArtifact } from './Tool'
import {
  type ArtifactType,
  isArtifactType,
  OFFICE_TEMPLATE_IDS,
} from '../artifacts/officeTemplates'
import {
  EXT_BY_TYPE,
  MIME_BY_TYPE,
  safeFileName,
} from '../artifacts/artifactFiles'
import {
  resolveArtifactTemplate,
  UserTemplateCatalog,
} from '../artifacts/userTemplates'
import {
  renderDocumentArtifact,
  renderPresentationArtifact,
  renderSpreadsheetArtifact,
} from '../artifacts/officeArtifactRenderer'

export { parseCsvCell } from '../artifacts/officeContent'

const log = LogManager.getInstance()

/** 当前可选模板 id:内置 + 目录中已扫描的用户模板(目录不可用时退回内置,不炸) */
function currentTemplateIds(): string[] {
  try {
    return [...OFFICE_TEMPLATE_IDS, ...UserTemplateCatalog.getInstance().ids()]
  } catch {
    return [...OFFICE_TEMPLATE_IDS]
  }
}
export const CreateArtifactToolMetadata = {
  name: 'create_artifact',
  get description(): string {
    return (
      '生成一份可直接交付的成品文件（真实 docx/xlsx/pptx）。当用户要求"整理成文档/表格/PPT、' +
      '导出报告、生成可下载文件"时调用。type=document 时 content 用 Markdown；' +
      '支持标题、列表、Markdown 表格与围栏代码块（等宽底纹渲染，缩进与空行保留）；' +
      '![说明](图片路径) 会把 PNG/JPEG 真实嵌入文档（路径相对工作区）；' +
      'type=spreadsheet 时 content 用 CSV（首行为表头），可选 title 生成跨表头合并的标题行（仅 spreadsheet），表头为「图片」的列按工作区图片路径把 PNG/JPEG 嵌入单元格；' +
      'type=presentation 时每页以空行分隔（围栏代码块内的空行不切页）、首行为标题、其余为要点，' +
      'Markdown 表格会生成可编辑表格，数值列会附带图表，围栏代码块渲染为等宽代码框，' +
      '![说明](图片路径) 可嵌入每页一张图片。template 可选 ' + currentTemplateIds().join(' / ') +
      '，省略时使用 professional。返回真实文件路径，用户可在对话中点击打开。'
    )
  },
  parametersJson: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['document', 'spreadsheet', 'presentation'] },
      filename: { type: 'string', description: '文件名（不含扩展名也可，扩展名会按 type 自动正确生成）' },
      content: { type: 'string', description: '文件内容；按 type 使用 Markdown / CSV / 幻灯片文本' },
      template: {
        type: 'string',
        get enum(): string[] {
          return currentTemplateIds()
        },
        description: '视觉模板；内置 professional / minimal，另含 userData/office-templates 下的用户模板；省略时使用 professional',
      },
      title: {
        type: 'string',
        description: '电子表格标题行（仅 type=spreadsheet）：渲染为跨表头合并的大标题，表头与数据整体下移一行；document/presentation 用 Markdown/幻灯片标题表达层级，不接受此参数',
      },
    },
    required: ['type', 'filename', 'content'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'deliverable',
}

export class CreateArtifactTool implements PiPiTool {
  metadata = CreateArtifactToolMetadata

  /** 模板目录(测试注入;生产走单例,execute 时才触碰宿主) */
  private readonly templateCatalog: UserTemplateCatalog | null

  constructor(templateCatalog?: UserTemplateCatalog) {
    this.templateCatalog = templateCatalog ?? null
  }

  private catalog(): UserTemplateCatalog {
    return this.templateCatalog ?? UserTemplateCatalog.getInstance()
  }

  async execute(args: Record<string, unknown>): Promise<ToolExecResult> {
    const rawType = args?.type
    if (!isArtifactType(rawType)) {
      return { ok: false, result: '', error: 'type 必须是 document / spreadsheet / presentation' }
    }
    const type = rawType as ArtifactType
    const content = String(args?.content ?? '')
    if (!content.trim()) {
      return { ok: false, result: '', error: 'content 不能为空 —— 不生成空壳文件' }
    }

    // title 仅 spreadsheet 支持(inc-76):其余格式用 Markdown/幻灯片标题表达层级,
    // 显式拒绝而不是静默忽略,保持工具契约诚实。
    let title: string | undefined
    if (args?.title !== undefined && args?.title !== null) {
      if (type !== 'spreadsheet') {
        return { ok: false, result: '', error: 'title 仅支持 type=spreadsheet；document/presentation 请用 Markdown 标题' }
      }
      const trimmedTitle = String(args.title).trim()
      if (!trimmedTitle) {
        return { ok: false, result: '', error: 'title 不能为空' }
      }
      title = trimmedTitle
    }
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
    const fileName = safeFileName(args.filename, type)
    const target = path.join(targetDir, fileName)
    const filenameStem = path.basename(fileName, EXT_BY_TYPE[type])
    await fs.mkdir(targetDir, { recursive: true })

    try {
      const renderInput = {
        content,
        filenameStem,
        theme: templateResult.theme,
        ...(title !== undefined ? { title } : {}),
      }
      let buffer: Buffer
      if (type === 'document') {
        buffer = await renderDocumentArtifact(renderInput)
      } else if (type === 'spreadsheet') {
        buffer = await renderSpreadsheetArtifact(renderInput)
      } else {
        buffer = await renderPresentationArtifact(renderInput)
      }
      await fs.writeFile(target, buffer)

      const stat = await fs.stat(target)
      const artifact: ProducedArtifact = {
        path: target,
        name: path.basename(target),
        mimeType: MIME_BY_TYPE[type],
        size: stat.size,
        kind: type,
      }
      log.info(
        `[CreateArtifact] 已生成 ${artifact.name} (${stat.size} bytes, ` +
        `template=${templateResult.theme.id}) -> ${target}`,
      )
      return {
        ok: true,
        result:
          `已生成成品文件：${artifact.name}\n模板：${templateResult.theme.label} ` +
          `(${templateResult.theme.id})\n路径：${target}\n大小：${stat.size} bytes。` +
          '用户可在对话中点击打开。',
        artifacts: [artifact],
      }
    } catch (e) {
      const error = `成品生成失败：${(e as Error).message}`
      log.error('[CreateArtifact]', error)
      return { ok: false, result: '', error }
    }
  }
}
