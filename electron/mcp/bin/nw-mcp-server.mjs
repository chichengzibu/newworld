#!/usr/bin/env node
/**
 * New World - NW MCP server (stdio child process)
 *
 * 【inc-416 · G3 生态三件套之 MCP server 暴露】
 * 把 NW 的核心工具暴露给其他 agent(Claude Code / Codex CLI / 任意 MCP client)。
 * 协议与 filesystem-server.mjs 同纪律: MCP 2025-06-18(JSON-RPC 2.0 over stdio,
 * newline-delimited); stdout 只发 JSON, 日志走 stderr。
 *
 * 【v1 工具白名单 · 只读三件】
 *   - read_file(path)
 *   - list_directory(path)
 *   - file_exists(path)
 * 写/执行类操作(run_command 等)不在 v1 暴露面 —— 白名单外的一律拒绝,
 * 未知工具名不穿透到网关(审计要求: 未知键永不落到执行器)。
 *
 * 【信任模型 · 默认关闭 + 令牌鉴权】
 *   - 默认关闭: 每次 tools/call 先 GET 网关 /health 读 mcpExposureEnabled,
 *     开关未启用(或读取失败)一律拒绝 —— fail-closed, 不谎报可用;
 *   - 令牌鉴权: Authorization: Bearer <NW_MCP_TOKEN>(env 注入), 与 OpenClaw
 *     网关同一 token 体系; 缺令牌直接拒绝, 不匿名调用;
 *   - 权限与审计: 调用落到 OpenClaw 网关 /execute, 仍走既有逐操作权限校验
 *     (PermissionManager) 与审计日志 —— 本桥只转发, 不另开权限面。
 *
 * 【启动方式 (MCP client 配置)】
 *   node nw-mcp-server.mjs
 *   env: NW_MCP_TOKEN(必填), NW_MCP_GATEWAY_URL(默认 http://127.0.0.1:18789)
 *
 * 【退出】 stdin EOF → 退出; 不自我守护。
 */

'use strict';

const PROTOCOL_VERSION_DEFAULT = '2025-06-18';
const SERVER_INFO = { name: 'newworld-mcp-server', version: '1.0.0' };
const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:18789';
const HEALTH_TIMEOUT_MS = 5000;
const EXEC_TIMEOUT_MS = 30000;

/** v1 只读白名单 —— 与 OpenClaw 操作类型对齐, 但只放行 read 动作 */
const TOOLS = [
  {
    name: 'read_file',
    description:
      '读取 New World 本机一个文件的内容(只读)。调用仍受 OpenClaw 网关权限策略与审计约束。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '文件路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_directory',
    description:
      '列出 New World 本机一个目录的内容(只读)。调用仍受 OpenClaw 网关权限策略与审计约束。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '目录路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_exists',
    description:
      '检查 New World 本机某个路径是否存在(只读)。调用仍受 OpenClaw 网关权限策略与审计约束。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '文件或目录路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

function log(...args) {
  try {
    process.stderr.write(`[nw-mcp-server] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
  } catch {
    /* stderr 坏了也不能拖死 stdio 协议面 */
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function rpcResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function rpcError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

function toolText(text) {
  return { content: [{ type: 'text', text }], isError: false };
}

function isSafePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false;
  // 控制字符拒(与 NW 主进程各 fail-closed 校验同口径)
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(value);
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const raw = await res.text();
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * tools/call: 白名单校验 → 令牌校验 → 开关校验(fail-closed) → 网关 /execute。
 * 永不 throw: 任何失败都转成 isError 内容, 让 client 看得见原因。
 */
async function handleToolCall(id, params) {
  const name = params && typeof params.name === 'string' ? params.name : '';
  if (!TOOL_NAMES.has(name)) {
    return rpcResult(id, toolError(`未知工具: ${name || '(空)'} —— 仅支持 ${TOOLS.map((t) => t.name).join(', ')}`));
  }
  const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  if (!isSafePath(args.path)) {
    return rpcResult(id, toolError('参数 path 非法(需非空字符串且不含控制字符)'));
  }

  const token = typeof process.env.NW_MCP_TOKEN === 'string' ? process.env.NW_MCP_TOKEN.trim() : '';
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return rpcResult(id, toolError('缺少有效 NW_MCP_TOKEN(64 位 hex;在设置「MCP 暴露」面板生成并填入 env)'));
  }
  const gatewayUrl = (typeof process.env.NW_MCP_GATEWAY_URL === 'string' && process.env.NW_MCP_GATEWAY_URL.trim()) || DEFAULT_GATEWAY_URL;

  // 默认关闭的执行点: 开关未启用/读取失败一律拒绝
  let health;
  try {
    health = await fetchJson(`${gatewayUrl.replace(/\/+$/, '')}/health`, { method: 'GET' }, HEALTH_TIMEOUT_MS);
  } catch (e) {
    return rpcResult(id, toolError(`网关不可达(${gatewayUrl}): ${e instanceof Error ? e.message : String(e)}`));
  }
  if (health.status !== 200 || !health.body || health.body.success !== true) {
    return rpcResult(id, toolError(`网关健康检查失败: HTTP ${health.status}`));
  }
  if (health.body.data?.mcpExposureEnabled !== true) {
    return rpcResult(id, toolError('MCP 暴露开关未启用(默认关闭)——请在 NW 设置「MCP 暴露」面板开启后重试'));
  }

  let exec;
  try {
    exec = await fetchJson(
      `${gatewayUrl.replace(/\/+$/, '')}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ operation: name, params: { path: args.path }, timestamp: Date.now() }),
      },
      EXEC_TIMEOUT_MS,
    );
  } catch (e) {
    return rpcResult(id, toolError(`网关执行请求失败: ${e instanceof Error ? e.message : String(e)}`));
  }
  const result = exec.body && exec.body.success === true ? exec.body.data : null;
  if (!result) {
    const why = exec.body && typeof exec.body.error === 'string' ? exec.body.error : `HTTP ${exec.status}`;
    return rpcResult(id, toolError(`网关拒绝或失败: ${why}`));
  }
  return rpcResult(id, toolText(JSON.stringify(result, null, 2)));
}

async function handleMessage(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    rpcError(null, -32700, 'Parse error');
    return;
  }
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return; // 静默丢弃非 JSON-RPC 行
  const id = msg.id ?? null;
  const method = typeof msg.method === 'string' ? msg.method : '';
  const isNotification = msg.id === undefined || msg.id === null;

  switch (method) {
    case 'initialize': {
      const requested = msg.params && typeof msg.params.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      rpcResult(id, {
        protocolVersion: requested || PROTOCOL_VERSION_DEFAULT,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
      return;
    }
    case 'notifications/initialized':
    case 'initialized':
    case 'notifications/cancelled':
      return; // 通知无响应
    case 'ping':
      rpcResult(id, {});
      return;
    case 'tools/list':
      rpcResult(id, { tools: TOOLS });
      return;
    case 'tools/call': {
      try {
        await handleToolCall(id, msg.params);
      } catch (e) {
        rpcResult(id, toolError(`内部错误: ${e instanceof Error ? e.message : String(e)}`));
      }
      return;
    }
    default:
      if (isNotification) return;
      rpcError(id, -32601, `Method not found: ${method}`);
  }
}

function main() {
  if (typeof fetch !== 'function') {
    log('需要 Node >= 18(全局 fetch);当前运行时不满足,退出');
    process.exit(1);
  }
  log('启动; 工具白名单=', TOOLS.map((t) => t.name).join(','));
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) void handleMessage(line);
    }
  });
  process.stdin.on('end', () => {
    log('stdin EOF, 退出');
    process.exit(0);
  });
  process.stdin.on('error', () => process.exit(0));
}

main();
