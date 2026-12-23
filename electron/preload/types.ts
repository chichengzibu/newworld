/**
 * IPC 桥类型定义（自 electron/preload.ts 拆出；P1-10 模块拆分）。
 */
import type { IpcRendererEvent } from 'electron';

export type IpcCallback = (event: IpcRendererEvent, ...args: any[]) => void;

// ========== API类型定义 ==========

export interface GatewayStatus {
  state: 'stopped' | 'starting' | 'running' | 'failed' | 'stopping';
  port: number;
  pid: number | null;
  startTime: number | null;
  error: string | null;
  version: string | null;
}

export interface GatewayLog {
  timestamp: number;
  level: 'stdout' | 'stderr' | 'info' | 'warn' | 'error';
  message: string;
  source?: string;
}

export interface GatewayConfig {
  autoStart: boolean;
  defaultPort: number;
  timeout: number;
  logLevel: string;
  customArgs: string[];
}

export interface GatewayStartOptions {
  port?: number;
  timeout?: number;
  silent?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  capabilities: string[];
  maxTokens?: number;
  contextWindow?: number;
  inputCost?: number;
  outputCost?: number;
  description?: string;
  disabled?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  type: 'openai' | 'anthropic' | 'deepseek' | 'azure' | 'ollama' | 'custom';
  enabled: boolean;
  baseUrl?: string;
  apiKey?: string;
  organization?: string;
  deploymentName?: string;
  apiVersion?: string;
  models: ModelInfo[];
  defaultModel?: string;
  timeout?: number;
  maxRetries?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ModelTestResult {
  success: boolean;
  latency?: number;
  response?: string;
  error?: string;
}

export type PermissionCategory = 'filesystem' | 'network' | 'process' | 'system' | 'clipboard' | 'shell' | 'environment';
export type PermissionLevel = 'none' | 'read' | 'write' | 'execute' | 'all';
export type PermissionTemplate = 'safe' | 'standard' | 'permissive' | 'custom';

export interface PermissionRule {
  id: string;
  category: PermissionCategory;
  name: string;
  description: string;
  level: PermissionLevel;
  allowedPaths?: string[];
  deniedPaths?: string[];
  allowedDomains?: string[];
  deniedDomains?: string[];
}

export interface PermissionSet {
  id: string;
  name: string;
  template: PermissionTemplate;
  description: string;
  rules: PermissionRule[];
  createdAt: number;
  updatedAt: number;
}

export interface PermissionCheckRequest {
  category: PermissionCategory;
  action: string;
  resource?: string;
}

export interface PermissionCheckResult {
  allowed: boolean;
  reason?: string;
  requiresConfirmation?: boolean;
}

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'sending' | 'streaming' | 'sent' | 'error';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  thinking?: string;
  timestamp: number;
  status: MessageStatus;
  modelId?: string;
  providerId?: string;
  error?: string;
  metadata?: Record<string, any>;
}

export interface RecoverableRun {
  runId: string;
  conversationId: string;
  iteration: number;
  messageCount: number;
  status: 'running' | 'interrupted';
  requiresReconciliation: boolean;
}

/** 【inc-430】会话检查点摘要(渲染端可见面;字段语义与主进程 RunCheckpointManager.CheckpointSummary 一致) */
export interface CheckpointSummary {
  id: string;
  runId: string;
  conversationId: string;
  /** appendEvent 写入时落的 ts;缺失为 0(UI 降级为只展示序号) */
  ts: number;
  iteration: number;
  /** 即将提交的工具名;空数组 = 无待提交工具的快照 */
  pendingTools: string[];
  /** 是否含 sideEffect 待提交调用 —— 只有这类检查点守护真实副作用 */
  guardsSideEffect: boolean;
  status: 'running' | 'interrupted' | 'finalized' | 'abandoned';
  /** 该检查点所属 assistant 消息 id;空串 = 无法定位锚点,UI 隐藏回退入口 */
  anchorMessageId: string;
}

/** 【inc-430】回退标记:anchor 之后 ts <= at 的消息折叠出历史上下文;置空 = 恢复 */
export interface RewindMarker {
  checkpointId: string;
  runId: string;
  anchorMessageId: string;
  at: number;
}

/** 【inc-430】分叉标记:记录本会话由哪个父会话的哪个分叉点派生 */
export interface ForkMarker {
  parentId: string;
  checkpointId: string;
  at: number;
  /** 【inc-430】分叉点检查点的迭代序号(侧栏血缘子行消费;缺失时降级为「来自父会话」) */
  iteration?: number;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  modelId?: string;
  providerId?: string;
  createdAt: number;
  updatedAt: number;
  status: 'active' | 'archived';
  pinned: boolean;
  /** 【inc-430】回退标记:写入后 anchor 之后 ts <= at 的消息折叠出历史上下文 */
  rewindTo?: RewindMarker;
  /** 【inc-430】分叉标记:本会话由父会话哪个分叉点派生 */
  forkInfo?: ForkMarker;
}

export interface ConversationSearchHit {
  conversationId: string;
  title: string;
  snippet: string;
  timestamp: number;
  matchCount: number;
  score: number;
}

export interface ChatSettings {
  temperature: number;
  maxTokens: number;
  topP: number;
  frequencyPenalty: number;
  presencePenalty: number;
  /** 【inc-430】回退后撤销窗秒数;缺省视为 10 */
  rewindUndoSeconds?: number;
  /** 【inc-430】回退前是否弹确认框;缺省视为 true */
  rewindConfirm?: boolean;
}

export interface IpcResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

// ========== 任务类型 ==========

export type TaskStatus = 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
export type StepStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped';
export type StepType = 'permission_check' | 'filesystem' | 'network' | 'process' | 'shell' | 'clipboard' | 'system' | 'user_confirm' | 'result';

export interface TaskStepParams {
  operation?: string;
  path?: string;
  content?: string;
  encoding?: string;
  command?: string;
  cwd?: string;
  value?: string;
  url?: string;
  text?: string;
  [key: string]: any;
}

export interface TaskStep {
  id: string;
  order: number;
  type: StepType;
  description: string;
  params: TaskStepParams;
  requiredPermission?: string;
  requiredAction?: string;
  requiredResource?: string;
  status: StepStatus;
  result?: any;
  error?: string;
  startTime?: number;
  endTime?: number;
}

export interface Task {
  id: string;
  conversationId: string;
  messageId: string;
  instruction: string;
  steps: TaskStep[];
  status: TaskStatus;
  result?: any;
  error?: string;
  createdAt: number;
  startTime?: number;
  endTime?: number;
}

export interface TaskResult {
  success: boolean;
  taskId: string;
  status: TaskStatus;
  summary: string;
  result?: any;
  error?: string;
  totalSteps: number;
  successSteps: number;
  failedSteps: number;
  duration: number;
}

// ========== 执行模式类型 ==========

/** 【v4.6】两档收敛：'plan' 已并入 'craft'（历史值由主进程归一化） */
export type ExecutionMode = 'safe' | 'craft';

// ========== 任务日志类型 ==========

export type TaskLogStatus = 'pending' | 'running' | 'success' | 'failed' | 'cancelled';

export interface TaskLogStep {
  order: number;
  operation: string;
  description: string;
  params: Record<string, any>;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'blocked';
  permissionCheck?: {
    category: string;
    action: string;
    resource?: string;
    allowed: boolean;
    reason?: string;
  };
  result?: string;
  error?: string;
  startTime?: number;
  endTime?: number;
  duration?: number;
}

export interface TaskLogEntry {
  id: string;
  conversationId: string;
  instruction: string;
  mode: ExecutionMode;
  status: TaskLogStatus;
  steps: TaskLogStep[];
  summary: string;
  error?: string;
  duration?: number;
  createdAt: number;
  startTime?: number;
  endTime?: number;
  retryCount: number;
  parentTaskId?: string;
}

export interface TaskLogQuery {
  status?: TaskLogStatus;
  mode?: ExecutionMode;
  startDate?: number;
  endDate?: number;
  keyword?: string;
  limit?: number;
  offset?: number;
}

export interface TaskLogStats {
  total: number;
  success: number;
  failed: number;
  cancelled: number;
  byMode: Record<string, number>;
}

/** 崩溃报告数据镜像(electron/insight/CrashReport.ts CrashReportData 同形;crash 域 list/get 投影载荷,inc-167 收敛 any) */
export interface CrashReportData {
  timestamp: string;
  type: 'uncaughtException' | 'unhandledRejection' | 'render-process-gone';
  error: { name: string; message: string; stack?: string };
  context?: Record<string, unknown>;
  appVersion: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  uptimeMs: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: string;
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
}
