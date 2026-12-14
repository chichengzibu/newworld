/**
 * New World - electron/channel/FeishuInboundMediaStore(inc-322)
 * ═══════════════════════════════════════════════════════════════
 * 飞书/Lark 入站媒体真实接线面 —— openclaw extensions/feishu client.ts(createFeishuClient
 * 凭证缓存)+ media.ts saveMessageResourceFeishu(下载编排)+ bot-content.ts resolveFeishuMediaList
 * (逐资源降级)融合等价; 下载接缝 = FeishuMedia.resolveFeishuMediaFactsFromKeys 真实注入。
 *
 * 【对标取证(归档 .tmp-build-logs)】
 *  - inc322-openclaw-feishu-client.ts(14167B): createFeishuClient —— clientCache 以
 *    appId/appSecret/domain/httpTimeoutMs 全字段核对, 不一致 → 重建(凭证变更即失效);
 *    resolveSdkDomain: domain lark → Lark.Domain.Lark 否则 Feishu(双域同构, inc-251);
 *    tenant_access_token 由 SDK 内部持有(internal 端点 + expire);
 *  - inc322-openclaw-feishu-media-chunk-idle.ts(2009B): saveMediaStreamWithIdleTimeout ——
 *    逐 chunk 空闲超时(raceWithTimeout), 停滞 → FeishuInboundMediaTimeoutError;
 *    saveMediaStream 流式 maxBytes 强制;
 *  - inc321-openclaw-feishu-media.ts(22305B): saveMessageResourceFeishu —— 502 file → media
 *    重试(已融合 FeishuMedia.downloadFeishuMessageResource)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 下载传输为 Buffer 基(fetchImpl 可注入 + Content-Length 预检 + 120s AbortController),
 *    openclaw 为 Lark SDK 流式 + 逐 chunk 空闲超时 —— v1 无 Lark SDK, Buffer 纪律延续
 *    inc-321 声明; 流式化挂账;
 *  - 持久化目录 = mediaRoot/<messageId>/<序号>-<文件名守卫>(openclaw media-store
 *    writeExternalFileWithinRoot 根守卫等价 —— messageId 与文件名均经外部键守卫,
 *    路径构造性限定在根内);
 *  - 凭证缓存失效 = appId 变更 → token 缓存丢弃(openclaw clientCache 全字段核对等价,
 *    本方无 proxy/timeout 配置字段故以 appId 核对);
 *  - maxBytes 默认 30MB —— 对齐 FileTransferManager PLATFORM_LIMITS[im-feishu] 与
 *    openclaw FEISHU_MAX_FILE_UPLOAD_BYTES 量级。
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import type { InboundMediaInfo } from '../contracts/types'
import { normalizeFeishuExternalKey } from './FeishuExternalKey'
import {
  FEISHU_MEDIA_HTTP_TIMEOUT_MS,
  resolveFeishuMediaFactsFromKeys,
  type DownloadedFeishuResource,
  type FeishuResourceFetcher,
} from './FeishuMedia'

/** API 域(openclaw resolveSdkDomain 双域等价, inc-251 飞书/Lark 同构) */
export type FeishuApiDomain = 'feishu' | 'lark'

const FEISHU_DOMAIN_BASE_URLS: Record<FeishuApiDomain, string> = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
}

/** 单资源大小上限缺省 —— 对齐 FileTransferManager PLATFORM_LIMITS[im-feishu](openclaw FEISHU_MAX_FILE_UPLOAD_BYTES 等价量级) */
export const FEISHU_INBOUND_MEDIA_MAX_BYTES = 30 * 1024 * 1024

/** token 到期提前刷新窗口(FeishuChannel.getAccessToken 60s 等价) */
const TOKEN_REFRESH_SKEW_MS = 60_000

/** 落盘文件名长度上限(超长 → 序号兜底名, 防文件系统/台账污染) */
const MAX_SAVED_FILE_NAME_LENGTH = 200

export interface FeishuInboundMediaStoreCredentials {
  appId?: string
  appSecret?: string
}

export interface FeishuInboundMediaStoreOptions {
  /** 凭证源(bootstrap 活读 IMConfigStore —— 热重载跟随; openclaw clientCache 活读纪律等价) */
  getCredentials: () => FeishuInboundMediaStoreCredentials | undefined
  /** API 域; 缺省 feishu */
  domain?: FeishuApiDomain
  /** 媒体持久化根目录(bootstrap 注入 userData/media/feishu-inbound; 测试注入临时目录) */
  mediaRoot: string
  /** 单资源大小上限; 缺省 FEISHU_INBOUND_MEDIA_MAX_BYTES */
  maxBytes?: number
  /** fetch 实现注入(测试注入 stub; 缺省全局 fetch) */
  fetchImpl?: typeof fetch
}

/**
 * FeishuInboundMediaStore: tenant_access_token 铸造 + 消息资源下载 + 落盘。
 * 全 IO 异步; 全部失败形态降级为键事实(resolveResources 不抛 —— 媒体事实不吞,
 * openclaw 逐资源降级纪律等价)。
 */
export class FeishuInboundMediaStore {
  private readonly options: FeishuInboundMediaStoreOptions
  private readonly log = LogManager.getInstance()
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private tokenAppId: string | null = null
  private tokenInFlight: Promise<string | null> | null = null

  constructor(options: FeishuInboundMediaStoreOptions) {
    this.options = options
  }

  private get baseUrl(): string {
    return FEISHU_DOMAIN_BASE_URLS[this.options.domain ?? 'feishu']
  }

  private get maxBytes(): number {
    return this.options.maxBytes ?? FEISHU_INBOUND_MEDIA_MAX_BYTES
  }

  private get fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch
  }

  /**
   * tenant_access_token(FeishuChannel.getAccessToken 语义等价 + 域参数化 + 并发去重):
   * 缓存命中(提前 60s 刷新) → 直返; appId 变更 → 缓存丢弃重铸(openclaw clientCache
   * 凭证核对等价); 凭证缺位/铸造失败 → null(调用方降级键事实, 不抛)。
   */
  async getAccessToken(): Promise<string | null> {
    const credentials = this.options.getCredentials()
    const appId = credentials?.appId
    const appSecret = credentials?.appSecret
    if (!appId || !appSecret) return null
    if (this.tokenAppId !== appId) {
      this.accessToken = null
      this.accessTokenExpiresAt = 0
      this.tokenAppId = appId
    }
    if (this.accessToken && this.accessTokenExpiresAt > Date.now() + TOKEN_REFRESH_SKEW_MS) {
      return this.accessToken
    }
    if (this.tokenInFlight) return this.tokenInFlight
    this.tokenInFlight = this.mintAccessToken(appId, appSecret).finally(() => {
      this.tokenInFlight = null
    })
    return this.tokenInFlight
  }

  private async mintAccessToken(appId: string, appSecret: string): Promise<string | null> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      })
      if (!res.ok) return null
      const data = (await res.json()) as { code?: number; tenant_access_token?: string; expire?: number }
      if (data.code !== 0 || !data.tenant_access_token) return null
      this.accessToken = data.tenant_access_token
      this.accessTokenExpiresAt = Date.now() + ((data.expire ?? 7200) * 1000)
      return this.accessToken
    } catch (error) {
      this.log.warn('[FeishuInboundMediaStore] tenant_access_token mint failed', error)
      return null
    }
  }

  /**
   * 消息资源下载编排(inc-322 真实接线): messageId/键守卫 → token → fetcher 注入 →
   * resolveFeishuMediaFactsFromKeys 逐资源下载 + 落盘。messageId 缺位/无效、凭证缺位、
   * token 失败任一 → 键事实原样保留(诚实降级, inc-321 纪律)。
   */
  async resolveResources(params: {
    messageId?: string
    facts: InboundMediaInfo[]
  }): Promise<InboundMediaInfo[]> {
    const messageId = normalizeFeishuExternalKey(params.messageId)
    if (!messageId || params.facts.length === 0) return params.facts
    const token = await this.getAccessToken()
    if (!token) return params.facts
    let sequence = 0
    return resolveFeishuMediaFactsFromKeys({
      facts: params.facts,
      download: {
        fetcher: this.createFetcher(token),
        messageId,
        maxBytes: this.maxBytes,
        save: (resource) => this.saveResource(messageId, resource, ++sequence),
      },
    })
  }

  /**
   * 真实 fetcher(openclaw messageResource.get REST 等价):
   * GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type={image|file|media}
   * Bearer tenant_access_token; 120s AbortController 超时; Content-Length 预检(超大
   * 资源早拒); HTTP 错误 reject 附 status(readHttpStatusFromError 兼容 —— 502 重试
   * 纪律在上游 downloadFeishuMessageResource)。
   */
  private createFetcher(token: string): FeishuResourceFetcher {
    const fetchImpl = this.fetchImpl
    const maxBytes = this.maxBytes
    return async ({ messageId, fileKey, type }) => {
      const url =
        `${this.baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}` +
        `/resources/${encodeURIComponent(fileKey)}?type=${type}`
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), FEISHU_MEDIA_HTTP_TIMEOUT_MS)
      try {
        const res = await fetchImpl(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        if (!res.ok) {
          const error = new Error(`Feishu message resource download failed: HTTP ${res.status}`) as Error & {
            status?: number
          }
          error.status = res.status
          throw error
        }
        const declaredLength = Number(res.headers.get('content-length'))
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          throw new Error(`Feishu message resource exceeds its ${maxBytes}-byte limit`)
        }
        const bytes = Buffer.from(await res.arrayBuffer())
        const headers: Record<string, unknown> = {}
        res.headers.forEach((value, key) => {
          headers[key] = value
        })
        return { headers, bytes }
      } finally {
        clearTimeout(timer)
      }
    }
  }

  /**
   * 落盘(openclaw media-store writeExternalFileWithinRoot 根守卫等价):
   * mediaRoot/<messageId>/<序号>-<文件名守卫>; 文件名经外部键守卫(无斜杠/控制符/.., ≤512)
   * + 长度上限 200 —— 路径构造性限定在根内; 守卫失败 → 序号兜底名(不编造文件名);
   * 同 messageId 重投 → 同名覆写(幂等)。
   */
  private async saveResource(messageId: string, resource: DownloadedFeishuResource, sequence: number): Promise<string> {
    const directory = path.join(this.options.mediaRoot, messageId)
    await mkdir(directory, { recursive: true })
    const guarded = normalizeFeishuExternalKey(resource.fileName)
    const baseName = guarded && guarded.length <= MAX_SAVED_FILE_NAME_LENGTH ? guarded : `resource-${sequence}`
    const target = path.join(directory, `${sequence}-${baseName}`)
    await writeFile(target, resource.bytes)
    return target
  }
}
