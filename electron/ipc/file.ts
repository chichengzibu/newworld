/**
 * IPC 域：文件解析与产物打开（file:*，9 个）
 *
 * 【承载】parse / parseBatch / readClipboardImage / getInfo /
 * getAllowedExtensions / open / showInFolder / upload-to-im /
 * list-supported-platforms。
 *
 * 【安全边界】open / showInFolder 走 resolveArtifact：真实路径解析 +
 * 目录白名单（userData/workspace、userData/sandbox、downloads）+ 文件类型校验。
 * 白名单只放 agent 产物目录与下载目录，符号链接先 realpath 再校验，逃不出去。
 * 该函数原先嵌在 registerHandlers 里当局部闭包，现在提到模块级。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain, shell } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost } from '../platform/runtime'
import { FileParser } from '../utils/FileParser'
import { FileTransferManager } from '../channel/FileTransferManager'
import type { IpcContext } from './types'

const resolveArtifact = (filePath: unknown): string | null => {
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(filePath));
  } catch {
    return null;
  }
  let roots: string[];
  try {
    const userData = getHost().getPath('userData');
    roots = [
      path.resolve(userData, 'workspace'),
      path.resolve(userData, 'sandbox'),
      path.resolve(getHost().getPath('downloads')),
    ];
  } catch {
    return null;
  }
  if (!roots.some(root => real === root || real.startsWith(root + path.sep))) return null;
  try {
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
};

export function registerFileIpc(ctx: IpcContext): void {
    // ========== 文件操作 ==========

    ipcMain.handle('file:parse', async (_, filePath: string) => {
      try {
        const fileParser = FileParser.getInstance();
        const result = await fileParser.parseFile(filePath);
        return { success: result.success, data: result.file, error: result.error, guidance: result.guidance };
      } catch (error) {
        ctx.log.error('file:parse 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('file:parseBatch', async (_, filePaths: string[]) => {
      try {
        const fileParser = FileParser.getInstance();
        const results = await fileParser.parseFiles(filePaths);
        return { success: true, data: results };
      } catch (error) {
        ctx.log.error('file:parseBatch 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('file:readClipboardImage', async () => {
      try {
        const fileParser = FileParser.getInstance();
        const result = await fileParser.readImageFromClipboard();
        return { success: result.success, data: { base64: result.base64 }, error: result.error };
      } catch (error) {
        ctx.log.error('file:readClipboardImage 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('file:getInfo', (_, filePath: string) => {
      try {
        const fileParser = FileParser.getInstance();
        const result = fileParser.getFileInfo(filePath);
        return { success: result.success, data: result.info, error: result.error };
      } catch (error) {
        ctx.log.error('file:getInfo 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('file:getAllowedExtensions', () => {
      try {
        const fileParser = FileParser.getInstance();
        const extensions = fileParser.getAllowedExtensions();
        return { success: true, data: extensions };
      } catch (error) {
        ctx.log.error('file:getAllowedExtensions 失败', error);
        return { success: false, error: String(error) };
      }
    });
    // 渲染层只能传路径字符串；这里做真实路径解析 + 目录白名单 + 文件类型校验。
    // 白名单只放 agent 产物目录与下载目录，符号链接也会先 realpath 再校验，逃不出去。

    ipcMain.handle('file:open', async (_, filePath: string) => {
      const resolved = resolveArtifact(filePath);
      if (!resolved) return { success: false, error: '路径不在允许的成品目录内或文件不存在' };
      try {
        const failure = await shell.openPath(resolved);
        return failure
          ? { success: false, error: failure }
          : { success: true, data: { path: resolved } };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    });

    ipcMain.handle('file:showInFolder', async (_, filePath: string) => {
      const resolved = resolveArtifact(filePath);
      if (!resolved) return { success: false, error: '路径不在允许的成品目录内或文件不存在' };
      try {
        shell.showItemInFolder(resolved);
        return { success: true, data: { path: resolved } };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    });

    // P0-06 文件上传
    ipcMain.handle('file:upload-to-im', async (_, args: {
      platform: string
      filePath: string
      channelId: string
      targetUserId: string
      accessToken?: string
    }) => {
      try {
        const mgr = FileTransferManager.getInstance()
        const result = await mgr.uploadToIM({
          platform: args.platform as any,
          filePath: args.filePath,
          channelId: args.channelId,
          targetUserId: args.targetUserId,
          accessToken: args.accessToken,
        })
        return { success: result.ok, data: result }
      } catch (error) {
        ctx.log.error('file:upload-to-im 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('file:list-supported-platforms', () => {
      try {
        const mgr = FileTransferManager.getInstance()
        return { success: true, data: mgr.listSupportedPlatforms() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })
}
