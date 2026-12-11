/**
 * IPC 域：沙箱双闸门（sandbox:*）
 *
 * 【承载】sandbox:get-approval-config / set-approval-config（双闸门用户面：档位决定"能碰什么"、
 * 自动审查决定"何时打扰"）与 get-network-attribution / set-network-attribution（网络请求
 * 归因，默认关闭，重启后生效），共 4 个。
 *
 * 【历史】曾经还有 sandbox:detect/run/preview/stop 四个纯 stub（返回假
 * docker 探测 / 假 exitCode），零消费者，已删除。真实执行走 electron/sandbox/
 * 下的 WebContainerRunner / JupyterRunner。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 sandboxChannels(inc-131),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ApprovalGate } from '../sandbox/ApprovalGate'
import { ProcessLimiter } from '../sandbox/ProcessLimiter'
import { WorkspacePolicy } from '../sandbox/WorkspacePolicy'
import { NetworkAttribution } from '../sandbox/NetworkAttribution'
import { ConfigStore } from '../core/ConfigStore'
import { sandboxChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerSandboxIpc(ctx: IpcContext): void {
    /**
     * 【M4.9】沙箱档位 / 自动审查 读写。
     * Codex 式双闸门的用户面：档位决定"能碰什么"，自动审查决定"何时打扰"。
     */
    ipcMain.handle(sandboxChannels.getApprovalConfig, async () => {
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

    ipcMain.handle(sandboxChannels.setApprovalConfig, async (_, patch: { tier?: string; autoReview?: boolean; limits?: any; workspaceDirs?: string[] }) => {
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

    // ---------- 网络请求归因 ----------
    // 【默认关闭】这里只改配置，重启后生效（代理需要在 boot 阶段起，
    // 运行中动态起会牵扯已在跑的命令的 env，容易出半生效状态）。
    ipcMain.handle(sandboxChannels.getNetworkAttribution, () => {
      try {
        const attribution = NetworkAttribution.getInstance();
        return {
          success: true,
          data: {
            enabled: ConfigStore.getInstance().get('nova.networkAttribution.enabled') === true,
            running: attribution.isEnabled(),
            port: attribution.getPort(),
            // 如实告诉前端这块能力的边界，UI 必须展示出来
            note:
              '只记录「哪个命令访问了哪个域名」，用于事后审计；不阻止网络访问。' +
              '通过 HTTP(S)_PROXY 注入实现，用 --noproxy 或 raw socket 可绕过。',
          },
        };
      } catch (error) {
        ctx.log.error('sandbox:get-network-attribution 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(sandboxChannels.setNetworkAttribution, (_, enabled: boolean) => {
      try {
        ConfigStore.getInstance().set('nova.networkAttribution.enabled', enabled === true);
        return { success: true, data: { saved: true, effectiveAfter: 'restart' } };
      } catch (error) {
        ctx.log.error('sandbox:set-network-attribution 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
