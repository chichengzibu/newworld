/**
 * New World - electron/core/media/RemoteMedia (inc-341 远程媒体加载)
 * ═══════════════════════════════════════════════════════════════
 * openclaw loadWebMedia web 面融合等价(仅 http/https): 流式下载 + 字节上限
 * + 超时 + 文件名/contentType 推导 + 唯一临时目录面; 供 FileTransferManager
 * mediaUrl 远程面(openclaw sendMediaFeishu mediaUrl 分支等价)取数。
 *
 * 【对标取证(归档 .tmp-build-logs/)】
 *  - inc321-openclaw-feishu-media.ts sendMediaFeishu mediaUrl 分支:
 *    loadWebMedia(url, buildOutboundMediaLoadOptions({ maxBytes, ... })) ->
 *    { buffer, fileName, contentType }; normalizeMediaNameForExtension = URL pathname。
 *  - inc279-openclaw-delivery.replies.ts: mediaLoader 注入缝
 *    (config.mediaLoader ?? loadWebMedia) —— fetchImpl DI 同纪律。
 *
 * 【设计偏离(如实声明)】
 *  - openclaw loadWebMedia 兼办 file:// 与 mediaLocalRoots 本地面; 此处仅
 *    http/https(本地文件另有 AttachDelivery 根守卫面, 不重复造键)。
 *  - openclaw 返回 Buffer 内存面; 此处为临时文件路径面(与 FfmpegMedia 路径版
 *    同纪律, 避免大媒体双份缓冲拷贝)。
 *  - 文件名消毒(控制字符剔除 / 文件系统非法字符替换 / 纯点名回退 / 截断保
 *    扩展名)为本地文件系统纪律扩展; openclaw 无 Windows 非法字符面。
 *  - fetchImpl 契约: 须尊重传入 AbortSignal(原生 fetch 天然满足; 单测 fake 缝
 *    须显式接线 abort)。
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

/** 远程媒体下载超时(缺省) */
export const MEDIA_REMOTE_TIMEOUT_MS = 30_000
/** 推导文件名码元上限(超长截断保留扩展名) */
export const MEDIA_REMOTE_MAX_FILENAME_LENGTH = 128

/** 最小响应结构缝(原生 fetch Response 结构兼容; 单测注入 fake) */
export interface RemoteMediaResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: AsyncIterable<Uint8Array> | null
}

/** DI 缝: 单测注入 fake fetch; 生产缺省原生 fetch */
export type RemoteMediaFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<RemoteMediaResponse>

export interface RemoteMediaLoadOptions {
  /** 远程媒体 URL(http/https; 其余协议诚实拒绝) */
  url: string
  /** 字节上限(超限 -> throw; 调用方传平台尺寸上限) */
  maxBytes: number
  /** 下载超时(缺省 MEDIA_REMOTE_TIMEOUT_MS) */
  timeoutMs?: number
  /** fetch 注入缝(单测用) */
  fetchImpl?: RemoteMediaFetch
}

export interface RemoteMediaLoadResult {
  /** 临时文件路径(唯一 nw-remote- 目录内; 调用方负责目录清理) */
  filePath: string
  /** 推导文件名(消毒后; 上传展示面) */
  fileName: string
  /** 响应 content-type(去参数小写; 缺位 -> undefined) */
  contentType: string | undefined
  /** 实际下载字节数 */
  sizeBytes: number
}

/** contentType -> 扩展名(URL 无扩展名时推导路由友好名) */
const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/amr': '.amr',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
}

let defaultRemoteSeq = 0

/** http/https 协议守卫(file:/data:/ftp: 等一律诚实拒绝) */
export function isRemoteMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** contentType 归一(去参数小写; 空 -> undefined) */
function normalizeContentType(raw: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined
  const base = raw.split(';')[0].trim().toLowerCase()
  return base || undefined
}

function extensionFromContentType(contentType: string | undefined): string {
  if (!contentType) return ''
  const base = contentType.split(';')[0].trim().toLowerCase()
  return EXTENSION_BY_MEDIA_TYPE[base] ?? ''
}

/** 文件名消毒: 控制字符剔除; 文件系统非法字符 -> _; 尾随点/空格剔除(Windows 纪律) */
function sanitizeFileNameComponent(name: string): string {
  // eslint-disable-next-line no-control-regex -- 文件名控制字符区间剥离, 防注入畸形字符破坏临时文件命名纪律
  let cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '')
  cleaned = cleaned.replace(/[<>:"/\\|?*]/g, '_')
  cleaned = cleaned.replace(/[. ]+$/, '')
  return cleaned
}

/** 截断保扩展名(超长文件名纪律) */
function truncatePreservingExtension(name: string, maxLen: number): string {
  if (name.length <= maxLen) return name
  const extMatch = name.match(/\.[A-Za-z0-9]{1,8}$/)
  const ext = extMatch ? extMatch[0] : ''
  if (!ext) return name.slice(0, maxLen)
  return name.slice(0, Math.max(1, maxLen - ext.length)) + ext
}

/**
 * 文件名推导(openclaw normalizeMediaNameForExtension 等价 + 本地消毒):
 * URL pathname basename -> percent 解码(畸形保留原文) -> 消毒;
 * 无扩展名 -> contentType 推导; 空/畸形/纯点名 -> remote-media + 推导扩展名。
 */
export function deriveRemoteMediaFileName(
  rawUrl: string,
  contentType?: string,
): string {
  let base = ''
  try {
    base = new URL(rawUrl).pathname
  } catch {
    base = rawUrl.split(/[?#]/, 1)[0] ?? rawUrl
  }
  let name = path.posix.basename(base)
  try {
    name = decodeURIComponent(name)
  } catch {
    // 畸形 percent 编码 -> 保留原文(诚实)
  }
  name = sanitizeFileNameComponent(name)
  if (!name || /^\.+$/.test(name)) {
    return truncatePreservingExtension(
      'remote-media' + extensionFromContentType(contentType),
      MEDIA_REMOTE_MAX_FILENAME_LENGTH,
    )
  }
  const hasExtension = /\.[A-Za-z0-9]{1,8}$/.test(name)
  const finalName = hasExtension ? name : name + extensionFromContentType(contentType)
  return truncatePreservingExtension(finalName, MEDIA_REMOTE_MAX_FILENAME_LENGTH)
}

/** 尽力清理: 失败仅系统临时目录残留 */
function removeDirQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 尽力清理: 失败仅系统临时目录残留
  }
}

/**
 * 远程媒体流式下载(openclaw loadWebMedia web 面融合等价核心):
 * 协议守卫 -> fetch(AbortSignal 超时) -> 状态/body 守卫 -> 逐 chunk 字节上限
 * -> 唯一临时目录写入; 任何失败 -> 目录尽力清理 + throw(调用方诚实降级)。
 */
export async function loadRemoteMedia(
  options: RemoteMediaLoadOptions,
): Promise<RemoteMediaLoadResult> {
  const { url, maxBytes } = options
  if (!isRemoteMediaUrl(url)) {
    throw new Error('remote media url must be http or https')
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error('maxBytes must be a positive finite number')
  }
  const timeoutMs = options.timeoutMs ?? MEDIA_REMOTE_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('timeoutMs must be a positive finite number')
  }
  const fetchImpl: RemoteMediaFetch =
    options.fetchImpl ?? ((requestUrl, init) => fetch(requestUrl, init))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  const dir = path.join(
    os.tmpdir(),
    `nw-remote-${Date.now()}-${process.pid}-${(defaultRemoteSeq += 1)}`,
  )
  try {
    const response = await fetchImpl(url.trim(), { signal: controller.signal })
    if (!response.ok) {
      throw new Error(`remote media HTTP ${response.status}`)
    }
    const contentType = normalizeContentType(response.headers.get('content-type'))
    const fileName = deriveRemoteMediaFileName(url.trim(), contentType)
    if (!response.body) {
      throw new Error('remote media response has no body')
    }
    fs.mkdirSync(dir, { recursive: true })
    const filePath = path.join(dir, fileName)
    const handle = fs.openSync(filePath, 'wx')
    let sizeBytes = 0
    try {
      for await (const chunk of response.body) {
        const buf = Buffer.from(chunk)
        sizeBytes += buf.length
        if (sizeBytes > maxBytes) {
          throw new Error(`remote media exceeds ${maxBytes} bytes limit`)
        }
        fs.writeSync(handle, buf)
      }
    } finally {
      fs.closeSync(handle)
    }
    if (sizeBytes <= 0) {
      throw new Error('remote media body is empty')
    }
    return { filePath, fileName, contentType, sizeBytes }
  } catch (error) {
    removeDirQuietly(dir)
    if (controller.signal.aborted) {
      throw new Error(`remote media download timed out after ${timeoutMs}ms`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
