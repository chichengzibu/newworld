/**
 * IPC 域：MCP 服务管理（mcp:*，14 个）
 *
 * 【承载】配置 CRUD：list / add / update / remove / toggle / test；
 * 运行时生命周期：start-server / stop-server / start-all-enabled / stop-all；
 * 查询与调用：list-servers / list-tools / list-tools-by-server / invoke。
 *
 * 【两套东西别混】配置（ConfigStore 里的 mcpServers）与运行时
 * （McpManager 里的进程与工具表）是两层。add/update/remove 只改配置，
 * 要生效得 start-server；stop-all 只停进程，不删配置。
 *
 * 【invoke 的两种寻址】qualifiedName（server.tool 全名）或
 * server + toolName。任一缺失直接报错，不猜。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { McpManager } from '../mcp/McpManager'
import { LlmAgentBrain } from '../agent/LlmAgentBrain'
import { ConfigStore } from '../core/ConfigStore'
import type { McpServerConfig, McpInvokeResult, McpServerStatus, McpTool } from '../mcp/types'
import type { IpcContext } from './types'

export function registerMcpIpc(ctx: IpcContext): void {
    // ========== MCP 配置管理 ==========
    
    ipcMain.handle('mcp:list', () => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        return { success: true, data: mcpServers };
      } catch (error) {
        ctx.log.error('mcp:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('mcp:add', (_, data: any) => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        
        // 检查名称是否已存在
        const existingServer = mcpServers.find((server: any) => server.name === data.name);
        if (existingServer) {
          return { success: false, error: 'MCP Server 名称已存在' };
        }

        // 添加新服务器
        const newServer = {
          ...data,
          id: `mcp_${Date.now()}`
        };
        mcpServers.push(newServer);
        configStore.set('mcp.servers', mcpServers);
        
        ctx.log.info('MCP Server 添加成功', { name: data.name });
        return { success: true, data: newServer };
      } catch (error) {
        ctx.log.error('mcp:add 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('mcp:update', (_, data: any) => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        
        // 查找并更新服务器
        const index = mcpServers.findIndex((server: any) => server.name === data.name);
        if (index === -1) {
          return { success: false, error: 'MCP Server 不存在' };
        }

        mcpServers[index] = { ...mcpServers[index], ...data };
        configStore.set('mcp.servers', mcpServers);
        
        ctx.log.info('MCP Server 更新成功', { name: data.name });
        return { success: true, data: mcpServers[index] };
      } catch (error) {
        ctx.log.error('mcp:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('mcp:remove', (_, name: string) => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        
        // 查找并删除服务器
        const index = mcpServers.findIndex((server: any) => server.name === name);
        if (index === -1) {
          return { success: false, error: 'MCP Server 不存在' };
        }

        mcpServers.splice(index, 1);
        configStore.set('mcp.servers', mcpServers);
        
        ctx.log.info('MCP Server 删除成功', { name });
        return { success: true };
      } catch (error) {
        ctx.log.error('mcp:remove 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('mcp:toggle', (_, name: string, enabled: boolean) => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        
        // 查找并更新服务器
        const index = mcpServers.findIndex((server: any) => server.name === name);
        if (index === -1) {
          return { success: false, error: 'MCP Server 不存在' };
        }

        mcpServers[index].enabled = enabled;
        configStore.set('mcp.servers', mcpServers);
        
        ctx.log.info('MCP Server 状态更新成功', { name, enabled });
        return { success: true };
      } catch (error) {
        ctx.log.error('mcp:toggle 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('mcp:test', async (_, name: string) => {
      try {
        const configStore = ConfigStore.getInstance();
        const mcpServers = configStore.get('mcp.servers') || [];
        
        // 查找服务器
        const server = mcpServers.find((s: any) => s.name === name);
        if (!server) {
          return { success: false, error: 'MCP Server 不存在' };
        }

        // 测试连接 - 这里是模拟，实际项目中应该调用真正的 MCP 客户端
        ctx.log.info('测试 MCP Server 连接', { name });
        
        // 模拟连接测试
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // 假设连接成功
        return { success: true };
      } catch (error) {
        ctx.log.error('mcp:test 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== M1: MCP 运行时 (stdio + filesystem server PoC) ==========
    // 启动一个 server (按 config)
    ipcMain.handle('mcp:start-server', async (_, config: McpServerConfig) => {
      try {
        const mgr = McpManager.getInstance();
        const status = await mgr.startServer(config);
        if (status.state !== 'ready') {
          // 启动失败 (crashed) — throw 让渲染端 catch 拿到 lastError (而不是返 success:false 假装没崩)
          const err = new Error(
            `MCP server "${config.name}" failed to start: ${status.lastError ?? 'unknown error'}`
          );
          ctx.log.error('mcp:start-server server not ready', err);
          throw err;
        }
        // 【M3-A】server 就绪 → 工具同步进 agent,LLM 才能用上
        try {
          await LlmAgentBrain.getInstance().syncMcpTools();
        } catch (e) {
          ctx.log.warn('mcp:start-server 工具同步失败(非致命)', e);
        }
        return { success: true, data: status };
      } catch (error) {
        ctx.log.error('mcp:start-server 失败', error);
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    });

    // 停止一个 server
    ipcMain.handle('mcp:stop-server', async (_, name: string) => {
      try {
        const mgr = McpManager.getInstance();
        await mgr.stopServer(name);
        // 【M3-A】server 停了,它提供的工具也要从 agent 工具表移除 ——
        // 否则 LLM 会一直尝试调用一个已经死掉的工具。
        try {
          const removed = LlmAgentBrain.getInstance().removeMcpToolsOfServer(name);
          if (removed > 0) ctx.log.info('mcp:stop-server 已移除 agent 工具', { name, removed });
        } catch (e) {
          ctx.log.warn('mcp:stop-server 工具移除失败(非致命)', e);
        }
        return { success: true };
      } catch (error) {
        ctx.log.error('mcp:stop-server 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 列出所有 server 状态
    ipcMain.handle('mcp:list-servers', async () => {
      try {
        const mgr = McpManager.getInstance();
        return { success: true, data: mgr.listServers() satisfies McpServerStatus[] };
      } catch (error) {
        ctx.log.error('mcp:list-servers 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 列出所有 server 的所有 tools (聚合, 带 server 字段)
    ipcMain.handle('mcp:list-tools', async () => {
      try {
        const mgr = McpManager.getInstance();
        const tools = await mgr.listAllTools();
        return { success: true, data: tools satisfies Array<McpTool & { server: string }> };
      } catch (error) {
        ctx.log.error('mcp:list-tools 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 列出所有 server 的 tools (按 server 分组)
    ipcMain.handle('mcp:list-tools-by-server', async () => {
      try {
        const mgr = McpManager.getInstance();
        return { success: true, data: mgr.listServerTools() satisfies Record<string, McpTool[]> };
      } catch (error) {
        ctx.log.error('mcp:list-tools-by-server 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 调用一个 tool
    // payload: { server: string, toolName: string, args: Record<string, unknown> }
    //        或 { qualifiedName: '<server>:<tool>', args: Record<string, unknown> }
    ipcMain.handle('mcp:invoke', async (_, payload: {
      server?: string;
      toolName?: string;
      qualifiedName?: string;
      args?: Record<string, unknown>;
    }) => {
      try {
        const mgr = McpManager.getInstance();
        let result: McpInvokeResult;
        if (payload.qualifiedName) {
          result = await mgr.invokeByName(payload.qualifiedName, payload.args ?? {});
        } else if (payload.server && payload.toolName) {
          result = await mgr.invoke({
            server: payload.server,
            toolName: payload.toolName,
            args: payload.args ?? {},
          });
        } else {
          return { success: false, error: 'mcp:invoke 需要 server+toolName 或 qualifiedName' };
        }
        return { success: result.success, data: result, error: result.error };
      } catch (error) {
        ctx.log.error('mcp:invoke 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 启动所有 enabled 的 server (config-driven, 给 main.ts boot 时用)
    ipcMain.handle('mcp:start-all-enabled', async () => {
      try {
        const configStore = ConfigStore.getInstance();
        const servers = (configStore.get('mcp.servers') ?? []) as McpServerConfig[];
        const mgr = McpManager.getInstance();
        const results: McpServerStatus[] = [];
        for (const cfg of servers) {
          if (!cfg.enabled) continue;
          const status = await mgr.startServer(cfg);
          results.push(status);
        }
        return { success: true, data: results };
      } catch (error) {
        ctx.log.error('mcp:start-all-enabled 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 停止所有 server (app 退出时用)
    ipcMain.handle('mcp:stop-all', async () => {
      try {
        const mgr = McpManager.getInstance();
        await mgr.stopAll();
        return { success: true };
      } catch (error) {
        ctx.log.error('mcp:stop-all 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
