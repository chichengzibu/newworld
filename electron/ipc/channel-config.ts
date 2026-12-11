/**
 * IPC 域：IM 平台凭据配置（channel-config:*，4 个）
 *
 * 【承载】get / save / delete / test。
 *
 * 【与 channel:* 的区别】
 *   channel-config:* = 各平台的**凭据与参数**（botToken、appKey 等）
 *   channel:*        = 运行时的**通道状态与消息**（list/health/send）
 * 前者是配置面，后者是运行面，分属不同文件是对的。
 *
 * 【安全】save 写入 IMConfigStore（加密存储），test 只做连通性探测，
 * 不回显凭据原文。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 channelConfigChannels(inc-126),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { IMConfigStore } from '../channel/IMConfigStore'
import { createChannelByKind } from '../channel/factory'
import { refreshChannels } from '../channel/bootstrap'
import { channelConfigChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerChannelConfigIpc(ctx: IpcContext): void {
    // ============ W12.B: IM 账号配置 IPC ============
    ipcMain.handle(channelConfigChannels.get, async () => {
      try {
        const list = IMConfigStore.getInstance().list()
        return { success: true, data: list }
      } catch (error) {
        ctx.log.error('channel-config:get 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(channelConfigChannels.save, async (_: any, args: { platform: string; config: any }) => {
      try {
        IMConfigStore.getInstance().set(args.platform as any, args.config)
        // 热重载:配置保存后立刻重新注册通道 / 重启入站轮询，无需重启 App
        await refreshChannels()
        return { success: true }
      } catch (error) {
        ctx.log.error('channel-config:save 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // IM 真连通:真删除(此前 UI 只是把 enabled 置 false 的假删除)
    ipcMain.handle(channelConfigChannels.delete, async (_: any, args: { platform: string }) => {
      try {
        const removed = IMConfigStore.getInstance().remove(args.platform as any)
        await refreshChannels()
        return { success: true, data: { removed } }
      } catch (error) {
        ctx.log.error('channel-config:delete 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(channelConfigChannels.test, async (_: any, args: { platform: string; config: any }) => {
      try {
        IMConfigStore.getInstance().set(args.platform as any, args.config)
        let channel: any
        try {
          channel = createChannelByKind(args.platform as any, 'test-' + Date.now())
        } catch {
          return { success: false, message: 'unknown platform', data: { message: 'unknown platform' } }
        }
        const health = await channel.healthCheck()
        const message = health.healthy
          ? `连接成功 (${health.latencyMs}ms)`
          : `连接失败: ${health.error}`
        // 顶层 message 供 UI 读取，data.message 兼容旧 UI 的 result.data?.message 写法
        return { success: health.healthy, message, error: health.healthy ? undefined : message, data: { message } }
      } catch (error) {
        const message = String(error)
        return { success: false, message, error: message, data: { message } }
      }
    })
}
