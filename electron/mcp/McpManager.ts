/**
 * New World - MCP Manager (主进程)
 *
 * 职责:
 * 1. 维护多个 MCP server 实例 (一个 server → 一个 transport)
 * 2. 启动/停止 server (委托给 StdioTransport)
 * 3. 缓存每个 server 的 tools (调用 tools/list 后存起来)
 * 4. 提供统一 invoke(serverName|toolName, args) 接口
 * 5. server 启动时根据配置选择 command (dev vs prod)
 *
 * 当前支持:
 * - stdio / Streamable HTTP / legacy SSE transport
 * - tools / resources / prompts 能力发现
 * - transport 断开后的有限次数自动重连
 * - server → client roots / sampling / elicitation 请求（按 server 显式授权）
 */

import path from 'node:path';
import { createHash } from 'node:crypto';
import { app } from 'electron';
import { LogManager } from '../core/LogManager';
import { EventBus } from '../runtime/bridge/EventBus';
import { StdioTransport } from './transport/stdio';
import { McpHttpTransport } from './transport/http';
import type { McpTransport } from './transport/McpTransport';
import { LlmClient } from '../llm/LlmClient';
import { mcpCallAudit, mcpServerRequestAudit } from '../agent/tools/commandDecide';
import { deriveAppContainerName } from '../sandbox/WindowsJobObject';
import { McpServerRequestHandler } from './McpServerRequestHandler';
import { validateMcpServerName } from './serverNamePolicy';
import { buildWindowsNodeEntryArgs } from './WindowsNodeEntryShim';
import {
  mcpElicitationBroker,
  requestMcpElicitation,
} from './McpElicitationBroker';
import type {
  McpInvokeResult,
  McpClientRoot,
  McpOperationResult,
  McpPrompt,
  McpPromptResult,
  McpProgressEvent,
  McpProgressToken,
  McpResource,
  McpResourceReadResult,
  McpResourceUpdatedEvent,
  McpResourceTemplate,
  McpServerConfig,
  McpServerStatus,
  McpTool,
  McpToolCallParams,
  McpToolResult,
} from './types';

const log = LogManager.getInstance();

interface ServerInstance {
  config: McpServerConfig;
  transport: McpTransport;
  requestHandler: McpServerRequestHandler | null;
  tools: McpTool[];
  resources: McpResource[];
  resourceTemplates: McpResourceTemplate[];
  prompts: McpPrompt[];
  capabilities: Record<string, unknown>;
  startedAt: number;
  lastError: string | null;
  /** ready=能 list tools, crashed=启动失败但保留在 map (让 listAllTools/listServerTools 跳过, list-servers 返详情), stopped=用户主动 stop */
  state: 'starting' | 'ready' | 'crashed' | 'stopped';
}

interface ActiveProgressCall {
  server: string;
  toolName: string;
  onProgress?: (event: McpProgressEvent) => void;
}

interface ProgressRateWindow {
  startedAt: number;
  count: number;
}

const MAX_PROGRESS_EVENTS_PER_MINUTE = 240;
const MAX_PROGRESS_MESSAGE_CHARS = 1_000;

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isProgressToken(value: unknown): value is McpProgressToken {
  return (typeof value === 'string' && value.length > 0 && value.length <= 256)
    || (typeof value === 'number' && Number.isFinite(value));
}

/**
 * 决定如何 spawn 一个 Node 子进程
 * - dev (没有 electron process): 用 'node' 走 PATH
 * - prod (electron 在跑): 用 process.execPath + ELECTRON_RUN_AS_NODE=1
 *   这样打包后不需要依赖系统装 node
 */
function pickNodeCommand(): { command: string; env: Record<string, string> } {
  if (process.versions.electron) {
    return {
      command: process.execPath,
      env: { ELECTRON_RUN_AS_NODE: '1' },
    };
  }
  return {
    command: 'node',
    env: {},
  };
}

function isElectronExecutable(command: string): boolean {
  if (!process.versions.electron) return false
  try {
    return path.resolve(command).toLowerCase() === path.resolve(process.execPath).toLowerCase()
  } catch {
    return false
  }
}

function withElectronNodeArgs(command: string, args: string[]): string[] {
  if (!isElectronExecutable(command) || args.includes('--no-stdio-init')) return args
  return ['--no-stdio-init', ...args]
}

/**
 * 解析 filesystem server 脚本路径
 * 优先: <__dirname>/mcp/bin/filesystem-server.mjs (prod)
 * 回退: <process.cwd()>/electron/mcp/bin/filesystem-server.mjs (dev 老路径)
 */
function resolveFilesystemServerScript(): string {
  // The main bundle lives at dist-electron/main.js, so the copied server keeps
  // its source-relative mcp/bin directory rather than becoming dist-electron/bin.
  const primary = path.join(__dirname, 'mcp', 'bin', 'filesystem-server.mjs');
  const fs = require('node:fs') as typeof import('node:fs');
  if (fs.existsSync(primary)) return primary;
  // dev fallback: 项目根下 electron/mcp/bin/
  const fallback = path.join(process.cwd(), 'electron', 'mcp', 'bin', 'filesystem-server.mjs');
  if (fs.existsSync(fallback)) return fallback;
  // 找任何 dist-electron 下的同文件
  const cwd = process.cwd();
  for (const p of [
    path.join(cwd, 'dist-electron', 'mcp', 'bin', 'filesystem-server.mjs'),
  ]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    `Cannot locate filesystem-server.mjs (tried ${primary}, ${fallback}) — did you forget the vite copy plugin?`
  );
}

/**
 * filesystem server 专用: 把用户配置的 command/args 替换成我们的内部命令
 * (因为 .mjs 必须用 Node 跑, 不接受用户随便填 npx 之类的命令)
 *
 * 接受用户两种配置:
 *   1) 显式 command='newworld-filesystem' (我们识别) → 用内置脚本
 *   2) command='node' / command 留空 → 同样用内置脚本
 *   3) 其他 command → 原样 spawn (留给 M2 接 npx -y @modelcontextprotocol/server-filesystem 之类)
 */
function buildFilesystemCommand(
  config: McpServerConfig,
  allowedPaths: string[],
  workspace: string,
): { command: string; args: string[]; env: Record<string, string> } {
  const { command, env: pickEnv } = pickNodeCommand();
  const scriptPath = resolveFilesystemServerScript();
  const allowedJson = JSON.stringify(allowedPaths);
  const fs = require('node:fs') as typeof import('node:fs');

  if (process.platform === 'win32') {
    // AppContainers cannot resolve a command-line entry script under a drive
    // root without broad root DACL access. Copy the script into the server's
    // writable workspace and compile its source from memory instead.
    const runtimeDir = path.join(workspace, 'runtime');
    const workspaceScript = path.join(runtimeDir, 'filesystem-server.mjs');
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.copyFileSync(scriptPath, workspaceScript);
    const bootstrap = [
      "const fs=require('node:fs')",
      'const p=process.argv[1]',
      "const s=fs.readFileSync(p,'utf8')",
      "import('data:text/javascript;base64,'+Buffer.from(s).toString('base64')).catch(e=>{console.error(e);process.exit(1)})",
    ].join(';');

    return {
      command,
      args: withElectronNodeArgs(command, [
        '-e',
        bootstrap,
        workspaceScript,
        allowedJson,
        ...(config.args ?? []),
      ]),
      env: { ...pickEnv, ...(config.env ?? {}) },
    };
  }

  return {
    command,
    args: withElectronNodeArgs(command, [scriptPath, allowedJson, ...(config.args ?? [])]),
    env: { ...pickEnv, ...(config.env ?? {}) },
  };
}

function resolveMcpWorkspace(userData: string, serverName: string): string {
  const safeName = serverName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'server'
  const suffix = createHash('sha256').update(serverName).digest('hex').slice(0, 10)
  return path.join(userData, 'mcp-workspaces', `${safeName}-${suffix}`)
}

function normalizeAllowedPaths(input: string[] | undefined, fallback: string): string[] {
  const fs = require('node:fs') as typeof import('node:fs')
  const values = Array.from(new Set((input ?? []).map(value => String(value).trim()).filter(Boolean)))
  const allowed = values.length > 0 ? values : [fallback]
  const normalized: string[] = []
  for (const value of allowed) {
    if (!fs.existsSync(value) || !fs.statSync(value).isDirectory()) {
      throw new Error(`MCP allowed path is not an existing directory: ${value}`)
    }
    normalized.push(fs.realpathSync(value))
  }
  return Array.from(new Set(normalized))
}

function normalizeConfiguredRoots(input: string[] | undefined): string[] {
  const fs = require('node:fs') as typeof import('node:fs')
  const values = Array.from(new Set((input ?? []).map(value => String(value).trim()).filter(Boolean)))
  const roots: string[] = []
  for (const value of values) {
    if (!fs.existsSync(value) || !fs.statSync(value).isDirectory()) {
      throw new Error(`MCP root is not an existing directory: ${value}`)
    }
    roots.push(fs.realpathSync(value))
  }
  return Array.from(new Set(roots))
}

export class McpManager {
  private static instance: McpManager;
  private servers = new Map<string, ServerInstance>();
  private reconnectAttempts = new Map<string, number>();
  private reconnectPromises = new Map<string, Promise<ServerInstance>>();
  private activeProgressCalls = new Map<McpProgressToken, ActiveProgressCall>();
  private progressRateWindows = new Map<string, ProgressRateWindow>();
  private resourceSubscriptions = new Map<
    string,
    Map<string, ((event: McpResourceUpdatedEvent) => void) | undefined>
  >();
  private progressSequence = 0;
  // 【inc-155】tools/list_changed 触发的工具目录刷新:per-server 串行化 + 尾部合并,避免洪泛放大与交错写缓存
  private toolRefreshInFlight = new Set<string>();
  private toolRefreshPending = new Set<string>();
  private log = LogManager.getInstance();

  private constructor() {}

  static getInstance(): McpManager {
    if (!McpManager.instance) {
      McpManager.instance = new McpManager();
    }
    return McpManager.instance;
  }

  // ========== Server 生命周期 ==========

  /**
   * 启动一个 server
   * - 创建 stdio / HTTP / SSE transport
   * - initialize + 发现 tools/resources/prompts
   * - 按配置做有限次数重试
   *
   * filesystem server 特殊处理: 用我们的内置脚本
   * 其它 server: 直接用 config.command / args
   */
  async startServer(config: McpServerConfig): Promise<McpServerStatus> {
    // 【inc-147】server 名策略门(fail-closed):禁 `__`、保留插件命名空间,理由见
    // serverNamePolicy.ts。置于最前:先于 in-flight 检查与任何 spawn ——
    // IPC mcp:start-server 注入的任意配置同样过门。
    validateMcpServerName(config.name)
    const inFlight = this.reconnectPromises.get(config.name)
    if (inFlight) {
      try {
        await inFlight
      } catch {
        // A manual start gets a fresh chance even if the automatic reconnect failed.
      }
    }
    this.reconnectAttempts.delete(config.name)
    const maxAttempts = config.autoReconnect
      ? Math.max(1, config.maxReconnectAttempts ?? 3)
      : 1
    let status: McpServerStatus | null = null
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        status = await this.startServerOnce(config)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        status = this.recordStartFailure(config, message)
      }
      if (status.state === 'ready') {
        this.reconnectAttempts.delete(config.name)
        return status
      }
      if (attempt + 1 < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, config.reconnectDelayMs ?? 1000))
      }
    }
    return status!
  }

  private async startServerOnce(config: McpServerConfig): Promise<McpServerStatus> {
    // 【inc-147】重连路径同过策略:历史遗留的含 `__` 配置在此明确失败,而不是进入
    // 歧义 qualified name 命名空间(startServer 入口已门一次,此处为纵深防御)。
    validateMcpServerName(config.name)
    if (this.servers.has(config.name)) {
      const existing = this.servers.get(config.name)!;
      if (existing.transport.isReady()) {
        log.info(`[McpManager] server already running: ${config.name}`);
        return this.toStatus(config.name, existing);
      }
      // Do not route this through stopServer(): that intentionally clears the
      // automatic reconnect budget, which must survive internal restarts.
      try {
        await existing.transport.stop()
      } catch {
        // The old transport is already unusable; replacing it is enough.
      }
      if (this.servers.get(config.name) === existing) {
        this.servers.delete(config.name)
      }
    }

    const transportType = config.transport ?? 'stdio'
    let transport: McpTransport;
    const userData = app?.getPath?.('userData') ?? process.cwd();
    const mcpWorkspace = resolveMcpWorkspace(userData, config.name);
    const appContainerName = deriveAppContainerName('MCP', config.name);
    const fs = require('node:fs') as typeof import('node:fs');
    fs.mkdirSync(mcpWorkspace, { recursive: true });
    const defaultSandbox = path.join(userData, 'sandbox')
    fs.mkdirSync(defaultSandbox, { recursive: true })
    const configuredRoots = normalizeConfiguredRoots(
      config.clientRoots !== undefined ? config.clientRoots : config.allowedPaths,
    )
    const isFilesystem = this.isFilesystemServer(config)
    const roots = config.clientRoots === undefined && isFilesystem && configuredRoots.length === 0
      ? [defaultSandbox]
      : configuredRoots
    const requestHandler = new McpServerRequestHandler({
      serverName: config.name,
      capabilities: config.clientCapabilities,
      roots,
      sample: request => LlmClient.getInstance().chat(request),
      elicit: request => requestMcpElicitation(
        request,
        config.clientCapabilities?.elicitation?.timeoutMs ?? 120_000,
      ),
      audit: event => mcpServerRequestAudit(
        event.server,
        event.method,
        event.outcome,
        event.detail,
      ),
    })

    // filesystem server 走内置脚本
    if (transportType === 'http' || transportType === 'sse') {
      if (!config.url) {
        return this.recordStartFailure(config, 'MCP HTTP/SSE server requires url')
      }
      log.info(`[McpManager] starting ${transportType} server "${config.name}" → ${config.url}`)
      transport = new McpHttpTransport({
        url: config.url,
        mode: transportType,
        headers: config.headers ?? {},
        serverName: config.name,
        startupTimeoutMs: config.startupTimeoutMs ?? 10000,
        callTimeoutMs: config.callTimeoutMs ?? 30000,
        maxMessageBytes: config.maxMessageBytes,
        clientCapabilities: requestHandler.getClientCapabilities(),
        onServerRequest: request => requestHandler.handle(request),
        onServerNotification: notification =>
          this.handleServerNotification(config.name, notification),
      })
    } else if (isFilesystem) {

      // 【M4-P 修】默认白名单**只给应用自己的沙箱目录**。
      // 原来还有 `process.cwd()` —— 那是开发期"方便读仓库"留下的,但对**装到用户
      // 机器上**的应用来说 cwd 是任意的启动目录(快捷方式启动时甚至可能是 System32),
      // 把"当前工作目录"无条件放进白名单 = 路径沙箱开了个洞;
      // 而设置页当时**还没有** allowedPaths 字段 → 用户根本没法自己收窄。
      // 现:默认只碰 userData/sandbox;要访问别的目录由用户在设置页显式授权。
      const allowed = normalizeAllowedPaths(config.allowedPaths, defaultSandbox);
      const { command, args, env } = buildFilesystemCommand(config, allowed, mcpWorkspace);

      log.info(
        `[McpManager] starting filesystem server "${config.name}" → ${command} ${args.join(' ')}`
      );
      const stdio = new StdioTransport({
        command,
        args,
        env,
        serverName: config.name,
        onUnexpectedExit: info => this.handleStdioCrash(config.name, stdio, info),
        startupTimeoutMs: config.startupTimeoutMs ?? 10000,
        callTimeoutMs: config.callTimeoutMs ?? 30000,
        maxMessageBytes: config.maxMessageBytes,
        workspaceDir: mcpWorkspace,
        appContainerName,
        appContainerNetwork: false,
        appContainerGrantPaths: allowed,
        clientCapabilities: requestHandler.getClientCapabilities(),
        onServerRequest: request => requestHandler.handle(request),
        onServerNotification: notification =>
          this.handleServerNotification(config.name, notification),
      });
      transport = stdio;
    } else {
      if (!config.command) {
        return this.recordStartFailure(config, 'MCP stdio server requires command')
      }
      log.info(
        `[McpManager] starting custom server "${config.name}" → ${config.command} ${(config.args ?? []).join(' ')}`
      );
      // Windows AppContainer 下 node 解析模块入口会 realpath 到驱动器根并 EPERM；
      // node + JS 入口的命令改用带 realpath 补丁的等价 bootstrap 启动（见
      // WindowsNodeEntryShim），其余命令保持原样、失败关闭语义不变。
      const rawArgs = config.args ?? []
      const nodeEntryArgs = process.platform === 'win32'
        ? buildWindowsNodeEntryArgs(config.command, rawArgs)
        : null
      const commandArgs = withElectronNodeArgs(config.command, nodeEntryArgs ?? rawArgs)
      const stdio = new StdioTransport({
        command: config.command,
        args: commandArgs,
        onUnexpectedExit: info => this.handleStdioCrash(config.name, stdio, info),
        env: config.env ?? {},
        serverName: config.name,
        startupTimeoutMs: config.startupTimeoutMs ?? 10000,
        callTimeoutMs: config.callTimeoutMs ?? 30000,
        maxMessageBytes: config.maxMessageBytes,
        workspaceDir: mcpWorkspace,
        appContainerName,
        appContainerNetwork: config.networkAccess === true,
        appContainerGrantPaths: roots,
        clientCapabilities: requestHandler.getClientCapabilities(),
        onServerRequest: request => requestHandler.handle(request),
        onServerNotification: notification =>
          this.handleServerNotification(config.name, notification),
      });
      transport = stdio;
    }

    const instance: ServerInstance = {
      config,
      transport,
      requestHandler,
      tools: [],
      resources: [],
      resourceTemplates: [],
      prompts: [],
      capabilities: {},
      startedAt: Date.now(),
      lastError: null,
      state: 'starting',
    };
    this.servers.set(config.name, instance);

    try {
      await transport.start();
      // initialize OK → 取 tools/list（严格模式：失败即启动失败；支持分页游标）
      instance.tools = await this.collectPaged<McpTool>(transport, 'tools/list', 'tools');
      // 其余目录为 optional：失败保留空目录，不影响 server 启动（同样支持分页游标）
      const [resources, templates, prompts] = await Promise.all([
        this.collectPaged<McpResource>(transport, 'resources/list', 'resources', 100, true),
        this.collectPaged<McpResourceTemplate>(transport, 'resources/templates/list', 'resourceTemplates', 100, true),
        this.collectPaged<McpPrompt>(transport, 'prompts/list', 'prompts', 100, true),
      ])
      instance.resources = resources ?? []
      instance.resourceTemplates = templates ?? []
      instance.prompts = prompts ?? []
      instance.capabilities = transport.getInitializeResult?.()?.capabilities ?? {}
      instance.state = 'ready';
      await this.restoreResourceSubscriptions(config.name, transport)
      log.info(
        `[McpManager] server "${config.name}" ready, ${instance.tools.length} tools, ` +
        `${instance.resources.length} resources, ${instance.prompts.length} prompts`
      );
      return this.toStatus(config.name, instance);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      instance.lastError = err.message;
      instance.state = 'crashed';
      log.error(`[McpManager] server "${config.name}" start failed: ${err.message}`);
      // 清理 transport 但保留 instance 在 map (让 listAllTools 跳过 + list-servers 返错误详情)
      try {
        await transport.stop();
      } catch {
        /* ignore */
      }
      return this.toStatus(config.name, instance);
    }
  }

  async stopServer(name: string): Promise<void> {
    mcpElicitationBroker.cancelServer(name)
    const inFlight = this.reconnectPromises.get(name)
    if (inFlight) {
      try {
        await inFlight
      } catch {
        // stop() still needs to clean up the failed instance below.
      }
    }
    const inst = this.servers.get(name);
    if (!inst) return;
    log.info(`[McpManager] stopping server: ${name}`);
    try {
      await inst.transport.stop();
    } catch (e) {
      log.warn(`[McpManager] stop "${name}" error: ${(e as Error).message}`);
    }
    inst.state = 'stopped';
    this.reconnectAttempts.delete(name);
    this.resourceSubscriptions.delete(name);
    this.progressRateWindows.delete(name);
    this.servers.delete(name);
  }

  async stopAll(): Promise<void> {
    const names = [...this.servers.keys()];
    await Promise.all(names.map((n) => this.stopServer(n)));
  }

  /**
   * Update the roots advertised to a running server and notify it when the
   * value changes. This does not grant filesystem access: AppContainer grants
   * still come from the server's startup config and require a restart.
   */
  async updateServerRoots(
    name: string,
    roots: string[],
  ): Promise<{ changed: boolean; roots: McpClientRoot[] }> {
    const inst = this.servers.get(name)
    if (!inst || inst.state !== 'ready') {
      throw new Error(`MCP server "${name}" is not ready`)
    }
    if (!inst.requestHandler) {
      throw new Error(`MCP server "${name}" has no server-request handler`)
    }

    const update = inst.requestHandler.updateRoots(roots)
    if (!update.changed || !inst.requestHandler.supportsRootsListChanged()) {
      return { changed: update.changed, roots: update.current }
    }

    try {
      await inst.transport.notify('notifications/roots/list_changed', {})
    } catch (error) {
      inst.requestHandler.restoreRoots(update.previous)
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Failed to notify MCP server "${name}" about root changes: ${message}`)
    }
    return { changed: true, roots: update.current }
  }

  // ========== 工具查询 + 调用 ==========

  /**
   * 列出所有 server 的所有 tools (聚合)
   * - 加 server 前缀: '<server>:<tool>'
   * - 供 UI 展示 & agent 注入
   */
  async listAllTools(): Promise<Array<McpTool & { server: string }>> {
    const all: Array<McpTool & { server: string }> = [];
    for (const [serverName, inst] of this.servers.entries()) {
      // 跳过非 ready 的 server (crashed/starting/stopped), 避免返空数据掩盖错误
      if (inst.state !== 'ready') continue;
      for (const tool of inst.tools) {
        all.push({ ...tool, server: serverName });
      }
    }
    return all;
  }

  /**
   * 列出所有 server 的 tools (按 server 分组, 不加前缀)
   * 同样跳过非 ready 的 server
   */
  listServerTools(): Record<string, McpTool[]> {
    const out: Record<string, McpTool[]> = {};
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.state !== 'ready') continue;
      out[serverName] = [...inst.tools];
    }
    return out;
  }

  async listAllResources(): Promise<Array<McpResource & { server: string }>> {
    const all: Array<McpResource & { server: string }> = []
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.state !== 'ready') continue
      for (const resource of inst.resources) {
        all.push({ ...resource, server: serverName })
      }
    }
    return all
  }

  listServerResources(): Record<string, { resources: McpResource[]; templates: McpResourceTemplate[] }> {
    const out: Record<string, { resources: McpResource[]; templates: McpResourceTemplate[] }> = {}
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.state !== 'ready') continue
      out[serverName] = {
        resources: [...inst.resources],
        templates: [...inst.resourceTemplates],
      }
    }
    return out
  }

  async listAllPrompts(): Promise<Array<McpPrompt & { server: string }>> {
    const all: Array<McpPrompt & { server: string }> = []
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.state !== 'ready') continue
      for (const prompt of inst.prompts) {
        all.push({ ...prompt, server: serverName })
      }
    }
    return all
  }

  listServerPrompts(): Record<string, McpPrompt[]> {
    const out: Record<string, McpPrompt[]> = {}
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.state !== 'ready') continue
      out[serverName] = [...inst.prompts]
    }
    return out
  }

  async readResource(server: string, uri: string): Promise<McpOperationResult<McpResourceReadResult>> {
    return this.callDiscoveryMethod<McpResourceReadResult>(server, 'resources/read', { uri })
  }

  /**
   * Subscribe to one resource URI. Updates are only accepted for URIs that
   * completed this server-side subscription successfully.
   */
  async subscribeResource(
    server: string,
    uri: string,
    onUpdated?: (event: McpResourceUpdatedEvent) => void,
  ): Promise<McpOperationResult<void>> {
    const normalized = this.normalizeResourceUri(uri)
    if (!normalized.ok) {
      return {
        success: false,
        error: normalized.error,
        errorCode: -32602,
        durationMs: 0,
      }
    }
    let subscriptions = this.resourceSubscriptions.get(server)
    if (!subscriptions) {
      subscriptions = new Map()
      this.resourceSubscriptions.set(server, subscriptions)
    }
    subscriptions.set(normalized.uri, onUpdated)
    this.servers.get(server)?.transport.startNotificationStream?.()
    const result = await this.callDiscoveryMethod<void>(
      server,
      'resources/subscribe',
      { uri: normalized.uri },
    )
    if (!result.success) {
      subscriptions.delete(normalized.uri)
      if (subscriptions.size === 0) this.resourceSubscriptions.delete(server)
      return result
    }

    return result
  }

  async unsubscribeResource(
    server: string,
    uri: string,
  ): Promise<McpOperationResult<void>> {
    const normalized = this.normalizeResourceUri(uri)
    if (!normalized.ok) {
      return {
        success: false,
        error: normalized.error,
        errorCode: -32602,
        durationMs: 0,
      }
    }
    const result = await this.callDiscoveryMethod<void>(
      server,
      'resources/unsubscribe',
      { uri: normalized.uri },
    )
    if (result.success) {
      const subscriptions = this.resourceSubscriptions.get(server)
      subscriptions?.delete(normalized.uri)
      if (subscriptions?.size === 0) this.resourceSubscriptions.delete(server)
    }
    return result
  }

  listResourceSubscriptions(server: string): string[] {
    return [...(this.resourceSubscriptions.get(server)?.keys() ?? [])]
  }

  async getPrompt(
    server: string,
    name: string,
    args: Record<string, string> = {},
  ): Promise<McpOperationResult<McpPromptResult>> {
    return this.callDiscoveryMethod<McpPromptResult>(server, 'prompts/get', { name, arguments: args })
  }

  /**
   * 调用一个 tool
   * - 第一个参数支持两种格式:
   *   (a) { server, toolName, args }    明确指定
   *   (b) '<server>:<toolName>' + args  简写
   *   (c) '<toolName>'                  自动从所有 server 找 (M1: 重复名 → 报错)
   */
  async invoke(
    target: {
      server: string;
      toolName: string;
      args: Record<string, unknown>;
      onProgress?: (event: McpProgressEvent) => void;
    }
  ): Promise<McpInvokeResult> {
    const { server, toolName, args, onProgress } = target;
    let inst = this.servers.get(server);
    if (!inst) {
      return {
        success: false,
        error: `MCP server not running: ${server}`,
        errorCode: -32000,
        durationMs: 0,
      };
    }
    if (!inst.transport.isReady()) {
      inst = await this.tryReconnect(server, inst)
    }
    if (!inst.transport.isReady()) {
      return {
        success: false,
        error: `MCP server "${server}" not ready (state=${inst.transport.getState()})`,
        errorCode: -32000,
        durationMs: 0,
      };
    }
    const toolDef = inst.tools.find((t) => t.name === toolName);
    if (!toolDef) {
      return {
        success: false,
        error: `MCP server "${server}" has no tool "${toolName}"`,
        errorCode: -32601,
        durationMs: 0,
      };
    }
    const start = Date.now();
    try {
      // 基础 input 校验 (用 inputSchema 的 required 字段)
      const required = toolDef.inputSchema.required ?? [];
      for (const k of required) {
        if (!(k in (args ?? {}))) {
          return {
            success: false,
            error: `Missing required argument: ${k}`,
            errorCode: -32602,
            durationMs: Date.now() - start,
          };
        }
      }
      // v3 裁决 #1-MCP-窄项: 复用同一审计 sink + fail-closed (见 commandDecide.mcpCallAudit)
      // 权限矩阵仍归 W4, 本条仅审计, 不加权限判断
      const argKeys = args ? Object.keys(args).sort() : []
      mcpCallAudit(server, toolName, argKeys)
      const progressToken = this.createProgressToken(server)
      const params: McpToolCallParams = {
        name: toolName,
        arguments: args ?? {},
        _meta: { progressToken },
      };
      this.activeProgressCalls.set(progressToken, {
        server,
        toolName,
        onProgress,
      })
      let resp
      try {
        resp = await inst.transport.request('tools/call', params);
      } finally {
        this.activeProgressCalls.delete(progressToken)
      }
      // A valid transport response proves the reconnected session is healthy.
      this.reconnectAttempts.delete(server)
      if ('error' in resp) {
        return {
          success: false,
          error: (resp.error as { message: string }).message,
          errorCode: (resp.error as { code: number }).code,
          durationMs: Date.now() - start,
        };
      }
      const result = resp.result as McpToolResult;
      // 【M4-P 修】MCP 有**两层错误**:JSON-RPC error(协议级)与
      // **工具级 isError**(MCP 约定:工具执行失败时返回正常响应 + isError:true)。
      // 路径沙箱拒绝、文件不存在、参数非法都属于后者 —— 原先只查了 JSON-RPC error,
      // 于是**沙箱拒绝被当成"调用成功"返回**:success:true,错误文本藏在 content 里。
      // 后果:调用方(设置页的"测试"按钮)和**LLM 都会以为这次调用成功了**,
      // agent 可能据此告诉用户"已完成",而文件根本没读到。
      if (result?.isError) {
        const text = (result.content ?? [])
          .map((c: { type?: string; text?: string }) => (c?.type === 'text' ? (c.text ?? '') : JSON.stringify(c)))
          .join('; ')
          .trim();
        return {
          success: false,
          error: text || `MCP 工具 ${toolName} 执行失败`,
          errorCode: -32000,
          durationMs: Date.now() - start,
        };
      }
      return {
        success: true,
        result,
        durationMs: Date.now() - start,
      };
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (!inst.transport.isReady()) {
        inst.state = 'crashed'
        inst.lastError = err.message
      }
      log.error(`[McpManager] invoke ${server}:${toolName} failed: ${err.message}`);
      return {
        success: false,
        error: err.message,
        errorCode: -32603,
        durationMs: Date.now() - start,
      };
    }
  }

  /**
   * 简写 invoke: 第一个参数是 'server:tool' 或 'tool'
   * - 'tool' 形式: 自动从所有 server 找, 重复 → 抛错
   */
  async invokeByName(
    qualifiedName: string,
    args: Record<string, unknown> = {}
  ): Promise<McpInvokeResult> {
    if (qualifiedName.includes(':')) {
      const [server, toolName] = qualifiedName.split(':', 2);
      return this.invoke({ server, toolName, args });
    }
    // 找唯一匹配
    let found: { server: string } | null = null;
    let dup = 0;
    for (const [serverName, inst] of this.servers.entries()) {
      if (inst.tools.some((t) => t.name === qualifiedName)) {
        if (found) dup++;
        else found = { server: serverName };
      }
    }
    if (!found) {
      return {
        success: false,
        error: `MCP tool not found: ${qualifiedName}`,
        errorCode: -32601,
        durationMs: 0,
      };
    }
    if (dup > 0) {
      return {
        success: false,
        error: `MCP tool name ambiguous: ${qualifiedName} (use '<server>:<tool>' to disambiguate)`,
        errorCode: -32000,
        durationMs: 0,
      };
    }
    return this.invoke({ server: found.server, toolName: qualifiedName, args });
  }

  // ========== 状态查询 ==========

  getStatus(name: string): McpServerStatus | null {
    const inst = this.servers.get(name);
    if (!inst) return null;
    return this.toStatus(name, inst);
  }

  listServers(): McpServerStatus[] {
    return [...this.servers.entries()].map(([name, inst]) => this.toStatus(name, inst));
  }

  // ========== 内部 ==========

  private handleServerNotification(
    server: string,
    notification: { method: string; params?: Record<string, unknown> | unknown[] },
  ): void {
    if (notification.method === 'notifications/progress') {
      this.handleProgressNotification(server, notification.params)
      return
    }
    if (notification.method === 'notifications/resources/updated') {
      this.handleResourceUpdated(server, notification.params)
      return
    }
    if (notification.method === 'notifications/resources/list_changed') {
      void this.refreshResourceCatalog(server)
      return
    }
    if (notification.method === 'notifications/tools/list_changed') {
      void this.refreshToolCatalog(server)
      return
    }
    this.log.debug(`[McpManager] ignored MCP notification from ${server}`, {
      method: notification.method,
    })
  }

  private handleProgressNotification(server: string, params: unknown): void {
    const record = plainRecord(params)
    if (!record || !isProgressToken(record.progressToken)) {
      this.log.warn(`[McpManager] ignored progress notification with invalid token from ${server}`)
      return
    }
    const call = this.activeProgressCalls.get(record.progressToken)
    if (!call || call.server !== server) {
      this.log.warn(`[McpManager] ignored progress notification for unknown token from ${server}`)
      return
    }
    if (
      typeof record.progress !== 'number'
      || !Number.isFinite(record.progress)
      || record.progress < 0
    ) {
      this.log.warn(`[McpManager] ignored progress notification with invalid value from ${server}`)
      return
    }
    const total = record.total
    if (
      total !== undefined
      && (
        typeof total !== 'number'
        || !Number.isFinite(total)
        || total < 0
        || record.progress > total
      )
    ) {
      this.log.warn(`[McpManager] ignored progress notification with invalid total from ${server}`)
      return
    }
    const rateKey = `${server}:${String(record.progressToken)}`
    if (!this.consumeProgressRate(rateKey)) {
      this.log.warn(`[McpManager] progress rate limit exceeded for ${server}`)
      return
    }
    const message = typeof record.message === 'string'
      ? record.message.slice(0, MAX_PROGRESS_MESSAGE_CHARS)
      : undefined
    const event: McpProgressEvent = {
      server,
      toolName: call.toolName,
      progressToken: record.progressToken,
      progress: record.progress,
      ...(total === undefined ? {} : { total }),
      ...(message ? { message } : {}),
      timestamp: Date.now(),
    }
    try {
      call.onProgress?.(event)
    } catch (error) {
      this.log.warn(`[McpManager] progress callback failed for ${server}: ${String(error)}`)
    }
    void EventBus.getInstance().publish('mcp:progress', event, 'McpManager')
  }

  private handleResourceUpdated(server: string, params: unknown): void {
    const normalized = this.normalizeResourceUri(plainRecord(params)?.uri)
    if (!normalized.ok) {
      this.log.warn(`[McpManager] ignored malformed resource update from ${server}`)
      return
    }
    const subscriptions = this.resourceSubscriptions.get(server)
    if (!subscriptions?.has(normalized.uri)) {
      this.log.warn(`[McpManager] ignored resource update for unsubscribed URI from ${server}`, {
        uri: normalized.uri,
      })
      return
    }
    const event: McpResourceUpdatedEvent = {
      server,
      uri: normalized.uri,
      timestamp: Date.now(),
    }
    try {
      subscriptions.get(normalized.uri)?.(event)
    } catch (error) {
      this.log.warn(`[McpManager] resource update callback failed for ${server}: ${String(error)}`)
    }
    void EventBus.getInstance().publish('mcp:resource:updated', event, 'McpManager')
  }

  private async refreshResourceCatalog(server: string): Promise<void> {
    const inst = this.servers.get(server)
    if (!inst || !inst.transport.isReady()) return
    try {
      const resources = await this.collectPaged<McpResource>(
        inst.transport,
        'resources/list',
        'resources',
        100,
        true,
      )
      if (resources) {
        inst.resources = resources
        void EventBus.getInstance().publish(
          'mcp:resources:changed',
          { server, resourceCount: inst.resources.length, timestamp: Date.now() },
          'McpManager',
        )
      }
    } catch (error) {
      this.log.warn(`[McpManager] failed to refresh resources for ${server}: ${String(error)}`)
    }
  }

  /**
   * 【inc-155】server 运行期工具集变化(notifications/tools/list_changed)后刷新工具目录缓存。
   *
   * 与 refreshResourceCatalog 同构:重拉 tools/list 更新 inst.tools 缓存(可选模式——
   * 传输/JSON-RPC 失败解析为 null,保留旧缓存,fail-soft 不因瞬时错误清空工具),
   * 成功后经 EventBus 发 mcp:tools:changed 通知 agent 层重同步工具表。
   *
   * 【为什么串行化】工具表是 LLM 可调用面的真源,洪泛的 list_changed 若并发刷新会
   * 交错写缓存(后发先至的旧快照可能覆盖新快照)。per-server 串行化 + 尾部合并:
   * 刷新进行中的新通知只置 pending,当前刷新完成后若有 pending 再重跑一次,
   * 既保证最终状态收敛到 server 最新工具集,又把并发收敛为串行(洪泛不放大)。
   */
  private async refreshToolCatalog(server: string): Promise<void> {
    if (this.toolRefreshInFlight.has(server)) {
      this.toolRefreshPending.add(server)
      return
    }
    this.toolRefreshInFlight.add(server)
    try {
      const inst = this.servers.get(server)
      if (!inst || !inst.transport.isReady()) return
      const tools = await this.collectPaged<McpTool>(inst.transport, 'tools/list', 'tools', 100, true)
      if (tools) {
        inst.tools = tools
        void EventBus.getInstance().publish(
          'mcp:tools:changed',
          { server, toolCount: tools.length, timestamp: Date.now() },
          'McpManager',
        )
      }
    } catch (error) {
      this.log.warn(`[McpManager] failed to refresh tools for ${server}: ${String(error)}`)
    } finally {
      this.toolRefreshInFlight.delete(server)
      if (this.toolRefreshPending.has(server)) {
        this.toolRefreshPending.delete(server)
        void this.refreshToolCatalog(server)
      }
    }
  }

  private async restoreResourceSubscriptions(
    server: string,
    transport: McpTransport,
  ): Promise<void> {
    const subscriptions = this.resourceSubscriptions.get(server)
    if (!subscriptions || subscriptions.size === 0) return
    for (const uri of [...subscriptions.keys()]) {
      try {
        const response = await transport.request('resources/subscribe', { uri })
        if ('error' in response) {
          this.log.warn(`[McpManager] failed to restore resource subscription for ${server}`, {
            uri,
            error: response.error.message,
          })
        }
      } catch (error) {
        this.log.warn(`[McpManager] failed to restore resource subscription for ${server}`, {
          uri,
          error: String(error),
        })
      }
    }
  }

  private consumeProgressRate(key: string): boolean {
    const now = Date.now()
    const existing = this.progressRateWindows.get(key)
    if (!existing || now - existing.startedAt >= 60_000) {
      this.progressRateWindows.set(key, { startedAt: now, count: 1 })
      return true
    }
    if (existing.count >= MAX_PROGRESS_EVENTS_PER_MINUTE) return false
    existing.count++
    return true
  }

  private createProgressToken(server: string): string {
    this.progressSequence = (this.progressSequence + 1) % Number.MAX_SAFE_INTEGER
    return `nw_${server.slice(0, 64)}_${Date.now()}_${this.progressSequence}`
  }

  private normalizeResourceUri(
    value: unknown,
  ): { ok: true; uri: string } | { ok: false; error: string } {
    if (typeof value !== 'string' || !value.trim()) {
      return { ok: false, error: 'resource uri is required' }
    }
    const uri = value.trim()
    if (
      uri.length > 8_192
      || Array.from(uri).some(character => {
        const code = character.charCodeAt(0)
        return code < 32 || code === 127
      })
    ) {
      return { ok: false, error: 'resource uri is invalid' }
    }
    return { ok: true, uri }
  }

  private async callDiscoveryMethod<T>(
    server: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<McpOperationResult<T>> {
    const start = Date.now()
    let inst = this.servers.get(server)
    if (!inst) {
      return {
        success: false,
        error: `MCP server not running: ${server}`,
        errorCode: -32000,
        durationMs: 0,
      }
    }
    if (!inst.transport.isReady()) {
      inst = await this.tryReconnect(server, inst)
    }
    if (!inst.transport.isReady()) {
      return {
        success: false,
        error: `MCP server "${server}" not ready (state=${inst.transport.getState()})`,
        errorCode: -32000,
        durationMs: Date.now() - start,
      }
    }
    try {
      const resp = await inst.transport.request(method, params)
      this.reconnectAttempts.delete(server)
      if ('error' in resp) {
        return {
          success: false,
          error: (resp.error as { message: string }).message,
          errorCode: (resp.error as { code: number }).code,
          durationMs: Date.now() - start,
        }
      }
      return {
        success: true,
        result: resp.result as T,
        durationMs: Date.now() - start,
      }
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e))
      if (!inst.transport.isReady()) {
        inst.state = 'crashed'
        inst.lastError = error.message
      }
      return {
        success: false,
        error: error.message,
        errorCode: -32603,
        durationMs: Date.now() - start,
      }
    }
  }

  /**
   * Walk a paginated list endpoint following `nextCursor` until exhausted.
   *
   * - `optional` failures (transport throw or JSON-RPC error) resolve to null
   *   so callers can keep their previous catalog; strict failures throw.
   * - `maxPages` bounds a misbehaving server that keeps handing out cursors;
   *   on exhaustion the partial list is returned with a warning.
   */
  private async collectPaged<T>(
    transport: McpTransport,
    method: string,
    key: string,
    maxPages?: number,
    optional?: false,
  ): Promise<T[]>
  private async collectPaged<T>(
    transport: McpTransport,
    method: string,
    key: string,
    maxPages: number | undefined,
    optional: true,
  ): Promise<T[] | null>
  private async collectPaged<T>(
    transport: McpTransport,
    method: string,
    key: string,
    maxPages = 100,
    optional = false,
  ): Promise<T[] | null> {
    const items: T[] = []
    let cursor: string | undefined
    for (let page = 0; page < maxPages; page++) {
      let response
      try {
        response = await transport.request(method, cursor ? { cursor } : {})
      } catch (error) {
        if (optional) return null
        throw error
      }
      if ('error' in response) {
        if (optional) return null
        throw new Error(`${method} error: ${(response.error as { message: string }).message}`)
      }
      const result = (response.result ?? {}) as Record<string, unknown>
      const batch = result[key]
      if (Array.isArray(batch)) {
        for (const item of batch as T[]) items.push(item)
      }
      const next = result.nextCursor
      if (typeof next !== 'string' || next.length === 0) return items
      cursor = next
    }
    this.log.warn(
      `[McpManager] ${method} pagination exceeded ${maxPages} pages; returning partial results`,
    )
    return items
  }

  private async tryReconnect(server: string, inst: ServerInstance): Promise<ServerInstance> {
    if (!inst.config.autoReconnect) return inst
    const inFlight = this.reconnectPromises.get(server)
    if (inFlight) return inFlight
    const limit = Math.max(1, inst.config.maxReconnectAttempts ?? 3)
    const attempt = this.reconnectAttempts.get(server) ?? 0
    if (attempt >= limit) return inst
    this.reconnectAttempts.set(server, attempt + 1)
    log.info(`[McpManager] reconnecting "${server}" (${attempt + 1}/${limit})`)
    const reconnect = (async () => {
      await new Promise(resolve => setTimeout(resolve, inst.config.reconnectDelayMs ?? 1000))
      try {
        await this.startServerOnce(inst.config)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        this.recordStartFailure(inst.config, message)
      }
      return this.servers.get(server) ?? inst
    })().finally(() => {
      if (this.reconnectPromises.get(server) === reconnect) {
        this.reconnectPromises.delete(server)
      }
    })
    this.reconnectPromises.set(server, reconnect)
    return reconnect
  }

  private recordStartFailure(config: McpServerConfig, message: string): McpServerStatus {
    const transport: McpTransport = {
      start: async () => { throw new Error(message) },
      request: async () => { throw new Error(message) },
      notify: async () => { throw new Error(message) },
      stop: async () => {},
      isReady: () => false,
      getState: () => 'crashed',
    }
    const instance: ServerInstance = {
      config,
      transport,
      requestHandler: null,
      tools: [],
      resources: [],
      resourceTemplates: [],
      prompts: [],
      capabilities: {},
      startedAt: Date.now(),
      lastError: message,
      state: 'crashed',
    }
    this.servers.set(config.name, instance)
    return this.toStatus(config.name, instance)
  }

  /**
   * stdio 子进程意外退出（非主动停止）：立即把实例标记为 crashed，
   * 避免状态显示停留在 ready 直到下一次调用/发现失败。只响应触发回调的
   * transport 实例，防止内部重启替换实例后误标新实例。
   */
  private handleStdioCrash(
    name: string,
    transport: McpTransport,
    info: { code: number | null; signal: NodeJS.Signals | null },
  ): void {
    const inst = this.servers.get(name)
    if (!inst || inst.transport !== transport) return
    if (inst.state === 'stopped') return
    inst.state = 'crashed'
    inst.lastError = `child exited unexpectedly (code=${info.code ?? 'null'}, signal=${info.signal ?? 'none'})`
    log.warn(`[McpManager] server "${name}" crashed: ${inst.lastError}`)
  }

  private toStatus(name: string, inst: ServerInstance): McpServerStatus {
    // 优先用 instance.state (我们跟踪的 'starting'/'ready'/'crashed'/'stopped')
    // transport 状态只用于显示, 但 instance.state 是真相
    const stateMap: Record<ServerInstance['state'], McpServerStatus['state']> = {
      starting: 'starting',
      ready: 'ready',
      crashed: 'crashed',
      stopped: 'stopped',
    };
    return {
      name,
      state: stateMap[inst.state],
      pid: null, // 我们没有暴露 child.pid, 简化
      startedAt: inst.startedAt,
      lastError: inst.lastError,
      toolCount: inst.tools.length,
      transport: inst.config.transport ?? 'stdio',
      resourceCount: inst.resources.length,
      promptCount: inst.prompts.length,
      capabilities: { ...inst.capabilities },
    };
  }

  /**
   * 识别 "filesystem server"
   * - 显式: command 包含 'filesystem' 或 name === 'filesystem' 或 name 以 'filesystem' 开头
   * - 默认: name === 'newworld-filesystem' (我们写死的内部 server)
   */
  private isFilesystemServer(config: McpServerConfig): boolean {
    const lc = (s: string) => s.toLowerCase();
    if (lc(config.name).includes('filesystem')) return true;
    if (lc(config.command || '').includes('filesystem')) return true;
    return false;
  }
}
