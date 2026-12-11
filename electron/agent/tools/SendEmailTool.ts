/**
 * New World - send_email 工具（inc-42：邮件写入路径，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 邮件连接器的 SMTP 发送（inc-42）落地后，需要一个进入 agent 工具环的入口 ——
 * 模型替用户起草并发送邮件。与只读的 read_email 不同，发送是真实世界副作用：
 * 邮件一旦发出无法撤回，所以安全模型必须是「用户知情并确认」。
 *
 * 【安全模型】requiresPermission: true → ToolGate 'confirm' 档：
 *   · UI 场景：每次发送前弹确认（收件人/主题/正文在确认语境中可见）；
 *   · headless / 定时任务 / IM 入站上下文：无法弹窗，一律拒绝（fail-safe）——
 *     agent 绝不静默发邮件；
 *   · 确认可被调用方显式预授权（opts.preApprovedToolConfirm），不存在全局旁路。
 *   · 附件路径必须落在 userData/workspace 内（词法 + realpath 双重校验，防 ../ 与链接逃逸）；
 *     空文件/目录/超限（单文件 8 MB、最多 5 个、合计 16 MB）显式拒绝，绝不静默吞掉。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；地址校验、SMTP 目标推导、协议与口令纪律
 *     都在 EmailConnector/SmtpClient 内部 —— 工具绝不伪造发送结果。
 *   · 未配置邮箱账号时连接器显式失败「邮件未接入」，如实透传，不编造。
 *   · 纯文本正文；inc-59 起支持 attachments（工作区相对路径数组）——本层负责把文件
 *     读成 {filename, contentType, bytes}，MIME multipart 组装在 SmtpMessage、数量/体积
 *     纪律在 EmailConnector 双重把关；inc-62 起支持 html 富文本正文（非空时正文组装为
 *     multipart/alternative，text 作为纯文本回退 —— 二者缺一即退化为纯文本，不假装支持）。
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'
import { hasAlternateDataStream } from '../../sandbox/WorkspacePolicy'
import {
  EmailConnector,
  MAX_SEND_ATTACHMENTS,
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_TOTAL_ATTACHMENT_BYTES,
} from '../../connector/EmailConnector'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

/** 扩展名 → MIME（常见办公形态；未知回落 application/octet-stream，不猜） */
const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
}

function guessMime(filename: string): string {
  return MIME_BY_EXT[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
}

/** 字节数人性化（B/KB/MB，一位小数；与 EmailReadTool/DownloadEmailAttachmentTool 同口径） */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

/**
 * 读取工作区附件（inc-59）：词法校验前置（不触盘）→ realpath 复核防链接逃逸 →
 * stat 确认是文件且体积达标 → 经真实路径读取（避免检查与读取之间的符号链接替换）。
 * 空文件/目录/越界/超限显式失败，绝不静默吞掉。
 */
async function readWorkspaceAttachment(relPath: string): Promise<{ filename: string; contentType: string; bytes: Buffer } | { error: string }> {
  const workspace = path.join(getHost().getPath('userData'), 'workspace')
  const trimmed = relPath.trim()
  const resolved = path.resolve(workspace, trimmed)
  // NTFS 交换数据流失败关闭（inc-100）：与 WorkspacePolicy 共用同一谓词，
  // 防止附件读取被引到 `file.txt:payload` 这类常规文件列表看不见的隐藏流。
  if (hasAlternateDataStream(resolved)) {
    return { error: '附件路径不允许 NTFS 交换数据流(ADS)路径：' + relPath }
  }
  const rel = path.relative(workspace, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { error: '附件路径必须位于工作区内：' + relPath }
  }
  let real: string
  try {
    real = await fs.realpath(resolved)
  } catch {
    return { error: '附件不存在或不可读：' + relPath }
  }
  const realWorkspace = await fs.realpath(workspace)
  const realRel = path.relative(realWorkspace, real)
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { error: '附件路径不能通过链接指向工作区外：' + relPath }
  }
  const stat = await fs.stat(real)
  if (!stat.isFile()) {
    return { error: '附件目标不是文件：' + relPath }
  }
  if (stat.size === 0) {
    return { error: '附件为空文件，不发送：' + relPath }
  }
  if (stat.size > MAX_SEND_ATTACHMENT_BYTES) {
    return { error: '附件超过大小上限（' + MAX_SEND_ATTACHMENT_BYTES + ' 字节）：' + relPath }
  }
  const bytes = await fs.readFile(real)
  if (bytes.length === 0) {
    return { error: '附件为空文件，不发送：' + relPath }
  }
  if (bytes.length > MAX_SEND_ATTACHMENT_BYTES) {
    return { error: '附件超过大小上限（' + MAX_SEND_ATTACHMENT_BYTES + ' 字节）：' + relPath }
  }
  const filename = path.basename(real)
  return { filename, contentType: guessMime(filename), bytes }
}

export const SendEmailToolMetadata = {
  name: 'send_email',
  description:
    '发送邮件（SMTP）。参数：to 收件人地址（多个用逗号分隔）、subject 主题、text 正文（纯文本，必填，作为 html 缺失/不支持时的回退）、html 富文本正文（可选；提供且非空时正文组装为 multipart/alternative，需配合 text 回退）、attachments 附件（可选，工作区相对路径数组，如「发票/2026-12.pdf」）。' +
    '这是写操作：执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '附件必须位于工作区内；单附件 ≤ 8 MB、最多 5 个、合计 ≤ 16 MB；空文件/目录拒绝发送。' +
    '用户未在设置中配置邮箱账号时显式失败「邮件未接入」—— 不要伪造发送结果。',
  parametersJson: {
    type: 'object',
    properties: {
      to: {
        type: 'string',
        description: '收件人地址；多个用逗号分隔',
      },
      subject: {
        type: 'string',
        description: '主题（可留空）',
      },
      text: {
        type: 'string',
        description: '正文（纯文本，必填；提供 html 时作为纯文本回退）',
      },
      html: {
        type: 'string',
        description: 'HTML 富文本正文（可选；提供且非空时组装 multipart/alternative，需配合 text 回退）',
      },
      attachments: {
        type: 'array',
        items: { type: 'string' },
        description: '附件路径列表（可选，工作区相对路径；单附件 ≤ 8 MB，最多 5 个，合计 ≤ 16 MB）',
      },
    },
    required: ['to', 'text'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class SendEmailTool implements PiPiTool {
  metadata = SendEmailToolMetadata
  private email: EmailConnector

  constructor(email: EmailConnector = new EmailConnector()) {
    this.email = email
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const to = typeof args.to === 'string' ? args.to.trim() : ''
    const text = typeof args.text === 'string' ? args.text : ''
    const subject = typeof args.subject === 'string' ? args.subject : ''
    // HTML 正文（inc-62，可选）：仅非空字符串才透传；不 trim —— 保留原始内容，空串归一无 html 的兜底在连接器/SmtpMessage
    const html = typeof args.html === 'string' && args.html.length > 0 ? args.html : undefined
    if (!to) {
      return { ok: false, result: '', error: '缺少参数 to（收件人地址）' }
    }
    if (!text.trim()) {
      return { ok: false, result: '', error: '缺少参数 text（正文）' }
    }
    // 附件（可选）：工作区相对路径数组 → 逐个读成 {filename, contentType, bytes}（inc-59）
    let attachments: Array<{ filename: string; contentType: string; bytes: Buffer }> | undefined
    if (typeof args.attachments !== 'undefined') {
      if (!Array.isArray(args.attachments)) {
        return { ok: false, result: '', error: 'attachments 必须是数组（工作区相对路径列表）' }
      }
      if (args.attachments.length > 0) {
        if (args.attachments.length > MAX_SEND_ATTACHMENTS) {
          return { ok: false, result: '', error: '附件数量超过上限：最多 ' + MAX_SEND_ATTACHMENTS + ' 个（当前 ' + args.attachments.length + ' 个）' }
        }
        attachments = []
        let total = 0
        for (const raw of args.attachments) {
          if (typeof raw !== 'string' || !raw.trim()) {
            return { ok: false, result: '', error: 'attachments 元素必须是工作区相对路径字符串' }
          }
          const att = await readWorkspaceAttachment(raw)
          if ('error' in att) {
            return { ok: false, result: '', error: att.error }
          }
          total += att.bytes.length
          if (total > MAX_SEND_TOTAL_ATTACHMENT_BYTES) {
            return { ok: false, result: '', error: '附件合计体积超过上限（' + MAX_SEND_TOTAL_ATTACHMENT_BYTES + ' 字节）' }
          }
          attachments.push(att)
        }
      }
    }
    const result = await this.email.execute(
      { verb: 'send_message', args: { to, subject, text, ...(html ? { html } : {}), ...(attachments ? { attachments } : {}) } },
      {},
    )
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '邮件发送失败' }
    }
    const data = result.data as { accepted?: string[]; messageId?: string } | undefined
    const accepted = Array.isArray(data?.accepted) ? data.accepted.join(', ') : ''
    const idPart = data?.messageId ? '（Message-ID: ' + data.messageId + '）' : ''
    const attPart = attachments && attachments.length
      ? '；附件 ' + attachments.length + ' 个：' + attachments.map((a) => a.filename + '（' + formatSize(a.bytes.length) + '）').join('、')
      : ''
    const htmlPart = html ? '（含 HTML 正文）' : ''
    return { ok: true, result: '邮件已发送' + htmlPart + '。收件人：' + accepted + idPart + attPart }
  }
}