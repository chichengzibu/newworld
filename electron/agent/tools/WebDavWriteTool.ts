/**
 * New World - write_webdav_file 工具（inc-47：云盘写入路径，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 云盘连接器的文本上传（PUT，inc-47）落地后，需要一个进入 agent 工具环的入口 ——
 * 模型替用户把生成/整理好的文本存回云盘。与只读的 read_webdav_files/read_webdav_file
 * 不同，上传是真实世界副作用：会覆盖目标路径的既有内容，所以安全模型必须是
 * 「用户知情并确认」（与 send_email 同款先例）。
 *
 * 【安全模型】requiresPermission: true → ToolGate 'confirm' 档：
 *   · UI 场景：每次上传前弹确认（目标路径在确认语境中可见）；
 *   · headless / 定时任务 / IM 入站上下文：无法弹窗，一律拒绝（fail-safe）——
 *     agent 绝不静默写云盘；
 *   · 确认可被调用方显式预授权（opts.preApprovedToolConfirm），不存在全局旁路。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；路径规整、UTF-8 编码、体积上限与
 *     「云盘未接入」显式失败语义都在 WebDavConnector 内部 —— 工具绝不伪造上传结果。
 *   · v1 仅文本上传（256KB 上限显式报错）；二进制上传需 MIME 构造升级，不在本层假装。
 *   · 未配置 WebDAV 服务时连接器显式失败「云盘未接入」，如实透传，不编造。
 */

import { WebDavConnector } from '../../connector/WebDavConnector'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const WebDavWriteToolMetadata = {
  name: 'write_webdav_file',
  description:
    '上传文本内容到云盘（WebDAV，v1 仅文本）。参数：path 目标文件相对路径（可含目录，如 报告/周报.txt）、' +
    'text 文本内容（UTF-8）、contentType 可选 MIME 类型。' +
    '这是写操作：会覆盖目标路径的既有内容，执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '用户未在设置中配置 WebDAV 服务时显式失败「云盘未接入」；内容超过上限显式报错—— 不要伪造上传结果。',
  parametersJson: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目标文件相对路径（可含目录，如 报告/周报.txt）',
      },
      text: {
        type: 'string',
        description: '要上传的文本内容（UTF-8）',
      },
      contentType: {
        type: 'string',
        description: '可选 MIME 类型（缺省由服务器决定）',
      },
    },
    required: ['path', 'text'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class WebDavWriteTool implements PiPiTool {
  metadata = WebDavWriteToolMetadata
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
      return { ok: false, result: '', error: 'write_webdav_file 需要 path 参数（目标文件相对路径）' }
    }
    if (typeof args.text !== 'string') {
      return { ok: false, result: '', error: 'write_webdav_file 需要 text 参数（文本内容）' }
    }
    const intentArgs: Record<string, unknown> = { path, text: args.text }
    if (typeof args.contentType === 'string' && args.contentType.trim()) {
      intentArgs.contentType = args.contentType.trim()
    }
    const result = await this.webdav.execute({ verb: 'upload_file', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '云盘文件上传失败' }
    }
    const data = result.data as { path?: string; size?: number } | undefined
    const sizePart = typeof data?.size === 'number' ? '（' + data.size + ' 字节）' : ''
    return { ok: true, result: '已上传到云盘：' + (data?.path ?? path) + sizePart }
  }
}
