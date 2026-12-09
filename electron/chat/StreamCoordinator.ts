/**
 * New World - 流式响应协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢普通聊天的三类 provider
 * HTTP 流式边界 —— Ollama NDJSON(/api/chat, 120s 超时, qwen/deepseek 系
 * 模型带 think)、Anthropic SSE(/v1/messages, 60s 超时, system 消息分离)、
 * OpenAI 兼容/DeepSeek/Azure/火山引擎 SSE(/chat/completions 或 Azure
 * deployments 路径, 60s 超时), 以及按会话登记的 AbortController 生命周期
 * (abort/forget/abortAll)与流错误收口(handleStreamError)。
 * 消息持久化与窗口广播口径不变: appendStreamingContent /
 * finalizeStreamingMessage / getMessage 经惰性 getter 读 ChatConfig;
 * broadcastMessage / broadcastStreamChunk / broadcastConversationUpdate
 * 由 ChatManager 回调注入(三者在簇外仍有大量调用方, 留在原主)。
 * 日志口径不变(保留 [ChatManager] 前缀); 公共 API 形态不变,
 * ChatManager 的 streamModelResponse 保留为薄委托(handleNormalChat
 * 任务流分支消费, 既有测试经 spyOn 拦截)。
 * 注: 随机械拆分原样迁入的 streamOllama 持久化节流缺陷(const 声明致 lastContentUpdate
 * 恒为 0, 且内容分支误写 lastThinkingUpdate)已在后续「行为变更另立增量」中修复:
 * 改为 let 声明并在内容分支回写对应变量——内容持久化按 50ms、thinking 按 100ms
 * 节流(设计原意), 流结束兜底 flush 与逐 token 广播口径不变。
 */
import https from 'https';
import http from 'http';
import { URL } from 'url';
import type { LogManager } from '../core/LogManager';
import type { ChatConfig } from './ChatConfig';
import type { ModelManager } from '../models/ModelManager';
import type { ChatMessage, ChatSettings, MessageRole } from './ChatTypes';

export interface StreamCoordinatorDeps {
  log: LogManager;
  getConfig: () => ChatConfig;
  getModelManager: () => ModelManager;
  /** ChatManager.broadcastMessage —— chat:onMessage, 簇外仍有大量调用方。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** ChatManager.broadcastStreamChunk —— chat:streamUpdate 逐 token 增量。 */
  broadcastStreamChunk: (conversationId: string, messageId: string, delta: string, type?: 'content' | 'thinking') => void;
  /** ChatManager.broadcastConversationUpdate —— chat:onConversationUpdate。 */
  broadcastConversationUpdate: (conversationId: string) => void;
}

export class StreamCoordinator {
  private readonly deps: StreamCoordinatorDeps;

  /** 会话级流式请求中止句柄(stopGeneration/deleteConversation/destroy 消费) */
  private readonly abortControllers = new Map<string, AbortController>();

  constructor(deps: StreamCoordinatorDeps) {
    this.deps = deps;
  }

  /** stopGeneration 口径: 中止该会话在途流式请求并注销句柄(无在途请求时为 no-op) */
  abort(conversationId: string): void {
    const controller = this.abortControllers.get(conversationId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(conversationId);
    }
  }

  /** deleteConversation 口径: 仅注销句柄(stopGeneration 已先行中止) */
  forget(conversationId: string): void {
    this.abortControllers.delete(conversationId);
  }

  /** destroy 口径: 中止全部在途流式请求 */
  abortAll(): void {
    this.abortControllers.forEach(c => c.abort());
    this.abortControllers.clear();
  }

  async streamModelResponse(
    conversationId: string,
    messageId: string,
    providerId: string,
    modelId: string,
    messages: Array<{ role: MessageRole; content: string }>,
    settings: ChatSettings
  ): Promise<void> {
    const provider = this.deps.getModelManager().getProvider(providerId);
    if (!provider) throw new Error('模型提供商不存在');

    this.deps.log.info(`[ChatManager] streamModelResponse: type=${provider.type}, baseUrl=${provider.baseUrl}, model=${modelId}`);

    if (provider.type === 'ollama') {
      return this.streamOllama(conversationId, messageId, provider, modelId, messages, settings);
    } else if (provider.type === 'anthropic') {
      return this.streamAnthropic(conversationId, messageId, provider, modelId, messages, settings);
    } else {
      return this.streamCloudProvider(conversationId, messageId, provider, modelId, messages, settings);
    }
  }

  private async streamAnthropic(
    conversationId: string, messageId: string, provider: any, modelId: string,
    messages: any[], settings: ChatSettings
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let baseUrl = provider.baseUrl;
      if (!baseUrl) { reject(new Error('缺少baseUrl')); return; }
      baseUrl = baseUrl.replace(/\/$/, '');
      const url = new URL(`${baseUrl}/v1/messages`);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-api-key': provider.apiKey || '',
        'anthropic-version': '2023-06-01'
      };

      // 分离 system 消息和其他消息
      let systemMessage = '';
      const filteredMessages = messages.filter(m => {
        if (m.role === 'system') {
          systemMessage = m.content;
          return false;
        }
        return true;
      }).map(m => ({ role: m.role, content: m.content }));

      const body: any = {
        model: modelId,
        messages: filteredMessages,
        stream: true,
        max_tokens: settings.maxTokens || 4096
      };
      if (systemMessage) {
        body.system = systemMessage;
      }

      const controller = new AbortController();
      this.abortControllers.set(conversationId, controller);
      const timeout = setTimeout(() => controller.abort(), 60000);
      const protocol = url.protocol === 'https:' ? https : http;

      const req = protocol.request(
        {
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: url.pathname,
          method: 'POST',
          headers,
          signal: controller.signal
        },
        (res) => {
          let buffer = '';
          let accumulatedContent = '';

          // 处理错误响应
          if (res.statusCode && res.statusCode >= 400) {
            let errorData = '';
            res.on('data', chunk => { errorData += chunk.toString(); });
            res.on('end', () => {
              clearTimeout(timeout);
              this.abortControllers.delete(conversationId);

              let errorMessage = `请求失败: HTTP ${res.statusCode}`;
              try {
                const errorJson = JSON.parse(errorData);
                errorMessage = errorJson.error?.message || errorJson.message || errorMessage;
              } catch { /* ignore parse error */ }

              if (res.statusCode === 401) {
                errorMessage = 'API Key无效，请检查您的Anthropic API Key';
              } else if (res.statusCode === 429) {
                errorMessage = '请求过于频繁，请稍后再试';
              }

              this.handleStreamError(conversationId, messageId, errorMessage);
              reject(new Error(errorMessage));
            });
            return;
          }

          res.on('data', chunk => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim() || !line.startsWith('data: ')) continue;
              const dataStr = line.slice(6).trim();
              if (dataStr === '[DONE]') continue;

              try {
                const data = JSON.parse(dataStr);
                if (data.type === 'content_block_delta') {
                  const delta = data.delta;
                  if (delta.type === 'text_delta' && delta.text) {
                    accumulatedContent += delta.text;
                    this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, '');
                    // Phase 3 Task 1: 逐 token 推送
                    this.deps.broadcastStreamChunk(conversationId, messageId, delta.text, 'content');
                    const updated = this.deps.getConfig().getMessage(conversationId, messageId);
                    if (updated) this.deps.broadcastMessage(conversationId, updated);
                  }
                } else if (data.type === 'message_stop') {
                  // 流结束，完成处理
                }
              } catch (e) { /* ignore parse errors */ }
            }
          });

          res.on('end', () => {
            clearTimeout(timeout);
            this.abortControllers.delete(conversationId);
            this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, '');
            this.deps.getConfig().finalizeStreamingMessage(conversationId, messageId, 'sent');
            this.deps.broadcastConversationUpdate(conversationId);
            resolve();
          });
        }
      );

      req.on('error', (error) => {
        clearTimeout(timeout);
        this.abortControllers.delete(conversationId);

        // 火山引擎错误日志
        if (provider.type === 'volc_ark') {
          this.deps.log.error('[火山引擎] 聊天请求失败', { error: error.message });
        }

        if (error.name === 'AbortError') {
          this.handleStreamError(conversationId, messageId, '用户停止了生成或请求超时');
          reject(new Error('用户停止了生成或请求超时'));
        } else {
          this.handleStreamError(conversationId, messageId, error.message);
          reject(error);
        }
      });

      req.write(JSON.stringify(body));
      req.end();
    });
  }

  private isThinkingSupportedModel(modelId: string): boolean {
    const lower = modelId.toLowerCase();
    return lower.includes('qwen') || lower.includes('deepseek');
  }

  private async streamOllama(
    conversationId: string, messageId: string, provider: any, modelId: string,
    messages: any[], _settings: ChatSettings
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let baseUrl = provider.baseUrl || 'http://localhost:11434';
      baseUrl = baseUrl.replace(/\/$/, '');
      const url = new URL(`${baseUrl}/api/chat`);

      const ollamaMessages = messages.map(m => ({ role: m.role, content: m.content }));
      const body: any = { model: modelId, messages: ollamaMessages, stream: true };

      // 【2026-12-10 实测钉版】ollama 忽略 options 内的 think(think 是顶层字段):
      // qwen3.5:9b(默认 thinking 开启)下 options.think=false 仍产出 thinking 1339 字符,
      // 顶层 think:false 才立即压制(153ms vs 10s+)。本行当前是 no-op —— 聊天路径的
      // thinking 行为实际由引擎/模型默认决定,对默认关闭 thinking 的模型意图静默落空。
      // 不要随手把 think 挪到顶层:那会对不支持 thinking 的模型(qwen2.5/deepseek-v3 等)
      // 强制开启,本机无非 thinking 模型可验证其行为;若要做须带报错回退重发与模型矩阵测试。
      // 证据:.tmp-build-logs/probe-options-think.cjs 与 competitive-readiness 2.17.1。
      if (this.isThinkingSupportedModel(modelId)) {
        body.options = { think: true };
      }

      const controller = new AbortController();
      this.abortControllers.set(conversationId, controller);
      const timeout = setTimeout(() => controller.abort(), 120000);

      const protocol = url.protocol === 'https:' ? https : http;

      const req = protocol.request(
        {
          hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 11434),
          path: url.pathname, method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: controller.signal
        },
        (res) => {
          let buffer = '';
          let accumulatedContent = '';
          let accumulatedThinking = '';
          let lastContentUpdate = 0;
          let lastThinkingUpdate = 0;

          res.on('data', chunk => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim()) continue;
              try {
                const data = JSON.parse(line);
                if (this.isThinkingSupportedModel(modelId) && data.message?.think) {
                  const thinkChunk = data.message.think;
                  accumulatedThinking += thinkChunk;
                  // Phase 3 Task 1: 逐 token 推送 thinking
                  this.deps.broadcastStreamChunk(conversationId, messageId, thinkChunk, 'thinking');
                  const now = Date.now();
                  if (now - lastThinkingUpdate > 100) {
                    lastThinkingUpdate = now;
                    this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, accumulatedThinking);
                    const updated = this.deps.getConfig().getMessage(conversationId, messageId);
                    if (updated) this.deps.broadcastMessage(conversationId, updated);
                  }
                }
                if (data.message?.content) {
                  const contentChunk = data.message.content;
                  accumulatedContent += contentChunk;
                  // Phase 3 Task 1: 逐 token 推送 content
                  this.deps.broadcastStreamChunk(conversationId, messageId, contentChunk, 'content');
                  const now = Date.now();
                  if (now - lastContentUpdate > 50) {
                    lastContentUpdate = now;
                    this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, accumulatedThinking);
                    const updated = this.deps.getConfig().getMessage(conversationId, messageId);
                    if (updated) this.deps.broadcastMessage(conversationId, updated);
                  }
                }
              } catch (e) { /* ignore parse errors */ }
            }
          });

          res.on('end', () => {
            clearTimeout(timeout);
            this.abortControllers.delete(conversationId);

            // 火山引擎响应日志
            if (provider.type === 'volc_ark') {
              if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                this.deps.log.info('[火山引擎] 聊天请求成功');
              } else {
                this.deps.log.error('[火山引擎] 聊天请求失败', { statusCode: res.statusCode });
              }
            }

            this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, accumulatedThinking);
            this.deps.getConfig().finalizeStreamingMessage(conversationId, messageId, 'sent');
            this.deps.broadcastConversationUpdate(conversationId);
            resolve();
          });
        }
      );

      req.on('error', (error) => {
        clearTimeout(timeout);
        this.abortControllers.delete(conversationId);
        if (error.name === 'AbortError') {
          this.handleStreamError(conversationId, messageId, '用户停止了生成或请求超时');
          reject(new Error('用户停止了生成或请求超时'));
        } else {
          this.handleStreamError(conversationId, messageId, error.message);
          reject(error);
        }
      });

      req.write(JSON.stringify(body));
      req.end();
    });
  }

  private buildUrl(baseUrl: string, path: string): URL {
    let cleanBaseUrl = baseUrl;
    if (cleanBaseUrl.endsWith('/')) {
      cleanBaseUrl = cleanBaseUrl.slice(0, -1);
    }
    let cleanPath = path;
    if (cleanPath.startsWith('/')) {
      cleanPath = cleanPath.slice(1);
    }
    return new URL(`${cleanBaseUrl}/${cleanPath}`);
  }

  private async streamCloudProvider(
    conversationId: string, messageId: string, provider: any, modelId: string,
    messages: any[], settings: ChatSettings
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const baseUrl = provider.baseUrl;
      if (!baseUrl) { reject(new Error('缺少baseUrl')); return; }

      let url: URL;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };

      if (provider.type === 'openai' || provider.type === 'deepseek' || provider.type === 'custom' || provider.type === 'volc_ark') {
        url = this.buildUrl(baseUrl, '/chat/completions');
        headers['Authorization'] = `Bearer ${provider.apiKey || ''}`;

        // 火山引擎诊断日志
        if (provider.type === 'volc_ark') {
          this.deps.log.info('[火山引擎] 发起聊天请求', {
            url: url.toString(),
            apiKeyPrefix: provider.apiKey ? (provider.apiKey.substring(0, 6) + '...') : 'empty',
            modelId: modelId
          });
        }
      } else if (provider.type === 'azure') {
        const deploymentName = provider.deploymentName || modelId;
        url = this.buildUrl(baseUrl, `/openai/deployments/${deploymentName}/chat/completions?api-version=${provider.apiVersion || '2024-02-01'}`);
        headers['api-key'] = provider.apiKey || '';
      } else {
        reject(new Error(`不支持的提供商类型: ${provider.type}`)); return;
      }

      const body: any = { model: modelId, messages, stream: true, temperature: settings.temperature, max_tokens: settings.maxTokens };
      if (settings.topP) body.top_p = settings.topP;

      const controller = new AbortController();
      this.abortControllers.set(conversationId, controller);
      const timeout = setTimeout(() => controller.abort(), 60000);
      const protocol = url.protocol === 'https:' ? https : http;

      const req = protocol.request(
        { hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: url.pathname + url.search, method: 'POST', headers, signal: controller.signal },
        (res) => {
          let buffer = '';
          let accumulatedContent = '';
          let accumulatedThinking = '';

          res.on('data', chunk => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim() || !line.startsWith('data: ')) continue;
              const dataStr = line.slice(6).trim();
              if (dataStr === '[DONE]') continue;

              try {
                const data = JSON.parse(dataStr);
                const delta = data.choices?.[0]?.delta || {};

                if (provider.type === 'deepseek' && delta.thinking) {
                  accumulatedThinking += delta.thinking;
                  // Phase 3 Task 1: 逐 token 推送 deepseek thinking
                  this.deps.broadcastStreamChunk(conversationId, messageId, delta.thinking, 'thinking');
                }

                if (delta.content) {
                  accumulatedContent += delta.content;
                  // Phase 3 Task 1: 逐 token 推送 content
                  this.deps.broadcastStreamChunk(conversationId, messageId, delta.content, 'content');
                  this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, accumulatedThinking);
                  const updated = this.deps.getConfig().getMessage(conversationId, messageId);
                  if (updated) this.deps.broadcastMessage(conversationId, updated);
                }
              } catch (e) { /* ignore parse errors */ }
            }
          });

          res.on('end', () => {
            clearTimeout(timeout);
            this.abortControllers.delete(conversationId);
            this.deps.getConfig().appendStreamingContent(conversationId, messageId, accumulatedContent, accumulatedThinking);
            this.deps.getConfig().finalizeStreamingMessage(conversationId, messageId, 'sent');
            this.deps.broadcastConversationUpdate(conversationId);
            resolve();
          });
        }
      );

      req.on('error', (error) => {
        clearTimeout(timeout);
        this.abortControllers.delete(conversationId);
        if (error.name === 'AbortError') {
          this.handleStreamError(conversationId, messageId, '用户停止了生成或请求超时');
          reject(new Error('用户停止了生成或请求超时'));
        } else {
          this.handleStreamError(conversationId, messageId, error.message);
          reject(error);
        }
      });

      req.write(JSON.stringify(body));
      req.end();
    });
  }

  private handleStreamError(conversationId: string, messageId: string, error: string): void {
    this.deps.getConfig().finalizeStreamingMessage(conversationId, messageId, 'error', error);
    const errMsg = this.deps.getConfig().getMessage(conversationId, messageId);
    this.deps.broadcastMessage(conversationId, errMsg || { id: messageId, role: 'assistant', content: '', status: 'error', error, timestamp: Date.now() });
    this.deps.broadcastConversationUpdate(conversationId);
  }
}
