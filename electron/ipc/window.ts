/**
 * IPC 域：窗口管理
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 承载 window:* 共 10 个 channel：minimize / maximize / close / isMaximized /
 * setAlwaysOnTop / isAlwaysOnTop / setEdgeHide / isEdgeHide / showMini / hideToTray。
 *
 * 【为什么先拆这个域】它只依赖 WindowManager / MiniWindow / TrayManager 三个单例，
 * 不碰 ChatManager / ConfigStore 之类的重对象，是最干净的样板。
 */

import { ipcMain } from 'electron'
import { WindowManager } from '../core/WindowManager'
import { MiniWindow } from '../core/MiniWindow'
import { TrayManager } from '../core/TrayManager'
import type { IpcContext } from './types'

export function registerWindowIpc(ctx: IpcContext): void {
    // ========== 窗口管理 ==========
    
    ipcMain.handle('window:minimize', async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.minimize();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:minimize 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:maximize', async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.toggleMaximize();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:maximize 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:close', async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.close();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:close 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:isMaximized', async () => {
      try {
        const windowManager = WindowManager.getInstance();
        const isMaximized = windowManager.isMaximized();
        return { success: true, data: isMaximized };
      } catch (error) {
        ctx.log.error('window:isMaximized 失败', error);
        return { success: true, data: false };
      }
    });

    ipcMain.handle('window:setAlwaysOnTop', (_, value: boolean) => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.setAlwaysOnTop(value);
        return { success: true };
      } catch (error) {
        ctx.log.error('window:setAlwaysOnTop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:isAlwaysOnTop', () => {
      try {
        const windowManager = WindowManager.getInstance();
        return { success: true, data: windowManager.isAlwaysOnTop() };
      } catch (error) {
        ctx.log.error('window:isAlwaysOnTop 失败', error);
        return { success: true, data: false };
      }
    });

    ipcMain.handle('window:setEdgeHide', (_, value: boolean) => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.setEdgeHideEnabled(value);
        if (value) {
          windowManager.setupEdgeHide();
        }
        return { success: true };
      } catch (error) {
        ctx.log.error('window:setEdgeHide 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:isEdgeHide', () => {
      try {
        const windowManager = WindowManager.getInstance();
        return { success: true, data: windowManager.isEdgeHideEnabled() };
      } catch (error) {
        ctx.log.error('window:isEdgeHide 失败', error);
        return { success: true, data: false };
      }
    });

    ipcMain.handle('window:showMini', () => {
      try {
        MiniWindow.getInstance().show();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:showMini 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('window:hideToTray', () => {
      try {
        TrayManager.getInstance().hideMainWindow();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:hideToTray 失败', error);
        return { success: false, error: String(error) };
      }
    });



}
