/**
 * IPC 域：应用信息 + 通用配置读写
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 承载 app:version / app:runtime-info / app:recovery:* / app:isAutoLaunch / app:setAutoLaunch
 * 与 config:get / config:set / config:getAll。
 *
 * 【注意】config:* 是**通用键值**通道（不等于设置页的各个专用域）。
 * 设置页的 models / permissions 等另有专用 handler，
 * 不要把它们混进来 —— 那些有各自的校验与副作用。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 appChannels/configChannels(inc-129),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain, app } from 'electron'
import { ConfigStore } from '../core/ConfigStore'
import { StartupRecoveryLedger } from '../core/StartupRecovery'
import { UpdateRecoveryManager } from '../core/UpdateRecoveryManager'
import { PermissionConfig } from '../permissions/PermissionConfig'
import { ChatConfig } from '../chat/ChatConfig'
import { LlmConfigStore } from '../llm/LlmConfigStore'
import { IMConfigStore } from '../channel/IMConfigStore'
import { McpConfigStore } from '../mcp/McpConfigStore'
import { appChannels, configChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerAppConfigIpc(ctx: IpcContext): void {
    // ========== 应用信息 ==========

    ipcMain.handle(appChannels.version, async () => {
      try {
        return { success: true, data: app.getVersion() };
      } catch (error) {
        ctx.log.error('app:version 失败', error);
        return { success: true, data: '1.0.0' };
      }
    });

    ipcMain.handle(appChannels.runtimeInfo, () => {
      try {
        const persistence = {
          config: ConfigStore.getInstance().getPersistenceHealth(),
          permissions: PermissionConfig.getInstance().getPersistenceHealth(),
          chat: ChatConfig.getInstance().getPersistenceHealth(),
          llm: LlmConfigStore.getInstance().getPersistenceHealth(),
          im: IMConfigStore.getInstance().getPersistenceHealth(),
          mcp: McpConfigStore.getInstance().getPersistenceHealth(),
        }
        const updateRecovery = UpdateRecoveryManager.getActive()?.getRuntimeInfo(app.getVersion()) ?? {
          updatePending: false,
          currentVersion: app.getVersion(),
          rollbackAvailable: false,
          rollbackTargetVersion: null,
          pendingTargetVersion: null,
          lastHealthyVersion: null,
          lastRollbackAt: null,
        }
        return {
          success: true,
          data: {
            ...(StartupRecoveryLedger.getActive()?.getRuntimeInfo() ?? {
              safeMode: false,
              reason: null,
              consecutiveUncleanStarts: 0,
              skipped: [],
              startedAt: Date.now(),
              lastHealthyAt: null,
              lastFailureAt: null,
              lastFailureReason: null,
              safeModeRequested: false,
              safeModeRequestReason: null,
            }),
            updateRecovery,
            persistence,
          },
        };
      } catch (error) {
        ctx.log.error('app:runtime-info 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(appChannels.recoveryRestartNormal, () => {
      try {
        const recovery = StartupRecoveryLedger.getActive();
        recovery?.resetForNormalBoot();
        setImmediate(() => {
          app.relaunch();
          app.exit(0);
        });
        return { success: true };
      } catch (error) {
        ctx.log.error('app:recovery:restart-normal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(appChannels.recoveryRollbackUpdate, async () => {
      const recovery = StartupRecoveryLedger.getActive();
      const updateRecovery = UpdateRecoveryManager.getActive();
      try {
        if (!updateRecovery) throw new Error('更新恢复管理器未初始化');
        const runtime = updateRecovery.getRuntimeInfo(app.getVersion());
        if (!runtime.rollbackAvailable) throw new Error('当前版本没有可用的回滚快照');

        // The retained executable is from the previous app version. Reset the
        // startup ledger first so that version can boot normally; if spawning
        // fails, immediately restore safe-mode state for this session.
        recovery?.resetForNormalBoot();
        const result = await updateRecovery.launchRollback(app.getVersion());
        setImmediate(() => app.exit(0));
        return {
          success: true,
          data: {
            targetVersion: result.targetVersion,
          },
        };
      } catch (error) {
        recovery?.enterSafeMode(error);
        ctx.log.error('app:recovery:rollback-update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // inc-352: 恢复模式路径接线 —— 用户主动安全模式请求(requestSafeMode 一次性请求,
    // 落盘持久, 下次启动 beginBoot 消费 reason='requested'); relaunch/exit 循
    // recoveryRestartNormal 纪律; 账本缺位失败关闭(请求未落盘不产生误导性 success)。
    ipcMain.handle(appChannels.recoveryRequestSafeMode, () => {
      try {
        const recovery = StartupRecoveryLedger.getActive();
        if (!recovery) throw new Error('启动恢复账本未初始化');
        recovery.requestSafeMode('user-requested safe mode restart (settings)');
        setImmediate(() => {
          app.relaunch();
          app.exit(0);
        });
        return { success: true };
      } catch (error) {
        ctx.log.error('app:recovery:request-safe-mode 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求(诚实返回 data.canceled:
    // 是否有待取消请求); 无 relaunch 副作用; 账本缺位失败关闭(循 request 面口径)。
    ipcMain.handle(appChannels.recoveryCancelSafeMode, () => {
      try {
        const recovery = StartupRecoveryLedger.getActive();
        if (!recovery) throw new Error('启动恢复账本未初始化');
        const canceled = recovery.cancelSafeModeRequest();
        return { success: true, data: { canceled } };
      } catch (error) {
        ctx.log.error('app:recovery:cancel-safe-mode 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== 开机自启(inc-169: 设置页「开机自启」开关接线;OS 登录项为真源) ==========

    ipcMain.handle(appChannels.isAutoLaunch, async () => {
      try {
        // getLoginItemSettings 读 OS 真实状态(非打包环境也如实只读)
        const settings = app.getLoginItemSettings();
        return { success: true, data: settings.openAtLogin === true };
      } catch (error) {
        ctx.log.error('app:isAutoLaunch 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(appChannels.setAutoLaunch, async (_, enabled: boolean) => {
      try {
        // 非打包环境失败关闭:dev 下当前可执行文件是 electron 外壳,
        // 注册它会在 OS 留下指向错误目标的启动项;打包应用才可注册正确路径
        if (!app.isPackaged) {
          return { success: false, error: '开机自启仅在打包后的应用中支持(开发环境不注册启动项)' };
        }
        app.setLoginItemSettings({ openAtLogin: enabled === true });
        return { success: true };
      } catch (error) {
        ctx.log.error('app:setAutoLaunch 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== 配置管理 ==========

    ipcMain.handle(configChannels.get, (_, key: string) => {
      try {
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.get(key) };
      } catch (error) {
        ctx.log.error('config:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(configChannels.set, (_, key: string, value: any) => {
      try {
        const configStore = ConfigStore.getInstance();
        configStore.set(key, value);
        return { success: true };
      } catch (error) {
        ctx.log.error('config:set 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(configChannels.getAll, () => {
      try {
        const configStore = ConfigStore.getInstance();
        return { success: true, data: configStore.getAll() };
      } catch (error) {
        ctx.log.error('config:getAll 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(revoke 先例;
    // 非通用 delete 面, 避免 config:* 任意键破坏面扩张)。诚实返回: 双键各自清除前是否有记忆。
    ipcMain.handle(configChannels.clearDialogMemory, () => {
      try {
        const configStore = ConfigStore.getInstance();
        const exportKey = 'nova.audio.cli.historyLastExportPath';
        const importKey = 'nova.audio.cli.historyLastImportPath';
        const hadExport = configStore.get(exportKey) !== undefined;
        const hadImport = configStore.get(importKey) !== undefined;
        configStore.delete(exportKey);
        configStore.delete(importKey);
        return { success: true, data: { cleared: { exportPath: hadExport, importPath: hadImport } } };
      } catch (error) {
        ctx.log.error('config:clearDialogMemory 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
