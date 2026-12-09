/**
 * New World - Connector / webdav / WebDavClient（inc-44）
 *
 * WebDAV 协议客户端（HTTP 方法子集），零第三方依赖，fetch 纪律延续 IcsFeed
 * （AbortSignal.timeout + 有界读体 + 超限即断）。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · 读：PROPFIND（Depth: 1 目录列举）+ GET（文件下载）；
 *   · 写：PUT（文本上传，inc-47）+ DELETE（删除文件，inc-60）+ MKCOL（创建目录，inc-61）
 *     —— MOVE / COPY / 搜索仍不在本层，写入需要确认门控与后续增量，绝不静默实现半个写路径；
 *   · Basic Auth（账号 + 应用密码/口令）；401 回固定文案，不回显服务器文本；
 *   · 重定向跟随 redirect:'follow'（与 IcsFeed 一致）；注意 undici 跨源重定向
 *     不转发 Authorization —— 依赖跨域重定向的服务器会诚实报 401/404，不伪造；
 *   · 路径安全：拒绝 .. 段（目录穿越），逐段 percent-encoding（中文/空格安全）；
 *   · 超时（默认 15s）与体积上限（列举 4MB / 下载 32MB）防失控服务器；
 *   · 口令只进 Authorization 头，绝不进 URL、日志与错误消息。
 *
 * 【可测试性】fetchImpl 可注入（缺省全局 fetch）；URL 构造、编码、
 * 状态码分支、有界读体全部可确定性单测。
 */

import { parsePropfindResponse, type WebDavEntry } from './WebDavXml'

/** 单请求超时（连接+响应整体） */
export const WEBDAV_TIMEOUT_MS = 15_000
/** PROPFIND 响应上限（XML 文本，4MB 已属超大目录） */
export const WEBDAV_LIST_MAX_BYTES = 4 * 1024 * 1024
/** GET 文件下载上限（v1 只读文本，32MB 是诚实的宽松边界） */
export const WEBDAV_FILE_MAX_BYTES = 32 * 1024 * 1024

/** 注入点：与全局 fetch 同签名（测试用假实现回放状态码/流/超时） */
export type WebDavFetch = (url: string, init: RequestInit) => Promise<Response>

export interface WebDavClientOptions {
  /** WebDAV 服务器地址（可含基础路径，如 https://dav.example.com/dav） */
  serverUrl: string
  username: string
  password: string
  timeoutMs?: number
  maxListBytes?: number
  maxFileBytes?: number
  fetchImpl?: WebDavFetch
}

/** 列举条目：WebDavEntry + 相对 serverUrl 基础路径的 path */
export interface WebDavListEntry extends WebDavEntry {
  /** 相对路径（与 serverUrl 基础路径对齐；前缀不匹配时如实回退 href 路径） */
  path: string
}

export interface WebDavFile {
  contentType?: string
  size?: number
  body: Buffer
}

interface ServerUrlParts {
  origin: string
  /** URL 基础路径（已规整：以 / 开头、无尾斜杠；根为空串） */
  basePath: string
}

/** 规整 serverUrl：必须 http(s)；拆 origin + basePath */
function normalizeServerUrl(serverUrl: string): ServerUrlParts {
  const trimmed = serverUrl.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('WebDAV 服务器地址必须是 http(s) URL')
  }
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new Error('WebDAV 服务器地址不是合法 URL')
  }
  const basePath = u.pathname.replace(/\/+$/, '')
  return { origin: u.origin, basePath }
}

/** 路径分段规整：反斜杠转正斜杠、去首斜杠、去空段与 . 段；拒绝 .. 段 */
function pathSegments(path: string): string[] {
  const clean = path.replace(/\\/g, '/').replace(/^\/+/, '')
  const segments = clean.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.some((s) => s === '..')) {
    throw new Error('WebDAV 路径不允许包含 .. 段（目录穿越防护）')
  }
  return segments
}

/** 逐段 percent-encoding（中文/空格安全）；段内 / 已被分段天然排除 */
function encodePath(path: string): string {
  return pathSegments(path).map((s) => encodeURIComponent(s)).join('/')
}

/** 相对路径（未编码）：与 relativizeHref 的输出对齐，用于自我条目过滤 */
function normalizedPathOf(path: string): string {
  return pathSegments(path).join('/')
}

/** 响应 href → 相对 serverUrl 基础路径的路径（已去尾斜杠，与 normalizedPathOf 同口径）；前缀不匹配时回退 href 路径本身（如实，不猜） */
export function relativizeHref(href: string, basePath: string): string {
  let pathPart = href
  if (/^https?:\/\//i.test(href)) {
    try {
      pathPart = new URL(href).pathname
    } catch {
      pathPart = href
    }
  }
  const base = basePath.replace(/\/+$/, '')
  // 去尾斜杠：集合 href 常以 / 结尾，而 normalizedPathOf 永不带尾斜杠 ——
  // 口径不一致会让 listFolder 的自我条目过滤在子目录失配（残留带尾斜杠的自身条目）
  const trimmed = pathPart.replace(/\/+$/, '')
  if (base && trimmed.startsWith(base + '/')) return trimmed.slice(base.length + 1)
  if (base && trimmed === base) return ''
  if (trimmed.startsWith('/')) return trimmed.replace(/^\/+/, '')
  return trimmed
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
}

export class WebDavClient {
  private readonly parts: ServerUrlParts
  private readonly authHeader: string
  private readonly timeoutMs: number
  private readonly maxListBytes: number
  private readonly maxFileBytes: number
  private readonly fetchImpl: WebDavFetch

  constructor(opts: WebDavClientOptions) {
    this.parts = normalizeServerUrl(opts.serverUrl)
    if (!opts.username || !opts.password) {
      throw new Error('WebDAV 客户端需要账号与口令')
    }
    this.authHeader = 'Basic ' + Buffer.from(opts.username + ':' + opts.password, 'utf8').toString('base64')
    this.timeoutMs = opts.timeoutMs ?? WEBDAV_TIMEOUT_MS
    this.maxListBytes = opts.maxListBytes ?? WEBDAV_LIST_MAX_BYTES
    this.maxFileBytes = opts.maxFileBytes ?? WEBDAV_FILE_MAX_BYTES
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init))
  }

  /** 请求 URL（不含凭据；错误消息可直接展示） */
  private buildUrl(encodedPath: string): string {
    const base = this.parts.origin + this.parts.basePath
    return encodedPath ? base + '/' + encodedPath : base + '/'
  }

  /**
   * 有界读体：content-length 已知且超限 → 读取前即拒；
   * 未知/未超 → 边读边计，超限取消流并显式失败（IcsFeed 同款纪律）。
   */
  private async readBounded(res: Response, maxBytes: number, what: string): Promise<Buffer> {
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
    }
    if (!res.body) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > maxBytes) {
        throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
      }
      return buf
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value?.byteLength ?? 0
        if (total > maxBytes) {
          try {
            await reader.cancel()
          } catch {
            /* ignore */
          }
          throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
        }
        if (value) chunks.push(value)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* ignore */
      }
    }
    return Buffer.concat(chunks)
  }

  /** 发送请求并做状态码纪律检查；返回 Response（体由调用方有界读取）。body 仅 PUT 等写操作使用 */
  private async send(
    method: string,
    encodedPath: string,
    extraHeaders: Record<string, string>,
    body?: Uint8Array,
  ): Promise<{ res: Response; url: string }> {
    const url = this.buildUrl(encodedPath)
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: this.authHeader,
          ...extraHeaders,
        },
        // Uint8Array<ArrayBufferLike> 与 BodyInit 的泛型方差需显式转换（同 gitRuntimeHttp 先例）
        ...(body !== undefined ? { body: body as unknown as BodyInit } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'follow',
      })
    } catch (err) {
      if (isAbortError(err)) {
        throw new Error('WebDAV 请求超时（' + this.timeoutMs + 'ms）')
      }
      throw new Error('WebDAV 请求失败：' + (err instanceof Error ? err.message : String(err)))
    }
    if (res.status === 401) {
      // 固定文案：不回显服务器文本，不含口令
      throw new Error('WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令')
    }
    if (res.status === 403) {
      throw new Error('WebDAV 服务器拒绝访问（HTTP 403）：' + url)
    }
    if (res.status === 404) {
      throw new Error('WebDAV 路径不存在：' + url)
    }
    if (!res.ok) {
      throw new Error('WebDAV 服务器返回 HTTP ' + res.status + '：' + url)
    }
    return { res, url }
  }

  /**
   * 列举一个目录（PROPFIND Depth: 1）。返回条目已过滤被查询目录自身的条目；
   * path 为相对 serverUrl 基础路径的路径，可直接用于后续 read_file。
   */
  async listFolder(path = ''): Promise<WebDavListEntry[]> {
    const encoded = encodePath(path)
    const { res } = await this.send('PROPFIND', encoded, {
      Depth: '1',
      Accept: 'application/xml, text/xml, */*;q=0.8',
    })
    if (res.status !== 207 && res.status !== 200) {
      throw new Error('WebDAV PROPFIND 返回 HTTP ' + res.status + '（期望 207）')
    }
    const xml = (await this.readBounded(res, this.maxListBytes, '目录列表响应')).toString('utf8')
    const parsed = parsePropfindResponse(xml)
    const selfPath = normalizedPathOf(path)
    // 过滤被查询目录自身（其相对路径与请求路径一致；根目录请求 → 相对路径为空）
    return parsed
      .map((e) => ({ ...e, path: relativizeHref(e.href, this.parts.basePath) }))
      .filter((e) => e.path !== selfPath)
  }

  /**
   * 下载一个文件（GET）。体积上限内完整返回；非 2xx 已在 send 层显式失败。
   */
  async getFile(path: string): Promise<WebDavFile> {
    const encoded = encodePath(path)
    if (!encoded) {
      throw new Error('WebDAV 文件路径不能为空（根目录不是文件）')
    }
    const { res } = await this.send('GET', encoded, { Accept: '*/*' })
    const body = await this.readBounded(res, this.maxFileBytes, '文件下载响应')
    const declaredRaw = res.headers.get('content-length')
    const declared = declaredRaw !== null && /^\d+$/.test(declaredRaw.trim())
      ? Number(declaredRaw.trim())
      : undefined
    const contentType = res.headers.get('content-type') ?? undefined
    return {
      ...(contentType ? { contentType } : {}),
      ...(declared !== undefined ? { size: declared } : {}),
      body,
    }
  }

  /**
   * 上传一个文件（PUT，inc-47）。v1 仅支持文本内容（连接器层转 UTF-8 字节）；
   * 体积上限与下载一致（maxFileBytes，超限显式报错不静默截断）。
   * 非 2xx 已在 send 层显式失败（401/403/404 纪律与读一致）。
   */
  async putFile(path: string, body: Uint8Array, contentType?: string): Promise<void> {
    const encoded = encodePath(path)
    if (!encoded) {
      throw new Error('WebDAV 文件路径不能为空（根目录不是文件）')
    }
    if (body.length > this.maxFileBytes) {
      throw new Error('WebDAV 上传内容超过大小上限 ' + this.maxFileBytes + ' 字节')
    }
    const headers: Record<string, string> = contentType ? { 'Content-Type': contentType } : {}
    await this.send('PUT', encoded, headers, body)
  }

  /**
   * 查询单个资源的属性（PROPFIND Depth: 0，inc-60）。返回含 isCollection 的条目 ——
   * 删除前的「是不是目录」确认靠它；404/401/403 纪律与 listFolder 一致。
   */
  async statFile(path: string): Promise<WebDavListEntry> {
    const encoded = encodePath(path)
    if (!encoded) {
      throw new Error('WebDAV 路径不能为空')
    }
    const { res } = await this.send('PROPFIND', encoded, {
      Depth: '0',
      Accept: 'application/xml, text/xml, */*;q=0.8',
    })
    if (res.status !== 207 && res.status !== 200) {
      throw new Error('WebDAV PROPFIND 返回 HTTP ' + res.status + '（期望 207）')
    }
    const xml = (await this.readBounded(res, this.maxListBytes, '资源属性响应')).toString('utf8')
    const parsed = parsePropfindResponse(xml)
    if (parsed.length === 0) {
      throw new Error('WebDAV 资源属性响应为空')
    }
    return { ...parsed[0], path: relativizeHref(parsed[0].href, this.parts.basePath) }
  }

  /**
   * 删除一个资源（DELETE，inc-60）。v1 仅用于文件 —— 目录确认（isCollection）由
   * 连接器层先经 statFile 把关；本方法只做协议动作，成功状态码 204/200 经 send 层纪律。
   */
  async deleteFile(path: string): Promise<void> {
    const encoded = encodePath(path)
    if (!encoded) {
      throw new Error('WebDAV 文件路径不能为空（根目录不是文件）')
    }
    await this.send('DELETE', encoded, {})
  }

  /**
   * 创建一个目录（MKCOL，inc-61）。MKCOL 只创建一层 —— 父目录必须已存在
   * （标准 WebDAV 不创建多级父目录）；目录已存在时服务器拒绝（405/409），
   * 由 send 层状态码纪律如实抛出，本方法不伪造成功。
   */
  async mkdir(path: string): Promise<void> {
    const encoded = encodePath(path)
    if (!encoded) {
      throw new Error('WebDAV 目录路径不能为空（根目录已存在）')
    }
    await this.send('MKCOL', encoded, {})
  }
}