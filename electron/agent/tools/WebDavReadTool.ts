/**
 * New World - read_webdav_files / read_webdav_file 工具（inc-46：云盘只读能力进入 agent 工具环）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这两个工具】
 *
 * 云盘连接器（WebDAV 只读 v1，inc-44/45）此前与邮件/日历同一处境：
 * 只有 D3RemoteCommand 一个消费者，agent 主工具环看不到真实云盘。
 * 本工具把「云盘里有什么」「帮我读一下这份文档」变成模型可调用的能力。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；连接、PROPFIND 解析、UTF-8 有效性校验
 *     与「云盘未接入」显式失败语义都在 WebDavConnector 内部 —— 工具绝不伪造文件。
 *   · 拆成两个工具而非 action 枚举：目录列举（path 可选）与单文件读取（path 必填）
 *     参数形状不同，独立 schema 让模型选择更直接。
 *   · 只暴露只读 verb list_files / read_file；upload_file / delete_file / mkdir /
 *     search_files 未接入前不暴露给模型（连接器也会显式失败）。
 *   · 授权面 = 设置页 WebDAV 账号配置：未配置时显式失败「云盘未接入」，
 *     工具自身不另设开关（与 read_email / read_calendar 同款先例）。
 */

import { WebDavConnector } from '../../connector/WebDavConnector'
import { wrapUntrustedConnectorResult } from './untrustedContent'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

/** list_files 条目（连接器产物视图） */
interface WebDavListEntryView {
  name: string
  path: string
  isCollection: boolean
  size?: number
  contentType?: string
  lastModified?: string
}

/** read_file 产物视图 */
interface WebDavFileView {
  path: string
  contentType?: string
  size: number
  text: string
}

export const WebDavFilesToolMetadata = {
  name: 'read_webdav_files',
  description:
    '只读云盘目录（WebDAV）。返回指定目录的真实条目（目录优先，条目 path 可续读/续列）。' +
    'path 缺省为根目录。用户未在设置中配置 WebDAV 服务时显式失败「云盘未接入」—— ' +
    '此时如实告知用户需先在设置里配置云盘账号，不要编造文件。' +
    '只读：删除/搜索暂未接入；上传文本请用 write_webdav_file。',
  parametersJson: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目录相对路径（缺省为根目录；条目 path 可直接传入）',
      },
    },
    required: [],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class WebDavFilesTool implements PiPiTool {
  metadata = WebDavFilesToolMetadata
  private webdav: WebDavConnector

  constructor(webdav: WebDavConnector = new WebDavConnector()) {
    this.webdav = webdav
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const intentArgs: Record<string, unknown> = {}
    if (typeof args.path === 'string' && args.path.trim() !== '') {
      intentArgs.path = args.path.trim()
    }
    const result = await this.webdav.execute({ verb: 'list_files', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '云盘目录读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_webdav_files', this.format(result.data)) }
  }

  /** 连接器 data（list_files 产物）→ 模型可读文本；形状不符时如实处理，不猜内容 */
  private format(data: unknown): string {
    const d = data as { folder?: string; count?: number; truncated?: boolean; entries?: WebDavListEntryView[] }
    const entries = Array.isArray(d?.entries) ? d.entries : []
    const folderLabel = d?.folder ? d.folder : '根目录'
    if (entries.length === 0) {
      return '云盘目录「' + folderLabel + '」为空。'
    }
    const count = typeof d?.count === 'number' ? d.count : entries.length
    const scope = d?.truncated
      ? '共 ' + count + ' 项，仅显示前 ' + entries.length + ' 项'
      : '共 ' + entries.length + ' 项'
    const lines = entries.map((e) => {
      const kind = e.isCollection ? '[夹]' : '[文]'
      const size = !e.isCollection && typeof e.size === 'number' ? '（' + e.size + ' B）' : ''
      return '- ' + kind + ' ' + (e.path || e.name) + size
    })
    return '云盘目录「' + folderLabel + '」（' + scope + '）：\n' + lines.join('\n')
  }
}

export const WebDavFileToolMetadata = {
  name: 'read_webdav_file',
  description:
    '只读云盘单个文本文件（WebDAV）。path 为文件相对路径（取自 read_webdav_files 的条目）。' +
    '仅支持 UTF-8 文本：二进制/坏编码显式报错，超过 256KB 显式报错（不静默截断）。' +
    '用户未配置 WebDAV 服务时显式失败「云盘未接入」—— 此时如实告知，不要编造文件内容。',
  parametersJson: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '文件相对路径（必填，取自 read_webdav_files 结果）',
      },
    },
    required: ['path'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class WebDavFileTool implements PiPiTool {
  metadata = WebDavFileToolMetadata
  private webdav: WebDavConnector

  constructor(webdav: WebDavConnector = new WebDavConnector()) {
    this.webdav = webdav
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const path = typeof args.path === 'string' ? args.path.trim() : ''
    if (!path) {
      return { ok: false, result: '', error: 'read_webdav_file 需要 path 参数（先调 read_webdav_files 获取路径）' }
    }
    const result = await this.webdav.execute({ verb: 'read_file', args: { path } }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '云盘文件读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_webdav_file', this.format(result.data)) }
  }

  /** 连接器 data（read_file 产物）→ 模型可读文本 */
  private format(data: unknown): string {
    const d = data as WebDavFileView
    const size = typeof d?.size === 'number' ? '（' + d.size + ' B）' : ''
    const body = typeof d?.text === 'string' && d.text.trim() ? d.text : '(正文为空)'
    return '云盘文件「' + (d?.path ?? '(未知路径)') + '」' + size + '：\n' + body
  }
}
