/**
 * New World - Connector / WebDavConnector（inc-44）
 *
 * 云盘连接器（WebDAV）。inc-44 起接入第一层真实能力：只读目录列举与文本读取
 * （协议层见 webdav/WebDavClient，multistatus 解析见 webdav/WebDavXml，
 * 零第三方依赖）。P0-9 的「云盘」缺口由此进入真实能力序列（日历/邮件之后）。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · list_files —— 一个目录的真实条目（目录优先排序，条目含相对路径可续读）
 *   · read_file  —— 单个文件纯文本内容（UTF-8 有效性校验；二进制显式报错不假转换，
 *     与邮件 HTML-only 同哲学；超过 256KB 显式报错不静默截断）
 *   · upload_file —— 文本内容上传（PUT，inc-47；256KB 上限显式报错不静默截断，
 *     二进制需 MIME 构造升级，不在本层假装支持）
 *   · delete_file  —— 删除单个文件（DELETE，inc-60；先 PROPFIND Depth:0 确认不是
 *     目录再删 —— 目录的递归删除语义因服务器而异，明确不在本层假装支持；
 *     工具层有 confirm 门控，确认语境含完整路径）
 *   · mkdir        —— 创建单个目录（MKCOL，inc-61；仅一层 —— 标准 WebDAV 不创建多级
 *     父目录，父目录须已存在；目录已存在时服务器拒绝（405/409），如实透传不伪造；
 *     工具层有 confirm 门控，确认语境含完整路径）
 *   · search_files —— 搜索依赖服务器 SEARCH 扩展（支持面因服务器而异），本层不做，
 *     显式返回不可用（绝不伪造）
 *   · 未配置账号时所有 verb 维持「云盘未接入」语义
 *
 * 【配置】WebDavConfigStore（加密 store，含 WebDAV 口令；后续增量接 IPC/设置页）：
 *   { enabled?, serverUrl?, username?, password?, label? }
 *
 * 【纪律】连接/读取失败一律 ok:false 带真实原因；口令只进 WebDavClient 的
 * Authorization 头，不进日志与错误消息（与邮件/日历同纪律）。
 */

import { LogManager } from '../core/LogManager'
import {
  WebDavConfigStore,
  isWebDavConfigured,
  type WebDavConfig,
} from './WebDavConfigStore'
import { WebDavClient, type WebDavFile, type WebDavListEntry } from './webdav/WebDavClient'
import type {
  Connector,
  ConnectorIntent,
  ConnectorContext,
  ConnectorResult,
} from '../contracts/types'

/** read_file 文本上限：超过显式报错（不静默截断 —— 半截正文比报错更危险） */
export const WEBDAV_TEXT_READ_LIMIT = 256 * 1024
/** upload_file 文本上传上限（inc-47）：与读取上限同量级；超过显式报错不静默截断 */
export const WEBDAV_TEXT_UPLOAD_LIMIT = 256 * 1024
/** list_files 条目上限（防超大目录撑爆上层；超出置 truncated 如实声明） */
export const WEBDAV_LIST_MAX_ENTRIES = 200

/** 统一的"未接入"结果 —— 显式失败，绝不伪造数据（与邮件/日历同语义） */
function unavailable(verb: string): ConnectorResult {
  return {
    ok: false,
    error: `云盘未接入：无法执行 ${verb}。配置 WebDAV 服务（服务器地址与账号）后即可读取目录与文本文件。`,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 最小客户端接口（WebDavClient 结构满足；测试注入假实现） */
export interface WebDavClientLike {
  listFolder(path?: string): Promise<WebDavListEntry[]>
  getFile(path: string): Promise<WebDavFile>
  putFile(path: string, body: Uint8Array, contentType?: string): Promise<void>
  /** inc-60：单资源属性（含 isCollection）—— 删除前的目录确认 */
  statFile(path: string): Promise<WebDavListEntry>
  /** inc-60：删除资源（DELETE）；目录确认由连接器层把关 */
  deleteFile(path: string): Promise<void>
  /** inc-61：创建目录（MKCOL）；仅一层，父目录须已存在 */
  mkdir(path: string): Promise<void>
}

export type WebDavClientFactory = (cfg: WebDavConfig) => WebDavClientLike

function defaultClientFactory(cfg: WebDavConfig): WebDavClientLike {
  return new WebDavClient({
    serverUrl: cfg.serverUrl as string,
    username: cfg.username as string,
    password: cfg.password as string,
  })
}

/** 路径参数归一：非法/缺省 → ''（根目录） */
function toFolderPath(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

export class WebDavConnector implements Connector {
  public readonly id: string = 'webdav'
  private log = LogManager.getInstance()
  private clientFactory: WebDavClientFactory

  constructor(clientFactory: WebDavClientFactory = defaultClientFactory) {
    this.clientFactory = clientFactory
  }

  async execute(
    intent: ConnectorIntent,
    _ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    switch (intent.verb) {
      case 'list_files':
        return this.listFiles(intent)
      case 'read_file':
        return this.readFile(intent)
      case 'upload_file':
        return this.uploadFile(intent)
      case 'delete_file':
        return this.deleteFile(intent)
      case 'mkdir':
        return this.mkdir(intent)
      case 'search_files':
        // 配置了账号也未接入 —— 搜索依赖服务器 SEARCH 扩展，不含糊其辞
        if (this.loadConfig()) {
          return {
            ok: false,
            error: `云盘 WebDAV v1 暂未接入：${intent.verb} 需要后续增量支持。`,
          }
        }
        return unavailable(intent.verb)
      default:
        return { ok: false, error: `unknown verb: ${intent.verb}` }
    }
  }

  /** 读取配置；未启用/未配置完整账号返回 null（维持「云盘未接入」语义） */
  private loadConfig(): WebDavConfig | null {
    const cfg = WebDavConfigStore.getInstance().get()
    if (cfg.enabled === false) return null
    if (!isWebDavConfigured(cfg)) return null
    return cfg
  }

  private async listFiles(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const folder = toFolderPath(intent.args.path)
    try {
      const client = this.clientFactory(cfg)
      const entries = await client.listFolder(folder)
      // 目录优先，同类按名称序（ordinal，确定性）
      entries.sort((a, b) => {
        if (a.isCollection !== b.isCollection) return a.isCollection ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      const total = entries.length
      const truncated = total > WEBDAV_LIST_MAX_ENTRIES
      const view = entries.slice(0, WEBDAV_LIST_MAX_ENTRIES).map((e) => ({
        name: e.name,
        path: e.path,
        isCollection: e.isCollection,
        ...(e.size !== undefined ? { size: e.size } : {}),
        ...(e.contentType !== undefined ? { contentType: e.contentType } : {}),
        ...(e.lastModified !== undefined ? { lastModified: e.lastModified } : {}),
      }))
      return { ok: true, data: { folder, count: total, truncated, entries: view } }
    } catch (error) {
      this.log.warn('WebDavConnector: 目录读取失败', errorMessage(error))
      return { ok: false, error: '读取云盘目录失败：' + errorMessage(error) }
    }
  }

  private async readFile(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const path = toFolderPath(intent.args.path)
    if (!path) {
      return { ok: false, error: 'read_file 缺少 path 参数（文件路径）' }
    }
    try {
      const client = this.clientFactory(cfg)
      const file = await client.getFile(path)
      if (file.body.length > WEBDAV_TEXT_READ_LIMIT) {
        return {
          ok: false,
          error: `云盘文件超过文本读取上限 ${WEBDAV_TEXT_READ_LIMIT} 字节（当前 ${file.body.length} 字节），未做静默截断。`,
        }
      }
      const text = file.body.toString('utf8')
      // UTF-8 有效性校验：往返不一致 → 二进制/坏编码，显式失败不假转换
      if (!Buffer.from(text, 'utf8').equals(file.body)) {
        return {
          ok: false,
          error: '云盘文件不是有效 UTF-8 文本（可能是二进制）：v1 只读文本文件，不做假转换。',
        }
      }
      return {
        ok: true,
        data: {
          path,
          ...(file.contentType !== undefined ? { contentType: file.contentType } : {}),
          size: file.body.length,
          text,
        },
      }
    } catch (error) {
      this.log.warn('WebDavConnector: 文件读取失败', errorMessage(error))
      return { ok: false, error: '读取云盘文件失败：' + errorMessage(error) }
    }
  }

  /** upload_file（inc-47）：文本内容上传（PUT）。v1 仅文本；二进制需 MIME 构造升级，不在本层假装 */
  private async uploadFile(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable('upload_file')
    const path = toFolderPath(intent.args.path)
    if (!path) {
      return { ok: false, error: 'upload_file 缺少 path 参数（文件路径）' }
    }
    const text = intent.args.text
    if (typeof text !== 'string') {
      return { ok: false, error: 'upload_file 缺少 text 参数（文本内容；v1 只支持文本上传）' }
    }
    const body = Buffer.from(text, 'utf8')
    if (body.length > WEBDAV_TEXT_UPLOAD_LIMIT) {
      return {
        ok: false,
        error: `云盘上传内容超过文本上限 ${WEBDAV_TEXT_UPLOAD_LIMIT} 字节（当前 ${body.length} 字节），未做静默截断。`,
      }
    }
    try {
      const client = this.clientFactory(cfg)
      const contentType = typeof intent.args.contentType === 'string' ? intent.args.contentType : undefined
      await client.putFile(path, body, contentType)
      return { ok: true, data: { path, size: body.length } }
    } catch (error) {
      this.log.warn('WebDavConnector: 文件上传失败', errorMessage(error))
      return { ok: false, error: '上传云盘文件失败：' + errorMessage(error) }
    }
  }

  /**
   * delete_file（inc-60）：删除单个文件。v1 仅文件 —— 先 statFile 确认不是目录再 DELETE，
   * 目录的递归删除语义因服务器而异，不在本层假装支持；删除不可恢复，工具层 confirm 门控。
   */
  private async deleteFile(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const path = toFolderPath(intent.args.path)
    if (!path) {
      return { ok: false, error: 'delete_file 缺少 path 参数（文件路径）' }
    }
    try {
      const client = this.clientFactory(cfg)
      // 目录确认前置：v1 仅删文件（根目录/集合一律拒绝，绝不静默递归）
      const stat = await client.statFile(path)
      if (stat.isCollection) {
        return { ok: false, error: '不支持删除目录（v1 仅支持删除文件）：' + path }
      }
      await client.deleteFile(path)
      return { ok: true, data: { path, name: stat.name } }
    } catch (error) {
      this.log.warn('WebDavConnector: 文件删除失败', errorMessage(error))
      return { ok: false, error: '删除云盘文件失败：' + errorMessage(error) }
    }
  }

  /**
   * mkdir（inc-61）：创建单个目录（MKCOL）。仅一层 —— 标准 WebDAV 不创建多级父目录，
   * 父目录须已存在；目录已存在时服务器拒绝（405/409），如实透传不伪造。
   */
  private async mkdir(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const path = toFolderPath(intent.args.path)
    if (!path) {
      return { ok: false, error: 'mkdir 缺少 path 参数（目录路径）' }
    }
    try {
      const client = this.clientFactory(cfg)
      await client.mkdir(path)
      const name = path.split('/').filter(Boolean).pop() ?? path
      return { ok: true, data: { path, name } }
    } catch (error) {
      this.log.warn('WebDavConnector: 目录创建失败', errorMessage(error))
      return { ok: false, error: '创建云盘目录失败：' + errorMessage(error) }
    }
  }
}