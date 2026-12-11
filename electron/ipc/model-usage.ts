/**
 * IPC 域：模型评分与用量统计（model:*，6 个）
 *
 * 【承载】rate / list-ratings（评分）、get-stats / usage-record /
 * usage-top / usage-total（用量统计）。
 *
 * 【与 models:*（复数）的区别】
 *   models:* = 模型**配置**管理（增删改查），在 ipc/models.ts
 *   model:*  = 模型**评分与用量**（只读统计 + 打分），本文件
 * 两者名字只差一个 s，职责完全不同 —— 千万别合并。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 modelChannels(inc-127),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ModelRatingManager } from '../models/ModelRatingManager'
import { ModelUsageTracker } from '../models/ModelUsageTracker'
import { modelChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerModelUsageIpc(ctx: IpcContext): void {
    // P1-08 模型社区评分
    ipcMain.handle(modelChannels.rate, (_, args: any) => {
      try {
        const mgr = ModelRatingManager.getInstance()
        const rating = mgr.rate(args)
        return { success: true, data: rating }
      } catch (error) {
        ctx.log.error('model:rate 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(modelChannels.listRatings, (_, opts: { modelId?: string } = {}) => {
      try {
        const mgr = ModelRatingManager.getInstance()
        const list = opts.modelId ? mgr.listForModel(opts.modelId) : mgr.listAll()
        return { success: true, data: list }
      } catch (error) {
        ctx.log.error('model:list-ratings 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(modelChannels.getStats, () => {
      try {
        const mgr = ModelRatingManager.getInstance()
        return { success: true, data: mgr.getStats() }
      } catch (error) {
        ctx.log.error('model:get-stats 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // P2-02 模型使用量排行
    ipcMain.handle(modelChannels.usageRecord, (_, args: { modelId: string; provider: string; tokens: number; cost: number }) => {
      try {
        const tracker = ModelUsageTracker.getInstance()
        tracker.record(args.modelId, args.provider, args.tokens, args.cost)
        return { success: true }
      } catch (error) {
        ctx.log.error('model:usage-record 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(modelChannels.usageTop, (_, opts: { n?: number; sortBy?: 'tokens' | 'cost' | 'calls' } = {}) => {
      try {
        const tracker = ModelUsageTracker.getInstance()
        return { success: true, data: tracker.getTop(opts.n ?? 10, opts.sortBy ?? 'tokens') }
      } catch (error) {
        ctx.log.error('model:usage-top 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(modelChannels.usageTotal, () => {
      try {
        const tracker = ModelUsageTracker.getInstance()
        return { success: true, data: tracker.getTotal() }
      } catch (error) {
        ctx.log.error('model:usage-total 失败', error)
        return { success: false, error: String(error) }
      }
    })
}
