/**
 * IPC 域：文件对话框 + 本地备份
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()（3424 行 /
 * 216 个 handler）。这里承载 dialog:* 与 backup:* 共 10 个 channel(dialog 3 + backup 7)。
 *
 * 【为什么这两块放一起】它们都围绕「用户选文件 / 落本地备份」，
 * 备份导出路径常直接来自 dialog 选择结果，放同一域便于口径一致
 * （都走 getHost().getPath('userData')）。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 dialogChannels/backupChannels(inc-129),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain, dialog, shell, BrowserWindow } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost } from '../platform/runtime'
import { BackupManager } from '../core/BackupManager'
import { dialogChannels, backupChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerDialogAndBackupIpc(ctx: IpcContext): void {
    // ========== 文件选择器 ==========

    ipcMain.handle(dialogChannels.openFile, async (_, options: any) => {
      try {
        const result = await dialog.showOpenDialog(options);
        return result;
      } catch (error) {
        ctx.log.error('dialog:openFile 失败', error);
        return { canceled: true, filePaths: [] };
      }
    });

    /**
     * 【v4.6】选择工作目录 —— 单目录、必须存在（参考 Codex/WorkBuddy 的选文件夹）。
     * 返回绝对路径；用户取消时 canceled=true。
     */
    ipcMain.handle(dialogChannels.selectDirectory, async (_, options?: { title?: string; defaultPath?: string }) => {
      try {
        const result = await dialog.showOpenDialog({
          title: options?.title || '选择工作目录',
          defaultPath: options?.defaultPath,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (result.canceled || result.filePaths.length === 0) {
          return { success: true, data: { canceled: true as const, path: null } };
        }
        return { success: true, data: { canceled: false as const, path: result.filePaths[0] } };
      } catch (error) {
        ctx.log.error('dialog:selectDirectory 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(dialogChannels.saveFile, async (_, options: any) => {
      try {
        const result = await dialog.showSaveDialog({
          title: options?.title || '保存文件',
          defaultPath: options?.defaultPath,
          filters: options?.filters || [{ name: '本地备份', extensions: ['zip'] }],
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        });
        return { canceled: result.canceled, filePath: result.filePath };
      } catch (error) {
        ctx.log.error('dialog:saveFile 失败', error);
        return { canceled: true, filePath: undefined };
      }
    });

    // ========== 本地备份：配置/技能导出导入（无服务器） ==========
    ipcMain.handle(backupChannels.create, async (_, options?: { includeApiKeys?: boolean }) => {
      try {
        return { success: true, data: await BackupManager.getInstance().create(options ?? {}) };
      } catch (error) {
        ctx.log.error('backup:create 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(backupChannels.list, async () => {
      try {
        return { success: true, data: await BackupManager.getInstance().list() };
      } catch (error) {
        ctx.log.error('backup:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(backupChannels.restore, async (_, filePath: string) => {
      try {
        const result = await BackupManager.getInstance().restore(filePath);
        // 通知渲染层配置已变；监听方可自行刷新 store
        BrowserWindow.getAllWindows().forEach(w => {
          if (!w.isDestroyed()) w.webContents.send('backup:restored', result);
        });
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('backup:restore 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(backupChannels.exportToFile, async (_, filePath: string, options?: { includeApiKeys?: boolean }) => {
      try {
        return { success: true, data: await BackupManager.getInstance().exportToFile(filePath, options ?? {}) };
      } catch (error) {
        ctx.log.error('backup:exportToFile 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(backupChannels.exportSkills, async (_, filePath: string) => {
      try {
        return { success: true, data: await BackupManager.getInstance().exportSkills(filePath) };
      } catch (error) {
        ctx.log.error('backup:exportSkills 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 把已有的一份备份复制到用户指定位置（不是重新生成，内容必须与列表里那份一致）
    ipcMain.handle(backupChannels.copy, async (_, sourcePath: string, targetPath: string) => {
      try {
        const backupDir = path.join(getHost().getPath('userData'), 'backups');
        const root = fs.realpathSync(backupDir);
        const source = fs.realpathSync(sourcePath);
        if (source !== root && !source.startsWith(root + path.sep)) {
          return { success: false, error: '只能导出本地备份目录内的文件' };
        }
        if (!fs.statSync(source).isFile()) return { success: false, error: '源不是文件' };
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.copyFileSync(source, targetPath);
        return { success: true, data: { filePath: targetPath, size: fs.statSync(targetPath).size } };
      } catch (error) {
        ctx.log.error('backup:copy 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(backupChannels.openFolder, async () => {
      try {
        const dir = path.join(getHost().getPath('userData'), 'backups');
        fs.mkdirSync(dir, { recursive: true });
        const failure = await shell.openPath(dir);
        return failure ? { success: false, error: failure } : { success: true };
      } catch (error) {
        ctx.log.error('backup:openFolder 失败', error);
        return { success: false, error: String(error) };
      }
    });

}
