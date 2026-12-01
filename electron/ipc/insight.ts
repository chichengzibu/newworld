/**
 * IPC 域：成本洞察（insight:*）
 *
 * 【承载】insight:setPricing / getPricing / cost:today。
 *
 * 【历史】insight:trace:start/end 曾返回假 span，零消费者，已删除。
 *   cost:today 曾经是**硬编码 0 的 stub**，现在读 CostTracker 真实数据。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { CostTracker } from '../insight/CostTracker'
import type { IpcContext } from './types'

export function registerInsightIpc(ctx: IpcContext): void {
    /**
     * 【M4-H】设置模型定价 —— 让用户能给自己用的模型配价。
     * 没有这一步,不在默认表里的模型查表落空 → 成本恒 0 却看不出原因。
     */
    ipcMain.handle('insight:setPricing', async (_, payload: { model: string; inputPer1kUsd: number; outputPer1kUsd: number }) => {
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
    ipcMain.handle('insight:getPricing', async () => {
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
    ipcMain.handle('insight:cost:today', async () => {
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
}
