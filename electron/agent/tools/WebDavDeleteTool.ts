/**
 * New World - delete_webdav_file 工具（inc-60：云盘删除，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 云盘连接器的文本上传（inc-47）落地后，「清理旧文件」仍要用户回云盘网页点删除 ——
 * 整理云盘（删旧报表/清临时文件）是办公高频动作。本工具把删除接入 agent 工具环，
 * 与 read_webdav_files/write_webdav_file 形成云盘「读 → 写 → 删」闭环。
 *
 * 【安全模型】这是迄今最危险的写操作 —— 删除不可恢复（多数 WebDAV 服务器没有回收站）。
 * requiresPermission: true → ToolGate 'confirm' 档：
 *   · UI 场景：每次删除前弹确认，完整路径与「不可恢复」在确认语境中可见；
 *   · headless / 定时任务 / IM 入站上下文：无法弹窗，一律拒绝（fail-safe）——
 *     agent 绝不静默删云盘文件；
 *   · 确认可被调用方显式预授权（opts.preApprovedToolConfirm），不存在全局旁路。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；「是不是目录」确认（PROPFIND Depth:0）、
 *     路径规整与「云盘未接入」显式失败语义都在 WebDavConnector 内部 ——
 *     工具绝不伪造删除结果。
 *   · v1 仅删文件：目录的递归删除语义因服务器而异，连接器层先 statFile 把关，
 *     集合一律显式拒绝（绝不静默递归删一片）。
 *   · 未配置 WebDAV 服务时连接器显式失败「云盘未接入」，如实透传，不编造。
 */

import { WebDavConnector } from '../../connector/WebDavConnector'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const WebDavDeleteToolMetadata = {
  name: 'delete_webdav_file',
  description:
    '删除云盘文件（WebDAV，v1 仅文件，不可恢复）。参数：path 目标文件相对路径（如 报告/旧周报.txt）。' +
    '这是高危写操作：删除不可恢复，执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '目录不支持删除（显式拒绝，绝不静默递归）；用户未在设置中配置 WebDAV 服务时显式失败「云盘未接入」—— 不要伪造删除结果。',
  parametersJson: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目标文件相对路径（如 报告/旧周报.txt；不可是目录）',
      },
    },
    required: ['path'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class WebDavDeleteTool implements PiPiTool {
  metadata = WebDavDeleteToolMetadata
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
      return { ok: false, result: '', error: 'delete_webdav_file 需要 path 参数（目标文件相对路径）' }
    }
    const result = await this.webdav.execute({ verb: 'delete_file', args: { path } }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '云盘文件删除失败' }
    }
    const data = result.data as { path?: string; name?: string } | undefined
    return { ok: true, result: '已删除云盘文件：' + (data?.path ?? path) }
  }
}
