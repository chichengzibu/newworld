/**
 * New World - MCP (Model Context Protocol) 类型定义
 *
 * 参考: https://modelcontextprotocol.io/specification/2025-06-18
 * 实现子集: JSON-RPC 2.0 over stdio / Streamable HTTP / legacy SSE.
 * 支持 tools / resources / prompts 发现与调用, 以及受策略约束的
 * roots/list、sampling/createMessage 与 elicitation/create server -> client 请求.
 */

// ========== JSON-RPC 2.0 基础类型 ==========

/**
 * JSON-RPC 2.0 request
 * - id: string|number|null (null = notification, 我们不主动发, 也不允许)
 * - method: 必填
 * - params: 可选, object 或 array
 */
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown> | unknown[];
}

/**
 * JSON-RPC 2.0 response (成功)
 */
export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: string | number;
  result: unknown;
}

/**
 * JSON-RPC 2.0 response (失败)
 * - code: -32700 (Parse) / -32600 (Invalid Request) / -32601 (Method not found)
 *         / -32602 (Invalid params) / -32603 (Internal error) / 服务端自定义 (-32000..-32099)
 * - message: 简短描述
 * - data: 额外上下文
 */
export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

/**
 * JSON-RPC 2.0 notification (无 id, 不期待 response)
 * - 暂不主动发, 但解析子进程消息时要识别
 */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown> | unknown[];
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

export type McpProgressToken = string | number;

/**
 * A validated progress notification for one in-flight MCP tool call.
 * Progress is an observation channel only; it never changes the call result.
 */
export interface McpProgressEvent {
  server: string;
  toolName: string;
  progressToken: McpProgressToken;
  progress: number;
  total?: number;
  message?: string;
  timestamp: number;
}

/** A resource changed after the client explicitly subscribed to its URI. */
export interface McpResourceUpdatedEvent {
  server: string;
  uri: string;
  timestamp: number;
}

// ========== MCP 工具定义 ==========

/**
 * MCP tool input schema (JSON Schema 子集)
 * 我们只支持 MCP 规范里实际用到的字段
 */
export interface McpToolInputSchema {
  type: 'object';
  properties?: Record<string, McpToolPropertySchema>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpToolPropertySchema {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: (string | number | boolean)[];
  items?: McpToolPropertySchema;
  default?: unknown;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

/**
 * MCP tool 定义 (符合 tools/list 返回格式)
 */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: McpToolInputSchema;
}

/**
 * MCP tool 执行结果 (符合 tools/call 返回格式)
 * content 数组里目前只生成 text 类型
 */
export interface McpToolResult {
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: string }
    | { type: 'resource'; resource: { uri: string; mimeType?: string; text?: string } }
  >;
  isError?: boolean;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContents {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

export interface McpPromptResult {
  description?: string;
  messages: Array<{
    role: 'user' | 'assistant';
    content:
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mimeType: string }
      | { type: 'resource'; resource: McpResourceContents };
  }>;
}

export interface McpResourceReadResult {
  contents: McpResourceContents[];
}

export interface McpServerInitializeResult {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: { name?: string; version?: string };
}

export type McpElicitationPrimitive = string | number | boolean;

export interface McpElicitationPropertySchema {
  type: 'string' | 'number' | 'integer' | 'boolean';
  title?: string;
  description?: string;
  default?: McpElicitationPrimitive;
  enum?: McpElicitationPrimitive[];
  format?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface McpElicitationRequestedSchema {
  type: 'object';
  properties: Record<string, McpElicitationPropertySchema>;
  required?: string[];
}

export interface McpElicitationRequest {
  server: string;
  message: string;
  requestedSchema: McpElicitationRequestedSchema;
}

export interface McpElicitationPrompt extends McpElicitationRequest {
  requestId: string;
}

export interface McpElicitationResponse {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, McpElicitationPrimitive>;
}

/** A filesystem root advertised to an MCP server through roots/list. */
export interface McpClientRoot {
  uri: string;
  name: string;
}

/**
 * MCP 客户端能力配置。
 *
 * roots 只返回用户为本 server 显式授权的目录。sampling 默认关闭，
 * 开启后 server 可以消耗当前配置的模型；elicitation 同样默认关闭，
 * 只有用户显式开启后才会显示受约束的表单。
 */
export interface McpClientCapabilitiesConfig {
  roots?: {
    enabled?: boolean;
  };
  sampling?: {
    enabled?: boolean;
    /** 每个滑动分钟最多允许多少次采样请求，默认 10。 */
    maxRequestsPerMinute?: number;
    /** 同时在途的采样请求数，默认 1。 */
    maxConcurrent?: number;
    /** 单次输出 token 上限，默认 1024，硬上限 4096。 */
    maxTokens?: number;
  };
  elicitation?: {
    enabled?: boolean;
    /** 每个滑动分钟最多允许多少次用户输入请求，默认 3。 */
    maxRequestsPerMinute?: number;
    /** 同时在途的用户输入请求数，默认 1。 */
    maxConcurrent?: number;
    /** 用户未操作时自动取消的时间，默认 120 秒，硬上限 300 秒。 */
    timeoutMs?: number;
    /** 单次最多字段数，默认 16，硬上限 32。 */
    maxFields?: number;
  };
}

/**
 * tools/call request params
 */
export interface McpToolCallParams {
  name: string;
  arguments?: Record<string, unknown>;
  /**
   * MCP request metadata. We only emit progressToken; servers must not be
   * allowed to use other client-side metadata as an instruction channel.
   */
  _meta?: {
    progressToken?: McpProgressToken;
  };
}

// ========== Server 配置 ==========

/**
 * MCP server 启动配置 (用户从 settings 填的)
 */
export interface McpServerConfig {
  name: string;
  /** 传输方式。缺省为 stdio,兼容旧配置。 */
  transport?: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** HTTP/SSE 服务端地址。 */
  url?: string;
  /** 额外 HTTP 请求头(如 Authorization)。 */
  headers?: Record<string, string>;
  enabled: boolean;
  /** 路径白名单 (filesystem server 专用, 其他 server 忽略) */
  allowedPaths?: string[];
  /**
   * roots/list 返回给 MCP server 的目录。它们只是上下文提示，不会扩大
   * AppContainer 文件访问权限；文件访问仍由 allowedPaths 和沙箱策略决定。
   * 未设置时沿用 allowedPaths，保持旧配置行为。
   */
  clientRoots?: string[];
  /** stdio server 是否允许出网，默认 false。 */
  networkAccess?: boolean;
  /** 启动超时 (ms), 默认 15000 */
  startupTimeoutMs?: number;
  /** 调用超时 (ms), 默认 30000 */
  callTimeoutMs?: number;
  /**
   * 单条 JSON-RPC 消息/SSE 事件上限。默认 16 MiB，允许范围 64 KiB - 64 MiB。
   * 超限时只崩掉当前 MCP server，不把超大负载留在主进程内存里。
   */
  maxMessageBytes?: number;
  /** transport 意外断开后是否自动重连。 */
  autoReconnect?: boolean;
  /** 自动重连退避时间 (ms), 默认 1000。 */
  reconnectDelayMs?: number;
  /** 自动重连尝试次数, 默认 3。 */
  maxReconnectAttempts?: number;
  /** server -> client 能力，默认全部关闭。 */
  clientCapabilities?: McpClientCapabilitiesConfig;
}

/**
 * MCP server 运行态
 */
export type McpServerState = 'stopped' | 'starting' | 'ready' | 'crashed' | 'stopping';

export interface McpServerStatus {
  name: string;
  state: McpServerState;
  pid: number | null;
  startedAt: number | null;
  lastError: string | null;
  toolCount: number;
  transport: 'stdio' | 'http' | 'sse';
  resourceCount: number;
  promptCount: number;
  capabilities: Record<string, unknown>;
}

/**
 * McpManager 暴露给上层的统一结果
 */
export interface McpInvokeResult {
  /** 找到 tool 并执行成功 */
  success: boolean;
  /** tool 返回的内容 (MCP 规范格式) */
  result?: McpToolResult;
  /** 错误信息 (success=false 时必有) */
  error?: string;
  /** 错误码 (JSON-RPC code) */
  errorCode?: number;
  /** 耗时 (ms) */
  durationMs: number;
}

export interface McpOperationResult<T> {
  success: boolean;
  result?: T;
  error?: string;
  errorCode?: number;
  durationMs: number;
}

// ========== 内部类型: 等待响应的 pending map ==========

/**
 * 在 transport 内部: 等待某个 id 的响应
 */
export interface PendingRequest {
  resolve: (response: JsonRpcResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}
