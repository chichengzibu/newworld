/**
 * New World - channel / AttachDelivery (inc-326 附件投递编排)
 * ═══════════════════════════════════════════════════════════════
 * [[attach:<路径或 http(s) URL>]] 指令的真实投递面: 根守卫/协议守卫 + 平台映射 + FileTransferManager 真实上传。
 *
 * 【安全纪律(如实声明)】
 *  - 路径必须位于允许根内(入站媒体根恒在列 + 通道配置 attachAllowedRoots 显式扩展);
 *    resolve + 前缀守卫, 根外/空路径诚实丢弃(不抛不伪造) —— 防提示注入诱导外发任意文件;
 *  - 【inc-341】远程媒体面(http/https URL)不读本地文件, 不受根守卫约束; 协议守卫/
 *    字节上限/超时由 RemoteMedia 内核与 FileTransferManager 承担(openclaw
 *    sendMediaFeishu mediaUrl 等价); 注入诱导外发 web 内容仍受张数封顶与平台上限约束。
 *  - 文件存在性/尺寸上限由 FileTransferManager 既有检查面承担(不存在/超限 → ok:false 如实回报);
 *  - 无上传面的通道(其余 channelKind)诚实跳过, 不假装已发送;
 *  - 单消息附件张数封顶 ATTACH_MAX_PER_MESSAGE(防刷屏/防注入放大)。
 *
 * 【平台映射】openclaw 出站媒体按通道族分派等价: 飞书/Lark → im-feishu 上传面(inc-325 起
 * 图片走 im/v1/images 内联); Telegram/Discord/钉钉/企业微信/Slack → 各自上传面;
 * token 供给全程复用 FileTransferManager(config botToken/accessToken 回落 + 飞书族铸造)。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { IMConfigStore, type IMConfig } from './IMConfigStore'
import { FileTransferManager, type UploadArgs, type UploadResult, type SupportedUploadPlatform } from './FileTransferManager'
import { isRemoteMediaUrl } from '../core/media/RemoteMedia'
import type { ChannelKind } from './ChannelTypes'
import { AttachDeliveryLedger } from './AttachDeliveryLedger'

/** 单消息附件张数上限(防刷屏/防注入放大) */
export const ATTACH_MAX_PER_MESSAGE = 3

/** 附件投递参数(InboundBridge → 投递面) */
export interface AttachDeliveryParams {
  channelKind: ChannelKind
  channelId: string
  targetUserId: string
  paths: string[]
}

/** 逐路径投递结果(诚实回报; 根外/不支持/上传失败均 ok:false + error) */
export interface AttachDeliveryOutcome {
  path: string
  ok: boolean
  error?: string
  messageId?: string
}

export type AttachDeliveryFn = (params: AttachDeliveryParams) => Promise<AttachDeliveryOutcome[]>

/** channelKind → 上传面平台映射(openclaw 出站媒体按通道族分派等价; 缺位 = 无上传面) */
const UPLOAD_PLATFORM_BY_CHANNEL_KIND: Readonly<Partial<Record<ChannelKind, 'im-feishu' | 'im-telegram' | 'im-discord' | 'im-dingtalk' | 'im-wechat-work' | 'im-slack'>>> = {
  'im-feishu': 'im-feishu',
  'im-lark': 'im-feishu',
  'im-telegram': 'im-telegram',
  'im-discord': 'im-discord',
  'im-dingtalk': 'im-dingtalk',
  'im-wechat-work': 'im-wechat-work',
  'im-slack': 'im-slack',
}

/** 允许根解析: 入站媒体根恒在列 + 通道配置 attachAllowedRoots 显式扩展(非字符串项丢弃) */
export function resolveAttachAllowedRoots(
  primaryRoot: string,
  channelConfig: { attachAllowedRoots?: unknown } | undefined,
): string[] {
  const roots: string[] = []
  const push = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (!trimmed) return
    roots.push(path.resolve(trimmed))
  }
  push(primaryRoot)
  if (channelConfig && Array.isArray(channelConfig.attachAllowedRoots)) {
    for (const entry of channelConfig.attachAllowedRoots) push(entry)
  }
  return roots
}

/** 根守卫: resolve + 前缀(InboundMediaReader 同纪律); 根外/空 → false */
export function isPathWithinRoots(filePath: string, roots: readonly string[]): boolean {
  if (typeof filePath !== 'string' || !filePath.trim()) return false
  const target = path.resolve(filePath.trim())
  return roots.some((root) => target === root || target.startsWith(root + path.sep))
}

export interface AttachDeliveryOptions {
  /** 入站媒体根(惰性求值 —— setInboundMediaRoot 之后生效) */
  resolveRoot: () => string
  /** 上传实现注入(测试用; 缺省 FileTransferManager 真实上传) */
  upload?: (args: UploadArgs) => Promise<UploadResult>
}

/** 【inc-341】单附件投递编排(远程 URL 面与本地根守卫面统一; 全部失败形态诚实回报不抛) */
async function deliverAttachment(
  rawPath: string,
  context: {
    platform: SupportedUploadPlatform
    channelId: string
    targetUserId: string
    roots: readonly string[]
    config: IMConfig | undefined
    upload: (args: UploadArgs) => Promise<UploadResult>
    log: LogManager
    /** 日志面前缀(投递面/重投面区分) */
    prefix: string
    /** 失败日志措辞(上传失败/重投失败) */
    failLabel: string
    /** 异常日志措辞(投递异常(非致命)/重投异常(非致命)) */
    errorLabel: string
  },
): Promise<AttachDeliveryOutcome> {
  const trimmed = rawPath.trim()
  // 【inc-341】远程媒体面(openclaw sendMediaFeishu mediaUrl 等价): http/https URL
  // 不读本地文件, 不受根守卫约束; 协议守卫/字节上限/超时由 RemoteMedia 内核与
  // FileTransferManager 承担; 张数封顶沿用调用方循环同纪律。
  if (isRemoteMediaUrl(trimmed)) {
    try {
      const result = await context.upload({
        platform: context.platform,
        filePath: '',
        mediaUrl: trimmed,
        channelId: context.channelId,
        targetUserId: context.targetUserId,
        ...(context.config?.apiBaseUrl ? { apiBaseUrl: context.config.apiBaseUrl } : {}),
      })
      if (result.ok) {
        return { path: rawPath, ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) }
      }
      context.log.warn(context.prefix + ': 附件' + context.failLabel + ': ' + (result.error ?? 'unknown'))
      return { path: rawPath, ok: false, error: result.error ?? 'upload failed' }
    } catch (error) {
      context.log.warn(context.prefix + ': 附件' + context.errorLabel + ': ' + (error instanceof Error ? error.message : String(error)))
      return { path: rawPath, ok: false, error: String(error) }
    }
  }
  // 根守卫重校验纪律: 允许根配置可能已变 —— 投递与重投均逐次再校验。
  if (!isPathWithinRoots(rawPath, context.roots)) {
    context.log.warn(context.prefix + ': 附件路径位于允许根外, 诚实丢弃(根守卫; 通道=' + context.channelId + ')')
    return { path: rawPath, ok: false, error: 'path is outside allowed roots' }
  }
  try {
    const result = await context.upload({
      platform: context.platform,
      filePath: path.resolve(trimmed),
      channelId: context.channelId,
      targetUserId: context.targetUserId,
      ...(context.config?.apiBaseUrl ? { apiBaseUrl: context.config.apiBaseUrl } : {}),
    })
    if (result.ok) {
      return { path: rawPath, ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) }
    }
    context.log.warn(context.prefix + ': 附件' + context.failLabel + ': ' + (result.error ?? 'unknown'))
    return { path: rawPath, ok: false, error: result.error ?? 'upload failed' }
  } catch (error) {
    context.log.warn(context.prefix + ': 附件' + context.errorLabel + ': ' + (error instanceof Error ? error.message : String(error)))
    return { path: rawPath, ok: false, error: String(error) }
  }
}

/** 创建附件投递函数(根守卫 → 平台映射 → 逐路径上传; 全部失败形态诚实回报不抛) */
export function createAttachDelivery(opts: AttachDeliveryOptions): AttachDeliveryFn {
  const log = LogManager.getInstance()
  // 【inc-327】台账入账(可见面不反噬投递本身: 入账异常仅日志, 内存面尽力而为)
  const recordDelivery = (params: AttachDeliveryParams, outcomes: AttachDeliveryOutcome[]): void => {
    try {
      AttachDeliveryLedger.getInstance().record({
        channelKind: params.channelKind,
        channelId: params.channelId,
        targetUserId: params.targetUserId,
        requestedCount: params.paths.length,
        outcomes,
      })
    } catch {
      // 入账失败非致命(台账可见面尽力而为, 不影响投递结果回报)
    }
  }
  return async (params: AttachDeliveryParams): Promise<AttachDeliveryOutcome[]> => {
    const platform = UPLOAD_PLATFORM_BY_CHANNEL_KIND[params.channelKind]
    if (!platform) {
      log.info('AttachDelivery: 通道无出站附件上传面, 诚实跳过(channelKind=' + params.channelKind + ')')
      const skipped = params.paths.map((p) => ({ path: p, ok: false, error: 'channel kind has no outbound attachment upload' }))
      recordDelivery(params, skipped)
      return skipped
    }
    const config = IMConfigStore.getInstance().get(params.channelKind)
    const roots = resolveAttachAllowedRoots(opts.resolveRoot(), config)
    const upload = opts.upload ?? ((args: UploadArgs) => FileTransferManager.getInstance().uploadToIM(args))
    const outcomes: AttachDeliveryOutcome[] = []
    for (const rawPath of params.paths.slice(0, ATTACH_MAX_PER_MESSAGE)) {
      outcomes.push(
        await deliverAttachment(rawPath, {
          platform,
          channelId: params.channelId,
          targetUserId: params.targetUserId,
          roots,
          config,
          upload,
          log,
          prefix: 'AttachDelivery',
          failLabel: '上传失败',
          errorLabel: '投递异常(非致命)',
        }),
      )
    }
    recordDelivery(params, outcomes)
    return outcomes
  }
}

/** 【inc-328】重投结果 kind(openclaw dead-letter resubmit kind 状态机等价):
 * resubmitted = 全部成功 / upload-partial = 部分成功 / upload-failed = 全部失败 /
 * not-found = 条目缺位或已被有界环逐出 / nothing-to-resubmit = 无失败附件 / no-upload-surface = 通道无上传面 */
export type AttachResubmitKind =
  | 'resubmitted'
  | 'upload-partial'
  | 'upload-failed'
  | 'not-found'
  | 'nothing-to-resubmit'
  | 'no-upload-surface'

/** 【inc-328】重投结果(kind 诚实状态机 + 逐路径 outcomes) */
export interface AttachResubmitResult {
  kind: AttachResubmitKind
  id: string
  outcomes?: AttachDeliveryOutcome[]
  error?: string
}

/**
 * 【inc-328】创建重投函数 —— 台账失败附件重新投递(openclaw dead-letter resubmit 纪律等价):
 * 条目缺位/已逐出 → not-found 诚实拒绝; 无失败附件 → nothing-to-resubmit; 无上传面 → no-upload-surface;
 * 根守卫每次重投重新校验(允许根配置可能已变); 重投尝试以独立条目入账(sourceId 血缘, 原条目保留)。
 *
 * 【如实声明】本函数为手动重投面 —— openclaw 默认 5 分钟自动重试窗由 AttachAutoRetry(inc-330)
 * 指数退避 + 尝试上限实现; 本函数自身无 in-flight 互斥(UI 按钮 loading 态为缓解, 并发重投可能重复上传)。
 */
export function createAttachResubmit(opts: AttachDeliveryOptions): (id: string) => Promise<AttachResubmitResult> {
  const log = LogManager.getInstance()
  const ledger = AttachDeliveryLedger.getInstance()
  return async (id: string): Promise<AttachResubmitResult> => {
    const key = typeof id === 'string' ? id.trim() : ''
    if (!key) return { kind: 'not-found', id: key }
    const entry = ledger.get(key)
    if (!entry) return { kind: 'not-found', id: key }
    const failed = entry.outcomes.filter((o) => !o.ok)
    if (failed.length === 0) return { kind: 'nothing-to-resubmit', id: entry.id }
    const platform = UPLOAD_PLATFORM_BY_CHANNEL_KIND[entry.channelKind]
    if (!platform) {
      log.info('AttachResubmit: 通道无出站附件上传面, 诚实拒绝(channelKind=' + entry.channelKind + ')')
      return { kind: 'no-upload-surface', id: entry.id, error: 'channel kind has no outbound attachment upload' }
    }
    const config = IMConfigStore.getInstance().get(entry.channelKind)
    const roots = resolveAttachAllowedRoots(opts.resolveRoot(), config)
    const upload = opts.upload ?? ((args: UploadArgs) => FileTransferManager.getInstance().uploadToIM(args))
    const outcomes: AttachDeliveryOutcome[] = []
    for (const outcome of failed) {
      outcomes.push(
        await deliverAttachment(outcome.path, {
          platform,
          channelId: entry.channelId,
          targetUserId: entry.targetUserId,
          roots,
          config,
          upload,
          log,
          prefix: 'AttachResubmit',
          failLabel: '重投失败',
          errorLabel: '重投异常(非致命)',
        }),
      )
    }
    // 血缘入账: 重投尝试以独立条目入账(sourceId 指向原条目; 原条目保留 —— 历史诚实)
    ledger.record({
      channelKind: entry.channelKind,
      channelId: entry.channelId,
      targetUserId: entry.targetUserId,
      requestedCount: failed.length,
      outcomes,
      sourceId: entry.id,
    })
    const okCount = outcomes.filter((o) => o.ok).length
    return {
      kind: okCount === outcomes.length ? 'resubmitted' : okCount > 0 ? 'upload-partial' : 'upload-failed',
      id: entry.id,
      outcomes,
    }
  }
}
