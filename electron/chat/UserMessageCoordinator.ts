/**
 * New World - 用户消息放置协调器
 *
 * 自 ChatManager 拆出(P1-10 代码结构拆分):承载故障转移幂等重试契约 ——
 * clientMessageId 首次出现时直接作为消息 id(渲染层复用其本地临时消息 id,
 * 广播即可原地命中);若该 id 已存在且是用户消息,则本次是重试:原地更新模型
 * 字段、清理其后的 assistant 错误残留,绝不向持久化会话再追加一条用户消息
 * ——否则故障转移重试会在落盘历史里制造重复消息。
 * 尾部清理只移除用户消息之后 status 为 error 的 assistant 消息,正常历史不动。
 * 依赖面最小:仅 ChatConfig + 广播回调;公共 API 形态不变,ChatManager 的
 * placeUserMessage 保留为薄委托(sendMessage / sendScreenshotMessage 消费)。
 */
import type { ChatConfig } from './ChatConfig';
import type { ChatMessage } from './ChatTypes';

export interface UserMessageDeps {
  getConfig: () => ChatConfig;
  /** ChatManager.broadcastMessage —— chat:onMessage,簇外仍有大量调用方。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
}

export class UserMessageCoordinator {
  private readonly deps: UserMessageDeps;

  constructor(deps: UserMessageDeps) {
    this.deps = deps;
  }

  /**
   * 放置用户消息并承载故障转移幂等重试契约。
   *
   * clientMessageId 首次出现时直接作为消息 id（渲染层复用其本地临时消息 id，
   * 广播即可原地命中）；若该 id 已存在且是用户消息，则本次是重试：原地更新
   * 模型字段、清理其后的 assistant 错误残留，绝不向持久化会话再追加一条用户
   * 消息——否则故障转移重试会在落盘历史里制造重复消息。
   */
  public placeUserMessage(
    conversationId: string,
    content: string,
    providerId?: string,
    modelId?: string,
    clientMessageId?: string,
    /** 用户消息附加元数据（截图问答带 capturedAt；普通聊天省略） */
    metadata?: ChatMessage['metadata'],
  ): ChatMessage {
    const clientId = typeof clientMessageId === 'string' ? clientMessageId.trim() : '';
    const existing = clientId ? this.deps.getConfig().getMessage(conversationId, clientId) : undefined;
    if (existing && existing.role === 'user') {
      const updates: Partial<ChatMessage> = {};
      if (providerId !== undefined) updates.providerId = providerId;
      if (modelId !== undefined) updates.modelId = modelId;
      const updated = this.deps.getConfig().updateMessage(conversationId, existing.id, updates) ?? existing;
      this.removeFailedAssistantTail(conversationId, existing.id);
      this.deps.broadcastMessage(conversationId, updated);
      return updated;
    }

    const userMessage: ChatMessage = {
      id: clientId || `user_${Date.now()}`,
      role: 'user',
      content,
      timestamp: Date.now(),
      status: 'sent',
      providerId,
      modelId,
      ...(metadata ? { metadata } : {}),
    };
    this.deps.getConfig().addMessage(conversationId, userMessage);
    this.deps.broadcastMessage(conversationId, userMessage);
    return userMessage;
  }

  /** 故障转移重试清理：只移除用户消息之后 status 为 'error' 的 assistant 消息，正常历史不动。 */
  private removeFailedAssistantTail(conversationId: string, userMessageId: string): void {
    const conv = this.deps.getConfig().getConversation(conversationId);
    if (!conv) return;
    const userIdx = conv.messages.findIndex(m => m.id === userMessageId);
    if (userIdx === -1) return;
    for (const msg of conv.messages.slice(userIdx + 1)) {
      if (msg.role === 'assistant' && msg.status === 'error') {
        this.deps.getConfig().removeMessage(conversationId, msg.id);
      }
    }
  }
}
