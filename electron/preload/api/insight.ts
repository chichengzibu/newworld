/**
 * Insight 能力域（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcResponse } from '../types';

// ========== Insight 能力域 (W3 新增) ==========
// traceStart/traceEnd 的假 span 方法已删除（零消费者）；成本/定价是真实实现，保留：
export const insight = {
    /**
     * 【M3-E】今日成本 —— 此前 handler 是**硬编码 0 的 stub**,
     * 而 CostTracker 一直在真实记账。现返回真数据。
     */
    costToday: (): Promise<IpcResponse<{
      totalCostUsd: number
      totalTokens: number
      totalInputTokens: number
      totalOutputTokens: number
      byModel: Record<string, number>
      recent: any[]
      stub: boolean
    }>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_COST_TODAY),

    /** 【M4-H】已知定价(默认表 + 用户自定义) */
    getPricing: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_GET_PRICING),

    /** 【M4-H】给自己用的模型配单价(每 1k token 的美元价) */
    setPricing: (payload: { model: string; inputPer1kUsd: number; outputPer1kUsd: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_SET_PRICING, payload),

    /** 真实 Agent 运行账本与聚合指标(只读、无提示词/工具参数) */
    agentRuns: (limit = 20): Promise<IpcResponse<{
      summary: Record<string, unknown>
      recent: Array<Record<string, unknown>>
      persistence: Record<string, unknown> | null
    }>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS, { limit }),

    /** 【P1-9】趋势聚合：按天分桶 + 周期对比 + 保留元数据 */
    agentRunsTrends: (days?: number): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_TRENDS, { days }),

    /** 【P1-9】异常下钻：failed/cancelled/incomplete/unpriced/all，有界列表 */
    agentRunsAnomalies: (payload?: { filter?: string; limit?: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_ANOMALIES, payload ?? {}),

    /** 【P1-9】多维下钻：按维度分桶聚合（与趋势同窗口，top 截断如实标注） */
    agentRunsBreakdown: (payload?: { dimension?: string; days?: number; top?: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_BREAKDOWN, payload ?? {}),

    /** 【P1-6】预算预测：按模型聚合账本样本的每 run 成本/token 证据（仅展示，不参与选型） */
    agentRunsBudgetForecast: (payload?: { days?: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_BUDGET_FORECAST, payload ?? {}),

    /** 【inc-88】路由证据：按 provider 配置 id 聚合账本终态 run 的成功率/时长/成本证据（v1 仅数据层，不参与选型） */
    agentRunsRoutingEvidence: (payload?: { days?: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_ROUTING_EVIDENCE, payload ?? {}),

    /** 【P1-9】指标导出：JSON 快照或 CSV 明细，渲染层触发下载 */
    exportMetrics: (payload?: { format?: 'json' | 'csv'; days?: number }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_EXPORT, payload ?? {}),

    /** 【P1】失败归因：失败 run 的规则化主归因类别（相关性证据） */
    agentRunsAttribution: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_ATTRIBUTION),

    /** 【用户画像 v2/v3】账本归纳的统计画像(只读派生); minRuns 为归纳门槛 */
    userProfile: (): Promise<IpcResponse<{
      stats: {
        totalRuns: number
        decidedRuns: number
        successRuns: number
        successRate: number | null
        avgDurationMs: number | null
        periodStart: number | null
        periodEnd: number | null
        topModels: Array<{ provider: string; model: string; uses: number }>
        topSkills: Array<{ name: string; uses: number }>
        topHours: Array<{ hour: number; runs: number }>
        topTools: Array<{ name: string; calls: number; failures: number }>
        approvalStats: { requested: number; approved: number; denied: number; timedOut: number } | null
        topErrorCodes: Array<{ errorCode: string; runs: number }>
        avgIterations: number | null
      }
      minRuns: number
    }>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_AGENT_RUNS_USER_PROFILE),

    /** 【P1-9】趋势告警视图：规则开关 + 最近告警 + 抑制清单 + 限制说明 */
    alertsView: (): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_ALERTS_VIEW),

    /** 【P1-9】趋势告警配置：单规则启停或系统通知总开关 */
    alertsConfig: (payload: { ruleId?: string; enabled?: boolean; notificationsEnabled?: boolean; thresholds?: unknown }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.INSIGHT_ALERTS_CONFIG, payload),
};
