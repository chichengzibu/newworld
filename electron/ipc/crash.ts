/**
 * IPC 域：崩溃报告（crash:*，4 个）
 *
 * 【承载】list / get / clear / count。
 * 【口径】clear 为全删 userData/crash-reports 下全部报告文件（inc-167 口径修正：
 * 旧注释声称「只清已读列表、不删磁盘证据」，实现一直是全删且不存在任何「已读
 * 列表」存储——注释与实现相反，按实现语义对齐；「崩溃现场留磁盘证据」的设计
 * 从未落地，未来若需要须连同轮转/上限策略一起建设）。UI 端删除前必须显式确认。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 crashChannels(inc-122),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { CrashReportCollector } from '../insight/CrashReport'
import { crashChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerCrashIpc(ctx: IpcContext): void {
    // ========== CrashReport 收集器 (P5-T5.4) ==========
    // 让 UI 能列出 / 读取 / 清除本地 crash 报告(供"反馈问题"按钮用)

    ipcMain.handle(crashChannels.list, () => {
      try {
        const collector = CrashReportCollector.getInstance();
        const reports = collector.list().map((r) => ({ id: r.id, data: r.data }));
        return { success: true, data: reports };
      } catch (error) {
        ctx.log.error('crash:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(crashChannels.get, (_, id: string) => {
      try {
        const collector = CrashReportCollector.getInstance();
        const data = collector.get(id);
        return { success: true, data };
      } catch (error) {
        ctx.log.error('crash:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(crashChannels.clear, () => {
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

    ipcMain.handle(crashChannels.count, () => {
      try {
        const collector = CrashReportCollector.getInstance();
        return { success: true, data: { count: collector.count() } };
      } catch (error) {
        ctx.log.error('crash:count 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
