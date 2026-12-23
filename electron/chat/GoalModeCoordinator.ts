/**
 * New World - 目标模式协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢 `/goal <目标>` 目标持续
 * 推进的编排边界 —— 用户消息落盘与广播、safe 模式拦截（纯对话不推进目标、
 * 不调用 GoalRunner）、占位消息生命周期（批次进度预览 → 最终结果收口）、
 * GoalRunner 多批串联传参（goal/history/conversationId/contextKind/model/
 * 内联 provider）与达成/未达成/失败三口径收口。
 * 安全边界完全不变：每批 run 内部仍走同一套 ToolGate / commandDecide /
 * ApprovalGate，目标模式只是"多跑几批"，不放宽任何权限。
 * 依赖面与 TaskPipelineCoordinator 一致（log + 惰性 getter + 广播回调）另加
 * ModelManager；日志口径不变（保留 [ChatManager] 前缀）；公共 API 形态不变，
 * ChatManager 的 runGoalMode 保留为薄委托（sendMessage /goal 分支消费）。
 */
import type { LogManager } from '../core/LogManager';
import type { ChatConfig } from './ChatConfig';
import type { ModelManager } from '../models/ModelManager';
import { HistoryAssembler } from './HistoryAssembler';
import { LlmAgentBrain } from '../agent/LlmAgentBrain';
import { GoalRunner } from '../agent/GoalRunner';
import { toLlmProviderConfig } from '../models/ModelProvider';
import type { ChatMessage } from './ChatTypes';

export interface GoalModeDeps {
  log: LogManager;
  getConfig: () => ChatConfig;
  getModelManager: () => ModelManager;
  /** ChatManager.getExecutionMode —— 执行模式单一真源（ConfigStore 'execution.mode'）。 */
  getExecutionMode: () => 'safe' | 'craft';
  /** ChatManager.broadcastMessage —— chat:onMessage,簇外仍有大量调用方。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** ChatManager.broadcastConversationUpdate —— chat:onConversationUpdate。 */
  broadcastConversationUpdate: (conversationId: string) => void;
}

export class GoalModeCoordinator {
  private readonly deps: GoalModeDeps;

  constructor(deps: GoalModeDeps) {
    this.deps = deps;
  }

  /**
   * 【v4.9】`/goal <目标>` 目标持续推进。
   *
   * 与 dispatchToAgent 的区别：dispatchToAgent 走**一次** brain.run（内部最多
   * MAX_ITERATIONS 轮 tool 循环就停）；这里用 GoalRunner 串联**多批** run，
   * 每批结束后判定目标是否达成，未达成就把进展喂进下一批继续。
   *
   * 安全边界完全不变：每批 run 内部仍走同一套 ToolGate / commandDecide /
   * ApprovalGate，目标模式只是"多跑几批"，不放宽任何权限。
   */
  public async runGoalMode(
    conversationId: string,
    goal: string,
    providerId?: string,
    modelId?: string,
  ): Promise<ChatMessage> {
    // 先落一条用户消息，让会话里有"用户提出了这个目标"的事实
    const userMessage: ChatMessage = {
      id: `user_${Date.now()}`,
      role: 'user',
      content: `/goal ${goal}`,
      timestamp: Date.now(),
      status: 'sent',
    };
    this.deps.getConfig().addMessage(conversationId, userMessage);
    this.deps.broadcastMessage(conversationId, userMessage);

    // safe 模式（纯对话）下不允许持续推进 —— 与单次执行保持同一语义
    if (this.deps.getExecutionMode() === 'safe') {
      const reply: ChatMessage = {
        id: `assistant_${Date.now()}`,
        role: 'assistant',
        content: '当前处于「纯对话」模式，不会执行任何操作，因此无法推进目标。请把执行模式切到「执行」。',
        timestamp: Date.now(),
        status: 'sent',
      };
      this.deps.getConfig().addMessage(conversationId, reply);
      this.deps.broadcastMessage(conversationId, reply);
      this.deps.broadcastConversationUpdate(conversationId);
      return reply;
    }

    const conv = this.deps.getConfig().getConversation(conversationId);
    // 【inc-430】会话带回退标记时历史段按锚点切片(折叠轮次不进 LLM 上下文)
    const history = HistoryAssembler.buildHistory(
      HistoryAssembler.sliceForRewind(conv?.messages ?? [], conv?.rewindTo),
      userMessage.id,
    );
    const mp = providerId ? this.deps.getModelManager().getProvider(providerId) : (conv?.providerId ? this.deps.getModelManager().getProvider(conv.providerId) : undefined);
    const inlineProvider = mp ? toLlmProviderConfig(mp, modelId) : undefined;

    const placeholderId = `assistant_goal_${Date.now()}`;
    const placeholder: ChatMessage = {
      id: placeholderId,
      role: 'assistant',
      content: '🎯 目标模式已启动，正在推进…',
      timestamp: Date.now(),
      status: 'streaming',
    };
    this.deps.getConfig().addMessage(conversationId, placeholder);
    this.deps.broadcastMessage(conversationId, placeholder);

    const brain = LlmAgentBrain.getInstance();
    const runner = new GoalRunner(brain);
    const batchLog: string[] = [];

    try {
      const result = await runner.run({
        goal,
        history,
        conversationId,
        contextKind: 'ui',
        ...(modelId ? { model: modelId } : {}),
        ...(inlineProvider ? { config: inlineProvider } : {}),
        onEvent: (ev) => {
          // 把批次推进实时写进占位消息，用户能看到"第 N 批在做什么"
          if (ev.type === 'batch_start') {
            batchLog.push(`第 ${ev.batch}/${ev.maxBatches} 批：推进中…`);
          } else if (ev.type === 'verdict') {
            batchLog.push(`  判定：${ev.done ? '✅ 目标达成' : '继续推进'} — ${ev.reason}`);
          }
          const preview = batchLog.slice(-6).join('\n');
          this.deps.getConfig().updateMessage(conversationId, placeholderId, {
            content: `${preview}\n\n（目标模式推进中，完成后显示最终结果）`,
            status: 'streaming',
          });
          this.deps.broadcastMessage(conversationId, {
            ...placeholder,
            content: `${preview}\n\n（目标模式推进中，完成后显示最终结果）`,
            status: 'streaming',
          });
        },
      });

      const head = result.achieved
        ? `✅ 目标已达成（${result.batches} 批，${result.totalTokens} tokens）`
        : `⚠️ 目标未确认完成（${result.batches} 批，${result.totalTokens} tokens）`;
      const reasonLine = result.reason ? `\n原因：${result.reason}` : '';
      const finalContent = `${head}${reasonLine}\n\n---\n\n${result.content}`;

      this.deps.getConfig().updateMessage(conversationId, placeholderId, {
        content: finalContent,
        status: 'sent',
      });
      this.deps.broadcastMessage(conversationId, { ...placeholder, content: finalContent, status: 'sent' });
      this.deps.broadcastConversationUpdate(conversationId);
      return this.deps.getConfig().getMessage(conversationId, placeholderId) as ChatMessage;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.deps.log.error('[ChatManager] runGoalMode 失败', e);
      const finalContent = `⚠️ 目标模式执行失败：${msg}`;
      this.deps.getConfig().updateMessage(conversationId, placeholderId, { content: finalContent, status: 'sent' });
      this.deps.broadcastMessage(conversationId, { ...placeholder, content: finalContent, status: 'sent' });
      this.deps.broadcastConversationUpdate(conversationId);
      return this.deps.getConfig().getMessage(conversationId, placeholderId) as ChatMessage;
    }
  }
}
