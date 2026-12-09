/**
 * IPC 域：IM 消息路由规则（routing:*，3 个）
 *
 * 【承载】list / add / remove。
 * 【口径】规则按顺序匹配，先命中先生效；remove 只删规则不动历史消息。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 routingChannels(inc-122),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { IMMessageRouter } from '../channel/IMMessageRouter'
import type { RouteRule } from '../channel/ChannelTypes'
import { routingChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerRoutingIpc(ctx: IpcContext): void {
    // P0-04 路由规则 CRUD
    ipcMain.handle(routingChannels.list, () => {
      try {
        const router = IMMessageRouter.getInstance()
        return { success: true, data: router.listRules() }
      } catch (error) {
        ctx.log.error('routing:list 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(routingChannels.add, (_, rule: RouteRule) => {
      try {
        const router = IMMessageRouter.getInstance()
        router.addRule(rule)
        return { success: true }
      } catch (error) {
        ctx.log.error('routing:add 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(routingChannels.remove, (_, id: string) => {
      try {
        const router = IMMessageRouter.getInstance()
        const ok = router.removeRule(id)
        return { success: ok, data: { removed: ok } }
      } catch (error) {
        ctx.log.error('routing:remove 失败', error)
        return { success: false, error: String(error) }
      }
    })
}
