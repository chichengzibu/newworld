/**
 * New World - 截图问答协调器
 *
 * 自 ChatManager 拆出(P1-10 代码结构拆分):收拢 D1 截图问答回合的编排边界 ——
 * 输入校验(问题回退与 trim、截图 data URL 格式与 24 MiB 上限)、会话
 * provider/model 更新、用户消息放置(经 UserMessageCoordinator 的故障转移
 * 幂等契约,图片本身不进持久化历史)、视觉 provider 解析、d1SkillDefinition
 * 调用与 assistant 结果组装(ok/空描述/失败三口径与 captured/visionAvailable
 * 元数据)。公共 API 形态不变,ChatManager 的 sendScreenshotMessage 保留
 * 薄委托(IPC chat 域消费)。
 */
import type { ChatConfig } from './ChatConfig';
import type { ModelManager } from '../models/ModelManager';
import type { UserMessageCoordinator } from './UserMessageCoordinator';
import { toLlmProviderConfig } from '../models/ModelProvider';
import { d1SkillDefinition } from '../skill/builtin/D1ScreenshotQA';
import { SkillContext } from '../runtime/skill/Context';
import type { ChatMessage } from './ChatTypes';

export interface ScreenshotQADeps {
  getConfig: () => ChatConfig;
  getModelManager: () => ModelManager;
  /** ChatManager 的用户消息放置协调器实例(故障转移幂等重试契约随簇复用)。 */
  userMessages: UserMessageCoordinator;
  /** ChatManager.broadcastMessage —— chat:onMessage。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** ChatManager.broadcastConversationUpdate —— chat:onConversationUpdate。 */
  broadcastConversationUpdate: (conversationId: string) => void;
}

export class ScreenshotQACoordinator {
  private readonly deps: ScreenshotQADeps;

  constructor(deps: ScreenshotQADeps) {
    this.deps = deps;
  }

  /**
   * Screenshot Q&A is a normal chat turn with one special capability:
   * the current question is answered against a freshly captured frame.
   *
   * Keep the image out of persisted history. Only the user's question and the
   * structured result are stored; the data URL exists transiently in IPC.
   */
  public async sendScreenshotMessage(
    conversationId: string,
    question: string,
    imageDataUrl: string,
    providerId?: string,
    modelId?: string,
    /** 【故障转移】幂等重试契约：同一逻辑消息的重试传同一 clientMessageId，
     *  用户消息原地更新并清理上次失败的 assistant 错误残留，绝不重复追加。 */
    clientMessageId?: string,
  ): Promise<ChatMessage> {
    const conv = this.deps.getConfig().getConversation(conversationId)
    if (!conv) throw new Error('会话不存在')

    const cleanQuestion = question.trim() || '请描述当前屏幕内容'
    if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(imageDataUrl)) {
      throw new Error('截图数据格式无效')
    }
    if (imageDataUrl.length > 24 * 1024 * 1024) {
      throw new Error('截图数据超过 24 MiB 输入上限')
    }

    if (providerId || modelId) {
      this.deps.getConfig().updateConversation(conversationId, { providerId, modelId })
    }

    // 与 sendMessage 同一幂等契约：clientMessageId 已存在时原地更新模型字段
    // 并清理失败残留，故障转移重试不会在落盘历史里制造重复用户消息。
    // placeUserMessage 内部已落盘并广播，无需再手动 addMessage/broadcast。
    this.deps.userMessages.placeUserMessage(
      conversationId,
      `[截图] ${cleanQuestion}`,
      providerId,
      modelId,
      clientMessageId,
      { screenshot: { capturedAt: Date.now() } },
    )

    const visionProvider = this.deps.getModelManager().getProvider(providerId || conv.providerId || '')
    const visionConfig = visionProvider
      ? toLlmProviderConfig(visionProvider, modelId || conv.modelId)
      : undefined
    const result = await d1SkillDefinition.handler(
      {
        question: cleanQuestion,
        imageDataUrl,
        modelId: modelId || conv.modelId,
        visionConfig,
      },
      new SkillContext({}),
    ) as {
      ok?: boolean
      answer?: string
      error?: string
      captured?: { format: string; sizeBytes: number }
      visionAvailable?: boolean
    }

    const ok = result.ok === true
    const answer = result.answer?.trim()
      || (ok ? '视觉模型返回了空描述。' : '截图理解未完成，请检查视觉模型配置后重试。')
    const assistantMessage: ChatMessage = {
      id: `assistant_screenshot_${Date.now()}`,
      role: 'assistant',
      content: answer,
      timestamp: Date.now(),
      status: ok ? 'sent' : 'error',
      providerId,
      modelId,
      ...(ok ? {} : { error: result.error ?? '视觉理解未完成' }),
      metadata: {
        screenshot: {
          captured: result.captured ?? null,
          visionAvailable: result.visionAvailable === true,
        },
      },
    }
    this.deps.getConfig().addMessage(conversationId, assistantMessage)
    this.deps.broadcastMessage(conversationId, assistantMessage)
    this.deps.broadcastConversationUpdate(conversationId)
    return assistantMessage
  }
}
