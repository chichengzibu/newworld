/**
 * 指标导出（纯函数）
 *
 * P1-9 指标保留/导出策略：账本只在本地保留最近 N 条（默认 2000），
 * 导出是完整快照的唯一出口。JSON 含趋势与保留元数据（窗口由调用方决定），
 * CSV 为扁平化的 run 明细（按账本时间顺序）。
 * 导出内容与账本隐私边界一致：不含提示词、截图、工具参数或原始错误文本。
 */

import type { AgentRunRecord } from './AgentRunMetrics'
import type { RunTrendRetention, RunTrendsResult } from './RunTrends'

export const EXPORT_SCHEMA_VERSION = 1
export const EXPORT_TREND_DAYS = 30

export interface MetricsExportBundle {
  exportedAt: number
  schemaVersion: number
  retention: RunTrendRetention
  trends: RunTrendsResult
  runs: AgentRunRecord[]
}

export interface MetricsExportFile {
  format: 'json' | 'csv'
  filename: string
  content: string
}

const CSV_HEADER = [
  'startedAt', 'endedAt', 'durationMs', 'runId', 'source', 'status',
  'provider', 'model', 'iterations', 'toolCallCount', 'toolFailureCount',
  'approvalRequested', 'approvalApproved', 'approvalDenied', 'approvalTimedOut',
  'promptTokens', 'completionTokens', 'totalTokens', 'costUsd', 'costStatus',
  'appliedSkills', 'errorCode', 'conversationId',
]

function csvEscape(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function isoOrEmpty(ts: number | undefined): string {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0
    ? new Date(ts).toISOString()
    : ''
}

function csvRow(run: AgentRunRecord): string {
  return [
    isoOrEmpty(run.startedAt),
    isoOrEmpty(run.endedAt),
    typeof run.durationMs === 'number' ? String(run.durationMs) : '',
    run.runId,
    run.source,
    run.status,
    run.provider ?? '',
    run.model ?? '',
    String(run.iterations),
    String(run.toolCallCount),
    String(run.toolFailureCount),
    String(run.approvalRequested),
    String(run.approvalApproved),
    String(run.approvalDenied),
    String(run.approvalTimedOut),
    String(run.promptTokens),
    String(run.completionTokens),
    String(run.totalTokens),
    String(run.costUsd),
    run.costStatus,
    run.appliedSkills.join(';'),
    run.errorCode ?? '',
    run.conversationId,
  ].map(csvEscape).join(',')
}

export function runsToCsv(runs: readonly AgentRunRecord[]): string {
  const lines = [CSV_HEADER.join(','), ...runs.map(csvRow)]
  return `${lines.join('\r\n')}\r\n`
}

function exportStamp(now: number): string {
  const d = new Date(now)
  const pad = (n: number) => `${n}`.padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export function buildMetricsExport(input: {
  runs: readonly AgentRunRecord[]
  trends: RunTrendsResult
  format?: unknown
  now?: number
}): MetricsExportFile {
  const format = input.format === 'csv' ? 'csv' : 'json'
  const now =
    typeof input.now === 'number' && Number.isFinite(input.now) && input.now > 0
      ? Math.floor(input.now)
      : Date.now()
  const stamp = exportStamp(now)
  if (format === 'csv') {
    return { format, filename: `agent-runs-${stamp}.csv`, content: runsToCsv(input.runs) }
  }
  const bundle: MetricsExportBundle = {
    exportedAt: now,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    retention: input.trends.retention,
    trends: input.trends,
    runs: [...input.runs],
  }
  return {
    format,
    filename: `agent-runs-${stamp}.json`,
    content: `${JSON.stringify(bundle, null, 2)}\n`,
  }
}
