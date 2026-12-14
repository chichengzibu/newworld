/**
 * New World - channel / AttachDelivery (inc-326 附件投递编排)
 * ═══════════════════════════════════════════════════════════════
 * [[attach:<path>]] 指令的真实投递面: 根守卫 + 平台映射 + FileTransferManager 真实上传。
 *
 * 【安全纪律(如实声明)】
 *  - 路径必须位于允许根内(入站媒体根恒在列 + 通道配置 attachAllowedRoots 显式扩展);
 *    resolve + 前缀守卫, 根外/空路径诚实丢弃(不抛不伪造) —— 防提示注入诱导外发任意文件;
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
import { IMConfigStore } from './IMConfigStore'
import { FileTransferManager, type UploadArgs, type UploadResult } from './FileTransferManager'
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
      if (!isPathWithinRoots(rawPath, roots)) {
        log.warn('AttachDelivery: 附件路径位于允许根外, 诚实丢弃(根守卫; 通道=' + params.channelId + ')')
        outcomes.push({ path: rawPath, ok: false, error: 'path is outside allowed roots' })
        continue
      }
      try {
        const result = await upload({
          platform,
          filePath: path.resolve(rawPath.trim()),
          channelId: params.channelId,
          targetUserId: params.targetUserId,
          ...(config?.apiBaseUrl ? { apiBaseUrl: config.apiBaseUrl } : {}),
        })
        if (result.ok) {
          outcomes.push({ path: rawPath, ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) })
        } else {
          log.warn('AttachDelivery: 附件上传失败: ' + (result.error ?? 'unknown'))
          outcomes.push({ path: rawPath, ok: false, error: result.error ?? 'upload failed' })
        }
      } catch (error) {
        log.warn('AttachDelivery: 附件投递异常(非致命): ' + (error instanceof Error ? error.message : String(error)))
        outcomes.push({ path: rawPath, ok: false, error: String(error) })
      }
    }
    recordDelivery(params, outcomes)
    return outcomes
  }
}
