/**
 * IPC 域：沙箱双闸门（sandbox:*）
 *
 * 【承载】sandbox:get-approval-config / set-approval-config —— Codex 式
 * 双闸门的用户面：档位决定"能碰什么"，自动审查决定"何时打扰"。
 *
 * 【历史】曾经还有 sandbox:detect/run/preview/stop 四个纯 stub（返回假
 * docker 探测 / 假 exitCode），零消费者，已删除。真实执行走 electron/sandbox/
 * 下的 WebContainerRunner / JupyterRunner。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { ApprovalGate } from '../sandbox/ApprovalGate'
import { ProcessLimiter } from '../sandbox/ProcessLimiter'
import { WorkspacePolicy } from '../sandbox/WorkspacePolicy'
import type { IpcContext } from './types'

export function registerSandboxIpc(ctx: IpcContext): void {
    /**
     * 【M4.9】沙箱档位 / 自动审查 读写。
     * Codex 式双闸门的用户面：档位决定"能碰什么"，自动审查决定"何时打扰"。
     */
    ipcMain.handle('sandbox:get-approval-config', async () => {
      try {
        const gate = ApprovalGate.getInstance();
        return {
          success: true,
          data: {
            tier: gate.getSandboxTier(),
            autoReview: gate.isAutoReviewEnabled(),
            limits: ProcessLimiter.getInstance().getLimits(),
            workspaceDirs: WorkspacePolicy.getInstance().getConfiguredDirs(),
            defaultProjectDir: WorkspacePolicy.getInstance().getDefaultProjectDir(),
          },
        };
      } catch (error) {
        ctx.log.error('sandbox:get-approval-config 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('sandbox:set-approval-config', async (_, patch: { tier?: string; autoReview?: boolean; limits?: any; workspaceDirs?: string[] }) => {
      try {
        const gate = ApprovalGate.getInstance();
        if (patch?.tier && ['read-only', 'workspace', 'full'].includes(patch.tier)) {
          gate.setSandboxTier(patch.tier as any);
        }
        if (typeof patch?.autoReview === 'boolean') {
          gate.setAutoReview(patch.autoReview);
        }
        if (patch?.limits && typeof patch.limits === 'object') {
          ProcessLimiter.getInstance().setLimits(patch.limits);
        }
        if (Array.isArray(patch?.workspaceDirs)) {
          WorkspacePolicy.getInstance().setConfiguredDirs(patch.workspaceDirs);
        }
        return {
          success: true,
          data: {
            tier: gate.getSandboxTier(),
            autoReview: gate.isAutoReviewEnabled(),
            workspaceDirs: WorkspacePolicy.getInstance().getConfiguredDirs(),
            defaultProjectDir: WorkspacePolicy.getInstance().getDefaultProjectDir(),
          },
        };
      } catch (error) {
        ctx.log.error('sandbox:set-approval-config 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
