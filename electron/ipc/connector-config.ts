/**
 * IPC 域：连接器配置（connector:*，inc-38 日历 / inc-39 邮件 / inc-45 云盘 / inc-49 GitHub）
 *
 * 【承载】日历订阅源、邮箱账号（IMAP 只读）、云盘账号（WebDAV 只读）与
 * GitHub 账号（只读）的读取 / 保存 / 连通测试 / 撤销授权（inc-63）。
 * 【安全】订阅源 Basic Auth 口令存 CalendarConfigStore（加密 store）；
 *   get 回渲染端时口令脱敏（只回 hasPassword 标志，绝不回明文）；
 *   save 时口令只写主进程；test 只发一次最小拉取验证连通，不落日志、不回显口令。
 *
 * 【拆分来源】与 app-config / llm-config 同一模式（electron/ipc/* 单一域一文件）。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 connectorChannels(inc-133),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { CalendarConfigStore, type CalendarSourceConfig } from '../connector/CalendarConfigStore'
import { EmailConfigStore, isEmailConfigured, type EmailConfig } from '../connector/EmailConfigStore'
import { ImapClient } from '../connector/imap/ImapClient'
import { fetchIcsText, parseIcs } from '../connector/ics/IcsFeed'
import { WebDavConfigStore, isWebDavConfigured, type WebDavConfig } from '../connector/WebDavConfigStore'
import { WebDavClient } from '../connector/webdav/WebDavClient'
import { GitHubConfigStore, isGitHubConfigured, type GitHubConfig } from '../connector/GitHubConfigStore'
import { GitHubClient } from '../connector/github/GitHubClient'
import { connectorChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 回渲染端的脱敏订阅源视图：去掉 password，附 hasPassword 标志 */
function toViewSource(s: CalendarSourceConfig): {
  id?: string; url: string; label?: string; username?: string; hasPassword: boolean
} {
  return {
    id: s.id,
    url: s.url,
    label: s.label,
    username: s.username,
    hasPassword: Boolean(s.password),
  }
}

interface CalendarSetArgs {
  enabled?: boolean
  cacheTtlMs?: number
  sources: Array<{ id?: string; url: string; label?: string; username?: string; password?: string }>
}

/** 回渲染端的脱敏邮箱账号视图：去掉 password，附 hasPassword / configured 标志 */
function toEmailView(cfg: EmailConfig): {
  enabled?: boolean; host?: string; port?: number; username?: string; mailbox?: string; label?: string; smtpHost?: string; smtpPort?: number; hasPassword: boolean; configured: boolean
} {
  return {
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    mailbox: cfg.mailbox,
    label: cfg.label,
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    hasPassword: Boolean(cfg.password),
    configured: isEmailConfigured(cfg),
  }
}

interface EmailSetArgs {
  enabled?: boolean
  host?: string
  port?: number
  username?: string
  password?: string
  mailbox?: string
  label?: string
  smtpHost?: string
  smtpPort?: number
}

interface EmailTestArgs {
  host?: string
  port?: number
  username?: string
  password?: string
  mailbox?: string
}

/** 回渲染端的脱敏云盘账号视图：去掉 password，附 hasPassword / configured 标志 */
function toWebDavView(cfg: WebDavConfig): {
  enabled?: boolean; serverUrl?: string; username?: string; label?: string; hasPassword: boolean; configured: boolean
} {
  return {
    enabled: cfg.enabled,
    serverUrl: cfg.serverUrl,
    username: cfg.username,
    label: cfg.label,
    hasPassword: Boolean(cfg.password),
    configured: isWebDavConfigured(cfg),
  }
}

interface WebDavSetArgs {
  enabled?: boolean
  serverUrl?: string
  username?: string
  password?: string
  label?: string
}

interface WebDavTestArgs {
  serverUrl?: string
  username?: string
  password?: string
}

/** 回渲染端的脱敏 GitHub 账号视图：去掉 token，附 hasToken / configured 标志 */
function toGitHubView(cfg: GitHubConfig): {
  enabled?: boolean; label?: string; defaultOwner?: string; defaultRepo?: string; hasToken: boolean; configured: boolean
} {
  return {
    enabled: cfg.enabled,
    label: cfg.label,
    defaultOwner: cfg.defaultOwner,
    defaultRepo: cfg.defaultRepo,
    hasToken: Boolean(cfg.token),
    configured: isGitHubConfigured(cfg),
  }
}

interface GitHubSetArgs {
  enabled?: boolean
  token?: string
  label?: string
  defaultOwner?: string
  defaultRepo?: string
}

interface GitHubTestArgs {
  token?: string
}

export function registerConnectorConfigIpc(ctx: IpcContext): void {
  ipcMain.handle(connectorChannels.calendarGet, async () => {
    try {
      const cfg = CalendarConfigStore.getInstance().get()
      return {
        success: true,
        data: { enabled: cfg.enabled, cacheTtlMs: cfg.cacheTtlMs, sources: cfg.sources.map(toViewSource) },
      }
    } catch (error) {
      ctx.log.error('connector:calendar:get 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.calendarSet, async (_: unknown, args: CalendarSetArgs) => {
    try {
      const store = CalendarConfigStore.getInstance()
      const existing = store.get()
      // 口令合并：入参非空则用新值；留空则按 url 保留已存口令（脱敏视图下用户无需重输）
      const merged: CalendarSourceConfig[] = (args.sources || []).map((s) => {
        const out: CalendarSourceConfig = { ...s }
        if (!out.password) {
          const prev = existing.sources.find((p) => p.url === s.url)
          if (prev && prev.password) out.password = prev.password
        }
        return out
      })
      store.set({ enabled: args.enabled, cacheTtlMs: args.cacheTtlMs, sources: merged })
      const cfg = store.get()
      return {
        success: true,
        data: { enabled: cfg.enabled, cacheTtlMs: cfg.cacheTtlMs, sources: cfg.sources.map(toViewSource) },
      }
    } catch (error) {
      ctx.log.error('connector:calendar:set 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.calendarTest, async (_: unknown, args: { url: string; username?: string; password?: string }) => {
    try {
      // 口令缺省时按 url 取已存口令（用于测试已保存的订阅源）
      let username = args.username
      let password = args.password
      if (!password) {
        const prev = CalendarConfigStore.getInstance().get().sources.find((p) => p.url === args.url)
        if (prev) {
          if (!username) username = prev.username
          password = prev.password
        }
      }
      const text = await fetchIcsText(args.url, { username, password })
      const events = parseIcs(text)
      return { success: true, data: { eventCount: events.length } }
    } catch (error) {
      ctx.log.error('connector:calendar:test 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(connectorChannels.emailGet, async () => {
    try {
      const cfg = EmailConfigStore.getInstance().get()
      return { success: true, data: toEmailView(cfg) }
    } catch (error) {
      ctx.log.error('connector:email:get 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.emailSet, async (_: unknown, args: EmailSetArgs) => {
    try {
      const store = EmailConfigStore.getInstance()
      const existing = store.get()
      const merged: EmailConfig = { ...args }
      const hasAccountInput = ['host', 'port', 'username', 'password', 'mailbox', 'label', 'smtpHost', 'smtpPort']
        .some((k) => (args as Record<string, unknown>)[k] !== undefined)
      if (!hasAccountInput) {
        // 仅开关保存（无任何账号字段）：完整保留已存账号，防误清凭据
        if (existing.host) {
          merged.host = existing.host
          merged.username = existing.username
          if (existing.password) merged.password = existing.password
          if (existing.port !== undefined) merged.port = existing.port
          if (existing.mailbox) merged.mailbox = existing.mailbox
          if (existing.label) merged.label = existing.label
          if (existing.smtpHost) merged.smtpHost = existing.smtpHost
          if (existing.smtpPort !== undefined) merged.smtpPort = existing.smtpPort
        }
      } else if (!merged.password && merged.host !== undefined && existing.password) {
        // 完整账号编辑且口令留空：保留已存口令（脱敏视图下用户无需重输）
        merged.password = existing.password
      }
      store.set(merged)
      return { success: true, data: toEmailView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:email:set 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.emailTest, async (_: unknown, args: EmailTestArgs) => {
    let session: ImapClient | null = null
    try {
      const existing = EmailConfigStore.getInstance().get()
      const host = args.host || existing.host
      const username = args.username || existing.username
      const password = args.password || existing.password
      if (!host || !username || !password) {
        throw new Error('邮箱账号未配置完整（host / username / password）')
      }
      session = await ImapClient.connect({
        host,
        port: args.port ?? existing.port,
        username,
        password,
        mailbox: args.mailbox || existing.mailbox,
      })
      const { exists } = await session.selectMailbox(args.mailbox || existing.mailbox)
      return { success: true, data: { messageCount: exists } }
    } catch (error) {
      ctx.log.error('connector:email:test 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (session) session.close()
    }
  })

  ipcMain.handle(connectorChannels.webdavGet, async () => {
    try {
      const cfg = WebDavConfigStore.getInstance().get()
      return { success: true, data: toWebDavView(cfg) }
    } catch (error) {
      ctx.log.error('connector:webdav:get 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.webdavSet, async (_: unknown, args: WebDavSetArgs) => {
    try {
      const store = WebDavConfigStore.getInstance()
      const existing = store.get()
      const merged: WebDavConfig = { ...args }
      const hasAccountInput = ['serverUrl', 'username', 'password', 'label']
        .some((k) => (args as Record<string, unknown>)[k] !== undefined)
      if (!hasAccountInput) {
        // 仅开关保存（无任何账号字段）：完整保留已存账号，防误清凭据
        if (existing.serverUrl) {
          merged.serverUrl = existing.serverUrl
          merged.username = existing.username
          if (existing.password) merged.password = existing.password
          if (existing.label) merged.label = existing.label
        }
      } else if (!merged.password && merged.serverUrl !== undefined && existing.password) {
        // 完整账号编辑且口令留空：保留已存口令（脱敏视图下用户无需重输）
        merged.password = existing.password
      }
      store.set(merged)
      return { success: true, data: toWebDavView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:webdav:set 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.webdavTest, async (_: unknown, args: WebDavTestArgs) => {
    try {
      const existing = WebDavConfigStore.getInstance().get()
      const serverUrl = args.serverUrl || existing.serverUrl
      const username = args.username || existing.username
      const password = args.password || existing.password
      if (!serverUrl || !username || !password) {
        throw new Error('云盘账号未配置完整（serverUrl / username / password）')
      }
      const client = new WebDavClient({ serverUrl, username, password })
      const entries = await client.listFolder('')
      return { success: true, data: { entryCount: entries.length } }
    } catch (error) {
      ctx.log.error('connector:webdav:test 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(connectorChannels.githubGet, async () => {
    try {
      const cfg = GitHubConfigStore.getInstance().get()
      return { success: true, data: toGitHubView(cfg) }
    } catch (error) {
      ctx.log.error('connector:github:get 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.githubSet, async (_: unknown, args: GitHubSetArgs) => {
    try {
      const store = GitHubConfigStore.getInstance()
      const existing = store.get()
      const merged: GitHubConfig = { ...args }
      const hasAccountInput = ['token', 'label', 'defaultOwner', 'defaultRepo']
        .some((k) => (args as Record<string, unknown>)[k] !== undefined)
      if (!hasAccountInput) {
        // 仅开关保存（无任何账号字段）：完整保留已存账号，防误清凭据
        if (existing.token) {
          merged.token = existing.token
          if (existing.label) merged.label = existing.label
          if (existing.defaultOwner) merged.defaultOwner = existing.defaultOwner
          if (existing.defaultRepo) merged.defaultRepo = existing.defaultRepo
        }
      } else if (!merged.token && existing.token) {
        // 账号字段编辑且令牌留空：保留已存令牌（脱敏视图下用户无需重输）
        merged.token = existing.token
      }
      store.set(merged)
      return { success: true, data: toGitHubView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:github:set 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.githubTest, async (_: unknown, args: GitHubTestArgs) => {
    try {
      const existing = GitHubConfigStore.getInstance().get()
      const token = args.token || existing.token
      if (!token) {
        throw new Error('GitHub 账号未配置完整（token）')
      }
      const client = new GitHubClient({ token })
      const page = await client.listRepos(10)
      return { success: true, data: { repoCount: page.repos.length } }
    } catch (error) {
      ctx.log.error('connector:github:test 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // 【inc-63 撤销授权】断开连接并彻底清除凭据 —— 与 set 的「留空保留已存凭据」合并语义相反，
  //   是用户主动清除账号凭据的唯一入口；clear() 落盘失败（被保护/写错误）时抛错，这里如实回渲染端。
  ipcMain.handle(connectorChannels.calendarRevoke, async () => {
    try {
      const store = CalendarConfigStore.getInstance()
      store.clear()
      const cfg = store.get()
      return { success: true, data: { enabled: cfg.enabled, cacheTtlMs: cfg.cacheTtlMs, sources: cfg.sources.map(toViewSource) } }
    } catch (error) {
      ctx.log.error('connector:calendar:revoke 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.emailRevoke, async () => {
    try {
      const store = EmailConfigStore.getInstance()
      store.clear()
      return { success: true, data: toEmailView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:email:revoke 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.webdavRevoke, async () => {
    try {
      const store = WebDavConfigStore.getInstance()
      store.clear()
      return { success: true, data: toWebDavView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:webdav:revoke 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(connectorChannels.githubRevoke, async () => {
    try {
      const store = GitHubConfigStore.getInstance()
      store.clear()
      return { success: true, data: toGitHubView(store.get()) }
    } catch (error) {
      ctx.log.error('connector:github:revoke 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
