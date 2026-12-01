/**
 * IPC 域：应用信息 + 通用配置读写
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 承载 app:version 与 config:get / config:set / config:getAll。
 *
 * 【注意】config:* 是**通用键值**通道（不等于设置页的各个专用域）。
 * 设置页的 models / permissions / llm-config 等另有专用 handler，
 * 不要把它们混进来 —— 那些有各自的校验与副作用。
 */

import { ipcMain, app } from 'electron'
import { ConfigStore } from '../core/ConfigStore'
import type { IpcContext } from './types'

export function registerAppConfigIpc(ctx: IpcContext): void {
    // ========== 应用信息 ==========
    
    ipcMain.handle('app:version', async () => {
      try {
        return { success: true, data: app.getVersion() };
      } catch (error) {
        ctx.log.error('app:version 失败', error);
        return { success: true, data: '1.0.0' };
      }
    });

    // ========== 配置管理 ==========
    
    ipcMain.handle('config:get', (_, key: string) => {
      try {
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.get(key) };
      } catch (error) {
        ctx.log.error('config:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('config:set', (_, key: string, value: any) => {
      try {
        const configStore = ConfigStore.getInstance();
        configStore.set(key, value);
        return { success: true };
      } catch (error) {
        ctx.log.error('config:set 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('config:getAll', () => {
      try {
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.getAll() };
      } catch (error) {
        ctx.log.error('config:getAll 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
