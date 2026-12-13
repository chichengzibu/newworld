/**
 * New World - Channel / FailureNoticeGuard (inc-263)
 *
 * 失败通知治理: 用户可见失败回执(生成失败 / 发送失败诚实回执)的去重 + 冷却 + 阈值门控。
 *
 * 对标取证(openclaw 三族融合, 取证与调研见 docs/release 调研文档 inc-263):
 *   - sent-thread-cache.ts failure-notice 族: 指纹 = failureText.trim().replace(/\s+/gu, " "),
 *     scope 键(线程/通道)记录最后送达指纹, 同指纹在窗内抑制重复送达;
 *     MAX_FAILURE_NOTICES = 1000 有界; 健康回合 clear(complete()) 使下一次失败可再通知。
 *   - telegram-error-policy.ts: scope → messageKey → expiresAt 两级 map, 冷却窗内同消息抑制,
 *     访问时剪除过期项, scope 数 > 100 全局剪除。
 *   - cron/service/failure-alerts.ts: after 阈值(连续失败达 N 才通知, 缺省 1),
 *     cooldown 持久化于 job state 使重启不刷屏(本项目内存态, 偏离如实声明)。
 *
 * 偏离(如实声明):
 *   - openclaw cron 冷却持久化跨重启; 本模块经 FailureNoticeGovernanceStore(inc-264)快照持久化 —— 存储引擎偏离如实声明(persistedJson 版本化原子写 vs 原生状态库, inc-262/inc-239 同族); 失败禁用纪律为 openclaw disablePersistentStore 等价;
 *   - inc-266 同失败长提醒窗已关闭: openclaw failure-alerts 同因静默窗 = max(SAME_FAILURE_REMINDER_MS 24h,
 *     cooldownMs)(同失败至多每日提醒一次, a fix that did not work is noticed without hourly noise);
 *     本模块 record() 实现同一公式, cooldownMs 上限自 24h 提至 7 天(openclaw clampNonNegativeInt 无上界)
 *     使配置在 24h 地板之上仍有意义;
 *   - scope 键 = channelId + 会话(to) + 线程(threadId 可选); openclaw accountId/teamId 层
 *     本项目无对应物(单账号通道)。
 *
 * 【inc-268】每会话覆盖(openclaw telegram errorPolicy 层叠纪律等价): failureNoticeGovernance.overrides 为
 * 「会话 → 覆盖项」映射, 解析级联 = 精确会话键 > '*' 会话通配 > 通道级字段 > 缺省值(字段级级联, ?? nullish 安全);
 * 取证(活体实取): openclaw extensions/telegram error-policy.ts resolveTelegramErrorPolicy(topic > group > account >
 * 'always' 字段级联, cooldown 为固定常量 DEFAULT_ERROR_COOLDOWN_MS 不可每群配 —— 与 inc261 归档逐字节一致,
 * 上游改名 telegram-error-policy.ts → error-policy.ts 如实记录) + group-config-helpers.ts
 * resolveTelegramScopedGroupConfig(群组级 [chatId, '*'] 整条目选取 + 话题级 { ...default, ...exact } 字段合并)
 * + feishu policy.ts resolveFeishuGroupConfig(精确 → 大小写不敏感回落 → '*')。
 * 偏离如实声明: v1 会话级; 话题级覆盖已于 inc-272 闭合(openclaw topics 字段合并纪律等价 ——
 * resolveTelegramScopedGroupConfig { ...wildcard, ...exact } 逐字段合并 + resolveTelegramErrorPolicy topic > group 级联),
 * 键仅精确匹配不做大小写不敏感回落(provider 原生 ID, 避免歧义碰撞), 有界 100 条目/键长 200, 原型链键拒收; 账户层本项目无对应物(单账号通道, inc-263 已声明)。
 * 消费方: InboundBridge 生成失败 / 发送失败回执路径; 策略面经 IMConfig.failureNoticeGovernance。
 */

import { FAILURE_RECEIPT_TRACE_ERROR_MAX } from './FailureNoticeGovernanceStore'
import type { FailureNoticeGovernanceStore, FailureNoticeGovernanceEntry } from './FailureNoticeGovernanceStore'
import { failureNoticeSignature } from './FailureCauseClassifier'

/** 失败通知策略模式(openclaw telegram errorPolicy 三值等价):
 *   always = 照常通知(指纹去重 + 冷却窗); once = 每 scope 窗内至多一条; silent = 永不通知(事件照常发布)。 */
export type FailureNoticePolicyMode = 'always' | 'once' | 'silent'

/** 【inc-268】每会话覆盖项(openclaw telegram groups 精确/'*' 层级选取纪律等价) —— 字段级联:
 * 覆盖字段 ?? 通道级字段 ?? 缺省; 键 = 会话目标(to), '*' = 会话通配回落。 */
export interface FailureNoticeGovernanceOverride {
  policy?: FailureNoticePolicyMode
  cooldownMs?: number
  afterFailures?: number
  /** 【inc-272】话题级覆盖(openclaw resolveTelegramScopedGroupConfig topics 等价): 键 = 线程 ID(trim 非空且 ≤ maxKeyLength,
   * 原型链键拒收), '*' = 话题通配; 解析按字段合并 { ...wildcard, ...exact }(exact 逐字段优先), 合并后话题字段 > 会话条目字段 > 通道级 > 缺省;
   * 话题条目仅收三个治理字段 —— 嵌套 topics 由归一器剥离(无更深层); 有界 maxTopicsPerEntry 条目。 */
  topics?: Record<string, FailureNoticeGovernanceOverride>
}

export interface FailureNoticeGovernancePolicy {
  policy?: FailureNoticePolicyMode
  /** 同 scope + 同指纹静默窗下限 ms(实际窗 = max(24h, 本值), inc-266; 缺省 3_600_000 = 1h) */
  cooldownMs?: number
  /** 连续失败达此次数才通知(缺省 1 = 即通知, openclaw after 等价) */
  afterFailures?: number
  /** 【inc-268】每会话覆盖(openclaw telegram errorPolicy 层叠等价, 群组级 + '*' 通配): 键 = 会话目标(to,
   * trim 非空且 ≤ 200, 原型链键拒收), 值 = 覆盖项(三字段与通道级同一校验器); 解析级联见
   * resolveFailureNoticeGovernanceFor。有界 100 条目。【inc-272】覆盖项可携带 topics 子表(话题级覆盖,
   * openclaw topics 字段合并纪律等价, 有界 maxTopicsPerEntry 条目)。 */
  overrides?: Record<string, FailureNoticeGovernanceOverride>
}

export interface ResolvedFailureNoticeGovernance {
  mode: FailureNoticePolicyMode
  cooldownMs: number
  afterFailures: number
}

/** 配置边界(openclaw telegram cooldown 4h / failure-alerts 1h 之间取可配域 0..7d; 阈值 1..100 与
 * inc-261 failureThreshold 同界): 有界纪律, 非法值归一时逐项丢弃。
 * inc-266: cooldownMs 上限自 24h 提至 7 天 —— 同因静默窗 = max(SAME_FAILURE_REMINDER_MS, cooldownMs),
 * openclaw clampNonNegativeInt 无上界; 提上限使该配置在 24h 地板之上仍有意义。 */
export const FAILURE_NOTICE_BOUNDS = {
  cooldownMs: { min: 0, max: 604_800_000 },
  afterFailures: { min: 1, max: 100 },
  /** 【inc-268】每会话覆盖有界(配置面有界纪律): 条目上限 100(超限按插入序保留前 100, 其余丢弃),
   * 键长上限 200(会话 ID 量级充足; 非法键逐项丢弃)。
   * 【inc-272】话题子表有界: 每会话条目 topics 上限 50 条(同一键纪律, 超限按插入序截断)。 */
  overrides: { maxEntries: 100, maxKeyLength: 200, maxTopicsPerEntry: 50 },
} as const

/** inc-266: openclaw SAME_FAILURE_REMINDER_MS 等价 —— 同一未解决失败至多每 24h 提醒一次;
 * 同因静默窗取本值与 cooldownMs 的较大者, 防未修复失败每小时噪音(openclaw 注释原文口径)。 */
export const SAME_FAILURE_REMINDER_MS = 24 * 60 * 60_000

const DEFAULT_MODE: FailureNoticePolicyMode = 'always'
const DEFAULT_COOLDOWN_MS = 3_600_000
const DEFAULT_AFTER_FAILURES = 1
/** scope 上限(openclaw MAX_FAILURE_NOTICES = 1000 有界纪律等价; 超限逐出最早插入的 scope) */
const MAX_SCOPES = 1000

/** inc-265: 指纹归一纯函数移入 FailureCauseClassifier(签名分类家族);
 * 此处重导出保持既有导入路径不变。 */
export { normalizeFailureFingerprint } from './FailureCauseClassifier'

/** scope 键: channelId + 会话(+ 线程); openclaw accountId:teamId:channelId:thread|channel 族等价。 */
export function makeFailureNoticeScopeKey(channelId: string, to: string, threadId?: string): string {
  const base = `${channelId}|${to}`
  return threadId ? `${base}|thread|${threadId}` : base
}

/** 【inc-268】三治理字段共用校验(通道级与每会话覆盖项同一校验器 —— 有界纪律单点): policy 仅三值收,
 * cooldownMs/afterFailures 整数 + 界内收; 非法字段逐项丢弃。 */
function pickGovernanceFields(rec: Record<string, unknown>): FailureNoticeGovernanceOverride {
  const out: FailureNoticeGovernanceOverride = {}
  const p = rec.policy
  if (p === 'always' || p === 'once' || p === 'silent') out.policy = p
  const cd = rec.cooldownMs
  if (
    typeof cd === 'number' && Number.isInteger(cd) &&
    cd >= FAILURE_NOTICE_BOUNDS.cooldownMs.min && cd <= FAILURE_NOTICE_BOUNDS.cooldownMs.max
  ) {
    out.cooldownMs = cd
  }
  const af = rec.afterFailures
  if (
    typeof af === 'number' && Number.isInteger(af) &&
    af >= FAILURE_NOTICE_BOUNDS.afterFailures.min && af <= FAILURE_NOTICE_BOUNDS.afterFailures.max
  ) {
    out.afterFailures = af
  }
  return out
}

/** 配置归一 —— 非法字段逐项丢弃回落缺省(inc-261 normalizeSendGovernance 纪律等价);
 * 全部非法/非对象 → undefined(= 跟随缺省)。纯函数无 IO, 配置读侧与 UI 侧共用。
 * 【inc-268】overrides 逐项归一: 键 trim 非空且 ≤ maxKeyLength(原型链键 __proto__/constructor/prototype 拒收 ——
 * 配置为用户可写面, 防御性丢弃), 值同一校验器, 全字段非法条目丢弃, 有效条目按插入序至多 maxEntries。
 * 【inc-272】覆盖项可携带 topics 子表(话题级覆盖): coerceOverrideMap 同一键纪律归一(有界 maxTopicsPerEntry 条目),
 * 话题层 withTopics = false —— 话题条目仅收三个治理字段, 嵌套 topics 被剥离(无更深层)。 */
function coerceOverrideMap(
  raw: unknown,
  maxEntries: number,
  withTopics: boolean,
): Record<string, FailureNoticeGovernanceOverride> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entries: Record<string, FailureNoticeGovernanceOverride> = {}
  let count = 0
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (count >= maxEntries) break
    const key = rawKey.trim()
    if (!key || key.length > FAILURE_NOTICE_BOUNDS.overrides.maxKeyLength) continue
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (rawVal === null || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue
    const recVal = rawVal as Record<string, unknown>
    const entry = pickGovernanceFields(recVal)
    if (withTopics) {
      const topics = coerceOverrideMap(recVal.topics, FAILURE_NOTICE_BOUNDS.overrides.maxTopicsPerEntry, false)
      if (topics) entry.topics = topics
    }
    if (
      entry.policy === undefined && entry.cooldownMs === undefined &&
      entry.afterFailures === undefined && entry.topics === undefined
    ) continue
    entries[key] = entry
    count += 1
  }
  return count > 0 ? entries : undefined
}

export function normalizeFailureNoticeGovernance(raw: unknown): FailureNoticeGovernancePolicy | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const out: FailureNoticeGovernancePolicy = pickGovernanceFields(rec)
  const ov = coerceOverrideMap(rec.overrides, FAILURE_NOTICE_BOUNDS.overrides.maxEntries, true)
  if (ov) out.overrides = ov
  return out.policy === undefined && out.cooldownMs === undefined && out.afterFailures === undefined && out.overrides === undefined
    ? undefined
    : out
}

/** 解析(归一 + 填缺省) —— 通道级单一入口; 非法/缺位字段回落 always / 1h / 1。
 * 【inc-268】不消费 overrides(通道级视图); 每会话级联见 resolveFailureNoticeGovernanceFor。 */
export function resolveFailureNoticeGovernance(raw: unknown): ResolvedFailureNoticeGovernance {
  const p = normalizeFailureNoticeGovernance(raw)
  return {
    mode: p?.policy ?? DEFAULT_MODE,
    cooldownMs: p?.cooldownMs ?? DEFAULT_COOLDOWN_MS,
    afterFailures: p?.afterFailures ?? DEFAULT_AFTER_FAILURES,
  }
}

/** 【inc-268】每会话解析(openclaw resolveTelegramErrorPolicy 字段级联 + resolveTelegramScopedGroupConfig
 * 群组级 [chatId, '*'] 选取纪律等价): 级联 = 精确会话键 > '*' 会话通配 > 通道级字段 > 缺省值。
 * ?? nullish 安全 —— cooldownMs 0 为合法值不得穿底回落; 无覆盖命中时等价 resolveFailureNoticeGovernance。
 * 【inc-272】话题级覆盖(openclaw resolveTelegramScopedGroupConfig topics + resolveTelegramErrorPolicy topic > group
 * 级联等价): 传入 threadId 且命中会话条目携带 topics 子表时 —— topicConfig = 逐字段合并 { ...topics['*'],
 * ...topics[threadId] }(exact 逐字段优先), 级联变为话题合并字段 > 会话条目字段 > 通道级字段 > 缺省值;
 * threadId 缺位或条目无 topics → 行为与 inc-268 完全一致(向后兼容)。 */
export function resolveFailureNoticeGovernanceFor(
  raw: unknown,
  to: string,
  threadId?: string,
): ResolvedFailureNoticeGovernance {
  const p = normalizeFailureNoticeGovernance(raw)
  let entry: FailureNoticeGovernanceOverride | undefined
  if (p?.overrides) {
    const key = to.trim()
    if (key && Object.hasOwn(p.overrides, key)) entry = p.overrides[key]
    else if (Object.hasOwn(p.overrides, '*')) entry = p.overrides['*']
  }
  let topic: FailureNoticeGovernanceOverride | undefined
  const tid = threadId?.trim()
  if (tid && entry?.topics) {
    const wildcard = Object.hasOwn(entry.topics, '*') ? entry.topics['*'] : undefined
    const exact = Object.hasOwn(entry.topics, tid) ? entry.topics[tid] : undefined
    topic = wildcard && exact ? { ...wildcard, ...exact } : (exact ?? wildcard)
  }
  return {
    mode: topic?.policy ?? entry?.policy ?? p?.policy ?? DEFAULT_MODE,
    cooldownMs: topic?.cooldownMs ?? entry?.cooldownMs ?? p?.cooldownMs ?? DEFAULT_COOLDOWN_MS,
    afterFailures: topic?.afterFailures ?? entry?.afterFailures ?? p?.afterFailures ?? DEFAULT_AFTER_FAILURES,
  }
}

export interface FailureNoticeDecision {
  notify: boolean
  /** 抑制原因(仅 notify = false 时有值): silent / below-threshold / same-fingerprint / once-window */
  reason?: 'silent' | 'below-threshold' | 'same-fingerprint' | 'once-window'
}

/** inc-265: fingerprints 字段存的是通知签名(cause:<类别> 或 text:<归一指纹>)—— 字段名保持史试口径(持久化 schema 兼容)。 */
interface FailureScopeState {
  fingerprints: Map<string, number>
  consecutiveFailures: number
  /** inc-267: 回执未送达追踪(最近一次未送达失败回执; record 送达成功/reset 恢复清除)。 */
  receiptTrace?: { atMs: number; error: string }
}

/**
 * FailureNoticeGuard: scope → (指纹 → 冷却截止 + 连续失败计数) 状态机。
 * 内存真源 + 可选快照持久化(inc-264 FailureNoticeGovernanceStore, 未挂接 = 纯内存); 时钟可注入(测试确定性); 决策与记录分离 ——
 * shouldNotify 纯读, record 仅在回执真正送达后调用(openclaw recordDelivered 纪律)。
 */
/** inc-264: 缺省持久化存储引导(bootstrap 挂接; 未挂接 = 纯内存, v1 行为不变)。 */
let attachedGovernanceStore: FailureNoticeGovernanceStore | null = null

/** inc-264: 挂接缺省持久化存储(openclaw cron job state 持久化等价 —— 冷却窗与连续失败计数跨重启保留)。 */
export function attachFailureNoticeGovernanceStore(store: FailureNoticeGovernanceStore): void {
  attachedGovernanceStore = store
}

/** inc-264: 解除挂接(测试隔离 / 关闭用; 不清磁盘文件本身)。 */
export function detachFailureNoticeGovernanceStore(): void {
  attachedGovernanceStore = null
}

export class FailureNoticeGuard {
  private readonly scopes = new Map<string, FailureScopeState>()
  private readonly now: () => number
  private readonly store: FailureNoticeGovernanceStore | null

  constructor(opts: { now?: () => number; store?: FailureNoticeGovernanceStore } = {}) {
    this.now = opts.now ?? (() => Date.now())
    this.store = opts.store ?? attachedGovernanceStore
    if (this.store) this.hydrate()
  }
  /** 计一次失败(无论是否通知); 返回该 scope 当前连续失败计数。 */
  noteFailure(scopeKey: string): number {
    const st = this.scopes.get(scopeKey) ?? { fingerprints: new Map(), consecutiveFailures: 0 }
    this.scopes.set(scopeKey, st)
    st.consecutiveFailures += 1
    this.pruneExpired(st)
    this.evictOverflow()
    this.persist()
    return st.consecutiveFailures
  }

  /** 本次失败是否应通知? 纯决策(不写状态); 送达后由 record 落冷却窗。 */
  shouldNotify(scopeKey: string, fingerprintRaw: string, gov: ResolvedFailureNoticeGovernance): FailureNoticeDecision {
    if (gov.mode === 'silent') return { notify: false, reason: 'silent' }
    const st = this.scopes.get(scopeKey)
    if (st && st.consecutiveFailures < gov.afterFailures) return { notify: false, reason: 'below-threshold' }
    const signature = failureNoticeSignature(fingerprintRaw)
    if (!signature) return { notify: true }
    const expiresAt = st?.fingerprints.get(signature)
    if (gov.mode === 'always' && expiresAt !== undefined && expiresAt > this.now()) {
      return { notify: false, reason: 'same-fingerprint' }
    }
    if (gov.mode === 'once' && st) {
      this.pruneExpired(st)
      if (st.fingerprints.size > 0) return { notify: false, reason: 'once-window' }
    }
    return { notify: true }
  }

  /** 记录一次已送达通知: 臂静默窗(openclaw recordSlackThreadFailureNotice / telegram set expiry 等价; inc-265 签名分类后入窗)。
   * inc-266: 窗长 = max(SAME_FAILURE_REMINDER_MS, cooldownMs) —— 同失败至多每 24h 提醒一次(openclaw 字面公式)。 */
  record(scopeKey: string, fingerprintRaw: string, gov: ResolvedFailureNoticeGovernance): void {
    const signature = failureNoticeSignature(fingerprintRaw)
    if (!signature) return
    const st: FailureScopeState = this.scopes.get(scopeKey) ?? { fingerprints: new Map(), consecutiveFailures: 0 }
    this.scopes.set(scopeKey, st)
    this.pruneExpired(st)
    st.fingerprints.set(signature, this.now() + Math.max(SAME_FAILURE_REMINDER_MS, gov.cooldownMs))
    // inc-267: 送达成功清除未送达追踪(openclaw delivered 状态推进等价)。
    if (st.receiptTrace) delete st.receiptTrace
    this.evictOverflow()
    this.persist()
  }

  /** inc-267: 记录一次回执未送达(openclaw lastFailureNotificationDelivery* 追踪等价) —— 未送达事实持久可见,
   *  送达成功由 record 清除, 健康恢复由 reset 清除; 指纹不 record → 同因下次失败再通知(隐式重试语义不变)。 */
  markReceiptUndelivered(scopeKey: string, errorText: string): void {
    const st: FailureScopeState = this.scopes.get(scopeKey) ?? { fingerprints: new Map(), consecutiveFailures: 0 }
    this.scopes.set(scopeKey, st)
    const error = errorText.trim().slice(0, FAILURE_RECEIPT_TRACE_ERROR_MAX)
    st.receiptTrace = { atMs: this.now(), error: error || 'unknown' }
    this.evictOverflow()
    this.persist()
  }

  /** inc-267: 当前未送达回执追踪快照(IPC 可见面; openclaw failureNotificationDeliveryFromJobState 读投影等价)。 */
  receiptTraces(): Array<{ scopeKey: string; atMs: number; error: string }> {
    const out: Array<{ scopeKey: string; atMs: number; error: string }> = []
    for (const [scopeKey, st] of this.scopes) {
      if (st.receiptTrace) out.push({ scopeKey, atMs: st.receiptTrace.atMs, error: st.receiptTrace.error })
    }
    return out
  }

  /** 恢复重置: 健康回复清除该 scope 状态, 下一次失败可再通知(openclaw complete()/recovery 等价)。 */
  reset(scopeKey: string): void {
    if (this.scopes.delete(scopeKey)) this.persist()
  }

  scopeCount(): number {
    return this.scopes.size
  }

  /** 测试隔离: 清空全部状态。 */
  clearAllForTest(): void {
    this.scopes.clear()
  }

  /** inc-264: 水合 —— 自持久存储载入治理状态(过期指纹已由 store.load 剪除; 磁盘数据已形状校验)。 */
  private hydrate(): void {
    if (!this.store) return
    for (const entry of this.store.load(this.now())) {
      const st: FailureScopeState = {
        fingerprints: new Map(entry.fingerprints.map((f) => [f.fingerprint, f.expiresAt])),
        consecutiveFailures: entry.consecutiveFailures,
      }
      if (entry.receiptTrace) st.receiptTrace = { ...entry.receiptTrace }
      this.scopes.set(entry.scopeKey, st)
    }
  }

  /** inc-264: 整表快照落盘(状态变更操作实际生效时调用; 存储失败非致命 —— store 内失败禁用纪律)。 */
  private persist(): void {
    if (!this.store) return
    const entries: FailureNoticeGovernanceEntry[] = []
    for (const [scopeKey, st] of this.scopes) {
      entries.push({
        scopeKey,
        fingerprints: [...st.fingerprints].map(([fingerprint, expiresAt]) => ({ fingerprint, expiresAt })),
        consecutiveFailures: st.consecutiveFailures,
        ...(st.receiptTrace ? { receiptTrace: { ...st.receiptTrace } } : {}),
      })
    }
    this.store.save(entries)
  }

  private pruneExpired(st: FailureScopeState): void {
    const now = this.now()
    for (const [key, expiresAt] of st.fingerprints) {
      if (expiresAt <= now) st.fingerprints.delete(key)
    }
  }

  private evictOverflow(): void {
    while (this.scopes.size > MAX_SCOPES) {
      const oldest = this.scopes.keys().next()
      if (oldest.done) break
      this.scopes.delete(oldest.value)
    }
  }
}
