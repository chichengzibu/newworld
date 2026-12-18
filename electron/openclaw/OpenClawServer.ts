/**
 * New World - OpenClaw 网关服务入口
 *
 * 核心能力：
 * 1. 基于Node.js http模块创建HTTP服务，监听18789端口
 * 2. 对接 OpenClawGateway 执行网关(独立 HTTP 服务链路)
 * 3. 集成权限校验中间件
 * 4. 健康检查接口
 * 5. 完整的启动/停止/重启方法
 * 6. 全链路日志记录
 * 7. Token 鉴权中间件(防止同机恶意进程/恶意网页触发 /execute)
 * 8. CORS 白名单(默认拒绝跨域,只允许 127.0.0.1 同源)
 */

import { createServer, IncomingMessage, ServerResponse } from 'http';
import { getHost } from '../platform/runtime'
import { URL } from 'url';
import {safeStorage} from 'electron';
import { randomBytes } from 'crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { OpenClawGateway } from './OpenClawGateway';
import { PermissionManager } from '../permissions/PermissionManager';
import { LogManager } from '../core/LogManager';
import {
  DEFAULT_MAX_OPENCLAW_BODY_BYTES,
  OpenClawHttpBodyError,
  readOpenClawJsonBody,
} from './OpenClawHttpBody';
import { getOpenClawOperationPermission } from './OpenClawOperationPolicy';
import { ConfigStore } from '../core/ConfigStore';

// ========== 类型定义 ==========

export interface ServerConfig {
  port: number;
  host: string;
  /**
   * CORS 允许的 origin 列表。
   * 默认拒绝跨域,只允许 127.0.0.1/localhost 同源。
   * 生产环境如需第三方接入,白名单需显式配置。
   */
  corsAllowedOrigins?: string[];
  /**
   * 鉴权 token 文件路径(默认 userData/openclaw-token.json)。
   * 启动时若文件不存在则生成 256-bit 随机 token 写入。
   * 设为 false 可禁用鉴权(不推荐,仅 dev/test 用)。
   */
  tokenFile?: string | false;
  /** Maximum accepted JSON request body size for POST endpoints. */
  maxRequestBodyBytes?: number;
}

export interface ApiRequest {
  operation: string;
  params: any;
  timestamp: number;
}

export interface ApiResponse {
  success: boolean;
  data?: any;
  error?: string;
  errorCode?: string;
  guidance?: string;
  timestamp: number;
}

// ========== Token 存储 ==========

interface TokenRecord {
  token: string;
  generatedAt: number;
}

function loadOrCreateToken(filePath: string, log: ReturnType<typeof LogManager.getInstance>): string {
  try {
    if (existsSync(filePath)) {
      const data = readFileSync(filePath, 'utf-8');
      let plain: string;
      try {
        // 优先尝试 safeStorage 解密
        if (safeStorage.isEncryptionAvailable()) {
          plain = safeStorage.decryptString(Buffer.from(data, 'base64'));
        } else {
          plain = data;
        }
      } catch {
        // 解密失败:可能是旧版明文
        plain = data;
      }
      const parsed = JSON.parse(plain) as TokenRecord;
      if (parsed?.token && /^[a-f0-9]{64}$/.test(parsed.token)) {
        return parsed.token;
      }
      // 旧格式(裸字符串)也兼容
      if (typeof parsed === 'string' && /^[a-f0-9]{64}$/.test(parsed)) {
        return parsed;
      }
    }
  } catch (e) {
    log.warn('[OpenClawServer] 读取 token 文件失败,重新生成', e);
  }

  // 生成 256-bit (32 byte) 随机 token → hex
  const token = randomBytes(32).toString('hex');
  const record: TokenRecord = { token, generatedAt: Date.now() };
  try {
    const dir = filePath.replace(/[\\/][^\\/]+$/, '');
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    const plain = JSON.stringify(record);
    const buf = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(plain)
      : Buffer.from(plain, 'utf-8');
    writeFileSync(filePath, buf.toString('base64'));
    log.info('[OpenClawServer] 生成新 token 并持久化', { filePath, encrypted: safeStorage.isEncryptionAvailable() });
  } catch (e) {
    log.warn('[OpenClawServer] token 持久化失败 (内存中仍可用)', e);
  }
  return token;
}

// ========== OpenClawServer 类 ==========

/**
 * 【inc-416】MCP 暴露开关读取(fail-closed)。
 * nw-mcp-server 桥每次 tools/call 前经 /health 读此开关:任何读取异常按关闭处理 ——
 * 宁可多拒一次调用,不谎报可用。
 */
function readMcpExposureEnabled(): boolean {
  try {
    const rec = ConfigStore.getInstance().get('mcpExposure');
    return rec?.enabled === true;
  } catch {
    return false;
  }
}

export class OpenClawServer {
  private static instance: OpenClawServer;
  private log = LogManager.getInstance();
  private server: ReturnType<typeof createServer> | null = null;
  private executor!: OpenClawGateway;
  private permissionManager: PermissionManager;
  private config: ServerConfig;
  private running = false;
  private authToken: string | null = null;

  private constructor(config?: Partial<ServerConfig>) {
    this.permissionManager = PermissionManager.getInstance();
    this.config = {
      port: 18789,
      host: '127.0.0.1',
      // 默认只允许 127.0.0.1 + localhost 同源(无协议端口变体),
      // 避免浏览器/同机进程对 18789 端口发起跨域请求
      corsAllowedOrigins: [
        'http://127.0.0.1',
        'http://127.0.0.1:5173',
        'http://localhost',
        'http://localhost:5173',
        'app://newworld',           // Electron 自定义协议
        'file://',                   // 本地文件 (renderer 走 file:// 的兜底)
      ],
      maxRequestBodyBytes: DEFAULT_MAX_OPENCLAW_BODY_BYTES,
      ...config
    };

    // 鉴权 token: 启动时从 userData/openclaw-token.json 加载或新生成
    if (this.config.tokenFile !== false) {
      const tokenPath = this.config.tokenFile || join(getHost().getPath('userData'), 'openclaw-token.json');
      this.authToken = loadOrCreateToken(tokenPath, this.log);
    } else {
      this.log.warn('[OpenClawServer] ⚠️ token 鉴权已禁用 (NW_OPENCLAW_NO_AUTH=1)');
    }

    this.log.info('[OpenClawServer] 初始化网关服务');
  }

  // 延迟初始化 OpenClawGateway 的方法
  private getExecutor(): OpenClawGateway {
    if (!this.executor) {
      this.executor = OpenClawGateway.getInstance();
    }
    return this.executor;
  }

  public static getInstance(config?: Partial<ServerConfig>): OpenClawServer {
    if (!OpenClawServer.instance) {
      OpenClawServer.instance = new OpenClawServer(config);
    }
    return OpenClawServer.instance;
  }

  /**
   * 启动网关服务
   */
  public async start(port?: number): Promise<{ port: number; success: boolean; error?: string }> {
    if (this.running) {
      this.log.warn('[OpenClawServer] 网关已在运行');
      return { port: this.config.port, success: true };
    }

    const actualPort = port || this.config.port;
    this.log.info('[OpenClawServer] 正在启动网关服务', { port: actualPort });

    try {
      // 检查端口是否被占用
      const isPortAvailable = await this.checkPortAvailable(actualPort);
      if (!isPortAvailable) {
        this.log.warn('[OpenClawServer] 端口已被占用，尝试自动切换端口', { port: actualPort });
        const newPort = await this.findAvailablePort(actualPort + 1);
        this.config.port = newPort;
        this.log.info('[OpenClawServer] 切换到新端口', { port: newPort });
      }

      // 创建HTTP服务器
      this.server = createServer(this.handleRequest.bind(this));

      // 启动监听
      await new Promise<void>((resolve, reject) => {
        this.server!.listen(this.config.port, this.config.host, () => {
          this.log.info('[OpenClawServer] 网关服务启动成功', {
            host: this.config.host,
            port: this.config.port
          });
          resolve();
        });

        this.server!.on('error', (error) => {
          this.log.error('[OpenClawServer] 网关服务启动失败', error);
          reject(error);
        });
      });

      this.running = true;
      return { port: this.config.port, success: true };

    } catch (error: any) {
      const errorMsg = error.message || '启动失败';
      this.log.error('[OpenClawServer] 网关服务启动失败', error);

      return {
        port: this.config.port,
        success: false,
        error: errorMsg
      } as any;
    }
  }

  /**
   * 停止网关服务
   */
  public async stop(): Promise<void> {
    if (!this.running || !this.server) {
      this.log.warn('[OpenClawServer] 网关未运行');
      return;
    }

    this.log.info('[OpenClawServer] 正在停止网关服务');

    return new Promise<void>((resolve) => {
      this.server!.close(() => {
        this.running = false;
        this.log.info('[OpenClawServer] 网关服务已停止');
        resolve();
      });
    });
  }

  /**
   * 重启网关服务
   */
  public async restart(port?: number): Promise<{ port: number; success: boolean; error?: string }> {
    this.log.info('[OpenClawServer] 正在重启网关服务');
    await this.stop();
    await new Promise(resolve => setTimeout(resolve, 500));
    return await this.start(port);
  }

  /**
   * 检查服务是否正在运行
   */
  public isRunning(): boolean {
    return this.running;
  }

  /**
   * 获取当前监听端口
   */
  public getPort(): number {
    return this.config.port;
  }

  /**
   * 获取当前鉴权 token(供 renderer / IPC 内部调用使用)。
   * 仅返回 token,调用方需妥善保管不要泄露到外网。
   */
  public getAuthToken(): string | null {
    return this.authToken;
  }

  // ========== 私有方法 ==========

  /**
   * 检查 origin 是否在白名单内。
   * 支持精确匹配 + 前缀匹配(file://, app://)。
   */
  private isOriginAllowed(origin: string, allowList: string[]): boolean {
    if (!origin) return false;
    if (allowList.length === 0) return false;
    for (const allowed of allowList) {
      if (allowed === origin) return true;
      // 前缀匹配 (file://*, app://*)
      if (allowed.endsWith('://') && origin.startsWith(allowed)) return true;
    }
    return false;
  }

  /**
   * 校验请求鉴权 token。
   * 接受 `Authorization: Bearer <token>` 或 `X-OpenClaw-Token: <token>`。
   * 返回 null = 通过;返回 Error = 拒绝。
   */
  private checkAuth(req: IncomingMessage): Error | null {
    if (!this.authToken) return null; // 鉴权已禁用
    const auth = (req.headers['authorization'] as string | undefined) ?? '';
    const custom = (req.headers['x-openclaw-token'] as string | undefined) ?? '';
    let presented = '';
    if (auth.toLowerCase().startsWith('bearer ')) {
      presented = auth.slice(7).trim();
    } else if (custom) {
      presented = custom.trim();
    }
    if (!presented) {
      return new Error('缺少鉴权 token (Authorization: Bearer <token> 或 X-OpenClaw-Token)');
    }
    if (presented.length !== this.authToken.length || !timingSafeEqual(presented, this.authToken)) {
      return new Error('鉴权 token 不正确');
    }
    return null;
  }

  /**
   * 处理HTTP请求
   */
  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    // CORS: 默认拒绝跨域,只允许白名单内的 origin。
    // 显式 echo 请求 origin(浏览器才会接受),非白名单 origin 不设该头 → 浏览器拦截。
    const requestOrigin = (req.headers['origin'] as string | undefined) ?? '';
    const allowList = this.config.corsAllowedOrigins ?? [];
    const isOriginAllowed = this.isOriginAllowed(requestOrigin, allowList);

    if (isOriginAllowed && requestOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-OpenClaw-Token');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (requestOrigin) {
      // 跨域请求带 Origin 但不在白名单:明确拒绝
      this.log.warn('[OpenClawServer] CORS 拒绝未知 origin', { origin: requestOrigin, path: req.url });
      this.sendResponse(res, 403, {
        success: false,
        error: `CORS: origin '${requestOrigin}' 不在白名单`,
        errorCode: 'CORS_DENIED',
        timestamp: Date.now()
      });
      return;
    }

    // 处理OPTIONS预检请求(只对白名单 origin 放行)
    if (req.method === 'OPTIONS') {
      res.writeHead(isOriginAllowed ? 200 : 403);
      res.end();
      return;
    }

    // 解析URL(畸形请求行/Host 头会让 new URL 抛 ERR_INVALID_URL:
    // 未捕获异常会进全局 uncaughtException 通道 —— 生产环境弹错误框且污染错误台账,
    // 任何本地进程单包即可触发;这里 fail-closed 回 400,不让畸形输入触达全局错误路径)
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '', `http://${req.headers.host}`);
    } catch {
      this.sendResponse(res, 400, {
        success: false,
        error: '请求行或 Host 头无法解析',
        errorCode: 'INVALID_REQUEST',
        timestamp: Date.now()
      });
      return;
    }
    const path = parsedUrl.pathname;

    // Token 鉴权: /health 放行(用于健康检查/监控),其他端点要求鉴权
    if (this.authToken && path !== '/health') {
      const authErr = this.checkAuth(req);
      if (authErr) {
        this.log.warn('[OpenClawServer] 鉴权失败', { path, method: req.method, error: authErr.message });
        res.setHeader('WWW-Authenticate', 'Bearer realm="openclaw"');
        this.sendResponse(res, 401, {
          success: false,
          error: authErr.message,
          errorCode: 'UNAUTHORIZED',
          guidance: '请在请求头加 Authorization: Bearer <token>(token 可在应用设置「基础设置→网关访问令牌」查看;token 文件在系统加密存储下为密文,直接读取无效)',
          timestamp: Date.now()
        });
        return;
      }
    }

    this.log.debug('[OpenClawServer] 收到请求', { method: req.method, path });

    // 健康检查接口
    if (path === '/health' && req.method === 'GET') {
      this.handleHealthCheck(res);
      return;
    }

    // 执行操作接口
    if (path === '/execute' && req.method === 'POST') {
      this.handleExecute(req, res);
      return;
    }

    // 权限检查接口
    if (path === '/permission-check' && req.method === 'POST') {
      this.handlePermissionCheck(req, res);
      return;
    }

    // 404处理
    this.sendResponse(res, 404, {
      success: false,
      error: '接口不存在',
      errorCode: 'NOT_FOUND',
      timestamp: Date.now()
    });
  }

  /**
   * 健康检查处理
   */
  private handleHealthCheck(res: ServerResponse): void {
    const response: ApiResponse = {
      success: true,
      data: {
        status: 'ok',
        timestamp: Date.now(),
        version: '1.0.0',
        // inc-416: MCP 暴露开关(默认关闭;fail-closed 读取) —— 桥侧 tools/call 的执行门
        mcpExposureEnabled: readMcpExposureEnabled(),
      },
      timestamp: Date.now()
    };

    this.sendResponse(res, 200, response);
  }

  /**
   * 执行操作处理
   */
  private async handleExecute(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await this.parseRequestBody(req);
      const operation = body.operation;
      const params = body.params;
      if (typeof operation !== 'string' || !isRecord(params)) {
        throw new OpenClawHttpBodyError(
          400,
          'INVALID_OPERATION_REQUEST',
          'operation 必须是字符串，params 必须是 JSON 对象',
        );
      }
      const request: ApiRequest = {
        operation,
        params,
        timestamp: typeof body.timestamp === 'number' ? body.timestamp : Date.now(),
      };

      const permissionConfig = getOpenClawOperationPermission(operation);
      if (!permissionConfig) {
        this.sendResponse(res, 400, {
          success: false,
          error: `不支持的操作类型: ${operation}`,
          errorCode: 'UNSUPPORTED_OPERATION',
          guidance: '请使用 OpenClaw 支持的操作类型',
          timestamp: Date.now(),
        });
        return;
      }

      this.log.info('[OpenClawServer] 收到执行请求', {
        operation: request.operation,
        timestamp: request.timestamp
      });

      // 权限校验
      const permissionCheck = await this.checkOperationPermission(request, permissionConfig);
      if (!permissionCheck.allowed) {
        this.sendResponse(res, 403, {
          success: false,
          error: permissionCheck.reason,
          errorCode: 'PERMISSION_DENIED',
          guidance: permissionCheck.guidance,
          timestamp: Date.now()
        });
        return;
      }

      // 执行操作
      const result = await this.getExecutor().executeOperation({
        operationType: request.operation as any,
        params: request.params
      });

      const response: ApiResponse = {
        success: result.success,
        data: result,
        error: result.error,
        errorCode: result.errorCode,
        guidance: (result as any).guidance,
        timestamp: Date.now()
      };

      this.sendResponse(res, result.success ? 200 : 500, response);

    } catch (error: any) {
      this.sendRequestError(res, error, '执行请求失败');
    }
  }

  /**
   * 权限检查处理
   */
  private async handlePermissionCheck(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await this.parseRequestBody(req);
      const category = body.category;
      const action = body.action;
      if (typeof category !== 'string' || typeof action !== 'string' || !action.trim()) {
        throw new OpenClawHttpBodyError(
          400,
          'INVALID_PERMISSION_REQUEST',
          'category 和 action 必须是非空字符串',
        );
      }
      const check = this.permissionManager.checkPermission({
        category: category as any,
        action,
        resource: typeof body.resource === 'string' ? body.resource : undefined
      });

      const guidance = check.allowed ? undefined : `请在权限管理中启用「${category}」的「${action}」权限`;

      this.sendResponse(res, 200, {
        success: true,
        data: {
          allowed: check.allowed,
          reason: check.reason,
          guidance
        },
        timestamp: Date.now()
      });

    } catch (error: any) {
      this.sendRequestError(res, error, '权限检查失败');
    }
  }

  /**
   * 检查操作权限
   */
  private async checkOperationPermission(
    request: ApiRequest,
    permissionConfig = getOpenClawOperationPermission(request.operation),
  ): Promise<{
    allowed: boolean;
    reason?: string;
    guidance?: string;
  }> {
    if (!permissionConfig) {
      return {
        allowed: false,
        reason: `不支持的操作类型: ${request.operation}`,
        guidance: '请使用 OpenClaw 支持的操作类型',
      };
    }

    const check = this.permissionManager.checkPermission({
      category: permissionConfig.category,
      action: permissionConfig.action,
      resource: request.params?.path || request.params?.resource
    });

    const guidance = check.allowed ? undefined : `请在权限管理中启用「${permissionConfig.category}」的「${permissionConfig.action}」权限`;

    return {
      allowed: check.allowed,
      reason: check.reason,
      guidance
    };
  }

  /**
   * 解析请求体
   */
  private parseRequestBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    return readOpenClawJsonBody(req, this.config.maxRequestBodyBytes);
  }

  private sendRequestError(res: ServerResponse, error: unknown, context: string): void {
    if (error instanceof OpenClawHttpBodyError) {
      res.setHeader('Connection', 'close');
      this.sendResponse(res, error.statusCode, {
        success: false,
        error: error.message,
        errorCode: error.errorCode,
        guidance: error.guidance,
        timestamp: Date.now(),
      });
      return;
    }

    this.log.error(`[OpenClawServer] ${context}`, error);
    this.sendResponse(res, 500, {
      success: false,
      error: error instanceof Error ? error.message : context,
      errorCode: 'EXECUTION_ERROR',
      guidance: '请检查参数是否正确',
      timestamp: Date.now(),
    });
  }

  /**
   * 发送响应
   */
  private sendResponse(res: ServerResponse, statusCode: number, data: ApiResponse): void {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.writeHead(statusCode);
    res.end(JSON.stringify(data));
  }

  /**
   * 检查端口是否可用
   */
  private checkPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = createServer();
      server.listen(port, '127.0.0.1', () => {
        server.close(() => {
          resolve(true);
        });
      });

      server.on('error', () => {
        resolve(false);
      });
    });
  }

  /**
   * 查找可用端口
   */
  private async findAvailablePort(startPort: number): Promise<number> {
    const maxPort = startPort + 100;
    for (let port = startPort; port <= maxPort; port++) {
      const available = await this.checkPortAvailable(port);
      if (available) {
        return port;
      }
    }
    throw new Error('没有找到可用端口');
  }

  /**
   * 销毁实例
   */
  public async destroy(): Promise<void> {
    await this.stop();
    OpenClawServer.instance = null as any;
  }
}

/**
 * 常时时间字符串比较(防 timing attack)。
 * 长度先比(只暴露长度差),然后异或所有字符。
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
