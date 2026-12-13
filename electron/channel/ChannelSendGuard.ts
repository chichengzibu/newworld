/**
 * New World - electron/channel/ChannelSendGuard (inc-236)
 *
 * 出站发送失败治理：每通道失败冷却 + 发送失败台账（dead letter 语义）。
 *
 * 【问题】ChannelRouter.send 此前只有 RetryPolicy（3 次尝试、1s/2s/4s 退避），两个真实缺陷：
 *  1. 失败风暴 —— InboundBridge 自动回复由入站消息触发，出站通道坏掉（token 失效/网络断）时，
 *     每条入站消息都会触发 3 次退避重试，入站量越大越猛敲已坏通道。
 *  2. 静默失败 —— send:fail 只是事件，无失败记录留存、无部分投递信息：
 *     分块发送中途失败后，上层不知道前几块已经投递成功。
 *
 * 【对标来源（活体实取，存档 .tmp-build-logs/inc236-research-raw1..7.json）】
 *  - openclaw src/gateway/channel-health-monitor.ts（7776B）：5 分钟健康检查 + 60 秒启动宽限 +
 *    每账户重启冷却（2 个检查周期）+ 终端态（terminal-disconnect/blocked）不复活 ——
 *    失败依赖不得被无界猛敲。
 *  - openclaw src/cron/service/failure-alerts.ts（30289B）：失败告警去重冷却
 *    DEFAULT_FAILURE_ALERT_COOLDOWN_MS = 1h、同一失败重复提醒 SAME_FAILURE_REMINDER_MS = 24h ——
 *    失败信号的冷却去重。
 *  - openclaw src/channels/message/ingress-retry-policy.ts（7227B）：DEFAULT_INGRESS_RETRY_MAX_ATTEMPTS = 8
 *    + 死信保留龄 DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24h —— 重试预算有界，超出进死信。
 *  - openclaw src/commands/channels/dead-letters.ts（3712B）：死信条目带 id/reason/attempts/failedAt，
 *    可 list 可 resubmit —— 失败条目可检视（dead letter 可见性纪律）。
 *  - openclaw src/infra/outbound/deliver-types.ts（8291B）：OutboundDeliveryError 中途失败携带
 *    部分投递结果（sentBeforeError / payloadOutcomes）—— 部分失败语义。
 *  - 本仓 electron/agent/RetryPolicy.ts 设计注记（业界共识调研）：熔断三态、连续失败开闸、
 *    30-60s 冷却、half-open 放行探测、成功才完全关闭。
 *
 * 【设计】每通道连续失败计数 → 达阈值开冷却（默认 60s，业界共识 30-60s 区间上沿，
 * 与 openclaw 60 秒族常量同量级）→ 冷却窗内 fail-fast（0 请求、诚实错误）→ 冷却期满后
 * 下一次发送即探测（half-open 语义）：成功清零重置，失败重臂冷却。每次最终失败与每次
 * 冷却拒绝都入内存台账（FIFO 上限）可检视。
 *
 * 【与 openclaw 的偏离（如实声明）】openclaw 的冷却作用于入站运行时重启与 cron 失败告警，
 * 出站路径没有每通道发送冷却（其出站靠 durable 投递队列 + SQLite 死信，24h 保留）。
 * 本模块是出站发送路径自身的冷却治理；台账为内存轻量实现，持久化留 backlog。
 *
 * 【inc-261 配置化失败治理】failureThreshold/cooldownMs 经 IMConfig.sendGovernance 每通道可配:
 * normalizeSendGovernance 有界归一(阈值 1..100, 冷却 0..3_600_000ms; 非法字段逐项丢弃回落缺省 ——
 * openclaw active-memory circuitBreakerCooldownMs resolveIntegerOption 有界配置纪律等价),
 * ChannelRouter.register 应用 / unregister 清除(channel-config:save → refreshChannels 热更新跟随)。
 * 已臂冷却的 cooldownUntil 不追溯重算(新策略只影响后续臂冷却, 如实声明)。
 * maxLedgerEntries 维持 guard 级常量: 台账为全通道共享 FIFO, 每通道化无意义(偏离如实声明)。
 */

import { randomUUID } from 'node:crypto'
import { isChunkSendError } from './MessageChunker'
import { classifyDeliveryCertainty } from './DeliveryCertainty'
import type { DeliveryCertainty } from './DeliveryCertainty'
import { classifyDispatchTerminal } from './DispatchAccounting'
import { isPermanentDeliveryError } from './PermanentDeliveryError'
import type { DispatchTerminal } from './DispatchAccounting'

/** 死信重投载荷（inc-239）：重投 = 按原目标原文本重发一次 */
export interface FailedMessagePayload {
  to: string
  from?: string
  text: string
  /** 线程锚点（inc-282）: 重投保留原线程 + 跨尝试对账 threadTs(可选 = 旧版快照记录无线程) */
  threadId?: string
}

/** 台账持久层挂接点（inc-239，SendFailureLedgerStore 实现；快照整表落盘） */
export interface LedgerSink {
  load(now?: number): SendFailureRecord[]
  save(records: readonly SendFailureRecord[]): void
}

export interface SendGuardOptions {
  /** 连续多少次用户可见发送失败后开冷却（默认 3；每次发送内部已有 RetryPolicy 3 次尝试） */
  failureThreshold?: number
  /** 冷却时长（默认 60_000 ms） */
  cooldownMs?: number
  /** 内存台账 FIFO 上限（默认 200 条） */
  maxLedgerEntries?: number
  /** 注入时钟（测试确定性用） */
  now?: () => number
}

export interface SendFailureRecord {
  id: string
  channelId: string
  ts: number
  error: string
  /** 本次失败是否已有部分块投递成功（分块部分失败语义） */
  partial: boolean
  sentChunks?: number
  totalChunks?: number
  /** 【inc-291】部分失败前已实际投递块的平台 id（sentBeforeError id 全集,
   *  openclaw partial-results 证据等价; 可选 = 旧版快照记录无证据 / 通道无法回报 id） */
  sentChunkIds?: string[]
  /** 【inc-293】永久投递错误标记(openclaw isPermanentDeliveryError 融合等价) —— 平台明确拒绝
   *  (会话不存在/bot 被拉黑等), 自动重投失去资格转人工裁决; 只升不降(一次证明即事实);
   *  可选 = 旧版快照记录无判定 / 非永久错误 */
  permanentError?: boolean
  /** 本次失败是否触发/重置了冷却 */
  cooldownArmed: boolean
  /** 是否为冷却窗内拒绝的发送（fail-fast，非真实发送失败） */
  rejectedByCooldown: boolean
  /** 本次失败后的冷却剩余（ms，0 = 不在冷却） */
  cooldownRemainingMs: number
  /** 重投尝试计数（inc-239；新记录 1，每次重投失败 +1 —— openclaw dead letter attempts 口径） */
  attempts: number
  /** 待重投载荷（inc-239；失败消息的目标与文本 —— openclaw 死信保留载荷等价，无载荷不可重投） */
  payload?: FailedMessagePayload
  /** 投递确定性（inc-241；传输层判定 —— 确定未投递可安全重投，可能已投递/不确定有重复风险；可选 = 旧版快照记录无判定） */
  certainty?: DeliveryCertainty
  /** 投递身份（inc-282；跨尝试对账的台账携带身份 —— 错误对象携带本次尝试身份随台账入记,
   *  重投前对账门以此询问通道原消息是否已投递。可选 = 旧版快照记录无身份） */
  deliveryIdentity?: string
  /** 调度终端核算（inc-270；openclaw OutboundAuditTerminal 等价 —— sent/suppressed/failed/unknown 四终端；可选 = 旧版快照记录无核算） */
  dispatch?: DispatchTerminal
}

export interface SendGateState {
  allowed: boolean
  retryAfterMs: number
}

export interface CooldownState {
  inCooldown: boolean
  remainingMs: number
  consecutiveFailures: number
}

/** inc-240: 每通道失败/冷却状态快照视图(UI 可视化用 —— openclaw channels-status-issues 退化可见纪律等价) */
export interface SendGuardChannelState {
  channelId: string
  inCooldown: boolean
  /** 冷却绝对截止(epoch ms); 缺位 = 未臂冷却 */
  cooldownUntil?: number
  /** 冷却剩余 ms(0 = 不在冷却) */
  remainingMs: number
  /** 连续失败计数(成功清零; 冷却期满行仍驻留 —— absence is unknown never fine) */
  consecutiveFailures: number
}

interface ChannelFailureState {
  consecutiveFailures: number
  cooldownUntil?: number
}

const DEFAULT_FAILURE_THRESHOLD = 3
const DEFAULT_COOLDOWN_MS = 60_000
const DEFAULT_MAX_LEDGER_ENTRIES = 200

/** inc-261: 每通道失败治理策略(IMConfig.sendGovernance 消费面; 缺位字段 = guard 缺省) */
export interface SendGovernancePolicy {
  /** 连续发送失败达此次数后臂冷却(缺省 DEFAULT_FAILURE_THRESHOLD = 3) */
  failureThreshold?: number
  /** 冷却时长 ms(缺省 DEFAULT_COOLDOWN_MS = 60_000) */
  cooldownMs?: number
}

/** inc-261: 配置边界(openclaw active-memory resolveIntegerOption 有界纪律等价 ——
 * circuitBreakerCooldownMs min 5000 max 600_000 同族做法; 阈值 1..100, 冷却 0..1h) */
export const SEND_GOVERNANCE_BOUNDS = {
  failureThreshold: { min: 1, max: 100 },
  cooldownMs: { min: 0, max: 3_600_000 },
} as const

/** inc-261: 配置归一 —— 非法字段逐项丢弃回落缺省(诚实回落, openclaw parseOptionalPositiveInt 纪律等价);
 * 全部非法/非对象 → undefined(= 跟随 guard 缺省, 不写策略)。纯函数无 IO, 配置读侧与 UI 侧共用。 */
export function normalizeSendGovernance(raw: unknown): SendGovernancePolicy | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const out: SendGovernancePolicy = {}
  const th = rec.failureThreshold
  if (
    typeof th === 'number' && Number.isInteger(th) &&
    th >= SEND_GOVERNANCE_BOUNDS.failureThreshold.min && th <= SEND_GOVERNANCE_BOUNDS.failureThreshold.max
  ) {
    out.failureThreshold = th
  }
  const cd = rec.cooldownMs
  if (
    typeof cd === 'number' && Number.isInteger(cd) &&
    cd >= SEND_GOVERNANCE_BOUNDS.cooldownMs.min && cd <= SEND_GOVERNANCE_BOUNDS.cooldownMs.max
  ) {
    out.cooldownMs = cd
  }
  return out.failureThreshold === undefined && out.cooldownMs === undefined ? undefined : out
}

/**
 * ChannelSendGuard：每通道失败冷却状态机 + 发送失败台账。
 * 由 ChannelRouter 持有（每 router 实例独立），测试可注入时钟与阈值。
 */
export class ChannelSendGuard {
  private readonly failureThreshold: number
  private readonly cooldownMs: number
  private readonly maxLedgerEntries: number
  private readonly now: () => number
  private readonly states = new Map<string, ChannelFailureState>()
  private ledgerEntries: SendFailureRecord[] = []
  /** inc-239: 持久层挂接点（缺位 = 纯内存台账，既有测试口径不变） */
  private ledgerSink?: LedgerSink
  /** inc-261: 每通道策略覆盖(IMConfig.sendGovernance; 缺位 = guard 缺省) */
  private channelPolicies = new Map<string, SendGovernancePolicy>()

  constructor(opts: SendGuardOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS
    this.maxLedgerEntries = opts.maxLedgerEntries ?? DEFAULT_MAX_LEDGER_ENTRIES
    this.now = opts.now ?? (() => Date.now())
    if (this.failureThreshold < 1) throw new Error('ChannelSendGuard: failureThreshold must be >= 1')
    if (this.cooldownMs < 0) throw new Error('ChannelSendGuard: cooldownMs must be >= 0')
    if (this.maxLedgerEntries < 1) throw new Error('ChannelSendGuard: maxLedgerEntries must be >= 1')
  }

  /** inc-261: 设置每通道策略覆盖 —— 严格校验(与构造器同纪律, 非法即抛); 配置读侧已先经
   * normalizeSendGovernance 有界归一, 此处为运行面最后防线。只影响后续臂冷却,
   * 已臂冷却的 cooldownUntil 不追溯重算(如实声明)。 */
  setChannelPolicy(channelId: string, policy: SendGovernancePolicy): void {
    if (policy.failureThreshold !== undefined) {
      if (!Number.isInteger(policy.failureThreshold) || policy.failureThreshold < 1) {
        throw new Error('ChannelSendGuard: failureThreshold must be an integer >= 1')
      }
    }
    if (policy.cooldownMs !== undefined) {
      if (!Number.isInteger(policy.cooldownMs) || policy.cooldownMs < 0) {
        throw new Error('ChannelSendGuard: cooldownMs must be an integer >= 0')
      }
    }
    this.channelPolicies.set(channelId, { ...policy })
  }

  /** inc-261: 清除每通道策略覆盖(通道注销 / 全量重置) */
  clearChannelPolicy(channelId: string): void {
    this.channelPolicies.delete(channelId)
  }

  /** inc-261: 生效策略(覆盖 ?? 缺省) —— 运行时判定与 UI 检视共用 */
  getEffectivePolicy(channelId: string): { failureThreshold: number; cooldownMs: number } {
    const p = this.channelPolicies.get(channelId)
    return {
      failureThreshold: p?.failureThreshold ?? this.failureThreshold,
      cooldownMs: p?.cooldownMs ?? this.cooldownMs,
    }
  }
  /** 是否允许发送；冷却窗内返回 allowed=false + 剩余 ms（fail-fast 门） */
  canAttempt(channelId: string): SendGateState {
    const st = this.states.get(channelId)
    if (!st || st.cooldownUntil === undefined) return { allowed: true, retryAfterMs: 0 }
    const now = this.now()
    if (now < st.cooldownUntil) return { allowed: false, retryAfterMs: st.cooldownUntil - now }
    // 冷却期满：放行下一次发送作探测（half-open 语义 —— 探测失败由 recordFailure 重臂冷却）
    return { allowed: true, retryAfterMs: 0 }
  }

  /** 发送成功：清零连续失败计数与冷却（完全重置） */
  recordSuccess(channelId: string): void {
    this.states.delete(channelId)
  }

  /** 最终发送失败：计数、达阈值臂冷却、入台账；返回是否臂冷却与剩余 ms */
  recordFailure(channelId: string, error?: unknown, payload?: FailedMessagePayload): { cooldownArmed: boolean; retryAfterMs: number } {
    // inc-261: 每通道策略覆盖参与判定(缺位 = 构造缺省, 行为与 inc-236 完全一致)
    const policy = this.getEffectivePolicy(channelId)
    const st = this.states.get(channelId) ?? { consecutiveFailures: 0 }
    st.consecutiveFailures += 1
    let armed = false
    if (st.consecutiveFailures >= policy.failureThreshold) {
      st.cooldownUntil = this.now() + policy.cooldownMs
      armed = true
    }
    this.states.set(channelId, st)
    this.pushLedger({
      channelId,
      error: error === undefined ? 'unknown error' : error instanceof Error ? error.message : String(error),
      partial: isChunkSendError(error),
      sentChunks: isChunkSendError(error) ? error.sentChunks : undefined,
      totalChunks: isChunkSendError(error) ? error.totalChunks : undefined,
      // 【inc-291】部分失败证据: 错误对象携带的块 id 入记(空数组 = 诚实缺位不编造; 拷贝防引用泄漏)
      ...(isChunkSendError(error) && error.sentChunkIds.length > 0 ? { sentChunkIds: [...error.sentChunkIds] } : {}),
      cooldownArmed: armed,
      rejectedByCooldown: false,
      cooldownRemainingMs: armed ? policy.cooldownMs : 0,
      certainty: classifyDeliveryCertainty(error).certainty,
      // inc-282: 错误对象携带本次尝试投递身份(SlackChannel catch 附挂) → 台账入记, 跨尝试对账门查询用
      ...(typeof (error as { deliveryIdentity?: unknown } | undefined)?.deliveryIdentity === 'string'
        ? { deliveryIdentity: (error as { deliveryIdentity: string }).deliveryIdentity }
        : {}),
      // inc-270: 调度终端核算 —— 分块部分投递等本端事实参与分类(纯函数无新 IO)
      dispatch: classifyDispatchTerminal(error, isChunkSendError(error) ? { sentChunks: error.sentChunks } : {}),
      // 【inc-293】永久投递错误标记(openclaw isPermanentDeliveryError 融合等价): 平台明确拒绝入记标记,
      // 自动重投失去资格(DeadLetterAutoRetry 协同); 非永久错误字段缺位 = 诚实缺位。
      ...(isPermanentDeliveryError(error) ? { permanentError: true } : {}),
      ...(payload ? { payload } : {}),
    })
    return { cooldownArmed: armed, retryAfterMs: armed ? policy.cooldownMs : 0 }
  }

  /** 冷却窗内拒绝的发送：入台账可见（不延长冷却 —— 冷却由自身计时器有界） */
  recordCooldownRejection(channelId: string, retryAfterMs: number): void {
    this.pushLedger({
      channelId,
      error: `send rejected during cooldown (${Math.ceil(retryAfterMs / 1000)}s remaining)`,
      partial: false,
      cooldownArmed: false,
      rejectedByCooldown: true,
      cooldownRemainingMs: retryAfterMs,
      // inc-241: 冷却门 fail-fast 拒绝 —— 发送请求从未发出, 确定未投递
      certainty: 'definitely-not-delivered',
      // inc-270: 冷却门 fail-fast = suppressed 终端(0 请求, 本端有意抑制)
      dispatch: { outcome: 'suppressed', reason: 'cooldown-gate' },
    })
  }

  /**
   * inc-270: 派发前拒绝核算(通道缺位等) —— 未派发终端入台账(openclaw PlatformMessageNotDispatchedError 等价)。
   * 不臂冷却(无真实通道可保护), 载荷保留供通道重注册后重投; 终端按方法语义恒为 failed/queue。
   */
  recordNotDispatched(channelId: string, error: unknown, payload?: FailedMessagePayload): void {
    this.pushLedger({
      channelId,
      error: error === undefined ? 'unknown error' : error instanceof Error ? error.message : String(error),
      partial: false,
      cooldownArmed: false,
      rejectedByCooldown: false,
      cooldownRemainingMs: 0,
      // 派发前拒绝: 发送请求从未发出, 确定未投递
      certainty: 'definitely-not-delivered',
      // inc-270: 方法语义即未派发 —— 终端恒 failed/queue(不依赖错误文本分类)
      dispatch: { outcome: 'failed', stage: 'queue', sentBeforeError: false },
      ...(payload ? { payload } : {}),
    })
  }
  /** 当前冷却状态（健康检查 / UI 检视用） */
  getCooldownState(channelId: string): CooldownState {
    const st = this.states.get(channelId)
    if (!st || st.cooldownUntil === undefined) {
      return { inCooldown: false, remainingMs: 0, consecutiveFailures: st?.consecutiveFailures ?? 0 }
    }
    const remaining = Math.max(0, st.cooldownUntil - this.now())
    return { inCooldown: remaining > 0, remainingMs: remaining, consecutiveFailures: st.consecutiveFailures }
  }

  /**
   * 全部已跟踪失败状态快照(inc-240, UI 可视化用): 仅有失败历史的通道出现;
   * 无失败记录的通道不出现(UI 结合登记表展示「无冷却」—— 本方法不编造健康通道)。
   */
  snapshotAll(): SendGuardChannelState[] {
    const out: SendGuardChannelState[] = []
    for (const [channelId, st] of this.states) {
      const until = st.cooldownUntil
      const remaining = until === undefined ? 0 : Math.max(0, until - this.now())
      out.push({
        channelId,
        inCooldown: remaining > 0,
        ...(until !== undefined ? { cooldownUntil: until } : {}),
        remainingMs: remaining,
        consecutiveFailures: st.consecutiveFailures,
      })
    }
    return out.sort((a, b) => a.channelId.localeCompare(b.channelId))
  }

  /** 台账全量（副本，新条目在后） */
  ledger(): SendFailureRecord[] {
    return [...this.ledgerEntries]
  }

  /** 台账按通道过滤 */
  ledgerFor(channelId: string): SendFailureRecord[] {
    return this.ledgerEntries.filter((r) => r.channelId === channelId)
  }

  /** 清空状态与台账与策略覆盖（测试 / 手动重置用 —— 全量复位）；挂接持久层时同步清空快照。
   * 运行面策略随下次 register 按配置重新应用, 复位不丢配置。 */
  reset(): void {
    this.states.clear()
    this.channelPolicies.clear()
    this.ledgerEntries = []
    this.persistLedger()
  }

  /**
   * 挂接持久层（inc-239）：载入既有快照（保留龄/上限已裁剪，形状已校验）并入内存台账
   *（按 id 去重，上限截断），之后每次台账变更整表快照落盘。
   * 载入失败非致命（存储故障不得拖垮发送路径 —— openclaw 健康纪律等价）。
   */
  attachLedger(sink: LedgerSink): void {
    this.ledgerSink = sink
    let hydrated: SendFailureRecord[] = []
    try {
      hydrated = sink.load(this.now())
    } catch {
      hydrated = []
    }
    if (hydrated.length > 0) {
      const byId = new Map(this.ledgerEntries.map((r) => [r.id, r]))
      for (const rec of hydrated) byId.set(rec.id, rec)
      this.ledgerEntries = [...byId.values()]
        .sort((a, b) => a.ts - b.ts)
        .slice(-this.maxLedgerEntries)
      this.persistLedger()
    }
  }

  /** 移除一条台账（重投成功后 —— 已投递不再是死信）；返回是否存在并移除 */
  removeLedgerEntry(id: string): boolean {
    const before = this.ledgerEntries.length
    this.ledgerEntries = this.ledgerEntries.filter((r) => r.id !== id)
    if (this.ledgerEntries.length !== before) {
      this.persistLedger()
      return true
    }
    return false
  }

  /** 重投尝试失败：原条目计数 +1 并刷新错误/时刻（轨迹连续，不产生新条目）；返回是否存在 */
  markResubmitAttempt(id: string, error?: unknown): boolean {
    const rec = this.ledgerEntries.find((r) => r.id === id)
    if (!rec) return false
    rec.attempts += 1
    rec.ts = this.now()
    rec.error = error === undefined ? rec.error : error instanceof Error ? error.message : String(error)
    // 【inc-293】重投失败升级为永久事实(只升不降): 本次错误命中永久模式 → 标记入记,
    // 自动重投自此失去资格; 未命中不动既有标记(历史证明不被单次结果抹除)。
    if (isPermanentDeliveryError(error)) rec.permanentError = true
    this.persistLedger()
    return true
  }

  private pushLedger(rec: Omit<SendFailureRecord, 'id' | 'ts' | 'attempts'>): void {
    const entry: SendFailureRecord = { id: randomUUID(), ts: this.now(), attempts: 1, ...rec }
    this.ledgerEntries.push(entry)
    if (this.ledgerEntries.length > this.maxLedgerEntries) this.ledgerEntries.shift()
    this.persistLedger()
  }

  /** 整表快照落盘（挂接持久层时；未挂接 = 纯内存，行为与 inc-236 完全一致） */
  private persistLedger(): void {
    try {
      this.ledgerSink?.save(this.ledger())
    } catch {
      /* 持久层自身已降级；双保险不抛 */
    }
  }
}
