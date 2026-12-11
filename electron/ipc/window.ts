/**
 * IPC 域：窗口管理
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 承载 window:* 共 10 个 channel：minimize / maximize / close / isMaximized /
 * setAlwaysOnTop / isAlwaysOnTop / setEdgeHide / isEdgeHide / showMini / hideToTray。
 *
 * 【为什么先拆这个域】它只依赖 WindowManager / MiniWindow / TrayManager 三个单例，
 * 不碰 ChatManager / ConfigStore 之类的重对象，是最干净的样板。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 windowChannels(inc-128),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 * 【inc-166】查询类通道(isMaximized/isAlwaysOnTop/isEdgeHide)响应按 registry
 *   schema 的 response: boolean 对齐为裸布尔——旧版返回 { success, data } 信封,
 *   与 schema/d.ts 投影/TitleBar 消费口径三层漂移;失败路径降级 false 口径不变。
 */

import { ipcMain } from 'electron'
import { WindowManager } from '../core/WindowManager'
import { MiniWindow } from '../core/MiniWindow'
import { TrayManager } from '../core/TrayManager'
import { windowChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerWindowIpc(ctx: IpcContext): void {
    // ========== 窗口管理 ==========

    ipcMain.handle(windowChannels.minimize, async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.minimize();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:minimize 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(windowChannels.maximize, async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.toggleMaximize();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:maximize 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(windowChannels.close, async () => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.close();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:close 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(windowChannels.isMaximized, async () => {
      try {
        const windowManager = WindowManager.getInstance();
        return windowManager.isMaximized();
      } catch (error) {
        ctx.log.error('window:isMaximized 失败', error);
        return false;
      }
    });

    ipcMain.handle(windowChannels.setAlwaysOnTop, (_, value: boolean) => {
      try {
        const windowManager = WindowManager.getInstance();
        windowManager.setAlwaysOnTop(value);
        return { success: true };
      } catch (error) {
        ctx.log.error('window:setAlwaysOnTop 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(windowChannels.isAlwaysOnTop, () => {
      try {
        const windowManager = WindowManager.getInstance();
        return windowManager.isAlwaysOnTop();
      } catch (error) {
        ctx.log.error('window:isAlwaysOnTop 失败', error);
        return false;
      }
    });

    ipcMain.handle(windowChannels.setEdgeHide, (_, value: boolean) => {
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

    ipcMain.handle(windowChannels.isEdgeHide, () => {
      try {
        const windowManager = WindowManager.getInstance();
        return windowManager.isEdgeHideEnabled();
      } catch (error) {
        ctx.log.error('window:isEdgeHide 失败', error);
        return false;
      }
    });

    ipcMain.handle(windowChannels.showMini, () => {
      try {
        MiniWindow.getInstance().show();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:showMini 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(windowChannels.hideToTray, () => {
      try {
        TrayManager.getInstance().hideMainWindow();
        return { success: true };
      } catch (error) {
        ctx.log.error('window:hideToTray 失败', error);
        return { success: false, error: String(error) };
      }
    });



}
