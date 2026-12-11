/**
 * New World - download_email_attachment 工具（inc-58：邮件附件下载落盘，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * read_email 自 inc-54 起能列出附件清单（文本类附内容、二进制只列元数据），
 * 但「把附件存下来」这最后一步仍要用户回邮箱网页点下载 —— 中文办公的高频
 * 动作（收发票/合同/报表）卡在最后一公里。本工具把附件字节从 IMAP 取到后
 * 落进工作区，与 read_email 形成「读 → 存」闭环。
 *
 * 【安全模型】requiresPermission: true → ToolGate 'confirm' 档：
 *   · 落盘是真实本地副作用（新建文件），UI 场景每次下载前弹确认（目标路径可见）；
 *   · headless / 定时任务 / IM 入站上下文一律拒绝（fail-safe）—— 绝不静默写盘；
 *   · 路径必须落在 userData/workspace 内（词法 + realpath 双重校验，防 ../ 与链接逃逸）；
 *   · 目标已存在拒绝覆盖（flag 'wx'），不静默毁掉用户文件。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 路径纪律 + 落盘 + 结果格式化；附件字节提取在
 *     ImapMessage.extractAttachment、连接/会话/「邮件未接入」语义在 EmailConnector
 *     内部 —— 工具绝不伪造下载结果。
 *   · bytes 是 Buffer，仅在进程内流转（连接器 → 工具），不进 JSON/IPC/日志。
 *   · 路径词法校验前置：越界目标不浪费一次 IMAP 拉取。
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getHost } from '../../platform/runtime'
import { hasAlternateDataStream } from '../../sandbox/WorkspacePolicy'
import { EmailConnector } from '../../connector/EmailConnector'
import { oneLineUntrustedField } from './untrustedContent'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const DownloadEmailAttachmentToolMetadata = {
  name: 'download_email_attachment',
  description:
    '下载邮件附件到工作区（写入操作）。uid 为邮件 uid（取自 list_inbox/search_messages 结果），index 为附件索引（0 起，取自 read_message 附件清单），path 为工作区相对目标路径（如「发票/2026-12.pdf」）。' +
    '这是写操作：落盘前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '路径必须位于工作区内；目标文件已存在时拒绝覆盖（请换名或先删除）；不要伪造下载结果。',
  parametersJson: {
    type: 'object',
    properties: {
      uid: { type: 'string', description: '邮件 uid（必填，取自 list_inbox/search_messages 结果）' },
      index: { type: 'integer', description: '附件索引（必填，0 起整数，取自 read_message 附件清单）' },
      path: { type: 'string', description: '工作区相对目标路径（必填，如「发票/2026-12.pdf」；不可越界、不可覆盖既有文件）' },
    },
    required: ['uid', 'index', 'path'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

/** 词法校验（前置，不触盘）：目标必须解析到工作区内的具体文件 */
function resolveWorkspaceTarget(relPath: string): { ok: true; workspace: string; resolved: string; rel: string } | { ok: false; error: string } {
  const workspace = path.join(getHost().getPath('userData'), 'workspace')
  const resolved = path.resolve(workspace, relPath)
  // NTFS 交换数据流失败关闭（inc-100）：拒绝把下载内容写进 `file.txt:payload` 隐藏流，
  // 与 WorkspacePolicy / SendEmailTool 共用同一谓词。
  if (hasAlternateDataStream(resolved)) {
    return { ok: false, error: '附件目标路径不允许 NTFS 交换数据流(ADS)路径：' + relPath }
  }
  const rel = path.relative(workspace, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '附件目标路径必须位于工作区内：' + relPath }
  }
  const base = path.basename(resolved)
  if (!base || base === '.' || base === '..') {
    return { ok: false, error: '附件目标路径必须指向文件（不能是目录）：' + relPath }
  }
  return { ok: true, workspace, resolved, rel }
}

/** 落盘（bytes 到位后）：建父目录 + realpath 防链接逃逸 + flag 'wx' 不覆盖既有文件 */
async function writeAttachmentFile(workspace: string, resolved: string, rel: string, bytes: Buffer): Promise<void> {
  await fs.mkdir(workspace, { recursive: true })
  const parent = path.dirname(resolved)
  await fs.mkdir(parent, { recursive: true })
  // realpath 复核：父目录经符号链接/junction 指向工作区外时，真实路径会暴露
  const realWorkspace = await fs.realpath(workspace)
  const realParent = await fs.realpath(parent)
  const realRelative = path.relative(realWorkspace, realParent)
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new Error('附件目标路径不能通过链接指向工作区外：' + rel)
  }
  try {
    await fs.writeFile(resolved, bytes, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      throw new Error('目标文件已存在（不覆盖既有文件）：' + rel + '。请换个文件名或先删除。')
    }
    throw error
  }
}

/** 字节数人性化（B/KB/MB，一位小数；与 EmailReadTool 附件清单同口径） */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

export class DownloadEmailAttachmentTool implements PiPiTool {
  metadata = DownloadEmailAttachmentToolMetadata
  private email: EmailConnector

  constructor(email: EmailConnector = new EmailConnector()) {
    this.email = email
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const uid = typeof args.uid === 'string' ? args.uid.trim() : ''
    if (!uid) {
      return { ok: false, result: '', error: 'download_email_attachment 需要 uid 参数（先调 list_inbox 获取 uid）' }
    }
    const index = args.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      return { ok: false, result: '', error: 'download_email_attachment 需要 index 参数（附件索引，0 起整数，取自 read_message 附件清单）' }
    }
    const relPath = typeof args.path === 'string' ? args.path.trim() : ''
    if (!relPath) {
      return { ok: false, result: '', error: 'download_email_attachment 需要 path 参数（工作区相对目标路径）' }
    }
    // 路径词法校验前置：越界/目录目标不浪费一次 IMAP 拉取
    const target = resolveWorkspaceTarget(relPath)
    if (!target.ok) {
      return { ok: false, result: '', error: target.error }
    }
    const result = await this.email.execute({ verb: 'download_attachment', args: { uid, index } }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '下载邮件附件失败' }
    }
    const data = result.data as { filename?: string; contentType?: string; size?: number; bytes?: Buffer } | undefined
    const bytes = data?.bytes
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
      return { ok: false, result: '', error: '邮件附件下载响应形状不符（缺少 bytes），不猜结果。' }
    }
    try {
      await writeAttachmentFile(target.workspace, target.resolved, target.rel, bytes)
    } catch (error) {
      return { ok: false, result: '', error: error instanceof Error ? error.message : String(error) }
    }
    // 【inc-189】附件文件名是发件人可控字段:单行化+定界符中和后进状态文案
    // (状态行是工具生成文本而非外部数据块,字段级处理即可,不做整块包装)。
    const name = oneLineUntrustedField(data?.filename || '(未命名附件)')
    const displayPath = target.rel.split(path.sep).join('/')
    return { ok: true, result: '已下载附件「' + name + '」到工作区 ' + displayPath + '（' + formatSize(bytes.length) + '）' }
  }
}
