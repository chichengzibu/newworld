/**
 * IPC 域：OpenClaw 执行引擎（openclaw:*，1 个）
 *
 * 【承载】execute。
 *
 * 【与 gateway:* 的区别】
 *   gateway:*  = 网关**进程**生命周期（启停、令牌、配置）
 *   openclaw:* = 网关**提供的操作**（执行）
 * 前者管"服务在不在"，后者管"用服务做事"。
 *
 * 【inc-162】零消费者审计:移除 batch-execute/check-permission/get-audit-logs/health-check
 * 四个渲染端桥(零消费;网关产品走外部 HTTP 链路,confirm-dialog e2e 审计读取走 node:fs
 * 直读,probeGateway 走 HTTP /health)。execute 保留:P0 安全 e2e 确定性入口
 * (confirm 级命令在 HTTP/headless 源 fail-safe 拒绝,HTTP 不可达;task 管线需 LLM),
 * 属测试基础设施入口(非产品面)。网关核心的 checkPermission/getAuditLogs 能力不受影响
 * (OpenClawGateway 内部链路,审计日志不可篡改口径仍在)。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 openclawChannels(inc-125),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { OpenClawGateway } from '../openclaw/OpenClawGateway'
import type { OpenClawOperationRequest } from '../types/openclaw'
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

}
