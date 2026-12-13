/**
 * New World - electron/channel/BotIdentityRetry(inc-319)
 * ═══════════════════════════════════════════════════════════════
 * bot 身份后台退避重试族 —— openclaw extensions/feishu/src/monitor.bot-identity.ts 融合等价。
 *
 * 【对标取证(归档 .tmp-build-logs/inc319-openclaw-monitor-bot-identity.ts, 3016B 活体实取)】
 *  - BOT_IDENTITY_RETRY_DELAYS_MS = [60s, 120s, 300s, 600s, 900s] 五段退避;
 *  - retryBotIdentityProbe: 逐段等待 → 探测(allowCachedFallback false, provider 事实) →
 *    成功 apply 状态并停止; 失败 log 下一次延迟; 五段耗尽 log exhausted(requireMention 群消息
 *    可能持续被门控直至重启 —— 失败可见纪律);
 *  - startBotIdentityRecovery: 初始探测后启动后台链(缓存源/未知源各有一行如实提示)。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - 无 AbortSignal: openclaw 多账号长驻进程可中断等待; 本项目重试链有界自终止(五段耗尽即止),
 *    探测按 router.get 逐次重解析通道实例(配置热重载后探测最新实例) —— 不引入全局取消面;
 *  - 同通道去重: 热重载会再次触发初始探测, 活跃链在时跳过新链(防双链并发探测) —— openclaw
 *    单账号单链无此需求, 本项目单进程多触发源需要, 如实声明;
 *  - 缓存回落语义在通道侧 refreshBotIdentity 内(inc-313 已达成), 本模块只管重试节奏。
 */

import { LogManager } from '../core/LogManager'

/** 五段退避序列(openclaw BOT_IDENTITY_RETRY_DELAYS_MS 等价) */
export const BOT_IDENTITY_RETRY_DELAYS_MS: readonly number[] = [60_000, 120_000, 300_000, 600_000, 900_000]

export interface BotIdentityRetrySequenceOptions {
  /** 单次探测(true = 身份已解析; 探测失败 false, 不抛) */
  probe: () => Promise<boolean>
  /** 等待实现(测试可注入; 缺省 setTimeout) */
  sleep?: (ms: number) => Promise<void>
  /** 退避序列(测试可注入; 缺省 BOT_IDENTITY_RETRY_DELAYS_MS) */
  delaysMs?: readonly number[]
  /** 通道 id(日志标识) */
  channelId: string
  /** 恢复成功回调(attempt = 第几次重试, 1 起) */
  onRecovered?: (attempt: number) => void
  /** 五段耗尽回调(openclaw exhausted 可见纪律等价) */
  onExhausted?: () => void
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 重试链主体(openclaw retryBotIdentityProbe 等价): 逐段 sleep → probe → 成功即停;
 * 失败进入下一段; 全序列耗尽 → onExhausted。返回 true = 恢复成功。
 * probe 抛错按失败处理(探测失败非致命纪律)。
 */
export async function runBotIdentityRetrySequence(opts: BotIdentityRetrySequenceOptions): Promise<boolean> {
  const delays = opts.delaysMs ?? BOT_IDENTITY_RETRY_DELAYS_MS
  const sleep = opts.sleep ?? defaultSleep
  const log = LogManager.getInstance()
  for (let i = 0; i < delays.length; i++) {
    await sleep(delays[i])
    let ok = false
    try {
      ok = await opts.probe()
    } catch (error) {
      log.warn('[BotIdentityRetry] ' + opts.channelId + ' 探测抛错(按失败处理, 非致命)', error)
    }
    if (ok) {
      log.info('[BotIdentityRetry] ' + opts.channelId + ' bot 身份经后台重试恢复(第 ' + String(i + 1) + '/' + String(delays.length) + ' 次)')
      opts.onRecovered?.(i + 1)
      return true
    }
    const nextDelay = delays[i + 1]
    log.warn(
      '[BotIdentityRetry] ' + opts.channelId + ' 身份重试 ' + String(i + 1) + '/' + String(delays.length) + ' 失败' + (nextDelay !== undefined ? '; 下次 ' + String(Math.round(nextDelay / 1000)) + 's 后' : ''),
    )
  }
  log.warn('[BotIdentityRetry] ' + opts.channelId + ' 身份重试序列耗尽; 精确提及核对将回落存在性启发直至重启或配置热重载')
  opts.onExhausted?.()
  return false
}

/** 活跃重试链登记表(同通道去重; 测试与热重载多触发源防双链) */
const activeRecoveryChannelIds = new Set<string>()

export function isBotIdentityRetryActive(channelId: string): boolean {
  return activeRecoveryChannelIds.has(channelId)
}

/**
 * 调度入口(openclaw startBotIdentityRecovery 等价): 同通道活跃链在时跳过(防双链并发探测);
 * 链终态(恢复/耗尽)自动释放登记。返回是否实际启动。
 */
export function scheduleBotIdentityRetry(opts: BotIdentityRetrySequenceOptions): boolean {
  if (activeRecoveryChannelIds.has(opts.channelId)) return false
  activeRecoveryChannelIds.add(opts.channelId)
  void runBotIdentityRetrySequence(opts)
    .catch((error) => {
      LogManager.getInstance().warn('[BotIdentityRetry] ' + opts.channelId + ' 重试链异常终止(非致命)', error)
    })
    .finally(() => {
      activeRecoveryChannelIds.delete(opts.channelId)
    })
  return true
}
