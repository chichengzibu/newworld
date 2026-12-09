/**
 * IPC 域：成本洞察（insight:*）
 *
 * 【承载】insight:setPricing / getPricing / cost:today / agent-runs；
 *   P1-9 观测看板追加 agent-runs:trends / agent-runs:anomalies / export，
 *   P1 失败归因追加 agent-runs:attribution；
 *   P1-9 趋势告警追加 alerts:view / alerts:config；
 *   P1-9 多维下钻追加 agent-runs:breakdown；
 *   用户画像 v2 追加 agent-runs:user-profile（看板可见性）。
 *
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 insightChannels,
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 *
 * 【历史】insight:trace:start/end 曾返回假 span，零消费者，已删除。
 *   cost:today 曾经是**硬编码 0 的 stub**，现在读 CostTracker 真实数据。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { insightChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerInsightIpc(ctx: IpcContext): void {
    /**
     * 【M4-H】设置模型定价 —— 让用户能给自己用的模型配价。
     * 没有这一步,不在默认表里的模型查表落空 → 成本恒 0 却看不出原因。
     */
    ipcMain.handle(insightChannels.setPricing, async (_, payload: { model: string; inputPer1kUsd: number; outputPer1kUsd: number }) => {
      try {
        const { CostTracker } = await import('../insight/CostTracker');
        const model = String(payload?.model ?? '').trim();
        if (!model) return { success: false, error: '模型名不能为空' };
        const inputPer1kUsd = Number(payload?.inputPer1kUsd);
        const outputPer1kUsd = Number(payload?.outputPer1kUsd);
        if (!Number.isFinite(inputPer1kUsd) || !Number.isFinite(outputPer1kUsd) || inputPer1kUsd < 0 || outputPer1kUsd < 0) {
          return { success: false, error: '单价必须是非负数(每 1k token 的美元价)' };
        }
        const tracker = CostTracker.getInstance();
        tracker.setPricing(model, { inputPer1kUsd, outputPer1kUsd });
        return { success: true, data: { model, inputPer1kUsd, outputPer1kUsd } };
      } catch (error) {
        ctx.log.error('insight:setPricing 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /** 列出已知定价(默认表 + 用户自定义) */
    ipcMain.handle(insightChannels.getPricing, async () => {
      try {
        const { CostTracker } = await import('../insight/CostTracker');
        return { success: true, data: CostTracker.getInstance().listPricing() };
      } catch (error) {
        ctx.log.error('insight:getPricing 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M3-E】今日成本 —— 此前是**硬编码 0 的 stub**。
     *
     * 【为什么这是个真问题】
     * CostTracker 一直在真实记账(agent 路径 + AgentBrain 都调 recordUsage),
     * 而这个唯一的读出口返回 `{totalCostUsd: 0, totalTokens: 0, stub: true}` ——
     * 也就是说:数据在,接口在,唯独读出来是假的。
     * 用户看到"今天花了 $0.0000",会以为没花钱 —— 而钱已经花了。
     * 假数据比没数据更危险。
     *
     * 现改为读 CostTracker 的真实汇总,并把分项与按模型分布一并给出
     * (分项能区分"提示词长"还是"回答长";按模型分布依赖 M3-E 修好的真实模型名)。
     */
    ipcMain.handle(insightChannels.costToday, async () => {
      try {
        const { CostTracker } = await import('../insight/CostTracker');
        const tracker = CostTracker.getInstance();
        const today = tracker.getTodayCost();
        return {
          success: true,
          data: {
            totalCostUsd: today.totalCostUsd,
            totalTokens: today.totalInputTokens + today.totalOutputTokens,
            totalInputTokens: today.totalInputTokens,
            totalOutputTokens: today.totalOutputTokens,
            byModel: today.byModel,
            recent: tracker.getRecentUsage(20),
            stub: false,
          },
        };
      } catch (error) {
        ctx.log.error('insight:cost:today 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * Local agent-run health report. It intentionally exposes aggregates and
     * bounded recent records only; prompts and tool arguments are never stored.
     */
    ipcMain.handle(insightChannels.agentRuns, async (_, payload?: { limit?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        const requested = Number(payload?.limit);
        const limit = Number.isFinite(requested)
          ? Math.max(1, Math.min(200, Math.floor(requested)))
          : 20;
        return {
          success: true,
          data: AgentRunMetrics.getInstance().getReport(limit),
        };
      } catch (error) {
        ctx.log.error('insight:agent-runs 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 观测看板】趋势聚合：按天分桶、周期对比与保留元数据。
     * days 钳制到 1-30（默认 14）；分桶按本地日界，与用户的“一天”口径一致。
     */
    ipcMain.handle(insightChannels.agentRunsTrends, async (_, payload?: { days?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().getTrends(payload?.days) };
      } catch (error) {
        ctx.log.error('insight:agent-runs:trends 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 多维下钻】按维度（model/source/skill/toolCategory/hour）分桶聚合，
     * 与趋势同窗口（本地日界，默认 14 天）；top 截断与 distinctCount 如实标注，
     * 维度分桶是相关性视图，不做因果宣传。
     */
    ipcMain.handle(insightChannels.agentRunsBreakdown, async (_, payload?: { dimension?: string; days?: number; top?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().getBreakdown(payload ?? {}) };
      } catch (error) {
        ctx.log.error('insight:agent-runs:breakdown 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-6 预算预测 v1】按模型聚合账本样本的每 run 成本/token 证据：
     * 与趋势/下钻同窗口口径；样本低于门槛的模型不产出条目，排除计数如实上报；
     * 仅展示参考，不参与模型选型。
     */
    ipcMain.handle(insightChannels.budgetForecast, async (_, payload?: { days?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().getBudgetForecast(payload ?? {}) };
      } catch (error) {
        ctx.log.error('insight:agent-runs:budget-forecast 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【inc-88 路由证据 v1】按 provider 配置 id 聚合账本终态 run 的成功率/时长/成本证据：
     * 与趋势/预算预测同窗口口径；样本低于门槛的 provider 不产出条目，排除计数如实上报；
     * v1 仅数据层证据，不参与模型选型。
     * 【inc-92】模型级证据下钻：同一账本按 (provider 配置 id, model) 聚合，作为附加
     * models 字段返回；既有 entries 口径不变，不新增 IPC 通道。
     */
    ipcMain.handle(insightChannels.routingEvidence, async (_, payload?: { days?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        const metrics = AgentRunMetrics.getInstance();
        const providerEvidence = metrics.getRoutingEvidence(payload ?? {});
        const models = metrics.getRoutingEvidenceModels(payload ?? {});
        return { success: true, data: { ...providerEvidence, models } };
      } catch (error) {
        ctx.log.error('insight:agent-runs:routing-evidence 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 观测看板】异常下钻：failed / cancelled / incomplete / unpriced / all，
     * 有界列表（最新在前）；total 为不受 limit 截断的命中总数。
     */
    ipcMain.handle(insightChannels.agentRunsAnomalies, async (_, payload?: { filter?: string; limit?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().listAnomalies(payload?.filter, payload?.limit) };
      } catch (error) {
        ctx.log.error('insight:agent-runs:anomalies 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 观测看板】指标导出：JSON 全量快照（含 30 天趋势）或 CSV run 明细，
     * 由渲染层触发下载；内容与账本隐私边界一致（无提示词/截图/工具参数）。
     */
    ipcMain.handle(insightChannels.export, async (_, payload?: { format?: 'json' | 'csv'; days?: number }) => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().exportMetrics(payload?.format, payload?.days) };
      } catch (error) {
        ctx.log.error('insight:export 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1 失败归因】对失败 run 按账本信号（errorCode、工具失败、审批计数）
     * 做规则化主归因；输出相关性证据与限制说明，不做因果宣传。
     */
    ipcMain.handle(insightChannels.attribution, async () => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        return { success: true, data: AgentRunMetrics.getInstance().getFailureAttribution() };
      } catch (error) {
        ctx.log.error('insight:agent-runs:attribution 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【用户画像 v2 可见性】观测看板展示运行账本归纳的统计画像。
     * 只读派生(账本即唯一真源, 无独立存储); minRuns 随数据下发,
     * 渲染层按同一门槛如实标注"样本不足", 不把少量样本当画像。
     */
    ipcMain.handle(insightChannels.userProfile, async () => {
      try {
        const { AgentRunMetrics } = await import('../insight/AgentRunMetrics');
        const { buildUserProfileStats, USER_PROFILE_MIN_RUNS, USER_PROFILE_SAMPLE_LIMIT } = await import('../hermes/UserProfile');
        const runs = AgentRunMetrics.getInstance().listRecent(USER_PROFILE_SAMPLE_LIMIT);
        return { success: true, data: { stats: buildUserProfileStats(runs), minRuns: USER_PROFILE_MIN_RUNS } };
      } catch (error) {
        ctx.log.error('insight:agent-runs:user-profile 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 趋势告警】看板视图：先强制评估一轮（保证视图新鲜），再返回
     * 规则开关、最近告警、本轮抑制清单与限制说明。评估失败不阻塞视图。
     */
    ipcMain.handle(insightChannels.alertsView, async () => {
      try {
        const { TrendAlertMonitor } = await import('../insight/TrendAlertMonitor');
        const view = await TrendAlertMonitor.getInstance().evaluateNow();
        return { success: true, data: view };
      } catch (error) {
        ctx.log.error('insight:alerts:view 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【P1-9 趋势告警】开关配置：单规则启停或系统通知总开关；
     * 非法入参由 setConfig 抛错，这里统一转成 {success:false,error}。
     */
    ipcMain.handle(insightChannels.alertsConfig, async (_, payload?: { ruleId?: string; enabled?: boolean; notificationsEnabled?: boolean; thresholds?: unknown }) => {
      try {
        const { TrendAlertMonitor } = await import('../insight/TrendAlertMonitor');
        return { success: true, data: TrendAlertMonitor.getInstance().setConfig(payload ?? {}) };
      } catch (error) {
        ctx.log.error('insight:alerts:config 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
