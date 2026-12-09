/**
 * IPC 域：OpenClaw 执行引擎（openclaw:*，5 个）
 *
 * 【承载】execute / batch-execute / check-permission / get-audit-logs / health-check。
 *
 * 【与 gateway:* 的区别】
 *   gateway:*  = 网关**进程**生命周期（启停、令牌、配置）
 *   openclaw:* = 网关**提供的操作**（执行、批处理、权限校验、审计）
 * 前者管"服务在不在"，后者管"用服务做事"。
 *
 * 【check-permission】执行前的权限闸，返回 allowed 与原因；
 * get-audit-logs 只能读，不能改 —— 审计日志必须不可篡改。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 openclawChannels(inc-125),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { OpenClawGateway } from '../openclaw/OpenClawGateway'
import { OpenClawExecutor } from '../openclaw/OpenClawExecutor'
import { TaskExecutor } from '../task/TaskExecutor'
import type {
  OpenClawOperationRequest, OpenClawBatchRequest, OpenClawPermissionCheckRequest,
} from '../types/openclaw'
import { openclawChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerOpenClawIpc(ctx: IpcContext): void {
    // ========== OpenClaw 核心执行引擎 ==========
    // commit A 堵 #13: source='ui' 由入口硬编码派生 (渲染端 IPC 来源), 绝不从 request.params 读
    // (否则外部调用者能传 params.contextKind='ui' 自我放行, 见偏差 #13)
    ipcMain.handle(openclawChannels.execute, async (_, request: OpenClawOperationRequest) => {
      try {
        ctx.log.info('[IpcServer] openclaw:execute 被调用', request);
        const gateway = OpenClawGateway.getInstance();
        const result = await gateway.executeOperation(request, 'ui');
        return { success: result.success, data: result };
      } catch (error) {
        ctx.log.error('openclaw:execute 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(openclawChannels.batchExecute, async (_, request: OpenClawBatchRequest) => {
      try {
        ctx.log.info('[IpcServer] openclaw:batch-execute 被调用');
        const executor = OpenClawExecutor.getInstance();
        const result = await executor.executeBatch(request);
        return { success: result.success, data: result };
      } catch (error) {
        ctx.log.error('openclaw:batch-execute 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(openclawChannels.checkPermission, async (_, request: OpenClawPermissionCheckRequest) => {
      try {
        ctx.log.info('[IpcServer] openclaw:check-permission 被调用', request);
        const gateway = OpenClawGateway.getInstance();
        const result = gateway.checkPermission(request);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('openclaw:check-permission 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(openclawChannels.getAuditLogs, async (_, limit?: number) => {
      try {
        const gateway = OpenClawGateway.getInstance();
        const logs = gateway.getAuditLogs(limit);
        return { success: true, data: logs };
      } catch (error) {
        ctx.log.error('openclaw:get-audit-logs 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(openclawChannels.healthCheck, async () => {
      try {
        ctx.log.info('[IpcServer] openclaw:health-check 被调用');
        const taskExecutor = TaskExecutor.getInstance();
        const isRunning = taskExecutor.isGatewayRunning();

        // 检查网关状态
        const gateway = OpenClawGateway.getInstance();
        const gatewayStatus = gateway.getStatus();

        const healthy = isRunning && gatewayStatus.state === 'running';
        const result = {
          healthy,
          status: healthy ? 'running' : gatewayStatus.state,
          version: '1.0.0',
          timestamp: Date.now(),
          error: healthy ? undefined : gatewayStatus.error
        };

        ctx.log.info('[IpcServer] 健康检查结果', result);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('openclaw:health-check 失败', error);
        return {
          success: false,
          error: String(error),
          data: {
            healthy: false,
            status: 'failed',
            timestamp: Date.now(),
            error: String(error)
          }
        };
      }
    });
}
