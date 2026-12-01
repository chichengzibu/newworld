/**
 * IPC 域：OpenClaw 网关（gateway:*，9 个）
 *
 * 【承载】start / stop / restart / status / auth-token / repair / logs /
 * config:get / config:set。
 *
 * 【职责】网关进程生命周期 + 鉴权令牌 + 配置读写。
 * auth-token 返回的是本机网关的访问令牌，只经 IPC 给渲染层，不进日志。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { OpenClawGateway } from '../openclaw/OpenClawGateway'
import { OpenClawServer } from '../openclaw/OpenClawServer'
import { ConfigStore } from '../core/ConfigStore'
import type { IpcContext } from './types'

export function registerGatewayIpc(ctx: IpcContext): void {
    // ========== 网关管理 ==========
    
    ipcMain.handle('gateway:start', async (_, options?: any) => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.start(options || {});
        return { success: result.success, error: result.error, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:start 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:stop', async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.stop();
        return { success: result.success };
      } catch (error) {
        ctx.log.error('gateway:stop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:restart', async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.restart();
        return { success: result.success, error: result.error, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:restart 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:status', async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        return { success: true, data: gateway.getStatus() };
      } catch (error) {
        ctx.log.error('gateway:status 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 返回 OpenClaw HTTP 鉴权 token (供外部 partner 集成使用)
    ipcMain.handle('gateway:auth-token', async () => {
      try {
        const { OpenClawServer } = await import('../openclaw/OpenClawServer');
        const server = OpenClawServer.getInstance();
        return { success: true, data: { token: server.getAuthToken() } };
      } catch (error) {
        ctx.log.error('gateway:auth-token 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:repair', async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.repair();
        return { success: result.success, error: result.error };
      } catch (error) {
        ctx.log.error('gateway:repair 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:logs', async () => {
      try {
        const gateway = OpenClawGateway.getInstance();
        return { success: true, data: gateway.getAuditLogs() };
      } catch (error) {
        ctx.log.error('gateway:logs 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:config:get', async () => {
      try {
        // v2: 改用 ConfigStore 的 gateway 字段（替代已删除的 GatewayConfig 单例）
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.get('gateway') };
      } catch (error) {
        ctx.log.error('gateway:config:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('gateway:config:set', async (_, config: any) => {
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
