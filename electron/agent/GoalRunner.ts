/**
 * New World - GoalRunner：目标持续推进（对标 Codex 的目标/循环模式）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这一层】
 * LlmAgentBrain.run() 是**单次任务**语义：一次 run 最多 MAX_ITERATIONS(10)
 * 轮 tool 循环，够了就返回，不够也硬停（取最后 assistant 当 final）。
 * 这是对的 —— 单次 run 必须有上界，否则一个跑偏的循环能烧光配额。
 *
 * 但用户真正想要的是 Codex 那种：
 *   「给出一个目标 → AI 自己一轮轮推进 → 直到达成目标为止」
 * 差别在于**"目标达成"是一个跨 run 的判定**，不是单次 run 的 maxIter 能表达的。
 *
 * 【设计：run 之外加一层，不动 run 内部】
 *   run 内部：单批推进（≤10 轮 tool 循环），保持既有上界与预算刹车
 *   GoalRunner：串联多次 run，每批结束后判定"目标达成了吗"
 *     · 达成 → 停，返回汇总
 *     · 未达成 → 把上一批的成果 + 剩余差距写进下一批的 prompt，继续
 *     · 达到 maxBatches 或 token 预算耗尽 → 停，如实说明"未完成"
 *
 * 【为什么不改 run 的 maxIter】
 * 直接把 maxIter 从 10 调到 100 是错的：
 *   ① 单次 run 的 messages 会无限膨胀，ContextEngine 只能裁剪，信息必然丢失
 *   ② 用户无法在中途叫停"这一批"（abort 只能整个停）
 *   ③ 计量/审计的粒度从"一次任务"退化成"一次超长会话"
 * 分批推进 + 明确的批次边界，比一个超长 run 可观测得多。
 *
 * 【判定"目标达成"用什么】
 * 优先让模型自己判定（给它目标 + 本批产出），并用严格的 JSON 契约。
 * 模型不可用时**不猜**：按"未达成"处理并继续，直到批数上限 —— 因为
 * 谎称"已完成"比多做几轮更糟。
 */

import { LlmClient } from '../llm/LlmClient'
import type { LlmAgentBrain } from './LlmAgentBrain'
import { LogManager } from '../core/LogManager'
import { currentUserProfileSection } from '../hermes/UserProfile'

export interface GoalOptions {
  /** 用户给出的目标（自然语言） */
  goal: string
  /** 最多分几批推进。默认 5 批（每批内部最多 10 轮 tool 循环） */
  maxBatches?: number
  /** 全局 token 预算（跨批次累计）。缺省不限 */
  maxTotalTokens?: number
  /** 每批的迭代上限（透传给 run） */
  batchMaxIterations?: number
  /** 单批的 model/provider 覆盖（透传给 run） */
  model?: string
  provider?: 'openai' | 'openai-compatible' | 'anthropic' | 'zhipu'
  config?: NonNullable<Parameters<LlmAgentBrain['run']>[1]>['config']
  apiBaseUrl?: string
  history?: Array<{ role: string; content: string }>
  conversationId?: string
  contextKind?: 'ui' | 'im_inbound' | 'scheduler' | 'headless'
  /** 事件流（批次开始/判定/结束），供渲染层显示"第 N/M 批" */
  onEvent?: (ev: GoalEvent) => void
  /** 中止信号 */
  signal?: AbortSignal
}

export type GoalEvent =
  | { type: 'batch_start'; batch: number; maxBatches: number }
  | { type: 'batch_done'; batch: number; iterations: number; tokens: number; content: string }
  | { type: 'verdict'; batch: number; done: boolean; reason: string }
  | { type: 'goal_done'; batches: number; totalTokens: number; content: string }
  | { type: 'goal_exhausted'; batches: number; totalTokens: number; content: string; reason: string }

export interface GoalResult {
  /** 是否真的达成了目标（false = 预算/批数耗尽） */
  achieved: boolean
  /** 最终产出（最后一批的 assistant 内容） */
  content: string
  batches: number
  totalTokens: number
  totalIterations: number
  /** 未达成时的原因 */
  reason?: string
  /** 各批摘要（供 UI 展示推进过程） */
  batchSummaries: Array<{ batch: number; content: string; tokens: number }>
}

const DEFAULT_MAX_BATCHES = 5

const VERDICT_SYSTEM = [
  '你是一个目标达成判定器。给你一个目标，以及到目前为止的进展。',
  '判断目标是否已经**实质完成**（不是"有意向"或"计划好了"，而是真的做完了）。',
  '只输出 JSON：{"done": true|false, "reason": "一句话说明依据"}',
  '不要输出 markdown 代码块，不要输出其他文字。',
].join('\n')

export class GoalRunner {
  private log = LogManager.getInstance()
  private brain: LlmAgentBrain

  constructor(brain: LlmAgentBrain) {
    this.brain = brain
  }

  async run(opts: GoalOptions): Promise<GoalResult> {
    const maxBatches = Math.max(1, opts.maxBatches ?? DEFAULT_MAX_BATCHES)
    const emit = opts.onEvent ?? (() => {})

    // 用户画像 v1: 复用运行账本规则归纳作为目标模式的额外上下文
    // (与 ChatManager.dispatchToAgent 同一降级口径: 归纳失败即为空, 不阻塞主链路)
    let userProfileContext = ''
    try {
      userProfileContext = currentUserProfileSection()
    } catch (e) {
      this.log.warn('[GoalRunner] run: 用户画像归纳失败,降级为空')
    }

    let totalTokens = 0
    let totalIterations = 0
    let content = ''
    const batchSummaries: GoalResult['batchSummaries'] = []
    // 跨批累积的"已做的事"，喂给下一批，避免每批从零开始
    const progress: string[] = []

    for (let batch = 1; batch <= maxBatches; batch++) {
      if (opts.signal?.aborted) {
        return {
          achieved: false, content, batches: batch - 1, totalTokens, totalIterations,
          reason: '用户中止', batchSummaries,
        }
      }

      emit({ type: 'batch_start', batch, maxBatches })

      // 每批的 prompt：目标 + 已有进展 + 明确要求"接着做"
      const batchPrompt = this.buildBatchPrompt(opts.goal, progress, batch, maxBatches)

      let r: Awaited<ReturnType<LlmAgentBrain['run']>>
      try {
        r = await this.brain.run(batchPrompt, {
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.provider ? { provider: opts.provider } : {}),
          ...(opts.config ? { config: opts.config } : {}),
          ...(opts.apiBaseUrl ? { apiBaseUrl: opts.apiBaseUrl } : {}),
          ...(opts.batchMaxIterations ? { maxIterations: opts.batchMaxIterations } : {}),
          ...(opts.history ? { history: opts.history } : {}),
          ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
          ...(opts.contextKind ? { contextKind: opts.contextKind } : {}),
          ...(userProfileContext ? { userProfileContext } : {}),
          // 全局预算按剩余额度下发给单批，防止单批烧穿
          ...(opts.maxTotalTokens !== undefined
            ? { maxTokens: Math.max(1, opts.maxTotalTokens - totalTokens) }
            : {}),
        })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        this.log.warn(`[GoalRunner] 第 ${batch} 批执行失败`, e)
        return {
          achieved: false, content, batches: batch, totalTokens, totalIterations,
          reason: `第 ${batch} 批执行失败：${msg}`, batchSummaries,
        }
      }

      totalTokens += r.totalTokens ?? 0
      totalIterations += r.iterations ?? 0
      content = r.content || content
      batchSummaries.push({ batch, content: r.content, tokens: r.totalTokens ?? 0 })

      emit({
        type: 'batch_done', batch, iterations: r.iterations, tokens: r.totalTokens ?? 0, content: r.content,
      })

      progress.push(`第 ${batch} 批：${(r.content || '(无输出)').slice(0, 400)}`)

      // 全局预算耗尽 → 停，如实说未完成
      if (opts.maxTotalTokens !== undefined && totalTokens >= opts.maxTotalTokens) {
        return {
          achieved: false, content, batches: batch, totalTokens, totalIterations,
          reason: `token 预算耗尽（${totalTokens} ≥ ${opts.maxTotalTokens}）`,
          batchSummaries,
        }
      }

      // 判定目标是否达成
      const verdict = await this.verify(
        opts.goal,
        progress,
        opts.provider,
        opts.model,
        opts.config,
      )
      emit({ type: 'verdict', batch, done: verdict.done, reason: verdict.reason })

      if (verdict.done) {
        emit({ type: 'goal_done', batches: batch, totalTokens, content })
        return { achieved: true, content, batches: batch, totalTokens, totalIterations, batchSummaries }
      }

      // 未达成但不是最后一批 → 继续
      progress.push(`判定未达成：${verdict.reason}`)
    }

    const reason = `已达最大批数 ${maxBatches}，目标未确认完成`
    emit({ type: 'goal_exhausted', batches: maxBatches, totalTokens, content, reason })
    return {
      achieved: false, content, batches: maxBatches, totalTokens, totalIterations,
      reason, batchSummaries,
    }
  }

  private buildBatchPrompt(goal: string, progress: string[], batch: number, maxBatches: number): string {
    if (batch === 1) {
      return [
        `【目标】${goal}`,
        '',
        '这是一个需要持续推进的目标。请开始动手，尽可能推进；',
        '如果一次做不完，做到你能做到的最远处，并说明还差什么。',
      ].join('\n')
    }
    return [
      `【目标】${goal}`,
      '',
      `【已有进展】`,
      ...progress.map((p) => `- ${p}`),
      '',
      `这是第 ${batch}/${maxBatches} 批。请接着上面的进展继续推进目标，`,
      '不要重复已经完成的部分。完成后说明还差什么（如果还差的话）。',
    ].join('\n')
  }

  /**
   * 让模型判定目标是否达成；模型不可用时不猜（按未达成处理）。
   *
   * 【v4.9 修】必须用**会话选中的 provider/model**，不能走 LlmClient 的全局默认。
   * 此前这里裸调 complete() → 走全局 provider → 用户配的是会话级 provider 时，
   * 判定请求打到空配置上，永远返回"未达成" → /goal 白跑满 maxBatches 才停。
   * e2e 里表现得尤其明显：mock provider 明明可用，结论却是"未达成"。
   */
  private async verify(
    goal: string,
    progress: string[],
    provider?: GoalOptions['provider'],
    model?: string,
    config?: GoalOptions['config'],
  ): Promise<{ done: boolean; reason: string }> {
    try {
      const llm = LlmClient.getInstance()
      const res = await llm.complete(
        [
          `【目标】${goal}`,
          '',
          `【目前为止的产出】`,
          ...progress.map((p) => `- ${p}`),
        ].join('\n'),
        {
          system: VERDICT_SYSTEM,
          maxTokens: 120,
          temperature: 0,
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(config ? { config } : {}),
        },
      )
      if (!res.ok || !res.content.trim()) {
        return { done: false, reason: '判定模型无响应，按未达成继续' }
      }
      const parsed = this.parseVerdict(res.content)
      if (parsed) return parsed
      return { done: false, reason: '判定输出无法解析，按未达成继续' }
    } catch (e) {
      this.log.warn('[GoalRunner] 判定失败，按未达成继续', e)
      return { done: false, reason: '判定异常，按未达成继续' }
    }
  }

  private parseVerdict(raw: string): { done: boolean; reason: string } | null {
    let s = raw.trim()
    if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
    const m = s.match(/\{[\s\S]*\}/)
    if (!m) return null
    try {
      const obj = JSON.parse(m[0])
      if (typeof obj?.done !== 'boolean') return null
      return { done: obj.done, reason: String(obj.reason ?? '') }
    } catch {
      return null
    }
  }
}
