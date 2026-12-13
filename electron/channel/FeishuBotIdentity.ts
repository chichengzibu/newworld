/**
 * New World - electron/channel/FeishuBotIdentity(inc-313)
 * ═══════════════════════════════════════════════════════════════
 * 【问题(inc-249/310/312 挂账)】本项目无 bot open_id 来源 —— 自反应无法精确核对(仅 operator_type app 粗筛),
 * mention 只能存在性启发。openclaw 对标取证(inc313 活体实取): monitor.startup.ts fetchBotIdentityForMonitor
 * 经 probe.ts GET /open-apis/bot/v3/info 取 bot.open_id(app_name 附带), keyed store 缓存(appId+botOpenId+fetchedAt,
 * maxEntries 128), 启动探测失败回落缓存(appId 核对), 后台退避重试 [60s,120s,300s,600s,900s](monitor.bot-identity.ts)。
 *
 * 【设计(审计语义简化, 偏离如实声明)】
 *  - 探测: GET {base}/open-apis/bot/v3/info(超时 5s) → 纯映射 parseFeishuBotIdentity(code===0 + bot ?? data.bot +
 *    open_id 非空), 失败 ok:false 带 error 透传(不编造);
 *  - 持久化: persistedJson 版本化原子快照(与 InboundReactionLedgerStore/SendFailureLedger 同引擎族),
 *    每通道独立文件 userData/feishu-bot-identity-<channelId>.json; appId 随记录保存 —— 应用变更后旧身份不消费
 *    (openclaw cached.appId !== account.appId 忽略等价);
 *  - 退避重试族【inc-319 已融合】(BotIdentityRetry.ts, openclaw monitor.bot-identity.ts 等价):
 *    bootstrap 初次探测失败 → 后台五段退避 [60s,120s,300s,600s,900s], 每次经 router.get 重解析
 *    通道实例, 同通道活跃链去重(无 AbortSignal —— 有界链自终止, 偏离如实声明)。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'

/** 身份文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const FEISHU_BOT_IDENTITY_SCHEMA_VERSION = 1

/** 探测请求超时(openclaw resolveStartupProbeTimeoutMs 同族量级; 超时 → ok:false 非致命) */
export const FEISHU_BOT_INFO_TIMEOUT_MS = 5000

/** bot 身份持久记录(appId 核对锚 + open_id + 可选名称 + 取证时刻) */
export interface FeishuBotIdentityRecord {
  appId: string
  botOpenId: string
  botName?: string
  fetchedAt: string
}

/** 探测结果(失败带 error 透传, 不编造) */
export type FeishuBotIdentityProbeResult =
  | { ok: true; botOpenId: string; botName?: string }
  | { ok: false; error: string }

/**
 * bot/v3/info 响应纯映射(openclaw probe.ts botInfo = response.bot ?? response.data?.bot 等价):
 * code !== 0 / 非对象 / open_id 缺位 → ok:false; app_name 附带(缺位如实不带)。
 */
export function parseFeishuBotIdentity(payload: unknown): FeishuBotIdentityProbeResult {
  if (!isPlainRecord(payload)) return { ok: false, error: '响应非 JSON 对象' }
  if (payload.code !== 0) return { ok: false, error: 'API error: code ' + String(payload.code) }
  const dataRec = isPlainRecord(payload.data) ? payload.data : undefined
  const bot = isPlainRecord(payload.bot)
    ? payload.bot
    : dataRec && isPlainRecord(dataRec.bot)
      ? dataRec.bot
      : undefined
  if (!bot) return { ok: false, error: 'API 响应缺 bot 体' }
  const openId = typeof bot.open_id === 'string' ? bot.open_id.trim() : ''
  if (!openId) return { ok: false, error: 'API 响应缺 bot open_id' }
  const appName = typeof bot.app_name === 'string' ? bot.app_name.trim() : ''
  return appName ? { ok: true, botOpenId: openId, botName: appName } : { ok: true, botOpenId: openId }
}

/**
 * bot 身份探测(openclaw probeFeishu bot/v3/info 分支融合等价):
 * HTTP 非 2xx / 网络异常 / 超时 → ok:false(error 透传); 成功 → parseFeishuBotIdentity。
 */
export async function fetchFeishuBotIdentity(opts: {
  baseUrl: string
  token: string
  timeoutMs?: number
}): Promise<FeishuBotIdentityProbeResult> {
  const timeoutMs = opts.timeoutMs ?? FEISHU_BOT_INFO_TIMEOUT_MS
  try {
    const res = await fetch(opts.baseUrl.replace(/\/$/, '') + '/open-apis/bot/v3/info', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + opts.token },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status }
    const payload = await res.json().catch(() => undefined)
    return parseFeishuBotIdentity(payload)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 磁盘记录形状校验收口: 非法 → undefined(磁盘数据是不可信输入) */
function coerceIdentityRecord(raw: unknown): FeishuBotIdentityRecord | undefined {
  if (!isPlainRecord(raw)) return undefined
  const appId = typeof raw.appId === 'string' ? raw.appId.trim() : ''
  const botOpenId = typeof raw.botOpenId === 'string' ? raw.botOpenId.trim() : ''
  const fetchedAt = typeof raw.fetchedAt === 'string' ? raw.fetchedAt : ''
  if (!appId || !botOpenId || !fetchedAt || Number.isNaN(Date.parse(fetchedAt))) return undefined
  const botName = typeof raw.botName === 'string' && raw.botName.trim() ? raw.botName.trim() : undefined
  return botName ? { appId, botOpenId, botName, fetchedAt } : { appId, botOpenId, fetchedAt }
}

/**
 * FeishuBotIdentityStore: bot 身份快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/feishu-bot-identity-<channelId>.json; 测试可注入任意路径。
 */
export class FeishuBotIdentityStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/feishu-bot-identity-<channelId>.json, 通道各自文件) */
  static defaultPath(channelId: string): string {
    return path.join(getHost().getPath('userData'), 'feishu-bot-identity-' + channelId + '.json')
  }

  /** 载入 + 形状校验; 文件缺失/损坏/未来 schema → undefined(持久层自恢复, 非致命) */
  load(): FeishuBotIdentityRecord | undefined {
    let result
    try {
      result = readVersionedJson(this.filePath, FEISHU_BOT_IDENTITY_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[FeishuBotIdentity] 读取失败(非致命, 以无身份继续)', e)
      return undefined
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn('[FeishuBotIdentity] 身份文件 ' + result.kind + '(非致命, 以无身份继续)', result.error)
      }
      return undefined
    }
    return coerceIdentityRecord(result.value)
  }

  /** 快照落盘(原子写); 失败只 warn 不抛 —— 存储故障不得拖垮探测与入站路径 */
  save(record: FeishuBotIdentityRecord): void {
    try {
      writeVersionedJson(this.filePath, FEISHU_BOT_IDENTITY_SCHEMA_VERSION, {
        appId: record.appId,
        botOpenId: record.botOpenId,
        ...(record.botName !== undefined ? { botName: record.botName } : {}),
        fetchedAt: record.fetchedAt,
      })
    } catch (e) {
      this.log.warn('[FeishuBotIdentity] 落盘失败(非致命, 内存身份继续)', e)
    }
  }
}
