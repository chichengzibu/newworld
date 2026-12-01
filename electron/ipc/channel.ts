/**
 * IPC 域：IM 通道（channel:*）
 *
 * 【承载】channel:list / health / poller-status / message-stats /
 * message-history / send / inbound-status，共 7 个。
 *
 * 【IM 真连通】list 里"去掉恒假桩"——真实并行健康检查 + 8s 截止，
 * 避免不可达端点把 UI 拖死。inbound-status 只有 4 个免公网通道有真值
 * （Telegram / Discord / Slack / RocketChat），其余如实报不可用。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { ChannelRouter } from '../channel/ChannelRouter'
import { IMMessageStore } from '../channel/IMMessageStore'
import { getInboundStatus, getTelegramPollerStatus } from '../channel/bootstrap'
import type { IpcContext } from './types'

export function registerChannelIpc(ctx: IpcContext): void {
    // ========== Channel 能力域 (W3 新增 / IM 真连通:去掉恒假桩) ==========
    ipcMain.handle('channel:list', async () => {
      try {
        const router = ChannelRouter.getInstance()
        const metas = router.listMetadata()
        // 真健康检查；并行 + 8s 截止，避免不可达端点拖死 UI
        const health = await Promise.all(
          metas.map((m) =>
            Promise.race([
              router.healthCheck(m.id),
              new Promise<{ healthy: boolean; error?: string }>((resolve) =>
                setTimeout(() => resolve({ healthy: false, error: '健康检查超时' }), 8000),
              ),
            ]),
          ),
        )
        return {
          success: true,
          data: metas.map((m, i) => ({
            id: m.id,
            name: m.displayName,
            kind: m.kind,
            enabled: m.enabled,
            healthy: health[i]?.healthy ?? false,
            ...(health[i]?.error ? { healthError: health[i].error } : {}),
          })),
        }
      } catch (error) {
        ctx.log.error('channel:list 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('channel:health', async (_, channelId: string) => {
      try {
        const health = await ChannelRouter.getInstance().healthCheck(channelId)
        return { success: true, data: { ...health, channelId } }
      } catch (error) {
        ctx.log.error('channel:health 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // IM 真连通:入站长轮询状态(状态页可观测,测试可断言)
    ipcMain.handle('channel:poller-status', () => {
      try {
        return { success: true, data: getTelegramPollerStatus() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    // P0-02 状态仪表板:今日消息统计
    ipcMain.handle('channel:message-stats', () => {
      try {
        const store = IMMessageStore.getInstance()
        const stats = store.getStats()
        return { success: true, data: stats }
      } catch (error) {
        ctx.log.error('channel:message-stats 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // P0-03 消息查看器:历史拉取
    ipcMain.handle('channel:message-history', (_, opts: { channelId?: string; limit?: number } = {}) => {
      try {
        const store = IMMessageStore.getInstance()
        const messages = store.query({ channelId: opts.channelId, limit: opts.limit ?? 50 })
        return { success: true, data: messages }
      } catch (error) {
        ctx.log.error('channel:message-history 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('channel:send', async (_, msg: { channelId: string; to: string; text?: string; replyToId?: string }) => {
      try {
        if (!msg?.channelId || !msg?.to) {
          return { success: false, error: 'channelId 和 to 必填' }
        }
        const router = ChannelRouter.getInstance()
        const result = await router.send(msg.channelId, {
          to: msg.to,
          text: msg.text || '',
        })
        if (!result.ok) {
          return { success: false, error: result.error || 'send failed' }
        }
        // 不编造 messageId：各通道 send() 未回报平台消息 id，只回真实已发送的目标
        return { success: true, data: { channelId: msg.channelId, to: msg.to } }
      } catch (error) {
        ctx.log.error('channel:send 失败', error)
        return { success: false, error: String(error) }
      }
    })

    /** 各通道入站真实状态（供 IM 管理页显示"已连通"而不是假装） */
    ipcMain.handle('channel:inbound-status', async () => {
      try {
        return { success: true, data: getInboundStatus() };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });
}
