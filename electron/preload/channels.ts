/**
 * IPC 通道名常量表（自 electron/preload.ts 拆出；P1-10 模块拆分）。
 * 仅放通道字符串；handler 注册见 electron/ipc/*，渲染端调用见 preload/api/*。
 */

// ========== IPC通道定义 ==========

export const IpcChannels = {
  // ========== NOVA #003-C · M2 — BootDirector handshake(第②笔, 纯追加) ==========
  //   命名空间 nova:* 为纯追加,与既有命名空间不冲突(inc-162 后 webcontainer:* 已随零消费者审计移除)
  //   交叉引用: nova.ts 的 nova:renderer-ready handler
  //   splash.html 在 window.electronAPI.nova 下消费 onBootEvent 真实日志流
  NOVA_RENDERER_READY: 'nova:renderer-ready',
  NOVA_BOOT_EVENT: 'nova:boot-event',
  NOVA_SEARCH: 'nova:search',
  NOVA_SEARCH_GET_SETTINGS: 'nova:search:get-settings',
  NOVA_SEARCH_SET_SETTINGS: 'nova:search:set-settings',
  NOVA_VOICE_GET_SETTINGS: 'nova:voice:get-settings',
  NOVA_VOICE_SET_SETTINGS: 'nova:voice:set-settings',
  NOVA_AUDIO_CLI_DIAGNOSE: 'nova:audio:cli:diagnose',
  NOVA_AUDIO_CLI_STARTUP: 'nova:audio:cli:startup',
  NOVA_AUDIO_CLI_HISTORY: 'nova:audio:cli:history',
  NOVA_AUDIO_CLI_HISTORY_EXPORT: 'nova:audio:cli:history:export',
  NOVA_AUDIO_CLI_HISTORY_IMPORT: 'nova:audio:cli:history:import',

  // 文件选择器
  DIALOG_OPEN_FILE: 'dialog:openFile',
  DIALOG_SAVE_FILE: 'dialog:saveFile',
  DIALOG_SELECT_DIRECTORY: 'dialog:selectDirectory',

  // 窗口管理
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_IS_MAXIMIZED: 'window:isMaximized',
  WINDOW_ON_MAXIMIZE_CHANGE: 'window:onMaximizeChange',
  WINDOW_SET_ALWAYS_ON_TOP: 'window:setAlwaysOnTop',
  WINDOW_IS_ALWAYS_ON_TOP: 'window:isAlwaysOnTop',
  WINDOW_SET_EDGE_HIDE: 'window:setEdgeHide',
  WINDOW_IS_EDGE_HIDE: 'window:isEdgeHide',
  WINDOW_SHOW_MINI: 'window:showMini',
  WINDOW_HIDE_TO_TRAY: 'window:hideToTray',

  // 应用内浏览器面板（v4.16，WebContentsView 嵌入主窗）
  BROWSER_PANEL_SHOW: 'browser:panel:show',
  BROWSER_PANEL_HIDE: 'browser:panel:hide',
  BROWSER_PANEL_NAVIGATED: 'browser:panel:navigated',
  BROWSER_PANEL_SET_BOUNDS: 'browser:panel:set-bounds',
  BROWSER_PANEL_STATE: 'browser:panel:state',
  BROWSER_PANEL_GO: 'browser:panel:go',
  BROWSER_PANEL_CLOSE: 'browser:panel:close',
  BROWSER_PANEL_CONNECT_CDP: 'browser:panel:connect-cdp',
  BROWSER_PANEL_DISCONNECT_CDP: 'browser:panel:disconnect-cdp',



  // 网关管理
  GATEWAY_START: 'gateway:start',
  GATEWAY_STOP: 'gateway:stop',
  GATEWAY_RESTART: 'gateway:restart',
  GATEWAY_STATUS: 'gateway:status',
  GATEWAY_LOGS: 'gateway:logs',
  GATEWAY_CONFIG_GET: 'gateway:config:get',
  GATEWAY_CONFIG_SET: 'gateway:config:set',
  GATEWAY_AUTH_TOKEN: 'gateway:auth-token',
  GATEWAY_ON_STATUS_CHANGE: 'gateway:onStatusChange',
  GATEWAY_ON_LOG: 'gateway:onLog',

  // 全局配置
  CONFIG_GET: 'config:get',
  CONFIG_SET: 'config:set',
  CONFIG_GET_ALL: 'config:getAll',
  CONFIG_CLEAR_DIALOG_MEMORY: 'config:clearDialogMemory',

  // ========== 连接器配置（inc-38 日历订阅源；inc-39 邮箱账号；inc-45 云盘账号；inc-49 GitHub 账号；口令/令牌脱敏，save 只写主进程） ==========
  CONNECTOR_CALENDAR_GET: 'connector:calendar:get',
  CONNECTOR_CALENDAR_SET: 'connector:calendar:set',
  CONNECTOR_CALENDAR_TEST: 'connector:calendar:test',

  CONNECTOR_EMAIL_GET: 'connector:email:get',
  CONNECTOR_EMAIL_SET: 'connector:email:set',
  CONNECTOR_EMAIL_TEST: 'connector:email:test',

  // inc-66 邮箱查看：收件箱列举 / 单封读取（只读；html 字段展示层渲染前必须消毒）
  CONNECTOR_EMAIL_LIST: 'connector:email:list',
  CONNECTOR_EMAIL_READ: 'connector:email:read',
  CONNECTOR_EMAIL_SEARCH: 'connector:email:search',
  // inc-68 查看器附件下载：用户经保存对话框显式选路径，'wx' 不覆盖既有文件
  CONNECTOR_EMAIL_DOWNLOAD: 'connector:email:download',

  CONNECTOR_WEBDAV_GET: 'connector:webdav:get',
  CONNECTOR_WEBDAV_SET: 'connector:webdav:set',
  CONNECTOR_WEBDAV_TEST: 'connector:webdav:test',

  CONNECTOR_GITHUB_GET: 'connector:github:get',
  CONNECTOR_GITHUB_SET: 'connector:github:set',
  CONNECTOR_GITHUB_TEST: 'connector:github:test',

  // inc-63 撤销授权：断开连接并彻底清除凭据（与 set 的「留空保留已存凭据」语义相反）
  CONNECTOR_CALENDAR_REVOKE: 'connector:calendar:revoke',
  CONNECTOR_EMAIL_REVOKE: 'connector:email:revoke',
  CONNECTOR_WEBDAV_REVOKE: 'connector:webdav:revoke',
  CONNECTOR_GITHUB_REVOKE: 'connector:github:revoke',

  // 私有 HTTPS Git 凭据（只回传脱敏视图；secret 仅在保存时写入主进程）
  GIT_CREDENTIALS_LIST: 'git:credentials:list',
  GIT_CREDENTIALS_STATUS: 'git:credentials:status',
  GIT_CREDENTIALS_SAVE: 'git:credentials:save',
  GIT_CREDENTIALS_REMOVE: 'git:credentials:remove',

  // 本地备份（无服务器方案的导出导入通道）
  BACKUP_CREATE: 'backup:create',
  BACKUP_LIST: 'backup:list',
  BACKUP_RESTORE: 'backup:restore',
  BACKUP_EXPORT: 'backup:exportToFile',
  BACKUP_EXPORT_SKILLS: 'backup:exportSkills',
  BACKUP_COPY: 'backup:copy',
  BACKUP_OPEN_FOLDER: 'backup:openFolder',

  // 模型管理
  MODELS_LIST: 'models:list',
  MODELS_GET_TEMPLATES: 'models:getTemplates',
  MODELS_GET: 'models:get',
  MODELS_ADD: 'models:add',
  MODELS_UPDATE: 'models:update',
  MODELS_DELETE: 'models:delete',
  MODELS_TOGGLE: 'models:toggle',
  MODELS_TEST: 'models:test',
  MODELS_SYNC_OLLAMA: 'models:syncOllama',
  MODELS_FETCH: 'models:fetch',

  // 权限管理
  PERMISSIONS_LIST: 'permissions:list',
  PERMISSIONS_GET: 'permissions:get',
  PERMISSIONS_ACTIVE: 'permissions:active',
  PERMISSIONS_SET_ACTIVE: 'permissions:setActive',
  PERMISSIONS_CREATE: 'permissions:create',
  PERMISSIONS_UPDATE: 'permissions:update',
  PERMISSIONS_UPDATE_RULE: 'permissions:updateRule',
  PERMISSIONS_DELETE: 'permissions:delete',
  PERMISSIONS_DUPLICATE: 'permissions:duplicate',
  PERMISSIONS_CHECK: 'permissions:check',
  PERMISSIONS_RESET: 'permissions:reset',

  // 聊天管理
  CHAT_CONVERSATIONS: 'chat:conversations',
  CHAT_CONVERSATION_GET: 'chat:conversation:get',
  CHAT_CONVERSATION_CREATE: 'chat:conversation:create',
  CHAT_CONVERSATION_UPDATE: 'chat:conversation:update',
  CHAT_CONVERSATION_DELETE: 'chat:conversation:delete',
  CHAT_CONVERSATION_ARCHIVE: 'chat:conversation:archive',
  CHAT_CONVERSATION_PIN: 'chat:conversation:pin',
  CHAT_CONVERSATION_SEARCH: 'chat:conversation:search',
  CHAT_MESSAGE_SEND: 'chat:message:send',
  CHAT_SCREENSHOT_ASK: 'chat:screenshot:ask',
  CHAT_MESSAGE_STOP: 'chat:message:stop',
  CHAT_MESSAGE_CONTINUE: 'chat:message:continue',
  CHAT_CHECKPOINT_LIST: 'chat:checkpoint:list',
  CHAT_CHECKPOINT_ABANDON: 'chat:checkpoint:abandon',
  CHAT_CHECKPOINTS_LIST: 'chat:checkpoints:list',
  CHAT_LAST_MODEL_GET: 'chat:lastModel:get',
  CHAT_SETTINGS_GET: 'chat:settings:get',
  CHAT_SETTINGS_UPDATE: 'chat:settings:update',
  CHAT_ON_MESSAGE: 'chat:onMessage',
  CHAT_SCREENSHOT_CAPTURED: 'chat:screenshot:captured',
  CHAT_ON_CONVERSATION_UPDATE: 'chat:onConversationUpdate',
  CHAT_ON_STREAM_UPDATE: 'chat:streamUpdate',
  // 【NW】真实 token usage → 生命体 Orb 精确遥测
  CHAT_ON_USAGE: 'chat:usage',

  // 应用信息
  APP_VERSION: 'app:version',
  APP_RUNTIME_INFO: 'app:runtime-info',
  APP_RECOVERY_RESTART_NORMAL: 'app:recovery:restart-normal',
  APP_RECOVERY_ROLLBACK_UPDATE: 'app:recovery:rollback-update',
  APP_RECOVERY_REQUEST_SAFE_MODE: 'app:recovery:request-safe-mode',
  APP_RECOVERY_CANCEL_SAFE_MODE: 'app:recovery:cancel-safe-mode',
  APP_IS_AUTO_LAUNCH: 'app:isAutoLaunch',
  APP_SET_AUTO_LAUNCH: 'app:setAutoLaunch',

  // 错误台账(渲染端 → 主进程, 见 electron/core/ErrorLedger.ts)
  ERROR_REPORT: 'error:report',
  ERROR_SUMMARY: 'error:summary',

  // 任务执行
  TASK_CANCEL: 'task:cancel',
  TASK_TOOLS_GET: 'task:toolsGet',
  TASK_GATEWAY_CHECK: 'task:gatewayCheck',

  // 执行模式
  EXECUTION_MODE_GET: 'execution:mode:get',
  EXECUTION_MODE_SET: 'execution:mode:set',

  // 【M1-D】任务计划确认 —— 主进程生成计划后 emit,渲染层弹确认框
  CHAT_ON_TASK_PLAN: 'chat:onTaskPlan',
  CHAT_ON_TASK_STEP: 'chat:onTaskStep',
  CHAT_ON_AGENT_EVENT: 'agent:onEvent',
  CHAT_ON_TOOL_CONFIRM: 'chat:onToolConfirm',
  CHAT_TASK_CONFIRM: 'chat:task:confirm',

  // 【M4-A】技能提案通知 —— 主进程 emit,渲染层 SkillsView 订阅
  SKILLS_NEW_PROPOSAL: 'skills:new-proposal',

  // 任务日志
  TASK_LOG_GET: 'task:log:get',
  TASK_LOG_QUERY: 'task:log:query',
  TASK_LOG_DELETE: 'task:log:delete',
  TASK_LOG_DELETE_BATCH: 'task:log:deleteBatch',
  TASK_LOG_EXPORT: 'task:log:export',
  TASK_LOG_STATS: 'task:log:stats',
  TASK_LOG_RETRY: 'task:log:retry',
  TASK_LOG_CANCEL: 'task:log:cancel',

  // CrashReport 收集器 (P5-T5.4)
  CRASH_LIST: 'crash:list',
  CRASH_GET: 'crash:get',
  CRASH_CLEAR: 'crash:clear',
  CRASH_COUNT: 'crash:count',

  // 文件操作
  FILE_PARSE: 'file:parse',
  FILE_PARSE_BATCH: 'file:parseBatch',
  FILE_EXTRACT_OFFICE: 'file:extract-office',
  FILE_READ_CLIPBOARD_IMAGE: 'file:readClipboardImage',
  FILE_GET_INFO: 'file:getInfo',
  FILE_GET_ALLOWED_EXTENSIONS: 'file:getAllowedExtensions',
  FILE_OPEN: 'file:open',
  FILE_SHOW_IN_FOLDER: 'file:showInFolder',
  FILE_UPLOAD_TO_IM: 'file:upload-to-im',
  FILE_LIST_SUPPORTED_PLATFORMS: 'file:list-supported-platforms',

  // 对话导出
  CONVERSATION_EXPORT: 'conversation:export',

  // OpenClaw 核心执行引擎
  OPENCLAW_EXECUTE: 'openclaw:execute',

  // Hermes 记忆管理
  HERMES_GET_MEMORIES: 'hermes:getMemories',
  HERMES_SAVE_CORE_MEMORY: 'hermes:saveCoreMemory',
  HERMES_LIST_EDITS: 'hermes:listEdits',
  HERMES_ROLLBACK_EDIT: 'hermes:rollbackEdit',
  // 【M3-A】嵌入后端配置 —— 真向量的入口
  HERMES_EMBEDDING_GET: 'hermes:embedding:get',
  HERMES_EMBEDDING_SET: 'hermes:embedding:set',
  HERMES_EMBEDDING_DETECT: 'hermes:embedding:detect',
  HERMES_EMBEDDING_TEST: 'hermes:embedding:test',
  // 【M4-F】用户接受度信号
  LEARNING_RECORD_ACCEPTANCE: 'learning:recordAcceptance',
  LEARNING_GET_ACCEPTANCE: 'learning:getAcceptance',

  // 命令确认 (v3 #5 弹窗): 主进程→渲染 请求确认; 渲染→主进程 回执
  COMMAND_CONFIRM_REQUEST: 'command:confirm-request',
  COMMAND_CONFIRM_REPLY: 'command:confirm-reply',

  // ========== 沙箱双闸门 + 网络归因 (inc-131: 原 agentRuntime.ts 内联字面量,收拢进常量表) ==========
  SANDBOX_GET_APPROVAL_CONFIG: 'sandbox:get-approval-config',
  SANDBOX_SET_APPROVAL_CONFIG: 'sandbox:set-approval-config',
  SANDBOX_GET_NETWORK_ATTRIBUTION: 'sandbox:get-network-attribution',
  SANDBOX_SET_NETWORK_ATTRIBUTION: 'sandbox:set-network-attribution',

  // ========== 技能管理 ==========
  SKILLS_LIST: 'skills:list',
  SKILLS_TOGGLE: 'skills:toggle',
  SKILLS_SET_SECURITY_APPROVAL: 'skills:setSecurityApproval',
  SKILLS_GET_EFFECTIVENESS: 'skills:getEffectiveness',
  // 【M4-E】技能效用对照实验
  SKILLS_RUN_UTILITY_TRIAL: 'skills:runUtilityTrial',
  // 【M4-V】裁判放行门禁状态
  SKILLS_JUDGE_TRUST: 'skills:judgeTrust',
  // 【M4-AG】对照实验的样本量指引
  SKILLS_TRIAL_GUIDANCE: 'skills:trialGuidance',
  // 【M4-X】开源技能库(搜索/推荐/下载安装)
  SKILLS_HUB_SEARCH: 'skills:hub:search',
  SKILLS_HUB_RECOMMEND: 'skills:hub:recommend',
  SKILLS_HUB_REFRESH: 'skills:hub:refresh',
  SKILLS_HUB_INSTALL: 'skills:hub:install',
  // 【M4-AC】安装前预览(列出包内文件/可执行脚本)
  SKILLS_HUB_PREVIEW: 'skills:hub:preview',
  // 【M4-AD】自定义源管理
  SKILLS_HUB_SOURCES_LIST: 'skills:hub:sources:list',
  SKILLS_HUB_SOURCES_ADD: 'skills:hub:sources:add',
  SKILLS_HUB_SOURCES_REMOVE: 'skills:hub:sources:remove',
  SKILLS_GET_UTILITY: 'skills:getUtility',
  SKILLS_RELOAD: 'skills:reload',
  SKILLS_IMPORT_FILE: 'skills:importFile',
  SKILLS_IMPORT_URL: 'skills:importUrl',
  SKILLS_IMPORT_ZIP: 'skills:importZip',
  SKILLS_MERGE_CANDIDATES: 'skills:merge-candidates',
  SKILLS_PERFORM_MERGE: 'skills:perform-merge',
  SKILLS_IMPORT_FOLDER: 'skills:importFolder',
  SKILLS_GET_DIRECTORY_PREVIEW: 'skills:getDirectoryPreview',
  SKILLS_ADD_CUSTOM_DIR: 'skills:addCustomDir',
  SKILLS_REMOVE_CUSTOM_DIR: 'skills:removeCustomDir',
  SKILLS_GET_CUSTOM_DIRS: 'skills:getCustomDirs',
  SKILLS_GET_STORAGE_INFO: 'skills:getStorageInfo',
  SKILLS_REMOVE: 'skills:remove',

  // ========== MCP 配置管理 ==========
  MCP_LIST: 'mcp:list',
  MCP_ADD: 'mcp:add',
  MCP_UPDATE: 'mcp:update',
  MCP_REMOVE: 'mcp:remove',
  MCP_TOGGLE: 'mcp:toggle',
  MCP_TEST: 'mcp:test',

  // ========== M1: MCP 运行时 (stdio + filesystem server PoC) ==========
  MCP_START_SERVER: 'mcp:start-server',
  MCP_STOP_SERVER: 'mcp:stop-server',
  MCP_START_ALL_ENABLED: 'mcp:start-all-enabled',
  MCP_STOP_ALL: 'mcp:stop-all',
  MCP_LIST_SERVERS: 'mcp:list-servers',
  MCP_LIST_TOOLS: 'mcp:list-tools',
  MCP_LIST_TOOLS_BY_SERVER: 'mcp:list-tools-by-server',
  MCP_INVOKE: 'mcp:invoke',
  MCP_LIST_RESOURCES: 'mcp:list-resources',
  MCP_LIST_RESOURCES_BY_SERVER: 'mcp:list-resources-by-server',
  MCP_READ_RESOURCE: 'mcp:read-resource',
  MCP_LIST_PROMPTS: 'mcp:list-prompts',
  MCP_LIST_PROMPTS_BY_SERVER: 'mcp:list-prompts-by-server',
  MCP_GET_PROMPT: 'mcp:get-prompt',
  MCP_ELICITATION_REQUEST: 'mcp:elicit-request',
  MCP_ELICITATION_REPLY: 'mcp:elicit-reply',

  // ========== Hermes 学习统计 ==========
  LEARNING_GET_STATS: 'learning:get-stats',
  LEARNING_RESET: 'learning:reset',
  LEARNING_SAVE_SKILL_PROPOSAL: 'learning:save-skill-proposal',
  LEARNING_GET_PENDING_PROPOSAL: 'learning:get-pending-proposal',
  LEARNING_CLEAR_PENDING_PROPOSAL: 'learning:clear-pending-proposal',
  LEARNING_REVISE_SKILL: 'learning:revise-skill',
  LEARNING_SKILL_HISTORY: 'learning:skill-history',
  LEARNING_ROLLBACK_SKILL: 'learning:rollback-skill',

  // ========== Channel 能力域 (W3 新增) ==========
  CHANNEL_LIST: 'channel:list',
  CHANNEL_HEALTH: 'channel:health',
  CHANNEL_SEND: 'channel:send',
  CHANNEL_MESSAGE_STATS: 'channel:message-stats',
  CHANNEL_MESSAGE_HISTORY: 'channel:message-history',
  CHANNEL_POLLER_STATUS: 'channel:poller-status',
  CHANNEL_INBOUND_STATUS: 'channel:inbound-status',
  CHANNEL_SEND_FAILURE_LEDGER: 'channel:send-failure-ledger',
  CHANNEL_ATTACH_DELIVERY_LEDGER: 'channel:attach-delivery-ledger',
  CHANNEL_ATTACH_DELIVERY_RESUBMIT: 'channel:attach-delivery-resubmit',
  CHANNEL_ATTACH_RETRY_STATUS: 'channel:attach-retry-status',
  CHANNEL_EVENT_HISTORY: 'channel:event-history',
  CHANNEL_SEND_FAILURE_RESEND: 'channel:send-failure-resend',
  CHANNEL_SEND_GUARD_STATE: 'channel:send-guard-state',
  CHANNEL_THREAD_OWNERSHIP_LIST: 'channel:thread-ownership-list',
  CHANNEL_MESSAGE_REACT: 'channel:message-react',
  CHANNEL_ALLOWED_REACTIONS: 'channel:allowed-reactions',
  CHANNEL_MESSAGE_REACTIONS: 'channel:message-reactions',
  CHANNEL_REACTION_REMOVE_OWN: 'channel:reaction-remove-own',
  CHANNEL_MESSAGE_ACTION: 'channel:message-action',
  CHANNEL_PINNED_MESSAGES: 'channel:pinned-messages',
  CHANNEL_REACTION_EVENTS: 'channel:reaction-events',
  CHANNEL_PIN_EVENTS: 'channel:pin-events',
  // 【inc-323】入站媒体内联预览(invoke 通道)
  CHANNEL_READ_INBOUND_MEDIA: 'channel:read-inbound-media',
  // 【inc-323】消息查看器活桥推送通道(main webContents.send; 不计 invoke 通道口径)
  IM_MESSAGE_RECORDED: 'im:message:recorded',
  IM_MESSAGE_MEDIA_UPDATED: 'im:message:media-updated',
  // 【inc-329】附件投递活桥推送通道(main webContents.send; 不计 invoke 通道口径)
  IM_CHANNEL_ATTACH_RECORDED: 'im:channel:attach:recorded',

  // 路由规则
  ROUTING_LIST: 'routing:list',
  ROUTING_ADD: 'routing:add',
  ROUTING_REMOVE: 'routing:remove',

  // 权限
  PERMISSION_LIST: 'permission:list',
  PERMISSION_EXPORT: 'permission:export',
  PERMISSION_IMPORT: 'permission:import',
  PERMISSION_GRANT: 'permission:grant',
  PERMISSION_REVOKE: 'permission:revoke',

  // ClawHub 技能市场

  // ClawHub 远程仓库 (registry)
  CLAWHUB_REGISTRY_LIST: 'skills:clawhub:registry:list',
  CLAWHUB_REGISTRY_INSTALL: 'skills:clawhub:registry:install',

  // 模型评分
  MODEL_RATE: 'model:rate',
  MODEL_LIST_RATINGS: 'model:list-ratings',
  MODEL_GET_STATS: 'model:get-stats',

  // 模型使用量
  MODEL_USAGE_RECORD: 'model:usage-record',
  MODEL_USAGE_TOP: 'model:usage-top',
  MODEL_USAGE_TOTAL: 'model:usage-total',

  // ========== Insight 能力域 (W3 新增) ==========
  INSIGHT_COST_TODAY: 'insight:cost:today',
  INSIGHT_AGENT_RUNS: 'insight:agent-runs',
  INSIGHT_AGENT_RUNS_TRENDS: 'insight:agent-runs:trends',
  INSIGHT_AGENT_RUNS_ANOMALIES: 'insight:agent-runs:anomalies',
  INSIGHT_AGENT_RUNS_BREAKDOWN: 'insight:agent-runs:breakdown',
  INSIGHT_AGENT_RUNS_BUDGET_FORECAST: 'insight:agent-runs:budget-forecast',
  INSIGHT_AGENT_RUNS_ROUTING_EVIDENCE: 'insight:agent-runs:routing-evidence',
  INSIGHT_EXPORT: 'insight:export',
  INSIGHT_AGENT_RUNS_ATTRIBUTION: 'insight:agent-runs:attribution',
  INSIGHT_AGENT_RUNS_USER_PROFILE: 'insight:agent-runs:user-profile',
  // 【P1-9】趋势告警(本地规则:连续失败/成功率/p95/突增/成本烧穿)
  INSIGHT_ALERTS_VIEW: 'insight:alerts:view',
  INSIGHT_ALERTS_CONFIG: 'insight:alerts:config',
  // 【M4-H】模型定价(用户可维护自己的模型单价)
  INSIGHT_GET_PRICING: 'insight:getPricing',
  INSIGHT_SET_PRICING: 'insight:setPricing',
  // ========== 插件 SDK IPC (Plugin SDK) ==========
  PLUGIN_LIST: 'plugin:list',
  PLUGIN_GET: 'plugin:get',
  PLUGIN_ENABLE: 'plugin:enable',
  PLUGIN_DISABLE: 'plugin:disable',
  PLUGIN_REFRESH: 'plugin:refresh',
  PLUGIN_INSTALL: 'plugin:install',

  // ========== 用户级生命周期 hooks IPC (inc-413, G3 生态三件套) ==========
  HOOKS_LIST: 'hooks:list',
  HOOKS_SET_ENABLED: 'hooks:setEnabled',
  HOOKS_ADD: 'hooks:add',
  HOOKS_UPDATE: 'hooks:update',
  HOOKS_REMOVE: 'hooks:remove',
  HOOKS_TEST: 'hooks:test',

  // ========== MCP 暴露开关 IPC (inc-416, G3 生态三件套) ==========
  MCP_EXPOSURE_STATUS: 'mcpExposure:status',
  MCP_EXPOSURE_SET_ENABLED: 'mcpExposure:setEnabled',

  // ========== 用户 Office 模板目录 IPC ==========
  OFFICE_TEMPLATE_LIST: 'officeTemplate:list',
  OFFICE_TEMPLATE_REFRESH: 'officeTemplate:refresh',
  OFFICE_TEMPLATE_REMOVE: 'officeTemplate:remove',
  OFFICE_TEMPLATE_PREVIEW: 'officeTemplate:preview',
  OFFICE_TEMPLATE_IMPORT_MASTER: 'officeTemplate:import-master',

  // ========== W7.0.2: D5 录屏转技能 IPC ==========
  D5_RUN: 'd5:run',

  // ========== W12.B: IM 账号配置 IPC ==========
  CHANNEL_CONFIG_GET: 'channel-config:get',
  CHANNEL_CONFIG_SAVE: 'channel-config:save',
  CHANNEL_CONFIG_TEST: 'channel-config:test',
  CHANNEL_CONFIG_DELETE: 'channel-config:delete',
  CHANNEL_WEBHOOK_GET: 'channel-webhook:get',
  CHANNEL_WEBHOOK_SAVE_SETTINGS: 'channel-webhook:save-settings',
  CHANNEL_WEBHOOK_SET_CHANNEL: 'channel-webhook:set-channel',
  CHANNEL_WEBHOOK_ROTATE_KEY: 'channel-webhook:rotate-key',
  CHANNEL_WEBHOOK_REVOKE_KEY: 'channel-webhook:revoke-key',
  CHANNEL_WEBHOOK_STATUS: 'channel-webhook:status',

  // ========== W13.A: 5 demo IPC ==========
  D1_DEMO_RUN: 'd1-demo:run',
  D2_PRIME_DEMO_RUN: 'd2-prime-demo:run',
  D3_DEMO_RUN: 'd3-demo:run',
  D5_DEMO_RUN: 'd5-demo:run',
  A5_DEMO_RUN: 'a5-demo:run',

  // ========== Phase 4 Task 4: Auto-updater IPC ==========
  AUTO_UPDATER_CHECK: 'autoUpdater:check',
  AUTO_UPDATER_DOWNLOAD: 'autoUpdater:download',
  AUTO_UPDATER_INSTALL: 'autoUpdater:install',
  AUTO_UPDATER_GET_VERSION: 'autoUpdater:getVersion',
  AUTO_UPDATER_ON_UPDATE_AVAILABLE: 'autoUpdater:onUpdateAvailable',
  AUTO_UPDATER_ON_UPDATE_DOWNLOADED: 'autoUpdater:onUpdateDownloaded',
  AUTO_UPDATER_ON_ERROR: 'autoUpdater:onError',

  // ========== 定时任务 Schedule ==========
  SCHEDULE_LIST: 'schedule:list',
  SCHEDULE_ADD: 'schedule:add',
  SCHEDULE_UPDATE: 'schedule:update',
  SCHEDULE_REMOVE: 'schedule:remove',
  SCHEDULE_SET_ENABLED: 'schedule:setEnabled',
  SCHEDULE_HISTORY: 'schedule:history',
  // 【inc-429】通知意图:环形缓冲读取(invoke)+ 主进程广播事件(on)
  SCHEDULE_NOTIFICATIONS_LIST: 'schedule:notifications:list',
  SCHEDULE_NOTIFICATION: 'schedule:notification',
  // 【inc-429 保真修正】持久失败计数广播(角标/横幅同源,独立于推送开关;渲染端 store.setFailCount 消费)
  SCHEDULE_FAIL_COUNT: 'schedule:fail-count',

  // ========== 全局快捷键事件(inc-142: 托盘「新建会话」与 Ctrl+Alt+N 默认加速键,此前渲染端无消费者,零效果) ==========
  SHORTCUT_NEW_CONVERSATION: 'shortcut:newConversation',

  // ========== 全局快捷键配置(inc-157: 设置页「全局唤起快捷键」读写,接线 useShortcutConfig 的 shortcut.get/set 调用,桥接主进程 GlobalShortcut) ==========
  SHORTCUT_GET: 'shortcut:get',
  SHORTCUT_SET: 'shortcut:set',

  // ========== 开发者工具事件(inc-143: 命令palette「打开开发者工具」发送端;主进程 main.ts 经 ipcMain.on('open-devtools') 监听,此前渲染端无发送方,监听为零效果) ==========
  OPEN_DEVTOOLS: 'open-devtools'
} as const;
