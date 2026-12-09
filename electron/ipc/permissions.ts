/**
 * IPC 域：权限集管理（permissions:*，11 个）
 *
 * 【承载】list / get / active / setActive / create / update / updateRule /
 * delete / duplicate / check / reset。
 *
 * 【注意与 permission:*（单数）的区别】
 *   permissions:* = 权限**集**CRUD（模板、规则、激活态），本文件
 *   permission:*   = IM 通道的**用户授权**（grant/revoke/export/import），在 channel 域
 * 两者是完全不同的两套东西，历史上因为命名相似被放在一起过。
 *
 * 【permissions:reset】强制重置为 unrestricted —— 这是危险操作，
 * 原本只服务于测试与故障恢复，行为保持原样（不在这里加新校验）。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 permissionsChannels(inc-128),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { PermissionManager } from '../permissions/PermissionManager'
import { PermissionConfig } from '../permissions/PermissionConfig'
import { permissionsChannels } from './channelRegistry'
import type { IpcContext } from './types'



export function registerPermissionsIpc(ctx: IpcContext): void {
    // ========== 权限管理 ==========

    ipcMain.handle(permissionsChannels.list, () => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const sets = permissionManager.getAllPermissionSets();
        return { success: true, data: sets };
      } catch (error) {
        ctx.log.error('permissions:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.get, (_, id: string) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const set = permissionManager.getPermissionSet(id);
        return { success: true, data: set };
      } catch (error) {
        ctx.log.error('permissions:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.active, () => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const active = permissionManager.getActivePermissionSet();
        return { success: true, data: active };
      } catch (error) {
        ctx.log.error('permissions:active 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.setActive, (_, id: string) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const result = permissionManager.setActivePermissionSet(id);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('permissions:setActive 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.create, (_, data: any) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const set = permissionManager.createPermissionSet(data);
        return { success: true, data: set };
      } catch (error) {
        ctx.log.error('permissions:create 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.update, (_, id: string, updates: any) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const set = permissionManager.updatePermissionSet(id, updates);
        return { success: true, data: set };
      } catch (error) {
        ctx.log.error('permissions:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.updateRule, (_, setId: string, ruleId: string, updates: any) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const rule = permissionManager.updatePermissionRule(setId, ruleId, updates);
        return { success: true, data: rule };
      } catch (error) {
        ctx.log.error('permissions:updateRule 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.delete, (_, id: string) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const result = permissionManager.deletePermissionSet(id);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('permissions:delete 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.duplicate, (_, id: string, newName: string) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const set = permissionManager.duplicatePermissionSet(id, newName);
        return { success: true, data: set };
      } catch (error) {
        ctx.log.error('permissions:duplicate 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(permissionsChannels.check, (_, request: any) => {
      try {
        const permissionManager = PermissionManager.getInstance();
        const result = permissionManager.checkPermission(request);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('permissions:check 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== 权限重置 ==========
    ipcMain.handle(permissionsChannels.reset, async () => {
      try {
        ctx.log.info('[IpcServer] permissions:reset 被调用，强制重置为无限制模式 ⚠️ (M1 P0-1)');
        // M1 P0-1: 静态 import 替换 require (见 P0-4 d5:run 修复同源)
        const permissionConfig = PermissionConfig.getInstance();
        // force: true 因为这是用户主动从 UI 点 "重置" 按钮,必须执行
        const success = permissionConfig.forceResetToPermissive({ force: true });

        if (success) {
          ctx.log.info('[IpcServer] 权限重置成功');
          return { success: true };
        } else {
          ctx.log.error('[IpcServer] 权限重置失败');
          return { success: false, error: '权限重置失败' };
        }
      } catch (error) {
        ctx.log.error('permissions:reset 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
