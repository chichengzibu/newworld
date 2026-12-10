/**
 * New World - IPC服务器
 * 【P1-10】残留通道(conversation:export / agent:list / llm:chat /
 *   webcontainer:renderer-ready)的字符串收拢到 ../ipc/channelRegistry 的
 *   conversationChannels/agentChannels/llmChannels/webcontainerChannels(inc-134),
 *   本文件 handler 一律引用常量;契约见 registry 的 schema。
 */

import { ipcMain } from 'electron';
import { LogManager } from './LogManager';

// M1 P0-1: 静态 import 替换 require — 避免 esbuild bundle 后 require fail
/**
 * 【v4.9 修】执行模式的两档判定必须是静态 import。
 *
 * 此前用 `require('../task/TaskExecutionMode')` 写在 handler 内部 ——
 * 开发期（ts-node / vite dev）能跑，但打包成 dist-electron/main.js 之后
 * 那个相对路径已经不存在，handler 一调就抛：
 *   Cannot find module '../task/TaskExecutionMode'
 * 后果：`execution:mode:get/set` 两个 IPC **整条失效** ——
 * 用户在设置页切"纯对话/执行"看起来成功了（前端乐观更新），
 * 实际从未落盘；也是 /goal 在纯对话下拦不住的原因。
 * e2e goal-mode.spec.ts 把它暴露出来。
 */
import { ConversationExporter } from '../utils/ConversationExporter';
import { LlmClient } from '../llm/LlmClient';
import { EventBus } from '../runtime/bridge/EventBus';
// M1 P0-4: 静态 import runD5 (修复 d5:run 内部 require 在 bundled main.js 路径错位, qa report line 184)
import { registerDialogAndBackupIpc } from '../ipc/dialog-backup';
import { registerWindowIpc } from '../ipc/window';
import { registerAppConfigIpc } from '../ipc/app-config';
import { registerSkillsIpc } from '../ipc/skills';
import { registerSandboxIpc } from '../ipc/sandbox';
import { registerInsightIpc } from '../ipc/insight';
import { registerNovaIpc } from '../ipc/nova';
import { registerChannelIpc } from '../ipc/channel';
import { registerModelsIpc } from '../ipc/models';
import { registerPermissionsIpc } from '../ipc/permissions';
import { registerFileIpc } from '../ipc/file';
import { registerTaskIpc } from '../ipc/task';
import { registerTaskLogIpc } from '../ipc/task-log';
import { registerGatewayIpc } from '../ipc/gateway';
import { registerLearningIpc } from '../ipc/learning';
import { registerScheduleIpc } from '../ipc/schedule';
import { registerPluginIpc } from '../ipc/plugin';
import { registerOfficeTemplateIpc } from '../ipc/officeTemplate';
import { registerHermesIpc } from '../ipc/hermes';
import { registerModelUsageIpc } from '../ipc/model-usage';
import { registerCrashIpc } from '../ipc/crash';
import { registerRoutingIpc } from '../ipc/routing';
import { registerChannelConfigIpc } from '../ipc/channel-config';
import { registerExecutionIpc } from '../ipc/execution';
import { registerLlmConfigIpc } from '../ipc/llm-config';
import { registerChatIpc } from '../ipc/chat';
import { registerMcpIpc } from '../ipc/mcp';
import { registerOpenClawIpc } from '../ipc/openclaw';
import { registerIMWebhookIpc } from '../ipc/im-webhook';
import { registerGitCredentialIpc } from '../ipc/git';
import { registerConnectorConfigIpc } from '../ipc/connector-config';
import { registerConnectorMailIpc } from '../ipc/connector-mail';
import { registerDemoIpc } from '../ipc/demo';
import { conversationChannels, agentChannels, llmChannels, webcontainerChannels } from '../ipc/channelRegistry';
import type { IpcContext } from '../ipc/types';
/**
 * 【v4.9 修】同 TaskExecutionMode 的打包坑：D3 / A5 的 handler 里
 * 用 `require('../skill/builtin/...')` 引本地模块，打包成 dist-electron/main.js
 * 后相对路径失效 → `d3-demo:run` / `a5-demo:run` 两个 IPC 一调就抛
 * "Cannot find module"。d5-demo 早就改成静态 import 了，这两个漏了。
 * 由 tests/unit/ipc-bundle-safety.test.ts 全面扫描兜住。
 */
/**
 * 【v4.9 打包安全】handler 里对**本地模块**用 `require('../xxx')` 是打包陷阱：
 * 开发期能跑，打包成 dist-electron/main.js 后相对路径不存在 → 一调就抛
 * "Cannot find module"。曾导致 execution:mode、d3-demo、a5-demo 三个 IPC 静默失效。
 *
 * 这里把 IpcServer 里所有本地 require 收敛成静态 import（已确认这些模块
 * 都不反向依赖 IpcServer，无循环依赖）。守卫见 tests/unit/ipc-bundle-safety.test.ts。
 */
import { CapabilityRegistry } from '../contracts/CapabilityRegistry';
// NOVA #003-C · M2 BootDirector 桥接接口(第②笔) — main.ts 把 BootDirector + SplashWindow
//   挂到这里, 本文件两个 nova:* handler 只经接口调用, 不直接 import 业务单例,
//   避免 IpcServer → electron 启动时序耦合。Bridge 未挂载时 handler 静默 no-op。
// 【v4.10】类型定义已移到 electron/ipc/types.ts（域模块也要用它，且不能 import 本文件
//   以免循环依赖）。这里 re-export 保持既有 import 路径不变。
export type { NovaBootBridge } from '../ipc/types';
import type { NovaBootBridge } from '../ipc/types';
import { removeIpcHandlers } from './ipcHandlerCleanup';

export class IpcServer {
  private static instance: IpcServer;
  private log = LogManager.getInstance();
  private handlers: Map<string, Function> = new Map();

  private constructor() {}

  // ========== NOVA #003-C · M2 — BootDirector bridge(第②笔) ==========
  // 见 nova:renderer-ready handler(本类 registerHandlers 内)
  private novaBoot: NovaBootBridge | null = null;
  public setNovaBootBootBridge(bridge: NovaBootBridge | null): void { this.novaBoot = bridge; }
  get novaBootBridge(): NovaBootBridge | null { return this.novaBoot; }


  public static getInstance(): IpcServer {
    if (!IpcServer.instance) {
      IpcServer.instance = new IpcServer();
    }
    return IpcServer.instance;
  }

  /**
   * 【v4.10 拆分】把本实例的依赖打包成 IpcContext，交给各域注册函数。
   *
   * 域模块只拿到 log 与 novaBoot 两样 —— 它们不 import IpcServer，
   * 因此没有循环依赖，也能在单测里直接构造 ctx。
   */
  private ipcContext(): IpcContext {
    return { log: this.log, novaBoot: this.novaBoot };
  }

  public registerHandlers(): void {
    this.log.info('注册IPC处理器');

    // 先移除所有已有的处理器，避免重复注册导致的问题
    removeIpcHandlers(ipcMain, this.handlers.keys());
    this.handlers.clear();

    // ========== 文件选择器 + 本地备份（已拆到 electron/ipc/dialog-backup.ts）==========
    registerDialogAndBackupIpc(this.ipcContext());

    // ========== 窗口管理（已拆到 electron/ipc/window.ts）==========
    registerWindowIpc(this.ipcContext());

    // ========== OpenClaw 网关（已拆到 electron/ipc/gateway.ts） ==========
    registerGatewayIpc(this.ipcContext());









    // ========== Hermes 记忆与嵌入（已拆到 electron/ipc/hermes.ts） ==========
    registerHermesIpc(this.ipcContext());






    // ========== 技能管理（已拆到 electron/ipc/skills.ts，29 个 channel）==========
    registerSkillsIpc(this.ipcContext());

    /**
     * 【M4-B】技能/工具效果判定 —— 把学习闭环收集到的数据变成可读结论。
     *
     * 此前 SkillEffectivenessTracker 收集了调用与成败,但【零读取方】——
     * 数据进了 skill-stats.json 就再没人看过。本通道是它的第一个读取方。
     */
    // ========== 成本洞察（已拆到 electron/ipc/insight.ts） ==========
    registerInsightIpc(this.ipcContext());











    /**
     * 【M4-V】查当前裁判能不能用。
     *
     * 界面用它决定"启用裁判对照"的勾选框能不能勾 —— 门禁不通过时
     * 勾选框禁用,并把**具体哪一项不达标**写给用户看。
     */


    // ========== 学习闭环（已拆到 electron/ipc/learning.ts） ==========
    registerLearningIpc(this.ipcContext());












    // ========== Nova 握手/搜索/语音（已拆到 electron/ipc/nova.ts） ==========
    registerNovaIpc(this.ipcContext());









    // ========== 应用信息 + 通用配置（已拆到 electron/ipc/app-config.ts）==========
    registerAppConfigIpc(this.ipcContext());

    // ========== 连接器配置（日历订阅源，已拆到 electron/ipc/connector-config.ts） ==========
    registerConnectorConfigIpc(this.ipcContext());

    // ========== 邮箱查看（收件箱列举 / 单封读取，inc-66，已拆到 electron/ipc/connector-mail.ts） ==========
    registerConnectorMailIpc(this.ipcContext());


    // ========== 模型管理（已拆到 electron/ipc/models.ts） ==========
    registerModelsIpc(this.ipcContext());










    // ========== 权限集管理（已拆到 electron/ipc/permissions.ts） ==========
    registerPermissionsIpc(this.ipcContext());










    // ========== 会话与消息（已拆到 electron/ipc/chat.ts） ==========
    registerChatIpc(this.ipcContext());













    // ========== 任务执行（已拆到 electron/ipc/task.ts） ==========
    registerTaskIpc(this.ipcContext());







    // ========== 执行模式（已拆到 electron/ipc/execution.ts） ==========
    registerExecutionIpc(this.ipcContext());



    // ========== 任务日志（已拆到 electron/ipc/task-log.ts） ==========
    registerTaskLogIpc(this.ipcContext());








    // ========== 文件解析与产物打开（已拆到 electron/ipc/file.ts） ==========
    registerFileIpc(this.ipcContext());







    // ========== 对话导出 ==========

    ipcMain.handle(conversationChannels.export, async (_, conversation: any, format: 'markdown' | 'pdf' | 'word', outputPath?: string) => {
      try {
        const exporter = ConversationExporter.getInstance();
        const result = await exporter.exportConversation(conversation, {
          format,
          outputPath: outputPath || ''
        });
        return {
          success: result.success,
          data: {
            filePath: result.filePath,
            actualFormat: result.actualFormat,
            degraded: result.degraded,
          },
          error: result.error,
          guidance: result.guidance,
        };
      } catch (error) {
        this.log.error('conversation:export 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== OpenClaw 执行引擎（已拆到 electron/ipc/openclaw.ts） ==========
    registerOpenClawIpc(this.ipcContext());





    // ========== MCP 服务管理（已拆到 electron/ipc/mcp.ts） ==========
    registerMcpIpc(this.ipcContext());

    // ========== 私有 HTTPS Git 凭据（加密存储，仅主进程注入） ==========
    registerGitCredentialIpc(this.ipcContext());




















    // ========== 崩溃报告（已拆到 electron/ipc/crash.ts） ==========
    registerCrashIpc(this.ipcContext());






    // ========== Agent 能力域 (W3 新增) ==========
    // 注：agent:think / agent:spawn 曾在这里返回 stub:true 假决策，零消费者，已删除。
    // 真实 agent 决策走 LlmAgentBrain / SubtaskOrchestrator（不经 IPC）。
    ipcMain.handle(agentChannels.list, async () => {
      try {
        const reg = CapabilityRegistry.getInstance();
        return { success: true, data: reg.listDomains() };
      } catch (error) {
        this.log.error('agent:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== IM 通道（已拆到 electron/ipc/channel.ts） ==========
    registerChannelIpc(this.ipcContext());







    // ========== IM 消息路由（已拆到 electron/ipc/routing.ts） ==========
    registerRoutingIpc(this.ipcContext());

    // ========== 模型评分与用量（已拆到 electron/ipc/model-usage.ts） ==========
    registerModelUsageIpc(this.ipcContext());







    // ========== P7 Sandbox 能力域 (W3 新增) ==========
    // ========== 沙箱双闸门（已拆到 electron/ipc/sandbox.ts） ==========
    registerSandboxIpc(this.ipcContext());



    // 注：sandbox:detect/run/preview/stop 四个纯 stub handler 已删除（零消费者，
    // 返回的是假 docker 探测/假 exitCode）。真实沙箱档位走 sandbox:get/set-approval-config，
    // 执行走 electron/sandbox/ 下的 WebContainerRunner / JupyterRunner。
    // insight:trace:start/end 也曾返回假 span，零消费者，已删除。

    // ========== Insight 能力域 (W3 新增) ==========

    // ========== 内置 Demo 场景（已拆到 electron/ipc/demo.ts） ==========
    registerDemoIpc(this.ipcContext());

    // ========== IM 平台凭据配置（已拆到 electron/ipc/channel-config.ts） ==========
    registerChannelConfigIpc(this.ipcContext());
    registerIMWebhookIpc(this.ipcContext());









    // ========== LLM Provider 配置（已拆到 electron/ipc/llm-config.ts） ==========
    registerLlmConfigIpc(this.ipcContext());



    ipcMain.handle(llmChannels.chat, async (_: any, args: { messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; model?: string; maxTokens?: number; provider?: 'openai' | 'anthropic' | 'zhipu' }) => {
      try {
        const result = await LlmClient.getInstance().chat({
          model: args.model ?? '',
          messages: args.messages,
          maxTokens: args.maxTokens,
          provider: args.provider,
        })
        return { success: result.ok, data: result, error: result.error }
      } catch (error) {
        this.log.error('llm:chat 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // ============ W13: WebContainerRunner renderer-ready 接收(renderer 加载 @webcontainer/api 后回 ack) ============
    ipcMain.handle(webcontainerChannels.rendererReady, async () => {
      try {
        void EventBus.getInstance().publish('webcontainer:renderer-acknowledged', { ts: Date.now() })
        return { ok: true }
      } catch (error) {
        this.log.error('webcontainer:renderer-ready 失败', error)
        return { ok: false, error: String(error) }
      }
    })

    // ========== 定时任务（已拆到 electron/ipc/schedule.ts） ==========
    registerScheduleIpc(this.ipcContext());
    // ========== 插件 SDK 管理（已拆到 electron/ipc/plugin.ts） ==========
    registerPluginIpc(this.ipcContext());
    // ========== 用户 Office 模板目录（已拆到 electron/ipc/officeTemplate.ts） ==========
    registerOfficeTemplateIpc(this.ipcContext());






    this.log.info('IPC处理器注册完成');
  }

  public register(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any): void {
    this.handlers.set(channel, handler);
    ipcMain.handle(channel, handler);
    this.log.debug(`注册IPC处理器: ${channel}`);
  }

  public unregister(channel: string): void {
    this.handlers.delete(channel);
    ipcMain.removeHandler(channel);
    this.log.debug(`移除IPC处理器: ${channel}`);
  }

  public destroy(): void {
    removeIpcHandlers(ipcMain, this.handlers.keys());
    this.handlers.clear();
    IpcServer.instance = null as any;
    this.log.info('IPC服务器已销毁');
  }
}
