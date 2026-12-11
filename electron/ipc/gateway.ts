/**
 * IPC 域：OpenClaw 网关（gateway:*，9 个）
 *
 * 【承载】start / stop / restart / status / auth-token / logs /
 * config:get / config:set。
 *
 * 【职责】网关进程生命周期 + 鉴权令牌 + 配置读写。
 * auth-token 返回的是本机网关的访问令牌，只经 IPC 给渲染层，不进日志。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 gatewayChannels(inc-123),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { OpenClawGateway } from '../openclaw/OpenClawGateway'
import { OpenClawServer } from '../openclaw/OpenClawServer'
import { ConfigStore } from '../core/ConfigStore'
import { gatewayChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerGatewayIpc(ctx: IpcContext): void {
    // ========== 网关管理 ==========

    ipcMain.handle(gatewayChannels.start, async (_, options?: any) => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.start(options || {});
        return { success: result.success, error: result.error, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:start 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.stop, async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.stop();
        return { success: result.success };
      } catch (error) {
        ctx.log.error('gateway:stop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.restart, async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.restart();
        return { success: result.success, error: result.error, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:restart 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.status, async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        return { success: true, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:status 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 返回 OpenClaw HTTP 鉴权 token (供外部 partner 集成使用)
    ipcMain.handle(gatewayChannels.authToken, async () => {
      try {
        const server = OpenClawServer.getInstance();
        return { success: true, data: { token: server.getAuthToken() } };
      } catch (error) {
        ctx.log.error('gateway:auth-token 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.logs, async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        return { success: true, data: gateway.getAuditLogs() };
      } catch (error) {
        ctx.log.error('gateway:logs 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.configGet, async () => {
      try {
        // v2: 改用 ConfigStore 的 gateway 字段（替代已删除的 GatewayConfig 单例）
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.get('gateway') };
      } catch (error) {
        ctx.log.error('gateway:config:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(gatewayChannels.configSet, async (_, config: any) => {
      try {
        // v2: 改用 ConfigStore 的 gateway 字段（替代已删除的 GatewayConfig 单例）
        const configStore = ConfigStore.getInstance();
        const current = configStore.get('gateway') ?? {};
        configStore.set('gateway', { ...current, ...config });
        return { success: true };
      } catch (error) {
        ctx.log.error('gateway:config:set 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
