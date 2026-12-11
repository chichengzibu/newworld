/**
 * New World - Auto-updater
 *
 * 职责:
 *   1. 包装 electron-updater 的 autoUpdater,接收事件 -> webContents.send
 *   2. 注册 IPC handler (autoUpdater:check / download / install / getVersion)
 *   3. 可选 5 秒后自动 check 一次 (NW_SKIP_UPDATE_CHECK=1 可关闭)
 * 【P1-10】channel 字符串收拢到 ../ipc/channelRegistry 的 autoUpdaterChannels(inc-134),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { autoUpdater } from 'electron-updater';
import * as path from 'node:path';
import { LogManager } from './LogManager';
import { isOhos } from '../platform/detect';
import { UpdateRecoveryManager } from './UpdateRecoveryManager';
import { autoUpdaterChannels } from '../ipc/channelRegistry';

export class AutoUpdater {
  private log = LogManager.getInstance();
  private mainWindow: BrowserWindow | null = null;
  private downloadedVersion: string | null = null;
  private availableVersion: string | null = null;

  constructor(private readonly recovery: UpdateRecoveryManager | null = UpdateRecoveryManager.getActive()) {}

  initialize(window: BrowserWindow): void {
    // 鸿蒙 PC 走应用商店更新,禁用 electron-updater(避免运行时报错)
    if (isOhos()) {
      this.log.warn('[AutoUpdater] 鸿蒙 PC 走应用商店更新,禁用 electron-updater');
      return;
    }

    this.mainWindow = window;

    autoUpdater.autoDownload = false;
    // Installation must pass through installUpdate(), which snapshots the
    // current app first. electron-updater's quit hook would bypass that gate.
    autoUpdater.autoInstallOnAppQuit = false;
    this.configureE2EUpdateFeed();

    autoUpdater.on('update-available', (info) => {
      const version = (info as { version?: string }).version ?? 'unknown';
      this.availableVersion = version;
      if (this.isVersionSuppressed(version)) {
        this.log.warn(`[AutoUpdater] update ${version} suppressed after rollback`);
        return;
      }
      this.log.info(`[AutoUpdater] update available: ${version}`);
      if (!window.isDestroyed()) {
        window.webContents.send('autoUpdater:onUpdateAvailable', {
          version,
          releaseDate: (info as { releaseDate?: string }).releaseDate,
          releaseNotes: (info as { releaseNotes?: unknown }).releaseNotes,
        });
      }
    });

    autoUpdater.on('update-downloaded', (info) => {
      const version = (info as { version?: string }).version ?? 'unknown';
      if (this.isVersionSuppressed(version)) {
        this.downloadedVersion = null;
        this.log.warn(`[AutoUpdater] downloaded update ${version} suppressed after rollback`);
        return;
      }
      this.downloadedVersion = version;
      this.log.info(`[AutoUpdater] update downloaded: ${version}`);
      if (!window.isDestroyed()) {
        window.webContents.send('autoUpdater:onUpdateDownloaded', {
          version,
        });
      }
      if (process.env.NW_E2E === '1' && process.env.NW_SKIP_UPDATE_DIALOG === '1') {
        return;
      }
      dialog
        .showMessageBox(window, {
          type: 'info',
          message: `新版本 ${version} 已下载,重启后生效`,
          buttons: ['立即重启', '稍后'],
          defaultId: 0,
        })
        .then((result) => {
          if (result.response === 0) {
            return this.installUpdate(version);
          }
          return undefined;
        })
        .catch((e) => {
          this.log.error('[AutoUpdater] dialog or install error', e);
          if (!window.isDestroyed()) {
            void dialog.showMessageBox(window, {
              type: 'error',
              message: '无法安全安装更新',
              detail: String(e),
              buttons: ['知道了'],
            });
          }
        });
    });

    autoUpdater.on('error', (err: Error) => {
      this.log.error('[AutoUpdater] error', err);
      if (!window.isDestroyed()) {
        window.webContents.send('autoUpdater:onError', { message: String(err) });
      }
    });

    this.registerIpcHandlers();

    if (!process.env.NW_SKIP_UPDATE_CHECK) {
      setTimeout(() => {
        autoUpdater.checkForUpdates().catch((e: Error) => {
          this.log.warn('[AutoUpdater] auto check failed', e);
        });
      }, 5000);
    }
  }

  /**
   * P1-T1.3 hotfix: register handlers early in main.ts before window opens.
   * 之前是放在 initialize() 里,只在 ready-to-show 之后跑,
   * 导致 Settings.vue 在 /settings 路由 mount 时 autoUpdater:getVersion
   * 还没注册,console 报 "No handler registered for 'autoUpdater:getVersion'"。
   * 现在 handler 在 main.ts 早期无条件注册,即使 initialize() 失败也安全。
   */
  registerIpcHandlers(): void {
    // NOVA #004-C: main.ts:133 (P1-T1.3 早期注册) 与 main.ts:229 (initialize 内 :73) 同进程双调 →
    //   第二次以同名通道('autoUpdater:check')再注册崩 "Attempted to register a second handler"。
    //   改用 Electron 官方"覆盖"语义: 每次 handle 前先 removeHandler 清旧 handler 再挂新, 不抛错。
    //   typeof 检查 = 测试 mock 兼容性(AutoUpdater.test.ts 的 vi.mock 未 stub ipcMain.removeHandler),
    //   生产环境 Electron 真实 ipcMain 一定有 removeHandler, 调用等价 Electron 官方文档推荐写法。
    for (const ch of [autoUpdaterChannels.check, autoUpdaterChannels.download, autoUpdaterChannels.install, autoUpdaterChannels.getVersion]) {
      if (typeof ipcMain.removeHandler === 'function') ipcMain.removeHandler(ch);
    }
    ipcMain.handle(autoUpdaterChannels.check, async () => {
      try {
        const result = await autoUpdater.checkForUpdates();
        const updateInfo = (result && (result as any).updateInfo) || null;
        const version = updateInfo?.version ?? null;
        if (version && this.isVersionSuppressed(version)) {
          return {
            success: true,
            data: { version: null, suppressedVersion: version },
          };
        }
        return {
          success: true,
          data: { version },
        };
      } catch (e) {
        this.log.error('[AutoUpdater] checkForUpdates failed', e);
        return { success: false, error: String(e) };
      }
    });

    ipcMain.handle(autoUpdaterChannels.download, async () => {
      try {
        if (this.availableVersion && this.isVersionSuppressed(this.availableVersion)) {
          throw new Error(`版本 ${this.availableVersion} 已因回滚被暂时抑制`)
        }
        await autoUpdater.downloadUpdate();
        if (this.availableVersion && this.downloadedVersion !== this.availableVersion) {
          await this.waitForDownloaded(this.availableVersion);
        }
        return { success: true };
      } catch (e) {
        this.log.error('[AutoUpdater] downloadUpdate failed', e);
        return { success: false, error: String(e) };
      }
    });

    ipcMain.handle(autoUpdaterChannels.install, async () => {
      try {
        await this.installUpdate(this.downloadedVersion ?? undefined);
        return { success: true };
      } catch (e) {
        this.log.error('[AutoUpdater] safe install failed', e);
        return { success: false, error: String(e) };
      }
    });

    ipcMain.handle(autoUpdaterChannels.getVersion, () => {
      return { success: true, data: app.getVersion() };
    });
  }

  /**
   * Never hand control to NSIS until the old application can be started from a
   * retained side-by-side snapshot. In packaged builds a missing version or
   * recovery manager is a hard stop, not a silent unverified install.
   */
  private async installUpdate(version?: string): Promise<void> {
    if (version && this.isVersionSuppressed(version)) {
      throw new Error(`版本 ${version} 已因回滚被暂时抑制`)
    }
    if (app.isPackaged) {
      if (!version || version === 'unknown') {
        throw new Error('更新版本信息不可用，已取消安装')
      }
      if (!this.recovery) {
        throw new Error('更新恢复管理器未初始化，已取消安装')
      }
      this.recovery.prepareUpdateSnapshot({
        fromVersion: app.getVersion(),
        toVersion: version,
        installDir: path.dirname(process.execPath),
        executableName: path.basename(process.execPath),
      });
    }
    // The app has already asked the user to restart. Do not hand them a second
    // NSIS wizard: install silently, then let the retained snapshot recovery
    // guard the first launch of the new version.
    autoUpdater.quitAndInstall(true, true);
  }

  private isVersionSuppressed(version: string): boolean {
    try {
      return this.recovery?.isVersionSuppressed(version) === true
    } catch (error) {
      this.log.warn('[AutoUpdater] failed to read update suppression state', error)
      return false
    }
  }

  private waitForDownloaded(expectedVersion: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        clearTimeout(timer)
        autoUpdater.removeListener('update-downloaded', onDownloaded)
        autoUpdater.removeListener('error', onError)
      }
      const finish = (): void => {
        if (settled) return
        settled = true
        cleanup()
      }
      const onDownloaded = (info: { version?: string }): void => {
        if (settled) return
        const version = info.version ?? 'unknown'
        if (version !== expectedVersion) {
          finish()
          reject(new Error(`下载版本不一致：期望 ${expectedVersion}，实际 ${version}`))
          return
        }
        finish()
        resolve(version)
      }
      const onError = (error: Error): void => {
        if (settled) return
        finish()
        reject(error)
      }
      const timer = setTimeout(() => {
        if (settled) return
        finish()
        reject(new Error('等待更新下载完成超时'))
      }, 10 * 60_000)
      timer.unref?.()
      autoUpdater.on('update-downloaded', onDownloaded)
      autoUpdater.on('error', onError)
    })
  }

  /**
   * The packaged app-update.yml points at GitHub. A local generic feed is
   * available only to the E2E packaged-update drill so it can verify the real
   * electron-updater -> NSIS path without publishing a release.
   */
  private configureE2EUpdateFeed(): void {
    if (process.env.NW_E2E !== '1') return
    const feedUrl = process.env.NW_UPDATE_FEED_URL?.trim()
    if (!feedUrl) return
    const parsed = new URL(feedUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`unsupported E2E update feed protocol: ${parsed.protocol}`)
    }
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl })
    this.log.info('[AutoUpdater] using E2E update feed', { feedUrl })
  }
}
