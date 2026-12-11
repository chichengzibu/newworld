/**
 * 记忆策展调度器（Memory Curator Scheduler）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个文件】
 * HermesAdapter.curate() 早就实现了完整的策展逻辑：
 *   ① 遗忘：importance < 10 且超 30 天 → 删
 *   ② 晋升：conversation 层 importance ≥ 70 → 晋升 experience 层
 *   ③ 压缩：重写 MEMORY.md 快照（去重 + 截断）
 *
 * 但 **没有任何地方调用它**。等于引擎装好了，钥匙没插。
 * 结果：记忆只增不减，全部堆在 conversation 层。用三个月后，
 * 召回再准也只是一堆没整理的原始流水 —— 召回精度被"垃圾进料"拖垮。
 *
 * 对比 Hermes Agent（Nous Research）：它每 2 小时自动跑一次 memory nudge，
 * 把短期信号摘要后晋升为长期记忆。差距不在算法，在**有没有定时触发**。
 *
 * 【演化阶段（长期记忆闭环 v2 接线）】
 * HermesAdapter.evolve()（词面归并 + 语义归并 + 强化）此前在生产是零调用 ——
 * 与本文件头描述的 curate「引擎装好钥匙没插」是同一种病。现在策展成功后
 * 顺势驱动演化：演化为增量阶段，失败只记日志，不计入策展退避、不改变本轮 ran。
 *
 * 【触发策略：不是简单定时器】
 * 纯 setInterval 有两个问题：
 *   · 用户没在用的时候也跑，纯浪费（可能是 LLM 调用）
 *   · 固定间隔撞上用户正在对话时，会和主流程抢资源
 *
 * 所以用「空闲触发 + 最小间隔」：
 *   · 每 tick 检查一次（默认 5 分钟）
 *   · 只有距上次用户活动超过 idleMs（默认 10 分钟）才真正执行
 *   · 距上次策展不足 minIntervalMs（默认 2 小时）则跳过
 *
 * 【失败处理】
 * curate 失败**绝不能影响主流程**。它调 LLM 蒸馏，网络抖动、
 * 额度用尽都可能失败。失败只记日志 + 下个 tick 重试，不抛给调用方。
 */

import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import type { HermesAdapter } from './HermesAdapter'

export interface CuratorOptions {
  /** 检查间隔（ms），默认 5 分钟 */
  tickMs?: number
  /** 用户空闲多久后才执行（ms），默认 10 分钟 */
  idleMs?: number
  /** 两次策展之间的最小间隔（ms），默认 2 小时 */
  minIntervalMs?: number
  /** 注入时钟，便于测试 */
  now?: () => number
}

export interface CuratorRunReport {
  ran: boolean
  reason: string
  removed?: number
  promoted?: number
  /** 使用反馈修正：importance 被上调的记忆条数（长期记忆闭环 v1） */
  boosted?: number
  /** 使用反馈修正：陈旧低分记忆被缓降的条数 */
  cooled?: number
  /** 演化阶段（v2 接线）：归并/强化改动的记忆条数 */
  evolved?: number
  /** 演化阶段（v2）：其中语义归并的条数 */
  semanticMerged?: number
  /** 反思合成阶段（v2 接线, inc-207）：话题数与合成条数；未触发或失败时缺省 */
  reflection?: { topics: number; synthesized: number }
  /** 图谱抽取阶段（inc-209）：新增实体与新增关系数；未触发或失败时缺省 */
  graph?: { entities: number; relations: number }
  /** 社区摘要阶段（inc-210）：新摘要社区数与跳过数；未触发或失败时缺省 */
  community?: { summaries: number; skipped: number }
  durationMs?: number
}

const DEFAULTS: Required<Omit<CuratorOptions, 'now'>> = {
  tickMs: 5 * 60 * 1000,
  idleMs: 10 * 60 * 1000,
  minIntervalMs: 2 * 60 * 60 * 1000,
}

export class MemoryCuratorScheduler {
  private log = LogManager.getInstance()
  private timer: NodeJS.Timeout | null = null

  private opts: Required<Omit<CuratorOptions, 'now'>>
  private now: () => number

  /** 上次用户活动时间（由 noteActivity 更新） */
  private lastActivityAt: number
  /** 上次策展完成时间 */
  private lastCuratedAt = 0
  /** 防止重入：上一轮还没跑完就不要再进 */
  private running = false
  /** 连续失败次数，用于退避 */
  private consecutiveFailures = 0

  constructor(
    private adapter: Pick<HermesAdapter, 'curate'> & Partial<Pick<HermesAdapter, 'evolve' | 'reflect' | 'buildEntityGraph' | 'buildCommunitySummaries'>>,
    options: CuratorOptions = {},
  ) {
    const { now, ...rest } = options
    this.opts = { ...DEFAULTS, ...rest }
    this.now = now ?? (() => Date.now())
    this.lastActivityAt = this.now()
  }

  /** 记录用户活动 —— 由 ChatManager 在每条消息前后调用 */
  noteActivity(): void {
    this.lastActivityAt = this.now()
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick()
    }, this.opts.tickMs)
    // 定时器不应阻止进程退出
    if (typeof this.timer.unref === 'function') this.timer.unref()
    this.log.info('[MemoryCurator] 调度器已启动', {
      tickMs: this.opts.tickMs,
      idleMs: this.opts.idleMs,
      minIntervalMs: this.opts.minIntervalMs,
    })
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
      this.log.info('[MemoryCurator] 调度器已停止')
    }
  }

  /**
   * 单次检查。返回是否真的执行了策展 —— 测试直接调它，
   * 不需要等真实定时器。
   */
  async tick(): Promise<CuratorRunReport> {
    if (this.running) {
      return { ran: false, reason: '上一轮仍在执行' }
    }

    const t = this.now()
    const idleFor = t - this.lastActivityAt
    if (idleFor < this.opts.idleMs) {
      return { ran: false, reason: `用户活跃中（空闲 ${Math.round(idleFor / 1000)}s）` }
    }

    // 失败退避：连续失败后拉长间隔，避免死循环打 API
    const backoff = this.consecutiveFailures > 0
      ? Math.min(this.opts.minIntervalMs * Math.pow(2, this.consecutiveFailures - 1), 24 * 3600 * 1000)
      : 0
    const sinceLast = t - this.lastCuratedAt
    const required = this.opts.minIntervalMs + backoff
    if (sinceLast < required) {
      return {
        ran: false,
        reason: `距上次策展 ${Math.round(sinceLast / 60000)}min，未到间隔 ${Math.round(required / 60000)}min`,
      }
    }

    this.running = true
    const startedAt = this.now()
    try {
      const report = await this.adapter.curate()

      // 演化阶段（v2 接线）：词面/语义归并 + 强化。增量阶段 —— 失败只记日志，
      // 不计入策展退避（curate 已成功），不改变本轮 ran。
      let evolved: number | undefined
      let semanticMerged: number | undefined
      if (typeof this.adapter.evolve === 'function') {
        try {
          const evolution = await this.adapter.evolve()
          evolved = evolution.mutated
          semanticMerged = evolution.semanticMerged
        } catch (e) {
          this.log.warn('[MemoryCurator] 演化失败（不影响本轮策展结果）', { error: String(e) })
        }
      }

      // 反思合成阶段（v2 接线, inc-207, Generative Agents）：增量阶段 ——
      // 失败只记日志, 不计入策展退避, 不改变本轮 ran。
      let reflection: { topics: number; synthesized: number } | undefined
      if (typeof this.adapter.reflect === 'function') {
        try {
          const reflectionReport = await this.adapter.reflect()
          if (reflectionReport.ran) reflection = { topics: reflectionReport.topics, synthesized: reflectionReport.synthesized }
        } catch (e) {
          this.log.warn('[MemoryCurator] 反思合成失败（不影响本轮策展结果）', { error: String(e) })
        }
      }
      // 图谱抽取阶段（inc-209, Graphiti 式）：增量阶段 ——
      // 失败只记日志，不计入策展退避，不改变本轮 ran。
      let graph: { entities: number; relations: number } | undefined
      if (typeof this.adapter.buildEntityGraph === 'function') {
        try {
          const graphReport = await this.adapter.buildEntityGraph()
          if (graphReport.ran) graph = { entities: graphReport.entities, relations: graphReport.relations }
        } catch (e) {
          this.log.warn('[MemoryCurator] 图谱抽取失败（不影响本轮策展结果）', { error: String(e) })
        }
      }

      // 社区摘要阶段（inc-210, GraphRAG 式）：增量阶段 ——
      // 失败只记日志，不计入策展退避，不改变本轮 ran。
      let community: { summaries: number; skipped: number } | undefined
      if (typeof this.adapter.buildCommunitySummaries === 'function') {
        try {
          const communityReport = await this.adapter.buildCommunitySummaries()
          if (communityReport.ran) community = { summaries: communityReport.summarized, skipped: communityReport.skipped }
        } catch (e) {
          this.log.warn('[MemoryCurator] 社区摘要失败（不影响本轮策展结果）', { error: String(e) })
        }
      }

      this.lastCuratedAt = this.now()
      this.consecutiveFailures = 0
      const durationMs = this.lastCuratedAt - startedAt

      this.log.info('[MemoryCurator] 策展完成', {
        removed: report.removed,
        promoted: report.promoted,
        boosted: report.boosted,
        cooled: report.cooled,
        evolved,
        semanticMerged,
        reflection,
        graph,
        community,
        durationMs,
      })
      void EventBus.getInstance().publish(
        'memory:curated',
        { removed: report.removed, promoted: report.promoted, boosted: report.boosted, cooled: report.cooled, evolved, semanticMerged, reflection, graph, community, durationMs },
        'MemoryCuratorScheduler',
      )

      return {
        ran: true,
        reason: 'ok',
        removed: report.removed,
        promoted: report.promoted,
        boosted: report.boosted,
        cooled: report.cooled,
        evolved,
        semanticMerged,
        reflection,
        graph,
        community,
        durationMs,
      }
    } catch (e) {
      this.consecutiveFailures += 1
      // 失败不更新 lastCuratedAt 的话会每 tick 重试；更新它 + 退避更温和
      this.lastCuratedAt = this.now()
      this.log.warn('[MemoryCurator] 策展失败，将退避后重试', {
        error: String(e),
        consecutiveFailures: this.consecutiveFailures,
      })
      return { ran: false, reason: `策展失败：${String(e)}` }
    } finally {
      this.running = false
    }
  }

  /** 测试与诊断用：当前内部状态 */
  getState(): {
    running: boolean
    lastCuratedAt: number
    consecutiveFailures: number
    idleForMs: number
  } {
    return {
      running: this.running,
      lastCuratedAt: this.lastCuratedAt,
      consecutiveFailures: this.consecutiveFailures,
      idleForMs: this.now() - this.lastActivityAt,
    }
  }
}
