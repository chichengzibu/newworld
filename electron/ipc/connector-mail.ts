/**
 * IPC 域：邮箱查看（connector:email:list / read / search，inc-66 / inc-67）
 *
 * 【承载】渲染端邮箱查看器的收件箱列举与单封读取。复用 EmailConnector 的
 * 只读纪律：BODY.PEEK 不置 \Seen；未配置账号时维持「邮件未接入」显式失败，
 * 不伪造空列表。凭据不出主进程，本域只承载邮件内容视图。
 *
 * 【安全】read 的 html 字段是原始 HTML 正文（inc-66 自 ImapMessage 透出），
 * 展示层渲染前必须经 EMAIL_SANITIZE_CONFIG 消毒（src/utils/sanitize.ts）；
 * 主进程不渲染、不改写该字段，消毒责任在消费边界且如实标注。
 *
 * 【拆分纪律】与 connector-config 同模式：单一域一文件，只做 handler 注册。
 */
import { ipcMain } from 'electron'
import { EmailConnector } from '../connector/EmailConnector'
import type { IpcContext } from './types'

/** 收件箱列举上限：缺省 20、最大 50（与连接器 list_inbox 同界） */
function toListLimit(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 20
  return Math.min(50, Math.max(1, Math.floor(n)))
}

export function registerConnectorMailIpc(ctx: IpcContext): void {
  const email = new EmailConnector()

  ipcMain.handle('connector:email:list', async (_: unknown, args?: { limit?: unknown }) => {
    try {
      const limit = toListLimit(args?.limit)
      const result = await email.execute({ verb: 'list_inbox', args: { limit } }, {})
      if (!result.ok) return { success: false, error: result.error ?? '读取收件箱失败' }
      return { success: true, data: result.data }
    } catch (error) {
      ctx.log.error('connector:email:list 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // inc-67 邮箱搜索：复用 search_messages 只读纪律（IMAP UID SEARCH，不置已读）；
  // 条件语义校验全在连接器层（至少一个条件、类型失败关闭），本层只做透传与 limit 钳制。
  ipcMain.handle('connector:email:search', async (_: unknown, args?: { from?: unknown; subject?: unknown; since?: unknown; unseen?: unknown; limit?: unknown }) => {
    try {
      const intentArgs: Record<string, unknown> = { limit: toListLimit(args?.limit) }
      if (typeof args?.from === 'string') intentArgs.from = args.from
      if (typeof args?.subject === 'string') intentArgs.subject = args.subject
      if (typeof args?.since === 'string') intentArgs.since = args.since
      if (args?.unseen === true) intentArgs.unseen = true
      const result = await email.execute({ verb: 'search_messages', args: intentArgs }, {})
      if (!result.ok) return { success: false, error: result.error ?? '搜索邮件失败' }
      return { success: true, data: result.data }
    } catch (error) {
      ctx.log.error('connector:email:search 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('connector:email:read', async (_: unknown, args?: { uid?: unknown }) => {
    try {
      const uid = typeof args?.uid === 'string' ? args.uid.trim() : ''
      if (!uid) return { success: false, error: 'connector:email:read 缺少 uid 参数' }
      const result = await email.execute({ verb: 'read_message', args: { uid } }, {})
      if (!result.ok) return { success: false, error: result.error ?? '读取邮件失败' }
      return { success: true, data: result.data }
    } catch (error) {
      ctx.log.error('connector:email:read 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
