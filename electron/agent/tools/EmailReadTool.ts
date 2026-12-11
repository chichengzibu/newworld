/**
 * New World - read_email 工具（inc-41：连接器能力进入 agent 工具环）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 邮件连接器的真实能力（IMAP 只读，inc-39）此前只有一个消费者 ——
 * D3RemoteCommand 远程指令桩。agent 主工具环（LlmAgentBrain → BUILTIN_TOOLS）
 * 看不到邮件：模型无法回答「我收件箱里有什么」「把最新的邮件总结一下」。
 * 这是「连接器存在」到「办公平台能力」（P0-9：仅有连接器骨架不计入）的最后一公里。
 *
 * 【设计取舍】
 *   · 工具是薄适配层：verb/参数校验 + 结果格式化；真实连接、MIME 解析与
 *     「邮件未接入」显式失败语义都在 EmailConnector 内部 —— 工具绝不伪造数据。
 *   · 只暴露只读 verb list_inbox / read_message / search_messages（inc-53 起
 *     search 升级为真实 IMAP UID SEARCH）；send/delete/mark_read 不暴露
 *     （状态变更操作，连接器也会显式失败，不给模型看到而白耗调用）。
 *   · 授权面 = 设置页账号配置：未配置邮箱账号时所有 verb 显式失败
 *     「邮件未接入」，工具自身不再另设开关（与 web_search「开关即授权」同款先例）。
 *   · 只读纪律随连接器：BODY.PEEK 不置 \Seen；口令绝不进结果与日志。
 */

import { EmailConnector } from '../../connector/EmailConnector'
import { wrapUntrustedConnectorResult } from './untrustedContent'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const EmailReadToolMetadata = {
  name: 'read_email',
  description:
    '只读邮件（IMAP）。action=list_inbox 返回最近 N 封邮件摘要（含 uid/日期/发件人/主题）；' +
    'action=search_messages 按条件搜索（from/subject/unseen/since 至少一个），返回最近 N 封匹配摘要；' +
    'action=read_message 需要 uid，返回该邮件的纯文本正文（HTML-only 邮件自动转换为可读纯文本，脚本/样式与远程资源去除并如实标注）；含附件时列出附件清单，文本类附件附内容、二进制附件只列元数据。' +
    '用户未在设置中配置邮箱账号时显式失败「邮件未接入」—— 此时如实告知用户需先在设置里配置邮箱，不要编造内容。' +
    '只读：不置已读，无发送/删除。',
  parametersJson: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list_inbox', 'read_message', 'search_messages'],
        description: 'list_inbox=最近邮件摘要；read_message=读取单封邮件正文（需 uid）；search_messages=按条件搜索（需至少一个搜索条件）',
      },
      limit: {
        type: 'integer',
        description: 'list_inbox / search_messages 的摘要条数（默认 10，最多 50）',
      },
      uid: {
        type: 'string',
        description: 'read_message 的消息 uid（取自 list_inbox 结果）',
      },
      from: {
        type: 'string',
        description: 'search_messages 的发件人子串匹配',
      },
      subject: {
        type: 'string',
        description: 'search_messages 的主题子串匹配',
      },
      unseen: {
        type: 'boolean',
        description: 'search_messages 仅搜索未读邮件（true 时生效）',
      },
      since: {
        type: 'string',
        description: 'search_messages 的起始日期（YYYY-MM-DD，含当天）',
      },
    },
    required: ['action'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

interface InboxMessage { uid: string; subject: string; from: string; date: string }
/** 附件视图（与 EmailAttachmentView 同形；工具层本地镜像，保持薄适配层自包含） */
interface AttachmentView { filename: string; contentType: string; size: number; text?: string; textTruncated?: boolean }
interface ReadMessageView { uid: string; subject: string; from: string; to: string; date: string; text: string; attachments?: AttachmentView[]; convertedFromHtml?: boolean }

export class EmailReadTool implements PiPiTool {
  metadata = EmailReadToolMetadata
  private email: EmailConnector

  constructor(email: EmailConnector = new EmailConnector()) {
    this.email = email
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const action = args.action
    if (action !== 'list_inbox' && action !== 'read_message' && action !== 'search_messages') {
      return { ok: false, result: '', error: 'action 只支持 list_inbox / read_message / search_messages（本工具只读）' }
    }
    if (action === 'read_message') {
      const uid = typeof args.uid === 'string' ? args.uid.trim() : ''
      if (!uid) {
        return { ok: false, result: '', error: 'read_message 需要 uid 参数（先调 list_inbox 获取 uid）' }
      }
    }
    if (action === 'search_messages') {
      const hasCriterion =
        (typeof args.from === 'string' && args.from.trim() !== '') ||
        (typeof args.subject === 'string' && args.subject.trim() !== '') ||
        (typeof args.since === 'string' && args.since.trim() !== '') ||
        args.unseen === true
      if (!hasCriterion) {
        return { ok: false, result: '', error: 'search_messages 需要至少一个条件（from / subject / unseen / since）' }
      }
    }
    const intentArgs: Record<string, unknown> = {}
    if (typeof args.limit !== 'undefined') intentArgs.limit = args.limit
    if (typeof args.uid === 'string') intentArgs.uid = args.uid
    if (typeof args.from !== 'undefined') intentArgs.from = args.from
    if (typeof args.subject !== 'undefined') intentArgs.subject = args.subject
    if (typeof args.unseen !== 'undefined') intentArgs.unseen = args.unseen
    if (typeof args.since !== 'undefined') intentArgs.since = args.since

    const result = await this.email.execute({ verb: action, args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? '邮件读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_email', this.format(action, result.data)) }
  }

  /** 连接器 data → 模型可读文本；形状不符时如实报错，不猜内容 */
  private format(action: string, data: unknown): string {
    if (action === 'list_inbox' || action === 'search_messages') {
      const d = data as { mailbox?: string; messages?: InboxMessage[] }
      const messages = Array.isArray(d?.messages) ? d.messages : []
      const mailbox = d?.mailbox ?? 'INBOX'
      if (messages.length === 0) {
        return action === 'list_inbox'
          ? '邮箱 ' + mailbox + ' 当前没有最近邮件。'
          : '未找到匹配的邮件（邮箱 ' + mailbox + '）。'
      }
      const lines = messages.map((m) => '- [uid=' + m.uid + '] ' + m.date + ' | ' + m.from + ' | ' + m.subject)
      return action === 'list_inbox'
        ? '邮箱 ' + mailbox + ' 最近 ' + messages.length + ' 封邮件：\n' + lines.join('\n')
        : '搜索到的邮件，最近 ' + messages.length + ' 封：\n' + lines.join('\n')
    }
    const m = data as ReadMessageView
    const head = [
      '主题: ' + (m.subject ?? '(无主题)'),
      '发件人: ' + (m.from ?? '(未知)'),
      '收件人: ' + (m.to ?? '(未知)'),
      '日期: ' + (m.date ?? '(未知)'),
    ].join('\n')
    const body = typeof m.text === 'string' && m.text.trim() ? m.text : '(正文为空)'
    // inc-64：HTML 回退正文如实标注来源，有损转换不冒充原文
    const sourceNote = m.convertedFromHtml === true ? '（正文由 HTML 转换，脚本/样式与远程资源已去除）\n' : ''
    let out = head + '\n\n正文:\n' + sourceNote + body
    if (Array.isArray(m.attachments) && m.attachments.length > 0) {
      out += '\n\n' + this.formatAttachments(m.attachments)
    }
    return out
  }

  /** 附件清单格式化：文本类附内容（缩进），二进制只列元数据；大小人性化 */
  private formatAttachments(attachments: AttachmentView[]): string {
    const lines = attachments.map((a) => {
      const name = a.filename || '(未命名附件)'
      const size = formatSize(a.size)
      if (typeof a.text === 'string') {
        const truncated = a.textTruncated ? '\n  …[内容超过上限，已截断]' : ''
        const indented = a.text.split('\n').map((l) => '  ' + l).join('\n')
        return '- ' + name + ' | ' + a.contentType + ' | ' + size + ':\n' + indented + truncated
      }
      return '- ' + name + ' | ' + a.contentType + ' | ' + size + ' | 二进制附件（未展开内容）'
    })
    return '附件 (' + attachments.length + '):\n' + lines.join('\n')
  }
}

/** 字节数人性化（B/KB/MB，一位小数） */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}