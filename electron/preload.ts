/**
 * New World - 预加载脚本（入口）
 *
 * 职责：
 * 1. 暴露安全的contextBridge API
 * 2. 隔离主进程和渲染进程
 * 3. 提供类型安全的IPC调用接口
 *
 * P1-10 模块拆分：通道常量→ ./preload/channels.ts；类型定义→ ./preload/types.ts；
 * 各 API 命名空间→ ./preload/api/*.ts。本文件只负责组合与暴露，不再添加实现。
 */
import { contextBridge } from 'electron';

// Sentry 渲染↔主进程桥接:必须在 preload 顶部引入,使渲染端事件能转发到主进程上报。
import '@sentry/electron/preload';

import { dialog, window, app, errors, shortcut } from './preload/api/appShell';
import { config, gitCredentials, backup, connectorCalendar, connectorEmail, connectorWebDav, connectorGitHub } from './preload/api/configBackup';
import { gateway, models, permissions } from './preload/api/gatewayModels';
import { chat } from './preload/api/chat';
import { task, execution, file, conversation } from './preload/api/tasks';
import { openclaw, channel, sandbox, command } from './preload/api/agentRuntime';
import { hermes, learning } from './preload/api/memory';
import { skills, mcp, d5 } from './preload/api/skillsMcp';
import { insight } from './preload/api/insight';
import { plugin, officeTemplate } from './preload/api/pluginsOffice';
import { hooks } from './preload/api/hooks';
import { mcpExposure } from './preload/api/mcpExposure';
import { channelConfig, channelWebhook, demo } from './preload/api/imIntegration';
import { nova, autoUpdater, schedule, browser } from './preload/api/system';

// ========== API对象 ==========

const electronAPI = {
  // ========== 文件选择器 ==========
  dialog,
  // ========== 窗口管理 ==========
  window,
  // ========== 应用信息 ==========
  app,
  // ========== 错误台账(渲染端错误上报, P0 工程规范可观测性) ==========
  errors,
  // ========== 全局配置 ==========
  config,
  // ========== 连接器配置（日历订阅源 / 邮箱 / 云盘 / GitHub；含 inc-63 撤销授权） ==========
  connectorCalendar,
  connectorEmail,
  connectorWebDav,
  connectorGitHub,
  // ========== 私有 HTTPS Git 凭据 ==========
  gitCredentials,
  // ========== 本地备份：配置/技能导出导入，无账号云同步 ==========
  backup,
  // ========== 网关管理 ==========
  gateway,
  // ========== 模型管理 ==========
  models,
  // ========== 权限管理 ==========
  permissions,
  // ========== 聊天管理 ==========
  chat,
  // ========== 任务执行 ==========
  task,
  // ========== 执行模式 ==========
  execution,
  // ========== 文件操作 ==========
  file,
  // ========== 对话导出 ==========
  conversation,
  // ========== OpenClaw 核心执行引擎 ==========
  openclaw,
  // ========== Hermes 记忆管理 ==========
  hermes,
  // ========== 技能管理 ==========
  skills,
  // ========== MCP 配置管理 ==========
  mcp,
  // ========== Hermes 学习统计 ==========
  learning,
  // ========== Channel 能力域 (W3 新增) ==========
  channel,
  // ========== Sandbox 档位配置（真实实现） ==========
  // detect/run/preview/stop 四个 stub 方法已删除，档位配置是真实实现，保留：
  sandbox,
  // ========== Insight 能力域 (W3 新增) ==========
  // traceStart/traceEnd 的假 span 方法已删除（零消费者）；成本/定价是真实实现，保留：
  insight,
  // ========== 插件 SDK (Plugin SDK) ==========
  // 信任模型:启用插件在主进程内执行,无沙箱;工具默认走 ToolGate 确认门。
  plugin,
  // ========== 用户级生命周期 hooks (inc-413) ==========
  // 信任模型:hook 命令以用户权限在本机 shell 执行;总开关可一键停用。
  hooks,
  // ========== MCP 暴露开关 (inc-416) ==========
  // 信任模型:暴露面 v1 只读三工具;开关默认关闭;调用仍走 OpenClaw 权限校验与审计。
  mcpExposure,
  // ========== 用户 Office 模板目录 IPC ==========
  officeTemplate,
  // ========== W7.0.2: D5 录屏转技能 IPC ==========
  d5,
  // ========== W12.B: IM 账号配置 IPC ==========
  channelConfig,
  channelWebhook,
  // ========== W13.A: 5 demo IPC ==========
  demo,
  // ========== NOVA #003-C · M2 — Boot handshake(第②笔, 纯追加) ==========
  //   渲染端 Chat 壳首帧后 → window.electronAPI.nova.notifyRendererReady()
  //   splash 只消费 nova:boot-event 真实日志流; 跳过入口已移除
  nova,
  // ========== Phase 4 Task 4: Auto-updater API ==========
  autoUpdater,
  // ========== 定时任务 Schedule ==========
  schedule,
  // ========== 命令确认 (v3 #5 弹窗, #002-v3 步骤 2.6/2.7) ==========
  // 主进程经 BrowserWindow.webContents.send('command:confirm-request') 推送,
  // 渲染端 (Chat.vue 弹窗组件) 监听并回执。此处只暴露 IPC, 不暴露 UI 细节。
  command,
  // ========== 应用内浏览器面板 (v4.16) ==========
  browser,
  // ========== 全局快捷键事件(inc-142: 托盘「新建会话」+ Ctrl+Alt+N 默认加速键) ==========
  shortcut,
};

// ========== 暴露API ==========

contextBridge.exposeInMainWorld('electronAPI', electronAPI);

// 类型声明
declare global {
  interface Window {
    electronAPI: typeof electronAPI;
  }
}
