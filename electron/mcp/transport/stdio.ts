/**
 * New World - MCP stdio transport
 *
 * 职责:
 * 1. spawn 子进程 (Node 脚本或外部 binary, 不走 shell)
 * 2. 父进程写 JSON-RPC request (newline-delimited, 立刻 flush)
 * 3. 父进程读 JSON-RPC response (newline-delimited)
 * 4. 维护 id → pending callback 映射, 异步等待
 * 5. 处理子进程 stderr (debug log)
 * 6. 处理子进程 crash (crashed 状态上报)
 * 7. 序列化所有 write (避免 stdout 交错)
 *
 * 不做 (M1 范围外):
 * - SSE / HTTP transport
 * - 自动重连
 * - 背压控制
 */

import { ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { LogManager } from '../../core/LogManager';
import {
  cleanupWindowsAppContainerAsync,
  prewarmWindowsAppContainer,
  wrapWithWindowsJobObject,
} from '../../sandbox/WindowsJobObject';
import { buildWindowsContainerEnvironment } from '../../sandbox/ContainerEnvironment';
import type {
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  McpServerInitializeResult,
  PendingRequest,
} from '../types';
import type {
  McpServerNotificationHandler,
  McpServerRequestHandler,
  McpTransport,
} from './McpTransport';

const log = LogManager.getInstance();

export type StdioTransportState = 'spawning' | 'ready' | 'crashed' | 'stopped';

export interface StdioTransportOptions {
  /** 子进程 command (binary 路径或 node 之类) */
  command: string;
  /** 子进程 args (数组, 不走 shell 解析) */
  args: string[];
  /** 子进程 env (合并到 process.env) */
  env?: Record<string, string>;
  /** MCP initialize 超时 (ms), 默认 10000；不含 Windows 隔离冷启动准备 */
  startupTimeoutMs?: number;
  /** 调用超时 (ms), 默认 30000 */
  callTimeoutMs?: number;
  /** 单条 JSON-RPC 消息上限, 默认 16 MiB */
  maxMessageBytes?: number;
  /** server 名字, 用于日志 */
  serverName: string;
  /** Windows Job Object 聚合内存上限, 默认 1024 MiB */
  maxMemoryMB?: number;
  /** Windows Job Object 活动进程上限, 默认 64 */
  maxProcesses?: number;
  /** 测试/集成注入 Job Object helper；生产环境从随包资源解析 */
  windowsJobRunnerPath?: string;
  /** MCP server 可写工作区。默认进程 cwd，仅用于兼容测试。 */
  workspaceDir?: string;
  /** Windows 上默认启用 AppContainer；关闭仅用于非生产兼容测试。 */
  appContainer?: boolean;
  /** 独立 AppContainer profile 名称；MCP server 之间必须不同。 */
  appContainerName?: string;
  /** 默认断网。需要联网的 server 必须显式开启。 */
  appContainerNetwork?: boolean;
  /** filesystem server 显式授权的额外目录。 */
  appContainerGrantPaths?: string[];
  /** 仅用于应用自身 Electron 运行时，满足 Chromium 安装目录 ACL 契约。 */
  appContainerAllowAllAppPackages?: boolean;
  /** 跳过可执行文件祖先的 DACL 传播；仅用于已确认祖先可遍历的运行时。 */
  appContainerSkipExecutableAncestorGrants?: boolean;
  /** initialize 时声明的客户端能力。 */
  clientCapabilities?: Record<string, unknown>;
  /** 统一处理 server -> client 请求；transport 只负责帧和响应回写。 */
  onServerRequest?: McpServerRequestHandler;
  /** 统一处理 server -> client 通知；transport 只负责归属和解析。 */
  onServerNotification?: McpServerNotificationHandler;
  /** 子进程意外退出（crash）回调；正常停止（exit 0 / SIGTERM / SIGINT）不触发。 */
  onUnexpectedExit?: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
}

const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MIN_MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const STDERR_BUDGET_BYTES_PER_SECOND = 256 * 1024;
const MAX_CONSECUTIVE_MALFORMED_MESSAGES = 20;

function normalizeMaxMessageBytes(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_MESSAGE_BYTES;
  return Math.min(
    MAX_MAX_MESSAGE_BYTES,
    Math.max(MIN_MAX_MESSAGE_BYTES, Math.floor(value!)),
  );
}

/**
 * The Node runtime is immutable application infrastructure. Granting it to
 * ALL APPLICATION PACKAGES once avoids recursively rewriting the same ACL for
 * every per-server AppContainer SID. User workspaces remain SID-specific.
 */
function isCurrentNodeRuntime(command: string): boolean {
  try {
    return path.resolve(command).toLowerCase() === path.resolve(process.execPath).toLowerCase();
  } catch {
    return false;
  }
}

export class StdioTransport implements McpTransport {
  private child: ChildProcess | null = null;
  private state: StdioTransportState = 'spawning';
  private pending = new Map<string | number, PendingRequest>();
  private nextId = 1;
  private readBuf = '';
  private writeQueue: Promise<void> = Promise.resolve();
  private startupResolve: ((ok: boolean, err?: Error) => void) | null = null;
  private initializeResult: McpServerInitializeResult | null = null;
  private opts: Required<
    Omit<StdioTransportOptions, 'onServerRequest' | 'onServerNotification' | 'onUnexpectedExit'>
  > & {
    onServerRequest?: McpServerRequestHandler;
    onServerNotification?: McpServerNotificationHandler;
    onUnexpectedExit?: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
  };
  private malformedMessages = 0;
  private protocolFailed = false;
  private stderrWindowStartedAt = 0;
  private stderrBytesInWindow = 0;
  private stderrTruncationLogged = false;
  private startupStderrTail = '';
  private appContainerCleanupScheduled = false;
  private clientCapabilities: Record<string, unknown> = {};
  private onServerRequest?: McpServerRequestHandler;
  private onServerNotification?: McpServerNotificationHandler;

  constructor(opts: StdioTransportOptions) {
    const trustedNodeRuntime = isCurrentNodeRuntime(opts.command);
    this.opts = {
      command: opts.command,
      args: opts.args,
      env: opts.env ?? {},
      startupTimeoutMs: opts.startupTimeoutMs ?? 10000,
      callTimeoutMs: opts.callTimeoutMs ?? 30000,
      maxMessageBytes: normalizeMaxMessageBytes(opts.maxMessageBytes),
      serverName: opts.serverName,
      maxMemoryMB: opts.maxMemoryMB ?? 1024,
      maxProcesses: opts.maxProcesses ?? 64,
      windowsJobRunnerPath: opts.windowsJobRunnerPath ?? '',
      workspaceDir: opts.workspaceDir ?? process.cwd(),
      appContainer: opts.appContainer ?? process.platform === 'win32',
      appContainerName: opts.appContainerName ?? '',
      appContainerNetwork: opts.appContainerNetwork ?? false,
      appContainerGrantPaths: opts.appContainerGrantPaths ?? [],
      appContainerAllowAllAppPackages:
        opts.appContainerAllowAllAppPackages ?? trustedNodeRuntime,
      appContainerSkipExecutableAncestorGrants:
        opts.appContainerSkipExecutableAncestorGrants ?? trustedNodeRuntime,
      clientCapabilities: opts.clientCapabilities ?? {},
      onServerRequest: opts.onServerRequest,
      onServerNotification: opts.onServerNotification,
      onUnexpectedExit: opts.onUnexpectedExit,
    };
    this.clientCapabilities = this.opts.clientCapabilities;
    this.onServerRequest = this.opts.onServerRequest;
    this.onServerNotification = this.opts.onServerNotification;
  }

  /**
   * 启动子进程 + 等待 initialize 完成
   * - 走 child_process.spawn (不用 shell)
   * - env 用 process.env + opts.env (PATH 保留, 防止找不到 node)
   * - cwd 强制 = 主进程 cwd (即 New World 安装根), 防止子进程意外读 ~/.newworld
   */
  async start(): Promise<void> {
    if (this.child) {
      throw new Error(`[stdio:${this.opts.serverName}] already started`);
    }
    this.state = 'spawning';
    this.protocolFailed = false;
    this.appContainerCleanupScheduled = false;
    this.malformedMessages = 0;
    this.readBuf = '';
    this.startupStderrTail = '';

    log.info(
      `[stdio:${this.opts.serverName}] spawning: ${this.opts.command} ${this.opts.args.join(' ')}`
    );

    const jobWrapped = wrapWithWindowsJobObject(
      this.opts.command,
      this.opts.args,
      {
        maxMemoryMB: this.opts.maxMemoryMB,
        maxProcesses: this.opts.maxProcesses,
      },
      this.opts.windowsJobRunnerPath || undefined,
      process.platform === 'win32' && this.opts.appContainer
        ? {
            workspace: this.opts.workspaceDir,
            ...(this.opts.appContainerName
              ? { name: this.opts.appContainerName }
              : {}),
            networkAccess: this.opts.appContainerNetwork,
            grantPaths: this.opts.appContainerGrantPaths,
            allowAllAppPackages: this.opts.appContainerAllowAllAppPackages,
            skipExecutableAncestorGrants:
              this.opts.appContainerSkipExecutableAncestorGrants,
          }
        : undefined,
    );
    if (process.platform === 'win32' && !jobWrapped.applied) {
      this.state = 'crashed';
      throw new Error(
        `[stdio:${this.opts.serverName}] Windows process isolation unavailable; refusing unconfined plugin: ` +
        `${jobWrapped.fallbackReason}`
      );
    }

    if (process.platform === 'win32' && this.opts.appContainer) {
      const prepared = await prewarmWindowsAppContainer(
        this.opts.workspaceDir,
        this.opts.windowsJobRunnerPath || undefined,
        {
          ...(this.opts.appContainerName
            ? { name: this.opts.appContainerName }
            : {}),
          networkAccess: this.opts.appContainerNetwork,
          grantPaths: this.opts.appContainerGrantPaths,
          allowAllAppPackages: this.opts.appContainerAllowAllAppPackages,
          skipExecutableAncestorGrants:
            this.opts.appContainerSkipExecutableAncestorGrants,
        },
        this.opts.command,
      );
      if (!prepared.ok) {
        this.state = 'crashed';
        this.scheduleAppContainerCleanup();
        throw new Error(
          `[stdio:${this.opts.serverName}] AppContainer preparation failed: ` +
          `${prepared.reason ?? 'unknown error'}`
        );
      }
    }

    const spawnEnv = process.platform === 'win32' && this.opts.appContainer
      ? buildWindowsContainerEnvironment(this.opts.workspaceDir, this.opts.env)
      : { ...process.env, ...this.opts.env };

    try {
      this.child = spawn(jobWrapped.command, jobWrapped.args, {
        // 关键: 不走 shell, args 数组按字面量传
        shell: false,
        // 合并 env, 但保留 PATH 防止找不到 node
        env: spawnEnv,
        cwd: this.opts.workspaceDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      this.state = 'crashed';
      this.scheduleAppContainerCleanup();
      const err = e instanceof Error ? e : new Error(String(e));
      log.error(`[stdio:${this.opts.serverName}] spawn failed: ${err.message}`);
      throw err;
    }

    // 监听 stderr (debug log, 不影响主协议)
    this.child.stderr?.setEncoding('utf-8');
    this.child.stderr?.on('data', (chunk: string) => {
      this.handleStderr(chunk);
    });

    // 监听 stdout (newline-delimited JSON-RPC)
    this.child.stdout?.setEncoding('utf-8');
    this.child.stdout?.on('data', (chunk: string) => {
      this.handleStdout(chunk);
    });

    // 监听 exit
    this.child.on('exit', (code, signal) => {
      this.handleExit(code, signal);
    });

    this.child.on('error', (err) => {
      log.error(`[stdio:${this.opts.serverName}] child error event: ${err.message}`);
    });

    // 等 initialize 完成
    await this.waitInitialize();
  }

  /**
   * 发 initialize (按 MCP 规范: 客户端 → 服务端第一个 method)
   * 任何 initialize 失败 → start() reject
   */
  private async waitInitialize(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.startupResolve = null;
        reject(
          new Error(
            `[stdio:${this.opts.serverName}] initialize timeout (${this.opts.startupTimeoutMs}ms)` +
            this.startupDiagnostic()
          )
        );
        this.kill();
      }, this.opts.startupTimeoutMs);

      this.startupResolve = (ok, err) => {
        clearTimeout(timer);
        this.startupResolve = null;
        if (ok) resolve();
        else reject(err ?? new Error('initialize failed'));
      };

      this._sendRawRequest('initialize', {
        protocolVersion: '2025-06-18',
        clientInfo: { name: 'newworld', version: '4.5.0' },
        capabilities: this.clientCapabilities,
      })
        .then(async (resp) => {
          if ('error' in resp) {
            const errMsg = (resp.error as { message?: string }).message ?? 'unknown error';
            this.startupResolve?.(false, new Error(`initialize error: ${errMsg}`));
            return;
          }
          this.initializeResult = (resp.result as McpServerInitializeResult | undefined) ?? null;
          await this.notify('notifications/initialized');
          this.state = 'ready';
          this.startupResolve?.(true);
        })
        .catch((err) => {
          if (this.state !== 'stopped') this.state = 'crashed';
          this.startupResolve?.(false, err);
        });
    });
  }

  /**
   * 写一行 JSON 到子进程 stdin
   * 串行化: 用 writeQueue 保证多条消息不会交错
   */
  private writeLine(line: string): Promise<void> {
    this.writeQueue = this.writeQueue.then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (!this.child?.stdin || this.child.stdin.destroyed) {
            reject(new Error(`[stdio:${this.opts.serverName}] stdin closed`));
            return;
          }
          const ok = this.child.stdin.write(line + '\n', 'utf-8', (err) => {
            if (err) {
              log.error(
                `[stdio:${this.opts.serverName}] stdin write error: ${err.message}`
              );
              reject(err);
              return;
            }
            resolve();
          });
          if (!ok) {
            // 背压: 等 drain 再让下一条
            this.child.stdin?.once('drain', () => {
              // 由 callback resolve, 此处不重做
            });
          }
        })
    );
    return this.writeQueue;
  }

  /**
   * 发 JSON-RPC request, 等待 response
   * 内部: 分配 id, 写一行, 等 pending map resolve
   * state 必须 ready (initialize 期间 state=spawning, 走 _sendRawRequest 绕开)
   */
  async request(method: string, params?: unknown): Promise<JsonRpcResponse> {
    if (this.state !== 'ready') {
      throw new Error(
        `[stdio:${this.opts.serverName}] request called when state=${this.state} (method=${method})`
      );
    }
    return this._sendRawRequest(method, params);
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.state !== 'ready' && this.state !== 'spawning') {
      throw new Error(
        `[stdio:${this.opts.serverName}] notification called when state=${this.state} (method=${method})`
      );
    }
    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params === undefined
        ? {}
        : { params: params as Record<string, unknown> | unknown[] }),
    };
    await this.writeLine(JSON.stringify(notification));
  }

  /**
   * 内部: 发 request 不检查 state (给 waitInitialize 用, 期间 state=spawning 是预期的)
   */
  private async _sendRawRequest<_T = unknown>(
    method: string,
    params?: unknown
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const req: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params: (params as Record<string, unknown>) ?? {},
    };

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `[stdio:${this.opts.serverName}] request timeout: method=${method}, id=${id}`
          )
        );
      }, this.opts.callTimeoutMs);

      this.pending.set(id, {
        resolve: (resp) => {
          clearTimeout(timer);
          resolve(resp);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
        timer,
        method,
      });

      this.writeLine(JSON.stringify(req)).catch((err) => {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /**
   * 处理子进程 stdout 的一坨数据
   * - 按 \n 切, 完整行 parse JSON
   * - 不完整行 (最后一个没换行) 留 buf
   */
  private handleStdout(chunk: string): void {
    if (this.protocolFailed) return;
    this.readBuf += chunk;
    let idx: number;
    while ((idx = this.readBuf.indexOf('\n')) >= 0) {
      const line = this.readBuf.slice(0, idx).trim();
      this.readBuf = this.readBuf.slice(idx + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf-8') > this.opts.maxMessageBytes) {
        this.failProtocolViolation(
          `stdout message exceeds ${this.opts.maxMessageBytes} bytes`,
        );
        return;
      }
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        this.malformedMessages++;
        log.warn(
          `[stdio:${this.opts.serverName}] malformed JSON: ${line.slice(0, 200)}`
        );
        if (this.malformedMessages >= MAX_CONSECUTIVE_MALFORMED_MESSAGES) {
          this.failProtocolViolation(
            `too many malformed messages (${this.malformedMessages})`,
          );
          return;
        }
        continue;
      }
      this.malformedMessages = 0;
      this.dispatchMessage(msg);
    }
    if (Buffer.byteLength(this.readBuf, 'utf-8') > this.opts.maxMessageBytes) {
      this.failProtocolViolation(
        `stdout buffer exceeds ${this.opts.maxMessageBytes} bytes without a newline`,
      );
    }
  }

  private handleStderr(chunk: string): void {
    this.startupStderrTail = (this.startupStderrTail + chunk).slice(-4096);
    const now = Date.now();
    if (now - this.stderrWindowStartedAt >= 1000) {
      this.stderrWindowStartedAt = now;
      this.stderrBytesInWindow = 0;
      this.stderrTruncationLogged = false;
    }
    const remaining = STDERR_BUDGET_BYTES_PER_SECOND - this.stderrBytesInWindow;
    if (remaining <= 0) {
      if (!this.stderrTruncationLogged) {
        this.stderrTruncationLogged = true;
        log.warn(
          `[stdio:${this.opts.serverName}] stderr rate limit exceeded; dropping output for this window`,
        );
      }
      return;
    }
    const bytes = Buffer.byteLength(chunk, 'utf-8');
    const accepted = chunk.slice(0, remaining);
    this.stderrBytesInWindow += Buffer.byteLength(accepted, 'utf-8');
    const lines = accepted.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      log.debug(`[stdio:${this.opts.serverName}][stderr] ${line}`);
    }
    if (bytes > remaining && !this.stderrTruncationLogged) {
      this.stderrTruncationLogged = true;
      log.warn(
        `[stdio:${this.opts.serverName}] stderr chunk truncated at ${STDERR_BUDGET_BYTES_PER_SECOND} bytes/s`,
      );
    }
  }

  private failProtocolViolation(reason: string): void {
    if (this.protocolFailed) return;
    this.protocolFailed = true;
    const error = new Error(`[stdio:${this.opts.serverName}] ${reason}`);
    log.error(error.message);
    if (this.state !== 'stopped') this.state = 'crashed';
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.startupResolve?.(false, error);
    this.kill();
  }

  /**
   * 派发一条 JSON-RPC 消息
   * - response (有 id) → 找到 pending callback resolve
   * - notification (无 id) → 当前不处理, 只 log
   * - request (有 id + method) → 交给统一 dispatcher，并回写 JSON-RPC response
   */
  private dispatchMessage(msg: JsonRpcMessage): void {
    if ('method' in msg) {
      log.debug(
        `[stdio:${this.opts.serverName}] received ${'id' in msg ? 'request' : 'notification'}: ${(msg as { method: string }).method}`
      );
      if ('id' in msg) {
        void this.handleServerRequest(msg as JsonRpcRequest)
      } else {
        this.handleServerNotification(msg as JsonRpcNotification)
      }
      return;
    }
    // response
    const resp = msg as JsonRpcResponse;
    const id = resp.id;
    if (id === null || id === undefined) {
      log.warn(`[stdio:${this.opts.serverName}] response with null id, ignored`);
      return;
    }
    const pending = this.pending.get(id);
    if (!pending) {
      log.warn(
        `[stdio:${this.opts.serverName}] no pending for id=${id}, likely already timed out`
      );
      return;
    }
    this.pending.delete(id);
    pending.resolve(resp);
  }

  private handleServerNotification(notification: JsonRpcNotification): void {
    if (!this.onServerNotification) return
    try {
      void Promise.resolve(this.onServerNotification(notification)).catch((error) => {
        log.warn(
          `[stdio:${this.opts.serverName}] server notification handler failed: ${String(error)}`,
        )
      })
    } catch (error) {
      log.warn(
        `[stdio:${this.opts.serverName}] server notification handler failed: ${String(error)}`,
      )
    }
  }

  private async handleServerRequest(request: JsonRpcRequest): Promise<void> {
    let response: JsonRpcResponse
    try {
      response = this.onServerRequest
        ? await this.onServerRequest(request)
        : {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32601, message: `no client request handler for ${request.method}` },
          }
    } catch (error) {
      response = {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
    try {
      await this.writeLine(JSON.stringify(response))
    } catch (error) {
      if (this.state !== 'stopped') {
        log.warn(
          `[stdio:${this.opts.serverName}] failed to write server-request response: ${String(error)}`,
        )
      }
    }
  }

  /**
   * 子进程退出
   * - 还在 pending 的全部 reject
   */
  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    const wasReady = this.state === 'ready';
    log.warn(
      `[stdio:${this.opts.serverName}] child exited: code=${code}, signal=${signal}, wasReady=${wasReady}`
    );
    this.state = code === 0 || signal === 'SIGTERM' || signal === 'SIGINT' ? 'stopped' : 'crashed';
    this.child = null;

    // reject 所有 pending
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error(`[stdio:${this.opts.serverName}] child exited during request id=${id}`));
    }
    this.pending.clear();

    if (this.startupResolve) {
      this.startupResolve(
        false,
        new Error(
          `child exited before initialize (code=${code ?? 'null'}, signal=${signal ?? 'none'})` +
          this.startupDiagnostic(),
        ),
      );
    }

    // 意外退出立即通知观察者（如 McpManager 把实例标记为 crashed），
    // 避免状态直到下一次调用/发现失败才翻转。回调异常不影响退出处理。
    if (this.state === 'crashed') {
      try {
        this.opts.onUnexpectedExit?.({ code, signal });
      } catch {
        // observer callback must never break exit handling
      }
    }

    // The runner created a dedicated profile + path grants for this child;
    // remove them now so a normal shutdown does not leak container state.
    this.scheduleAppContainerCleanup();
  }

  /**
   * Best-effort removal of this server's dedicated AppContainer profile and
   * its recorded path grants. Fire-and-forget: never blocks the exit path,
   * never throws into the caller. Skipped for the shared default container
   * (other servers may still use it) and outside Windows.
   */
  private scheduleAppContainerCleanup(): void {
    if (this.appContainerCleanupScheduled) return;
    this.appContainerCleanupScheduled = true;
    if (process.platform !== 'win32' || !this.opts.appContainer) return;
    const name = this.opts.appContainerName;
    if (!name) return;
    const runnerPath = this.opts.windowsJobRunnerPath || undefined;
    void cleanupWindowsAppContainerAsync(name, runnerPath)
      .then((result) => {
        if (!result.ok) {
          log.warn(
            `[stdio:${this.opts.serverName}] AppContainer cleanup incomplete: ` +
            `${result.reason ?? `profile=${result.profile} revoked=${result.revoked} failed=${result.failed ?? 0}`}`
          );
        }
      })
      .catch((error) => {
        log.warn(
          `[stdio:${this.opts.serverName}] AppContainer cleanup failed: ${String(error)}`
        );
      });
  }

  private startupDiagnostic(): string {
    const tail = this.startupStderrTail.trim();
    return tail ? `\n--- child stderr ---\n${tail}` : '';
  }

  /**
   * 同步 kill 子进程 —— 给初始化超时等"不能 await"的场景用。
   *
   * 此前 initialize 超时分支调 this.kill(),但类里没有这个方法 →
   * TypeScript 报错,且运行时抛 TypeError,导致【子进程泄漏】:
   * MCP server 起不来时,进程还在跑,反复启停会堆一堆僵尸进程。
   * stop() 是 async(要等 SIGTERM→SIGKILL 两段),超时回调里不能 await,
   * 故另设同步版:只发 SIGTERM,后续由 stop() 兜底强杀。
   */
  private kill(): void {
    if (!this.child) return;
    try {
      this.child.kill('SIGTERM');
    } catch (e) {
      log.warn(`[stdio:${this.opts.serverName}] kill SIGTERM failed: ${(e as Error).message}`);
    }
  }

  /**
   * 强制 kill 子进程
   * - 先 SIGTERM, 1s 后还活着就 SIGKILL (Windows 上等价于 taskkill /F)
   */
  async stop(): Promise<void> {
    if (this.state === 'stopped' || !this.child) {
      this.state = 'stopped';
      return;
    }
    this.state = 'stopped';
    const child = this.child;
    try {
      child.kill('SIGTERM');
    } catch (e) {
      log.warn(`[stdio:${this.opts.serverName}] kill SIGTERM failed: ${(e as Error).message}`);
    }
    // 等 1s, 还活着就强杀
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
        resolve();
      }, 1000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  getState(): StdioTransportState {
    return this.state;
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  getInitializeResult(): McpServerInitializeResult | null {
    return this.initializeResult;
  }
}
