/**
 * New World - electron/channel/TypingIndicator (inc-243)
 *
 * 输入状态指示器生命周期(openclaw typing.ts + typing-lifecycle.ts 等价纪律)。
 *
 * 【对标取证(存档 .tmp-build-logs/inc243-research-raw1.json 活体实取)】
 *  - src/channels/typing.ts(4459B): createTypingCallbacks —— keepalive 刷新(默认 3s, 平台指示器自然过期需续期) +
 *    连续失败跳闸(默认 2 次) + 安全 TTL(默认 60s, 指示器不得活过回复窗口) + 单 in-flight 门(显式刷新与 keepalive tick
 *    共享一个 in-flight promise, 停摆的平台请求不扇出无界并发) + stop 等待 in-flight start 完成(晚到的平台请求不得
 *    在清理后留下可见指示器)。
 *  - src/channels/typing-lifecycle.ts(1488B): keepalive 循环带 tick 抑制 —— 单 tick 超过间隔不叠加;
 *    tick 失败只 warn 循环继续(无人 await 定时器, 拒绝会变成 unhandled rejection)。
 *  - extensions/telegram/src/chat-action-timing.ts(193B): TELEGRAM_CHAT_ACTION_INTERVAL_MS = 4000 ——
 *    "Telegram typing expires after five seconds", 刷新须短于 5s 且避开账户级 sendChatAction 合并窗口。
 *  - extensions/telegram/src/send-actions.ts(7606B): sendTypingTelegram —— sendChatAction(chatId, typing);
 *    channel DM 主题不支持 typing(如实抛错)。
 *  - extensions/discord/src/send.typing.ts(370B): sendTypingDiscord —— Routes.channelTyping(channelId),
 *    即 POST /channels/{id}/typing。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - TTL 默认 90s(openclaw 60s): 本项目 IM 回复生成窗口以 LlmReplyGenerator.REPLY_TIMEOUT_MS = 90s 为界,
 *    指示器不得活过回复窗口 —— 对齐本项目生成超时才是诚实对标(openclaw 生成管线不同, 60s 不适用)。
 *  - keepalive 3s / 失败跳闸 2 次: openclaw typing.ts 默认值原样。Telegram 平台侧约 5s 过期, 3s 刷新在窗口内
 *    (openclaw Telegram 自身常量 4s 是为避开其账户级合并窗口, 本项目单用户 bot 无该合并, 3s 默认即可, 参数可注入)。
 *  - stop 语义: Telegram/Discord 均无 typing 停止原语(指示器自然过期), stop 只停刷新 ——
 *    平台侧指示器至多一个刷新间隔后自行消失。
 *  - 生命周期失败一律非致命: typing 指示器是活性信号, 永不影响回复路径(inc-236 存储失败非致命同精神)。
 */

import { LogManager } from '../core/LogManager'

/** keepalive 刷新间隔 —— openclaw typing.ts 默认 3s; Telegram typing 约 5s 过期(openclaw chat-action-timing.ts 实取), 3s 在窗口内 */
export const TYPING_KEEPALIVE_INTERVAL_MS = 3_000
/** 连续 start 失败跳闸阈值 —— openclaw typing.ts DEFAULT_MAX_CONSECUTIVE_TYPING_FAILURES = 2 */
export const TYPING_MAX_CONSECUTIVE_FAILURES = 2
/** 安全 TTL —— openclaw 默认 60s; 本项目对齐 IM 回复生成窗口 90s(LlmReplyGenerator.REPLY_TIMEOUT_MS), 指示器不得活过回复窗口 */
export const TYPING_MAX_DURATION_MS = 90_000
/** 陈旧重放新鲜度上限 —— openclaw extensions/feishu reply-dispatcher.ts TYPING_INDICATOR_MAX_AGE_MS = 2min 等价:
 *  压缩后/投递积压的重放不得泛洪过期通知(飞书 reaction typing 持久 + 每次附加推送);
 *  本项目泛化到全部通道(openclaw 仅飞书适用), 无 receivedAt 的消息不受影响 */
export const TYPING_INDICATOR_MAX_AGE_MS = 120_000

export interface TypingControllerOptions {
  /** 平台 start 原语(Telegram sendChatAction typing / Discord POST typing); 失败抛错 */
  start: () => Promise<void>
  /** 平台 stop 原语; 不传 = 无停止原语(指示器自然过期, 只停刷新) */
  stop?: () => Promise<void>
  /** start 失败回调(非致命, 只记录) */
  onStartError?: (err: unknown) => void
  /** stop 失败回调(缺位回落 onStartError) */
  onStopError?: (err: unknown) => void
  /** keepalive 刷新间隔(<= 0 = 无刷新循环); 默认 TYPING_KEEPALIVE_INTERVAL_MS */
  keepaliveIntervalMs?: number
  /** 连续失败跳闸阈值; 默认 TYPING_MAX_CONSECUTIVE_FAILURES */
  maxConsecutiveFailures?: number
  /** 安全 TTL(<= 0 = 无 TTL); 默认 TYPING_MAX_DURATION_MS */
  maxDurationMs?: number
}

export interface TypingController {
  /** 开启新周期: 复位跳闸/失败计数, 触发 start, 成功后启动 keepalive 与 TTL */
  onReplyStart(): Promise<void>
  /** 回复完成/空闲: 停刷新(幂等); 有 in-flight start 时等其完成再触发 stop */
  onIdle(): void
  /** 清理(与 onIdle 同语义, NO_REPLY 等场景) */
  onCleanup(): void
  /** keepalive 循环是否在运行 */
  isRunning(): boolean
}

/**
 * 创建输入状态指示器控制器。状态机: closed(已停)/tripped(连续失败跳闸)/正常周期。
 * onReplyStart 总开新周期(复位 closed/tripped/失败计数); fireStop 幂等。
 */
export function createTypingController(opts: TypingControllerOptions): TypingController {
  const log = LogManager.getInstance()
  const keepaliveIntervalMs = opts.keepaliveIntervalMs ?? TYPING_KEEPALIVE_INTERVAL_MS
  const maxConsecutiveFailures = opts.maxConsecutiveFailures ?? TYPING_MAX_CONSECUTIVE_FAILURES
  const maxDurationMs = opts.maxDurationMs ?? TYPING_MAX_DURATION_MS

  let closed = false
  let tripped = false
  let consecutiveFailures = 0
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null
  let ttlTimer: ReturnType<typeof setTimeout> | null = null
  let tickInFlight = false
  let startInFlight: Promise<void> | undefined

  const startOnce = async (): Promise<void> => {
    if (closed || tripped) return
    try {
      await opts.start()
      consecutiveFailures = 0
    } catch (err) {
      consecutiveFailures += 1
      if (opts.onStartError) opts.onStartError(err)
      if (consecutiveFailures >= maxConsecutiveFailures) {
        // 连续失败达阈值跳闸 —— 停摆通道不被无界猛敲(openclaw 冷却族纪律同精神)
        tripped = true
        stopKeepalive()
      }
    }
  }

  const fireStart = async (): Promise<void> => {
    // 单 in-flight 门: 显式刷新与 keepalive tick 共享 —— 一个停摆的平台请求不扇出无界并发 start
    // (openclaw typing.ts startInFlight 纪律; startOnce 内部已捕获错误, 本 promise 永不拒绝)
    const pending = (startInFlight ??= startOnce())
    try {
      await pending
    } finally {
      if (startInFlight === pending) startInFlight = undefined
    }
  }

  const tick = async (): Promise<void> => {
    // tick 抑制: 单个 tick 超过间隔时不叠加(openclaw typing-lifecycle.ts 纪律)
    if (tickInFlight) return
    tickInFlight = true
    try {
      await fireStart()
    } finally {
      tickInFlight = false
    }
  }

  const startKeepalive = (): void => {
    if (keepaliveIntervalMs <= 0 || keepaliveTimer !== null) return
    keepaliveTimer = setInterval(() => {
      // 无人 await 定时器, 拒绝会成为 unhandled rejection —— 双保险只 warn 且循环继续(openclaw 纪律)
      void tick().catch((err: unknown) => {
        log.warn('[TypingIndicator] keepalive tick failed', err)
      })
    }, keepaliveIntervalMs)
  }

  const stopKeepalive = (): void => {
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer)
      keepaliveTimer = null
    }
  }

  const clearTtl = (): void => {
    if (ttlTimer !== null) {
      clearTimeout(ttlTimer)
      ttlTimer = null
    }
  }

  const startTtl = (): void => {
    if (maxDurationMs <= 0) return
    clearTtl()
    ttlTimer = setTimeout(() => {
      ttlTimer = null
      if (!closed) {
        log.warn('[TypingIndicator] TTL exceeded (' + maxDurationMs + 'ms), auto-stopping typing indicator')
        fireStop()
      }
    }, maxDurationMs)
  }

  const fireStop = (): void => {
    if (closed) return
    closed = true
    stopKeepalive()
    clearTtl()
    if (!opts.stop) return
    // stop 必须等待 in-flight start 完成再触发 —— 晚到的已接受平台请求不得在清理后留下可见指示器
    // (openclaw typing.ts fireStop 纪律); stop 错误经回调上报, 永不向外抛(非致命纪律)
    void (async () => {
      try {
        if (startInFlight) await startInFlight
        await opts.stop?.()
      } catch (err) {
        const cb = opts.onStopError ?? opts.onStartError
        if (cb) cb(err)
        else log.warn('[TypingIndicator] stop failed', err)
      }
    })()
  }

  return {
    onReplyStart: async (): Promise<void> => {
      // 显式 start 开新周期: 复位跳闸/失败计数(排队中的下一轮复用同一控制器 —— openclaw 纪律)
      closed = false
      tripped = false
      consecutiveFailures = 0
      clearTtl()
      const startPromise = fireStart()
      void startPromise.then(() => {
        if (closed || tripped) return
        // 显式刷新独立于本循环时不在此重启 interval(避免推移 deadline 压过平台可见窗口 —— openclaw 注记)
        startKeepalive()
        startTtl()
      })
      await Promise.resolve()
    },
    onIdle: (): void => {
      fireStop()
    },
    onCleanup: (): void => {
      fireStop()
    },
    isRunning: (): boolean => keepaliveTimer !== null
  }
}
