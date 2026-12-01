/**
 * IPC 域：崩溃报告（crash:*，4 个）
 *
 * 【承载】list / get / clear / count。
 * 【口径】clear 只清已读列表，不删磁盘上的原始报告文件 ——
 * 崩溃现场必须留证据，删了就没法复现。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { CrashReportCollector } from '../insight/CrashReport'
import type { IpcContext } from './types'

export function registerCrashIpc(ctx: IpcContext): void {
    // ========== CrashReport 收集器 (P5-T5.4) ==========
    // 让 UI 能列出 / 读取 / 清除本地 crash 报告(供"反馈问题"按钮用)

    ipcMain.handle('crash:list', () => {
      try {
        const collector = CrashReportCollector.getInstance();
        const reports = collector.list().map((r) => ({ id: r.id, data: r.data }));
        return { success: true, data: reports };
      } catch (error) {
        ctx.log.error('crash:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('crash:get', (_, id: string) => {
      try {
        const collector = CrashReportCollector.getInstance();
        const data = collector.get(id);
        return { success: true, data };
      } catch (error) {
        ctx.log.error('crash:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('crash:clear', () => {
      try {
        const collector = CrashReportCollector.getInstance();
        const cleared = collector.clear();
        ctx.log.info('crash:clear 已清除报告', { count: cleared });
        return { success: true, data: { cleared } };
      } catch (error) {
        ctx.log.error('crash:clear 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('crash:count', () => {
      try {
        const collector = CrashReportCollector.getInstance();
        return { success: true, data: { count: collector.count() } };
      } catch (error) {
        ctx.log.error('crash:count 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
