/**
 * 失败归因分析（纯函数）
 *
 * P1「失败归因」缺口的规则化补齐：从 AgentRunMetrics 账本已保存的信号
 * （errorCode、工具失败计数、审批计数）推断失败 run 的主要归因类别。
 * 这是相关性证据而不是因果证明——原始错误文本出于隐私边界不入库，
 * 端点级失败（网络/5xx/限流）因此无法与一般 run 错误区分，此限制
 * 随结果一起输出，不做超出证据的宣传。
 *
 * 主类别按固定优先级从命中信号中选出（具体信号优先于泛化信号）：
 * checkpoint > fail-closed > approval > tool > exception > run-error > unknown。
 */

import type { AgentRunRecord } from './AgentRunMetrics'

export type FailureAttributionCategory =
  | 'checkpoint'
  | 'fail-closed'
  | 'approval'
  | 'tool'
  | 'exception'
  | 'run-error'
  | 'unknown'

export interface FailureAttributionBucket {
  category: FailureAttributionCategory
  count: number
  /** 占失败样本的比例；totalFailures 为 0 时 undefined */
  rate?: number
  /** 有界样本 runId（最多 5 条，便于与异常下钻对照） */
  samples: string[]
}

export interface FailureAttributionResult {
  /** 失败 run 总数（status === 'failed'） */
  totalFailures: number
  /** 命中至少一个信号、归入非 unknown 类别的 run 数 */
  attributed: number
  /** 按 count 降序；count 相同按类别名稳定排序 */
  buckets: FailureAttributionBucket[]
  limitations: string[]
}

const FAIL_CLOSED_CODES = new Set(['agent_fail_closed', 'agent_stub'])
const CHECKPOINT_CODE = 'CHECKPOINT_RECOVERY_BLOCKED'
const EXCEPTION_CODE = 'agent_exception'
const MAX_SAMPLES_PER_BUCKET = 5

const ATTRIBUTION_LIMITATIONS = [
  '基于账本已保存信号（errorCode、工具失败、审批计数）的规则归因，是相关性证据而非因果证明。',
  '原始错误文本不入库（隐私边界），端点级失败（网络/5xx/限流）无法与一般 run 错误区分。',
  '一个 run 可能命中多个信号，主类别按固定优先级输出，全部命中信号保留在明细中。',
]

interface RunSignals {
  category: FailureAttributionCategory
  run: AgentRunRecord
}

function collectSignals(run: AgentRunRecord): FailureAttributionCategory {
  const code = typeof run.errorCode === 'string' ? run.errorCode : ''
  if (code === CHECKPOINT_CODE) return 'checkpoint'
  if (FAIL_CLOSED_CODES.has(code)) return 'fail-closed'
  if (run.approvalDenied > 0 || run.approvalTimedOut > 0) return 'approval'
  if (run.toolFailureCount > 0) return 'tool'
  if (code === EXCEPTION_CODE) return 'exception'
  if (code) return 'run-error'
  return 'unknown'
}

export function attributeFailures(runs: readonly AgentRunRecord[]): FailureAttributionResult {
  const failed = runs.filter((run) => run.status === 'failed')
  const byCategory = new Map<FailureAttributionCategory, RunSignals[]>()
  let attributed = 0

  for (const run of failed) {
    const category = collectSignals(run)
    if (category !== 'unknown') attributed += 1
    const list = byCategory.get(category) ?? []
    list.push({ category, run })
    byCategory.set(category, list)
  }

  const buckets: FailureAttributionBucket[] = [...byCategory.entries()]
    .map(([category, list]) => ({
      category,
      count: list.length,
      ...(failed.length > 0 ? { rate: list.length / failed.length } : {}),
      samples: list.slice(0, MAX_SAMPLES_PER_BUCKET).map((entry) => entry.run.runId),
    }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))

  return {
    totalFailures: failed.length,
    attributed,
    buckets,
    limitations: [...ATTRIBUTION_LIMITATIONS],
  }
}
