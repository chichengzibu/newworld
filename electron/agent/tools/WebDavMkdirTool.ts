/**
 * New World - create_webdav_folder 工具（inc-61：云盘目录创建，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 云盘连接器的文本上传（inc-47）与删除（inc-60）落地后，「整理云盘」仍差一环 ——
 * 新建目录（把旧报表归拢进月份文件夹、为新材料开临时目录）是办公高频动作。本工具
 * 把目录创建接入 agent 工具环，与 read/write/delete 形成云盘完整的「读 → 写 → 删 → 建」闭环。
 *
 * 【安全模型】创建目录是写操作（虽破坏性低，但仍在用户云盘留下真实痕迹）。
 * requiresPermission: true → ToolGate 'confirm' 档（与 write_webdav_file 同模式）：
 *   · UI 场景：每次创建前弹确认，完整目录路径在确认语境中可见；
 *   · headless / 定时任务 / IM 入站上下文：无法弹窗，一律拒绝（fail-safe）——
 *     agent 绝不静默在云盘建目录；
 *   · 确认可被调用方显式预授权（opts.preApprovedToolConfirm），不存在全局旁路。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；路径规整、「云盘未接入」显式失败语义都在
 *     WebDavConnector 内部 —— 工具绝不伪造创建结果。
 *   · v1 仅创建一层：标准 WebDAV 的 MKCOL 不创建多级父目录（父目录须已存在）；
 *     目录已存在时服务器拒绝（405/409），如实透传，不假装成功也不静默忽略。
 *   · 未配置 WebDAV 服务时连接器显式失败「云盘未接入」，如实透传，不编造。
 */

import { WebDavConnector } from '../../connector/WebDavConnector'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const WebDavMkdirToolMetadata = {
  name: 'create_webdav_folder',
  description:
    '在云盘创建目录（WebDAV，MKCOL，v1 仅一层）。参数：path 目标目录相对路径（如 报告/2026）。' +
    '这是写操作：会在云盘留下真实目录，执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '父目录必须已存在（标准 WebDAV 不创建多级父目录）；目录已存在时服务器拒绝（405/409），如实报错；' +
    '用户未在设置中配置 WebDAV 服务时显式失败「云盘未接入」—— 不要伪造创建结果。',
  parametersJson: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目标目录相对路径（如 报告/2026；父目录须已存在）',
      },
    },
    required: ['path'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class WebDavMkdirTool implements PiPiTool {
  metadata = WebDavMkdirToolMetadata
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
      return { ok: false, result: '', error: 'create_webdav_folder 需要 path 参数（目标目录相对路径）' }
    }
    const result = await this.webdav.execute({ verb: 'mkdir', args: { path } }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '云盘目录创建失败' }
    }
    const data = result.data as { path?: string } | undefined
    return { ok: true, result: '已在云盘创建目录：' + (data?.path ?? path) }
  }
}
