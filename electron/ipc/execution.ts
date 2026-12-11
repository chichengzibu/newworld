/**
 * IPC 域：执行模式（execution:*，2 个）
 *
 * 【承载】mode:get / mode:set。
 * 【口径】执行模式（如 auto / confirm）落 ConfigStore，重启后保持。
 * 【注意】这条曾物理夹在 task 段中间，第五轮拆 task 时特意留下。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 executionChannels(inc-126),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ConfigStore } from '../core/ConfigStore'
import { isExecutionMode, normalizeExecutionMode } from '../task/TaskExecutionMode'
import { executionChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerExecutionIpc(ctx: IpcContext): void {
    // ========== 执行模式 ==========

    ipcMain.handle(executionChannels.modeGet, () => {
      try {
        const configStore = ConfigStore.getInstance();
        // 【v4.6】两档收敛：历史 'plan' 归一到 'craft'（行为不变），
        // 非法值回落 'craft'。与 ChatManager.getExecutionMode 单一真源。
        const mode = normalizeExecutionMode(configStore.get('execution.mode'));
        return { success: true, data: mode };
      } catch (error) {
        ctx.log.error('execution:mode:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(executionChannels.modeSet, (_, mode: string) => {
      try {
        const configStore = ConfigStore.getInstance();
        // 【v4.6】只接受两档；历史 'plan' 归一为 'craft'；其它非法值拒绝写入。
        if (!isExecutionMode(mode) && mode !== 'plan') {
          return { success: false, error: `非法执行模式: ${String(mode)}` };
        }
        const normalized = normalizeExecutionMode(mode);
        configStore.set('execution.mode', normalized);
        ctx.log.info('设置执行模式:', normalized);
        return { success: true };
      } catch (error) {
        ctx.log.error('execution:mode:set 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
