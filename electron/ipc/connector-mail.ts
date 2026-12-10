/**
 * IPC 域：邮箱查看（connector:email:list / read / search / download，inc-66 / inc-67 / inc-68）
 *
 * 【承载】渲染端邮箱查看器的收件箱列举与单封读取。复用 EmailConnector 的
 * 只读纪律：BODY.PEEK 不置 \Seen；未配置账号时维持「邮件未接入」显式失败，
 * 不伪造空列表。凭据不出主进程，本域只承载邮件内容视图。
 *
 * 【安全】read 的 html 字段是原始 HTML 正文（inc-66 自 ImapMessage 透出），
 * 展示层渲染前必须经 EMAIL_SANITIZE_CONFIG 消毒（src/utils/sanitize.ts）；
 * 主进程不渲染、不改写该字段，消毒责任在消费边界且如实标注。
 *
 * 【inc-68 下载纪律】download 是本域唯一写侧通道，顺序是「先失败关闭、再弹窗、
 * 落盘永不覆盖」：先取字节（未配置/UID 不存在/索引越界在弹窗前失败关闭，不弹
 * 无意义对话框），再经保存对话框由用户显式选路径（取消即结束），最后 'wx' 写入
 * —— 目标已存在拒绝覆盖，不静默毁掉用户文件。与 agent 工具 download_email_attachment
 * 的工作区约束不同，这里的目标是用户亲自从对话框选择的路径；附件字节仅在主进程内
 * 流转，IPC 只回 { canceled, filePath, filename, size } 元数据。
 *
 * 【拆分纪律】与 connector-config 同模式：单一域一文件，只做 handler 注册。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 connectorChannels(inc-133),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain, dialog } from 'electron'
import * as fs from 'node:fs/promises'
import { EmailConnector } from '../connector/EmailConnector'
import { connectorChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 对话框默认文件名清洗：剥路径成分与非法字符（文件名来自邮件头，不信任；
 *  用户仍在对话框里亲自确认最终路径，这里只负责不给恶意建议） */
function safeDefaultName(filename: unknown): string {
  const raw = typeof filename === 'string' ? filename : ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  // 逐字符过滤控制字符与 Windows 非法字符（不用控制字符正则字面量，ESLint no-control-regex）
  let cleaned = ''
  for (const ch of base) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 32 || code === 127) continue
    if ('<>:"|?*'.includes(ch)) continue
    cleaned += ch
  }
  return cleaned.trim() || 'attachment'
}

/** 收件箱列举上限：缺省 20、最大 50（与连接器 list_inbox 同界） */
function toListLimit(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 20
  return Math.min(50, Math.max(1, Math.floor(n)))
}

export function registerConnectorMailIpc(ctx: IpcContext): void {
  const email = new EmailConnector()

  ipcMain.handle(connectorChannels.emailList, async (_: unknown, args?: { limit?: unknown }) => {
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
  ipcMain.handle(connectorChannels.emailSearch, async (_: unknown, args?: { from?: unknown; subject?: unknown; since?: unknown; unseen?: unknown; limit?: unknown }) => {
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

  ipcMain.handle(connectorChannels.emailRead, async (_: unknown, args?: { uid?: unknown }) => {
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

  // inc-68 查看器附件下载：用户显式动作（保存对话框选路径），纪律是「先失败关闭、
  // 再弹窗、落盘永不覆盖」。字节仅主进程内流转，IPC 只回元数据。
  ipcMain.handle(connectorChannels.emailDownload, async (_: unknown, args?: { uid?: unknown; index?: unknown }) => {
    const uid = typeof args?.uid === 'string' ? args.uid.trim() : ''
    if (!uid) return { success: false, error: 'connector:email:download 缺少 uid 参数' }
    const index = args?.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      return { success: false, error: 'connector:email:download 需要 index 参数（附件索引，0 起整数）' }
    }
    try {
      // 1) 先取字节：未配置 / UID 不存在 / 索引越界在弹窗前失败关闭
      const result = await email.execute({ verb: 'download_attachment', args: { uid, index } }, {})
      if (!result.ok) return { success: false, error: result.error ?? '下载邮件附件失败' }
      const data = result.data as { filename?: string; bytes?: Buffer } | undefined
      const bytes = data?.bytes
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        return { success: false, error: '邮件附件下载响应形状不符（缺少 bytes），不猜结果。' }
      }
      // 2) 用户显式选择保存位置；取消即结束（fetch 只读，无副作用）
      const save = await dialog.showSaveDialog({
        title: '保存邮件附件',
        defaultPath: safeDefaultName(data?.filename),
      })
      if (save.canceled || !save.filePath) return { success: true, data: { canceled: true, filePath: null } }
      // 3) 'wx' 落盘：目标已存在拒绝覆盖（与 inc-58 工具同纪律），失败如实回显
      await fs.writeFile(save.filePath, bytes, { flag: 'wx' })
      return {
        success: true,
        data: { canceled: false, filePath: save.filePath, filename: data?.filename, size: bytes.length },
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return { success: false, error: '目标文件已存在（不覆盖既有文件），请换个文件名。' }
      }
      ctx.log.error('connector:email:download 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
