/**
 * StreamCoordinator 聚焦单测（P1-10 流式响应簇拆分）
 *
 * 用真实本地 http server 模拟 Ollama NDJSON / Anthropic SSE / OpenAI 兼容 SSE
 * 与错误状态码，覆盖：三路由分派、system 分离、think 开关与 thinking 广播、
 * buildUrl 归一、azure deployments 路径、401/429 固定文案、缺 baseUrl /
 * 未知 provider 失败关闭、连接拒绝透传、abort/abortAll 用户停止口径、
 * 持久化与广播调用契约（50ms/100ms 持久化节流口径）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamCoordinator } from '../../electron/chat/StreamCoordinator';

interface CapturedRequest {
  url: string;
  method: string;
  headers: http.IncomingMessage['headers'];
  body: any;
}

const servers: http.Server[] = [];

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, raw: string) => void) {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c.toString(); });
    req.on('end', () => {
      let body: any;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
      requests.push({ url: req.url || '', method: req.method || '', headers: req.headers, body });
      handler(req, res, raw);
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, port, requests };
}

async function deadPort(): Promise<number> {
  const { server } = await startServer(() => {});
  const port = (server.address() as AddressInfo).port;
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
  return port;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise(r => setTimeout(r, 10));
  }
}

function makeHarness() {
  const config = {
    appendStreamingContent: vi.fn(),
    finalizeStreamingMessage: vi.fn(),
    getMessage: vi.fn(() => undefined as any),
  };
  const modelManager = { getProvider: vi.fn() };
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const broadcastMessage = vi.fn();
  const broadcastStreamChunk = vi.fn();
  const broadcastConversationUpdate = vi.fn();
  const coordinator = new StreamCoordinator({
    log: log as any,
    getConfig: () => config as any,
    getModelManager: () => modelManager as any,
    broadcastMessage,
    broadcastStreamChunk,
    broadcastConversationUpdate,
  });
  return { coordinator, config, modelManager, log, broadcastMessage, broadcastStreamChunk, broadcastConversationUpdate };
}

const SETTINGS: any = { temperature: 0.7, maxTokens: 1024, topP: 0.9 };
const MESSAGES: any[] = [
  { role: 'system', content: 'S' },
  { role: 'user', content: 'u' },
];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>(r => s.close(() => r()));
  }
});

describe('StreamCoordinator 路由与分派', () => {
  it('ollama 路由到 /api/chat：逐 token 广播 + 持久化 + sent 收口 + 会话更新', async () => {
    const { server, port, requests } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: '你' } }) + '\n');
      res.write(JSON.stringify({ message: { content: '好' } }) + '\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'prov1', 'qwen3:8b', MESSAGES, SETTINGS);

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('/api/chat');
    expect(requests[0].method).toBe('POST');
    expect(requests[0].body.model).toBe('qwen3:8b');
    expect(requests[0].body.stream).toBe(true);
    expect(requests[0].body.options).toEqual({ think: true });
    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['你', 'content'], ['好', 'content']]);
    // 节流口径：首 chunk 立即落盘，同窗第二 chunk 被节流，end 兜底收口一次
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', '你', '');
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', '你好', '');
    expect(h.config.appendStreamingContent).toHaveBeenLastCalledWith('conv1', 'msg1', '你好', '');
    expect(h.config.appendStreamingContent).toHaveBeenCalledTimes(2);
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'sent');
    expect(h.broadcastConversationUpdate).toHaveBeenCalledTimes(1);
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('conv1');
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('[ChatManager] streamModelResponse: type=ollama'));
    expect(server.listening).toBe(true);
  });

  it('内容分片持久化按 50ms 节流：同窗两块只落盘一次，end 兜底 flush', async () => {
    const { port } = await startServer((req, res) => {
      res.writeHead(200);
      res.write(JSON.stringify({ message: { content: '你' } }) + '\n' + JSON.stringify({ message: { content: '好' } }) + '\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'llama3', MESSAGES, SETTINGS);

    // 同一 tick 到达的两个内容块：首块立即落盘，次块被节流(间隔 <50ms)，end 兜底 flush
    expect(h.config.appendStreamingContent.mock.calls.map(c => [c[2], c[3]])).toEqual([['你', ''], ['你好', '']]);
    // 逐 token 流式广播不受持久化节流影响
    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['你', 'content'], ['好', 'content']]);
  });

  it('ollama think 分片以 thinking 类型广播（qwen/deepseek 系）', async () => {
    const { port } = await startServer((req, res) => {
      res.writeHead(200);
      res.write(JSON.stringify({ message: { think: '思' } }) + '\n');
      res.write(JSON.stringify({ message: { content: '想' } }) + '\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'deepseek-r1', MESSAGES, SETTINGS);

    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['思', 'thinking'], ['想', 'content']]);
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', '', '思');
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', '想', '思');
  });

  it('ollama 非 thinking 模型：不带 options.think 且忽略 think 分片', async () => {
    const { port, requests } = await startServer((req, res) => {
      res.writeHead(200);
      res.write(JSON.stringify({ message: { think: '思' } }) + '\n');
      res.write(JSON.stringify({ message: { content: '好' } }) + '\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'llama3', MESSAGES, SETTINGS);

    expect(requests[0].body.options).toBeUndefined();
    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['好', 'content']]);
  });

  it('ollama baseUrl 尾斜杠被剥离', async () => {
    const { port, requests } = await startServer((req, res) => { res.writeHead(200); res.end(); });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}/`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'llama3', MESSAGES, SETTINGS);

    expect(requests[0].url).toBe('/api/chat');
  });

  it('provider 不存在时失败关闭', async () => {
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue(undefined);
    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'ghost', 'm', MESSAGES, SETTINGS))
      .rejects.toThrow('模型提供商不存在');
  });
});

describe('StreamCoordinator 云厂商 SSE', () => {
  it('openai 兼容：/chat/completions + Bearer + temperature/topP 透传 + SSE 累积', async () => {
    const { port, requests } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"A"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"B"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'gpt-x', MESSAGES, SETTINGS);

    expect(requests[0].url).toBe('/v1/chat/completions');
    expect(requests[0].headers['authorization']).toBe('Bearer sk-test');
    expect(requests[0].body.temperature).toBe(0.7);
    expect(requests[0].body.max_tokens).toBe(1024);
    expect(requests[0].body.top_p).toBe(0.9);
    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['A', 'content'], ['B', 'content']]);
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', 'AB', '');
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'sent');
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('conv1');
  });

  it('deepseek thinking delta 以 thinking 广播并计入 thinking 累积', async () => {
    const { port } = await startServer((req, res) => {
      res.writeHead(200);
      res.write('data: {"choices":[{"delta":{"thinking":"思"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"A"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'deepseek', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'deepseek-chat', MESSAGES, SETTINGS);

    expect(h.broadcastStreamChunk.mock.calls.map(c => [c[2], c[3]])).toEqual([['思', 'thinking'], ['A', 'content']]);
    expect(h.config.appendStreamingContent).toHaveBeenCalledWith('conv1', 'msg1', 'A', '思');
  });

  it('azure 组装 deployments 路径与 api-key 头', async () => {
    const { port, requests } = await startServer((req, res) => {
      res.writeHead(200);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({
      type: 'azure', baseUrl: `http://127.0.0.1:${port}`, deploymentName: 'dep1', apiVersion: '2024-02-01', apiKey: 'az',
    });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'gpt-4o', MESSAGES, SETTINGS);

    expect(requests[0].url).toBe('/openai/deployments/dep1/chat/completions?api-version=2024-02-01');
    expect(requests[0].headers['api-key']).toBe('az');
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'sent');
  });

  it('未知云厂商类型失败关闭', async () => {
    const { port, requests } = await startServer((req, res) => { res.writeHead(200); res.end(); });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'foo', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'm', MESSAGES, SETTINGS))
      .rejects.toThrow('不支持的提供商类型: foo');
    expect(requests).toHaveLength(0);
  });
});

describe('StreamCoordinator Anthropic', () => {
  it('system 消息分离 + 版本头 + SSE text_delta 累积', async () => {
    const { port, requests } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'anthropic', baseUrl: `http://127.0.0.1:${port}`, apiKey: 'sk-ant' });

    await h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'claude-x', MESSAGES, SETTINGS);

    expect(requests[0].url).toBe('/v1/messages');
    expect(requests[0].headers['x-api-key']).toBe('sk-ant');
    expect(requests[0].headers['anthropic-version']).toBe('2023-06-01');
    expect(requests[0].body.system).toBe('S');
    expect(requests[0].body.messages).toHaveLength(1);
    expect(requests[0].body.messages[0]).toEqual({ role: 'user', content: 'u' });
    expect(requests[0].body.max_tokens).toBe(1024);
    expect(h.broadcastStreamChunk).toHaveBeenCalledWith('conv1', 'msg1', 'A', 'content');
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'sent');
  });

  it('401 映射固定文案并按 error 收口 + 兜底广播', async () => {
    const { port } = await startServer((req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad key' } }));
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'anthropic', baseUrl: `http://127.0.0.1:${port}`, apiKey: 'sk' });

    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'claude-x', MESSAGES, SETTINGS))
      .rejects.toThrow('API Key无效，请检查您的Anthropic API Key');
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'error', 'API Key无效，请检查您的Anthropic API Key');
    expect(h.broadcastMessage).toHaveBeenCalledWith('conv1', expect.objectContaining({ id: 'msg1', status: 'error', content: '' }));
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('conv1');
  });

  it('429 映射限流文案', async () => {
    const { port } = await startServer((req, res) => {
      res.writeHead(429);
      res.end('{}');
    });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'anthropic', baseUrl: `http://127.0.0.1:${port}`, apiKey: 'sk' });

    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'claude-x', MESSAGES, SETTINGS))
      .rejects.toThrow('请求过于频繁，请稍后再试');
  });

  it('缺少 baseUrl 失败关闭', async () => {
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'anthropic', baseUrl: '', apiKey: 'sk' });
    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'claude-x', MESSAGES, SETTINGS))
      .rejects.toThrow('缺少baseUrl');
  });
});

describe('StreamCoordinator 网络错误与中止', () => {
  it('连接拒绝：透传原始错误并按 error 收口，不做任何增量广播', async () => {
    const port = await deadPort();
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    await expect(h.coordinator.streamModelResponse('conv1', 'msg1', 'p', 'llama3', MESSAGES, SETTINGS))
      .rejects.toThrow(/ECONNREFUSED/);
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('conv1', 'msg1', 'error', expect.stringContaining('ECONNREFUSED'));
    expect(h.broadcastStreamChunk).not.toHaveBeenCalled();
  });

  it('abort：在途流按「用户停止」口径收口并拒绝', async () => {
    const { port, requests } = await startServer(() => { /* 挂起不响应 */ });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    const p = h.coordinator.streamModelResponse('convA', 'msgA', 'p', 'llama3', MESSAGES, SETTINGS);
    await waitFor(() => requests.length === 1);
    h.coordinator.abort('convA');

    await expect(p).rejects.toThrow('用户停止了生成或请求超时');
    expect(h.config.finalizeStreamingMessage).toHaveBeenCalledWith('convA', 'msgA', 'error', '用户停止了生成或请求超时');
    expect(h.broadcastMessage).toHaveBeenCalledWith('convA', expect.objectContaining({ id: 'msgA', status: 'error' }));
  });

  it('abort 不存在的会话为 no-op', () => {
    const h = makeHarness();
    expect(() => h.coordinator.abort('nope')).not.toThrow();
    expect(() => h.coordinator.forget('nope')).not.toThrow();
  });

  it('abortAll：一次性中止全部在途流', async () => {
    const { port, requests } = await startServer(() => { /* 挂起不响应 */ });
    const h = makeHarness();
    h.modelManager.getProvider.mockReturnValue({ type: 'ollama', baseUrl: `http://127.0.0.1:${port}`, apiKey: '' });

    const pA = h.coordinator.streamModelResponse('convA', 'msgA', 'p', 'llama3', MESSAGES, SETTINGS);
    const pB = h.coordinator.streamModelResponse('convB', 'msgB', 'p', 'llama3', MESSAGES, SETTINGS);
    await waitFor(() => requests.length === 2);
    h.coordinator.abortAll();

    await expect(pA).rejects.toThrow('用户停止了生成或请求超时');
    await expect(pB).rejects.toThrow('用户停止了生成或请求超时');
  });
});
