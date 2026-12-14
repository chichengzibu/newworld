/**
 * New World - channel / AttachAutoRetry (inc-330 附件投递自动重试窗)
 * ═══════════════════════════════════════════════════════════════
 * 投递失败附件的自动重试调度(openclaw publication-retry 纪律融合等价):
 *  - 指数退避: delay(n) = min(maxDelay, initial * 2^(n-1)) * (0.8 + 0.2*random), 初始 2s, 每attempt 上限 5 分钟;
 *  - 可重试判定: resubmit kind 为 upload-failed / upload-partial 才续排; resubmitted 与终态 kind(not-found /
 *    nothing-to-resubmit / no-upload-surface)即停 —— 诚实终止, 不无限重试;
 *  - in-flight 互斥: 同一条目在排期内/执行中不重复排期(openclaw running/rerun 纪律等价);
 *  - 已被取代感知: 存在 sourceId 指向本条目且全部成功的重投入账 → 不再自动重试(手动重投成功后自动让位);
 *  - 定时器 unref: 不阻止进程退出(openclaw timer.unref 纪律等价)。
 *  - 持久化恢复(inc-331): resume() 让启动时 5 分钟窗内的持久化失败条目重新入自动重试窗
 *    (openclaw 运行通道重启后继续重试死信纪律等价; 超窗不再自动重试 —— 如实声明)。
 *  - 窗长可配置(inc-333): resolveMaxDelayMs 注入动态窗长(openclaw longer if configured 语义等价),
 *    非法/缺位诚实归一到默认 5 分钟。
 *  - 参数族可配置(inc-334): resolveInitialDelayMs / resolveMaxAttempts 动态注入(初始延迟与尝试上限),
 *    与窗长同族同归一纪律。
 *
 * 【如实声明】openclaw 以 outcome.retryable 区分可重试/拒绝; 本方上传结果无 retryable 标志,
 * 以 attempt 上限(ATTACH_RETRY_MAX_ATTEMPTS=5)诚实收口, 避免对永久性失败(如文件已删)无限重试;
 * attempt 计数以台账血缘条目为单源跨重启累计(inc-336: 自动/手动共享同一尝试预算)。
 */

import type { AttachResubmitResult } from './AttachDelivery'
import type { AttachDeliveryLedgerEntry } from './AttachDeliveryLedger'

/** 首次重试延迟(ms; openclaw PUBLICATION_RETRY_INITIAL_MS 等价) */
export const ATTACH_RETRY_INITIAL_MS = 2_000

/** 单次重试延迟上限(ms; openclaw PUBLICATION_RETRY_MAX_MS 等价, 即默认 5 分钟重试窗) */
export const ATTACH_RETRY_MAX_MS = 5 * 60_000

/** 单条目自动重试尝试上限(本方无 retryable 标志的诚实收口, 见文件头声明) */
export const ATTACH_RETRY_MAX_ATTEMPTS = 5

/** 【inc-333】默认重试窗(分钟; openclaw retries within 5 minutes by default 等价) */
export const ATTACH_RETRY_DEFAULT_WINDOW_MINUTES = 5

/** 【inc-333】窗长归一化上界(分钟; 24 小时封顶防误配置成长期空转) */
export const ATTACH_RETRY_WINDOW_MAX_MINUTES = 1440

/**
 * 【inc-333】窗长诚实归一: 仅接受 1..1440 的整数分钟;
 * 缺位/非法/非整数一律回落默认 5 分钟(openclaw longer if configured 语义,
 * 归一不抛错 —— 配置面异常不停调度)。
 */
export function normalizeAttachRetryWindowMinutes(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= ATTACH_RETRY_WINDOW_MAX_MINUTES) {
    return raw
  }
  return ATTACH_RETRY_DEFAULT_WINDOW_MINUTES
}

/** 【inc-334】默认初始延迟(秒; 与 ATTACH_RETRY_INITIAL_MS=2000 同值) */
export const ATTACH_RETRY_DEFAULT_INITIAL_SECONDS = 2

/** 【inc-334】初始延迟可配置上界(秒; 5 分钟封顶防误配置) */
export const ATTACH_RETRY_INITIAL_MAX_SECONDS = 300

/** 【inc-334】尝试上限可配置上界(次; 50 封顶防误配置成长期空转) */
export const ATTACH_RETRY_ATTEMPT_CAP_MAX = 50

/** 【inc-334】初始延迟诚实归一: 仅接受 1..300 整数秒, 其余回落默认 2 秒 */
export function normalizeAttachRetryInitialSeconds(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= ATTACH_RETRY_INITIAL_MAX_SECONDS) {
    return raw
  }
  return ATTACH_RETRY_DEFAULT_INITIAL_SECONDS
}

/** 【inc-334】尝试上限诚实归一: 仅接受 1..50 整数次, 其余回落默认 5 次 */
export function normalizeAttachRetryAttemptCap(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= ATTACH_RETRY_ATTEMPT_CAP_MAX) {
    return raw
  }
  return ATTACH_RETRY_MAX_ATTEMPTS
}

/** 自动重试可续排的 kind(其余 kind 终态即停) */
const RETRYABLE_KINDS: readonly AttachResubmitResult['kind'][] = ['upload-failed', 'upload-partial']

/** 自动重试选项(依赖注入; 单测以假随机与台账替身驱动) */
export interface AttachAutoRetryOptions {
  resubmit: (id: string) => Promise<AttachResubmitResult>
  getEntry: (id: string) => AttachDeliveryLedgerEntry | undefined
  listEntries: () => AttachDeliveryLedgerEntry[]
  initialDelayMs?: number
  maxDelayMs?: number
  random?: () => number
  /** 【inc-333】动态窗长解析(优先于 maxDelayMs; 非法/缺位回落常量 —— ConfigStore 配置面注入) */
  resolveMaxDelayMs?: () => number
  /** 【inc-334】动态初始延迟解析(优先于 initialDelayMs; 非法/缺位回落常量) */
  resolveInitialDelayMs?: () => number
  /** 【inc-334】动态尝试上限解析(非法/缺位回落 ATTACH_RETRY_MAX_ATTEMPTS) */
  resolveMaxAttempts?: () => number
  /** 【inc-335】通道级启用判定(缺位 = 全启用; 返回 false 的通道不排期 —— 通道开关/全局开关归一在此消费) */
  resolveEnabled?: (channelKind: string) => boolean
}

/** 自动重试调度器句柄 */
export interface AttachAutoRetry {
  /** 台账入账条目考虑自动重试(失败条目排期; 全成功/缺位/已排期/已被取代则跳过) */
  consider: (id: string) => void
  /** 清空全部排期与在途标记(stop 后不再触发) */
  stop: () => void
  /** 当前排期中/执行中的条目数(观测面) */
  pending: () => number
  /** 【inc-331】持久化恢复 —— 窗内(now-atMs ≤ maxDelayMs)失败条目重新入自动重试窗, 返回排期数 */
  resume: (entries: readonly AttachDeliveryLedgerEntry[], now?: number) => number
  /** 【inc-332】观测面 —— 当前调度快照(id/attempt/下次重试时刻/在途) */
  status: () => AttachAutoRetryStatusView[]
}

/** 【inc-332】自动重试调度状态视图(与 registry AttachRetryStatusView 同构; openclaw nextRetryAt 可观测纪律等价) */
export interface AttachAutoRetryStatusView {
  id: string
  attempt: number
  running: boolean
  nextRetryAt?: number
}

interface RetryState {
  attempt: number
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  nextRetryAt?: number
}

/** 创建附件自动重试调度器(openclaw createPublicationRetry 退避/互斥/unref 纪律等价) */
export function createAttachAutoRetry(opts: AttachAutoRetryOptions): AttachAutoRetry {
  const initial = opts.initialDelayMs ?? ATTACH_RETRY_INITIAL_MS
  const max = opts.maxDelayMs ?? ATTACH_RETRY_MAX_MS
  const random = opts.random ?? Math.random

  // 【inc-333】窗长动态解析 —— 每次排期/恢复取最新配置值; 非法/缺位回落常量(诚实归一)
  const maxNow = (): number => {
    const v = opts.resolveMaxDelayMs?.()
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : max
  }

  // 【inc-334】初始延迟与尝试上限动态解析 —— 同族同归一纪律(非法/缺位回落常量)
  const initialNow = (): number => {
    const v = opts.resolveInitialDelayMs?.()
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : initial
  }

  const attemptCapNow = (): number => {
    const v = opts.resolveMaxAttempts?.()
    return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : ATTACH_RETRY_MAX_ATTEMPTS
  }
  const states = new Map<string, RetryState>()

  // 退避公式与 openclaw delayFor 同构: 指数增长封顶后叠加 ±20% 抖动(防同步风暴)
  const delayFor = (attempt: number): number => {
    const base = Math.min(maxNow(), initialNow() * 2 ** (attempt - 1))
    return Math.round(base * (0.8 + 0.2 * random()))
  }

  // 已被取代感知: 存在指向本源条目且逐路径全部成功的血缘入账 → 手动/先前重投已成功
  const superseded = (id: string): boolean =>
    opts.listEntries().some(
      (e) => e.sourceId === id && e.outcomes.length > 0 && e.outcomes.every((o) => o.ok),
    )

  const arm = (id: string, state: RetryState): void => {
    const delay = delayFor(state.attempt)
    state.nextRetryAt = Date.now() + delay
    state.timer = setTimeout(() => {
      state.timer = null
      state.nextRetryAt = undefined
      void fire(id, state)
    }, delay)
    // 不阻止进程退出(openclaw timer.unref 纪律等价)
    ;(state.timer as { unref?: () => void }).unref?.()
  }

  const fire = async (id: string, state: RetryState): Promise<void> => {
    if (state.running) return
    state.running = true
    try {
      const result = await opts.resubmit(id)
      state.running = false
      const retryable = RETRYABLE_KINDS.includes(result.kind)
      if (retryable && state.attempt < attemptCapNow()) {
        // 保留 states 占位(互斥): 重投入账事件回环触发的 consider 命中占位即跳过
        state.attempt += 1
        arm(id, state)
      } else {
        states.delete(id)
      }
    } catch {
      // 调度器自身异常非致命: 诚实清占位, 不重试链
      states.delete(id)
    }
  }

  const considerEntry = (id: string): void => {
    const key = typeof id === 'string' ? id.trim() : ''
    if (!key) return
    if (states.has(key)) return // in-flight 互斥(openclaw running 纪律等价)
    const entry = opts.getEntry(key)
    if (!entry) return
    if (entry.outcomes.every((o) => o.ok)) return // 全成功无需重试
    // 【inc-335】通道级开关判定 —— 解析器缺位 = 全启用(向后兼容); false 诚实不排期
    if (opts.resolveEnabled && !opts.resolveEnabled(entry.channelKind)) return
    // 【inc-336】attempt 跨重启累计 —— 血缘条目为计数单源: sourceId 指向本源条目的
    // 入账数 = 已消耗尝试数(自动/手动重投共享同一预算; openclaw 死信 attempts 持久累计等价)。
    const prior = opts.listEntries().reduce((n, e) => (e.sourceId === key ? n + 1 : n), 0)
    if (prior >= attemptCapNow()) return // 尝试预算已耗尽, 诚实不再排期
    if (superseded(key)) return // 已被血缘成功的重投取代
    const state: RetryState = { attempt: prior + 1, timer: null, running: false }
    states.set(key, state)
    arm(key, state)
  }

  return {
    consider(id: string): void {
      considerEntry(id)
    },
    stop(): void {
      for (const state of states.values()) {
        if (state.timer) clearTimeout(state.timer)
      }
      states.clear()
    },
    pending(): number {
      return states.size
    },
    resume(entries: readonly AttachDeliveryLedgerEntry[], now?: number): number {
      const t = typeof now === 'number' ? now : Date.now()
      let scheduled = 0
      for (const e of entries) {
        // 超窗诚实跳过: 启动恢复只覆盖默认 5 分钟重试窗(openclaw 语义等价)
        if (t - e.atMs > maxNow()) continue
        if (e.outcomes.every((o) => o.ok)) continue
        const before = states.size
        considerEntry(e.id)
        if (states.size > before) scheduled += 1
      }
      return scheduled
    },
    status(): AttachAutoRetryStatusView[] {
      return [...states.entries()].map(([id, st]) => ({
        id,
        attempt: st.attempt,
        running: st.running,
        ...(st.nextRetryAt !== undefined ? { nextRetryAt: st.nextRetryAt } : {}),
      }))
    },
  }
}
