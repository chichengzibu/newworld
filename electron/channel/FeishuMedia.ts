/**
 * New World - electron/channel/FeishuMedia(inc-321)
 * ═══════════════════════════════════════════════════════════════
 * 飞书入站媒体管道 —— openclaw extensions/feishu bot-content.ts resolveFeishuMediaList
 * + media.ts saveMessageResourceFeishu/parseMediaResource/decodeDispositionFileName 融合等价。
 *
 * 【对标取证(归档 .tmp-build-logs)】
 *  - inc321-openclaw-feishu-bot-content.ts(5662B): resolveFeishuMediaList —— 媒体类型白名单
 *    image/file/audio/video/media/post; post → parsePostContent attachments 以 kind:key 去重
 *    (image→image / top-level 文件→document / 内嵌文件→video); 直连类型 → parseMediaResource
 *    (image→image_key; video/media→file_key||image_key; 其余→file_key); 无键 → [{kind}] 诚实降级;
 *    逐资源下载 try/catch, 失败保留 kind 不吞媒体事实。
 *  - inc321-openclaw-feishu-media.ts(22305B): saveMessageResourceFeishu —— file_key 归一
 *    (无效 → 抛); messageResource.get 下载; content-type + content-disposition 解析;
 *    decodeDispositionFileName(filename* UTF-8 优先 → quoted filename → latin1→UTF-8 东亚恢复);
 *    502 重试(type file → media; 重试失败 → 抛原错误); FEISHU_MEDIA_HTTP_TIMEOUT_MS 120s。
 *  - inc321-openclaw-feishu-external-keys.ts(372B): 键归一守卫(见 FeishuExternalKey.ts)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 下载传输为 Buffer 基可注入接缝(fetcher); openclaw 用 Lark SDK 流式 +
 *    saveMediaStreamWithIdleTimeout 空闲超时 —— v1 无 Lark SDK, 接缝可注入可测,
 *    真实接线待媒体持久化目录 + 理解 runner(inc-322 挂账);
 *  - 持久化路径 = save 接缝注入(openclaw media-store roots 经 media-contract-api 插件契约);
 *  - 【inc-322】facts 基下载编排 resolveFeishuMediaFactsFromKeys —— FeishuInboundMediaStore
 *    真实接线面(tenant_access_token + 媒体持久化目录 + 落盘); Buffer 基纪律不变,
 *    新增 Content-Length 预检(超大资源早拒, openclaw 流式 maxBytes 纪律等价);
 *  - 下载失败事实保留 key(openclaw 仅保留 kind) —— key 为事件事实非编造,
 *    信息量更大且诚实(供重试/理解面消费);
 *  - mentionedOpenIds 面不移植(与 extractMentionTargets 出站渲染同源, 挂账)。
 */

import type { InboundMediaInfo } from '../contracts/types'
import { normalizeFeishuExternalKey } from './FeishuExternalKey'
import { parseFeishuPostContent } from './FeishuPostContent'

/** openclaw FEISHU_MEDIA_HTTP_TIMEOUT_MS 等价 */
export const FEISHU_MEDIA_HTTP_TIMEOUT_MS = 120_000

/** 媒体种类(openclaw FeishuMediaInfo.kind 等价) */
export type FeishuMediaKind = InboundMediaInfo['kind']

/** 媒体消息类型白名单(openclaw resolveFeishuMediaList mediaTypes 等价) */
const MEDIA_TYPES: readonly string[] = ['image', 'file', 'audio', 'video', 'media', 'post']

/** openclaw resolveFeishuMediaKind 等价 */
export function resolveFeishuMediaKind(messageType: string): FeishuMediaKind {
  switch (messageType) {
    case 'image':
      return 'image'
    case 'file':
      return 'document'
    case 'audio':
      return 'audio'
    case 'video':
    case 'media':
      return 'video'
    default:
      return 'document'
  }
}

/** openclaw parseMediaResource 等价: content JSON → 资源键 + 文件名(类型化键选取; 键经归一守卫) */
export function parseFeishuMediaResource(content: string, messageType: string): { key?: string; fileName?: string } {
  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>
    const imageKey = normalizeFeishuExternalKey(record.image_key)
    const fileKey = normalizeFeishuExternalKey(record.file_key)
    const key =
      messageType === 'image'
        ? imageKey
        : messageType === 'video' || messageType === 'media'
          ? fileKey || imageKey
          : fileKey
    if (!key) return {}
    const fileName = typeof record.file_name === 'string' ? record.file_name.trim() : ''
    return fileName ? { key, fileName } : { key }
  } catch {
    return {}
  }
}

/** 东亚文字存在性(openclaw containsEastAsianScript 等价) */
function containsEastAsianScript(value: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value)
}

/** latin1→UTF-8 文件名恢复(openclaw recoverUtf8FileNameFromLatin1Header 等价: 无 U+FFFD 且含东亚文字) */
export function recoverUtf8FileNameFromLatin1Header(value: string): string {
  const recovered = Buffer.from(value, 'latin1').toString('utf8')
  if (recovered !== value && !recovered.includes('\uFFFD') && containsEastAsianScript(recovered)) return recovered
  return value
}

/** Content-Disposition 参数扫描(openclaw findDispositionParameter 等价: quoted + escaped 状态机) */
function findDispositionParameter(value: string, name: string): string | undefined {
  let start = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index <= value.length; index++) {
    const char = value[index]
    if (index === value.length || (char === ';' && !quoted)) {
      const parameter = value.slice(start, index).trim()
      const separator = parameter.indexOf('=')
      if (separator >= 0 && parameter.slice(0, separator).trim().toLowerCase() === name) {
        return parameter.slice(separator + 1).trim()
      }
      start = index + 1
      continue
    }
    if (quoted && escaped) {
      escaped = false
    } else if (quoted && char === '\\') {
      escaped = true
    } else if (char === '"') {
      quoted = !quoted
    }
  }
  return undefined
}

/** Content-Disposition 文件名解码(openclaw decodeDispositionFileName 等价: filename* UTF-8 优先 → quoted filename → latin1 恢复) */
export function decodeContentDispositionFileName(value: string): string | undefined {
  const utf8Match = findDispositionParameter(value, 'filename*')?.match(/^UTF-8''(.+)$/i)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"(.*)"$/s, '$1'))
    } catch {
      return utf8Match[1].trim().replace(/^"(.*)"$/s, '$1')
    }
  }
  const plainValue = findDispositionParameter(value, 'filename')
  let plainFileName: string | undefined
  if (plainValue?.startsWith('"')) {
    plainFileName = plainValue.match(/^"((?:\\.|[^"\\])*)"$/s)?.[1]?.replace(/\\(.)/gs, '$1').trim()
  } else if (plainValue && /^[^";]*$/.test(plainValue)) {
    plainFileName = plainValue.trim()
  }
  return plainFileName ? recoverUtf8FileNameFromLatin1Header(plainFileName) : undefined
}

/** 响应头大小写不敏感读取(openclaw readHeaderValue 等价: 字符串或数组首个非空元素) */
export function readHeaderValue(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  for (const [key, value] of Object.entries(headers)) {
    if (key.trim().toLowerCase() !== name.trim().toLowerCase()) continue
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (Array.isArray(value)) {
      const first = value.find((entry) => typeof entry === 'string' && (entry as string).trim())
      if (typeof first === 'string' && first.trim()) return first.trim()
    }
  }
  return undefined
}

/** 错误 HTTP 状态读取(openclaw readHttpStatusFromError 等价: error.response.status ?? error.status) */
function readHttpStatusFromError(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const response = (error as { response?: unknown }).response
  if (response && typeof response === 'object') {
    const status = (response as { status?: unknown }).status
    if (typeof status === 'number') return status
  }
  const status = (error as { status?: unknown }).status
  if (typeof status === 'number') return status
  return undefined
}

/** 下载接缝返回(fetcher 契约: 成功 resolve; HTTP 错误 reject 且附 status/response.status —— readHttpStatusFromError 兼容) */
export interface FeishuResourceFetchResult {
  headers?: Record<string, unknown>
  bytes: Buffer
}

/** 下载传输接缝(可注入; openclaw Lark SDK messageResource.get 等价 —— v1 无 SDK, 接缝可测) */
export type FeishuResourceFetcher = (params: {
  messageId: string
  fileKey: string
  type: 'image' | 'file' | 'media'
}) => Promise<FeishuResourceFetchResult>

/** 下载结果(bytes + 解析文件名/类型) */
export interface DownloadedFeishuResource {
  bytes: Buffer
  fileName?: string
  contentType?: string
}

async function fetchOneResource(params: {
  fetcher: FeishuResourceFetcher
  messageId: string
  fileKey: string
  type: 'image' | 'file' | 'media'
  maxBytes: number
  originalFilename?: string
}): Promise<DownloadedFeishuResource> {
  const result = await params.fetcher({ messageId: params.messageId, fileKey: params.fileKey, type: params.type })
  const bytes = result.bytes
  if (!Buffer.isBuffer(bytes)) throw new Error('Feishu message resource download failed: invalid payload')
  if (bytes.length > params.maxBytes) {
    throw new Error('Feishu message resource exceeds its ' + params.maxBytes + '-byte limit')
  }
  const contentType = readHeaderValue(result.headers, 'content-type')
  const disposition = readHeaderValue(result.headers, 'content-disposition')
  const fileName =
    (disposition ? decodeContentDispositionFileName(disposition) : undefined) ??
    (params.originalFilename ? recoverUtf8FileNameFromLatin1Header(params.originalFilename) : undefined)
  return { bytes, ...(fileName ? { fileName } : {}), ...(contentType ? { contentType } : {}) }
}

/**
 * 消息资源下载(openclaw saveMessageResourceFeishu 融合等价):
 * file_key 归一(无效 → 抛); fetch; content-type/content-disposition 解析; maxBytes 超限 → 抛;
 * 502 重试(type file → media; 重试失败 → 抛原错误, openclaw 等价)。
 */
export async function downloadFeishuMessageResource(params: {
  fetcher: FeishuResourceFetcher
  messageId: string
  fileKey: string
  type: 'image' | 'file'
  maxBytes: number
  originalFilename?: string
}): Promise<DownloadedFeishuResource> {
  const normalizedKey = normalizeFeishuExternalKey(params.fileKey)
  if (!normalizedKey) throw new Error('Feishu message resource download failed: invalid file_key')
  const request = {
    fetcher: params.fetcher,
    messageId: params.messageId,
    fileKey: normalizedKey,
    type: params.type,
    maxBytes: params.maxBytes,
    originalFilename: params.originalFilename,
  }
  try {
    return await fetchOneResource(request)
  } catch (err) {
    if (params.type !== 'file' || readHttpStatusFromError(err) !== 502) throw err
    try {
      return await fetchOneResource({ ...request, type: 'media' })
    } catch {
      throw err
    }
  }
}

/** 媒体资源项(内部组装形态; 无键 → key 缺位诚实降级, openclaw [{kind}] 等价) */
interface FeishuMediaResourceItem {
  key?: string
  type: 'image' | 'file'
  fileName?: string
  kind: FeishuMediaKind
}

/**
 * 媒体资源清单组装(openclaw resolveFeishuMediaList 映射段等价, 纯函数):
 * 类型白名单; post → attachments 以 kind:key 去重(image→image / top-level 文件→document /
 * 内嵌文件→video); 直连类型 → parseFeishuMediaResource; 无键 → [{kind}] 诚实降级。
 */
export function collectFeishuMediaResources(messageType: string, content: string): FeishuMediaResourceItem[] {
  if (!MEDIA_TYPES.includes(messageType)) return []
  const resources: FeishuMediaResourceItem[] = []
  if (messageType === 'post') {
    const { attachments } = parseFeishuPostContent(content)
    const seen = new Set<string>()
    for (const attachment of attachments) {
      const identity = attachment.kind + ':' + attachment.key
      if (seen.has(identity)) continue
      seen.add(identity)
      resources.push({
        key: attachment.key,
        type: attachment.kind,
        ...(attachment.kind === 'file' && attachment.fileName ? { fileName: attachment.fileName } : {}),
        kind:
          attachment.kind === 'image'
            ? 'image'
            : attachment.origin === 'top-level'
              ? 'document'
              : 'video',
      })
    }
    return resources
  }
  const resource = parseFeishuMediaResource(content, messageType)
  if (!resource.key) return [{ type: 'file', kind: resolveFeishuMediaKind(messageType) }]
  resources.push({
    key: resource.key,
    type: messageType === 'image' ? 'image' : 'file',
    ...(resource.fileName ? { fileName: resource.fileName } : {}),
    kind: resolveFeishuMediaKind(messageType),
  })
  return resources
}

/**
 * 键事实解析(inc-321 接线路面: 无下载 —— key 事实诚实入台账; openclaw resolveFeishuMediaList
 * 无下载段等价)。非媒体类型 → 空数组。
 */
export function resolveFeishuMediaKeyFacts(messageType: string, content: string): InboundMediaInfo[] {
  return collectFeishuMediaResources(messageType, content).map((item) => ({
    kind: item.kind,
    ...(item.key ? { key: item.key } : {}),
    ...(item.fileName ? { fileName: item.fileName } : {}),
  }))
}

/** 持久化接缝(产出本地路径; openclaw media-store roots 等价 —— 真实接线 FeishuInboundMediaStore.saveResource) */
export type FeishuMediaSaver = (resource: DownloadedFeishuResource) => Promise<string> | string

/**
 * 单条媒体事实下载编排(inc-322): 无键 → 事实原样保留; 下载/落盘失败 → 事实原样保留
 * (openclaw resolveFeishuMediaList 逐资源 try/catch 降级纪律等价 —— 媒体事实不吞)。
 */
export async function resolveFeishuMediaFactWithFallback(params: {
  fact: InboundMediaInfo
  type: 'image' | 'file'
  download: {
    fetcher: FeishuResourceFetcher
    messageId: string
    maxBytes: number
    save: FeishuMediaSaver
  }
}): Promise<InboundMediaInfo> {
  const fact = params.fact
  if (!fact.key) return fact
  try {
    const downloaded = await downloadFeishuMessageResource({
      fetcher: params.download.fetcher,
      messageId: params.download.messageId,
      fileKey: fact.key,
      type: params.type,
      maxBytes: params.download.maxBytes,
      ...(fact.fileName ? { originalFilename: fact.fileName } : {}),
    })
    const savedPath = await params.download.save(downloaded)
    return {
      ...fact,
      path: savedPath,
      ...(downloaded.contentType ? { contentType: downloaded.contentType } : {}),
    }
  } catch {
    return fact
  }
}

/**
 * facts 基媒体下载编排(inc-322 真实接线面 —— 回调侧已持键事实, 不再解析原文)。
 * type 推导: kind image → image, 其余 → file(与 collectFeishuMediaResources 类型纪律一致:
 * document/audio/video 均走 file 端点, 502 file → media 重试随之生效); 逐资源降级同 resolveFeishuMediaFacts。
 */
export async function resolveFeishuMediaFactsFromKeys(params: {
  facts: InboundMediaInfo[]
  download: {
    fetcher: FeishuResourceFetcher
    messageId: string
    maxBytes: number
    save: FeishuMediaSaver
  }
}): Promise<InboundMediaInfo[]> {
  const out: InboundMediaInfo[] = []
  for (const fact of params.facts) {
    out.push(
      await resolveFeishuMediaFactWithFallback({
        fact,
        type: fact.kind === 'image' ? 'image' : 'file',
        download: params.download,
      }),
    )
  }
  return out
}

/**
 * 媒体事实解析(openclaw resolveFeishuMediaList 全形态等价):
 * 无 download → 键事实; 有 download → 逐资源 try/catch, 成功 → path + contentType,
 * 失败 → 键事实保留(openclaw 保留 kind 纪律 + key 更信息量诚实声明)。
 */
export async function resolveFeishuMediaFacts(params: {
  messageType: string
  content: string
  download?: {
    fetcher: FeishuResourceFetcher
    messageId: string
    maxBytes: number
    save: FeishuMediaSaver
  }
}): Promise<InboundMediaInfo[]> {
  const items = collectFeishuMediaResources(params.messageType, params.content)
  const out: InboundMediaInfo[] = []
  for (const item of items) {
    const base: InboundMediaInfo = {
      kind: item.kind,
      ...(item.key ? { key: item.key } : {}),
      ...(item.fileName ? { fileName: item.fileName } : {}),
    }
    if (!params.download) {
      out.push(base)
      continue
    }
    out.push(
      await resolveFeishuMediaFactWithFallback({
        fact: base,
        type: item.type,
        download: params.download,
      }),
    )
  }
  return out
}