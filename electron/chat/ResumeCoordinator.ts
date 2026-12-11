/**
 * New World - 恢复入口协调器
 *
 * 自 ChatManager 拆出(P1-10 代码结构拆分):承载「继续上次未完成的执行」
 * (continueGeneration)的恢复入口编排 ——
 *   1. 会话存在性与在途 run 守卫(会话仍在执行不能重复恢复)
 *   2. checkpoint 续跑:agent loop 可用时取最近可恢复 run,校验活跃/在途锁,
 *      同步加锁防并发重复恢复,落用户消息后经 agent 派发带 restoreRunId 续跑,
 *      成功登记学习结果与接受度(不阻塞),广播会话更新
 *   3. 无 checkpoint 时回落旧管道 sendMessage(请继续)
 * 在途恢复锁(inFlightResumeRunIds)随簇迁入,属恢复流程内部状态。
 * 依赖面 = ChatConfig getter + run 中止句柄表 + 门控/恢复/学习协调器 +
 * 派发/发送/广播回调 + 日志;公共 API 形态不变,ChatManager 的
 * continueGeneration 保留薄委托(IPC / 渲染层 / 任务执行链消费)。
 */
import type { LogManager } from '../core/LogManager';
import type { ChatConfig } from './ChatConfig';
import type { ChatMessage } from './ChatTypes';
import type { AgentDispatchResult } from './AgentDispatchCoordinator';
import { AcceptanceLog } from '../learning/AcceptanceLog';
import type { RunRecoveryCoordinator } from './RunRecoveryCoordinator';
import type { LearningSignalCoordinator } from './LearningSignalCoordinator';
import type { ModeGateCoordinator } from './ModeGateCoordinator';

export interface ResumeDeps {
  getConfig: () => ChatConfig;
  /** ChatManager 的 run 中止句柄表(有在途 run = 不能重复恢复)。 */
  agentAborts: Map<string, Set<{ runId: string; abort: () => boolean }>>;
  /** 执行模式门控(决定能否走 checkpoint 续跑)。 */
  modeGate: ModeGateCoordinator;
  /** 运行恢复协调器(checkpoint 查找与活跃校验)。 */
  recovery: RunRecoveryCoordinator;
  /** 学习信号协调器(续跑结果登记与任务类别归一)。 */
  learning: LearningSignalCoordinator;
  /** ChatManager.dispatchToAgent —— 带 restoreRunId 的 agent 派发。 */
  dispatchToAgent: (
    conversationId: string,
    content: string,
    contextKind: 'ui' | 'headless' | 'im_inbound' | 'scheduler',
    suppressedSkills: string[],
    restoreRunId?: string,
  ) => Promise<AgentDispatchResult>;
  /** ChatManager.sendMessage —— 无 checkpoint 时的旧管道回落。 */
  sendMessage: (conversationId: string, content: string, providerId?: string, modelId?: string) => Promise<ChatMessage>;
  /** ChatManager.broadcastMessage —— chat:onMessage。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** ChatManager.broadcastConversationUpdate —— chat:onConversationUpdate。 */
  broadcastConversationUpdate: (conversationId: string) => void;
  log: LogManager;
}

export class ResumeCoordinator {
  private readonly deps: ResumeDeps;
  // 正在恢复中的 checkpoint runId：同步加锁，防止并发 continueGeneration 重复恢复同一 checkpoint
  private readonly inFlightResumeRunIds = new Set<string>();

  constructor(deps: ResumeDeps) {
    this.deps = deps;
  }

  public async continueGeneration(conversationId: string): Promise<void> {
    const conv = this.deps.getConfig().getConversation(conversationId);
    if (!conv) throw new Error('会话不存在');
    if ((this.deps.agentAborts.get(conversationId)?.size ?? 0) > 0) {
      throw new Error('当前会话仍在执行，不能重复恢复');
    }

    const recoverable = this.deps.modeGate.shouldUseAgentLoop()
      ? this.deps.recovery.findLatestRecoverable(conversationId)
      : null;
    if (recoverable) {
      if (this.deps.recovery.isRunLive(recoverable.runId)) {
        throw new Error('该 checkpoint 仍由活跃任务持有，不能重复恢复');
      }
      if (this.inFlightResumeRunIds.has(recoverable.runId)) {
        throw new Error('该 checkpoint 正在恢复中，不能重复恢复');
      }
      // 在任何 await 之前同步加锁，防止双击等并发调用重复恢复同一 checkpoint
      this.inFlightResumeRunIds.add(recoverable.runId);
      try {
        const content = '继续上次未完成的执行';
        const userMessage: ChatMessage = {
          id: `user_resume_${Date.now()}`,
          role: 'user',
          content,
          timestamp: Date.now(),
          status: 'sent',
          providerId: conv.providerId,
          modelId: conv.modelId,
        };
        this.deps.getConfig().addMessage(conversationId, userMessage);
        this.deps.broadcastMessage(conversationId, userMessage);

        const result = await this.deps.dispatchToAgent(
          conversationId,
          content,
          'ui',
          [],
          recoverable.runId,
        );
        if (!result.handled) {
          this.deps.log.warn(`[ChatManager] checkpoint ${recoverable.runId} 续跑失败: ${result.reason ?? 'unknown'}`);
          return;
        }

        this.deps.learning.recordAgentOutcome(conversationId, content, result);
        try {
          if (result.messageId) {
            AcceptanceLog.getInstance().registerRun({
              conversationId,
              messageId: result.messageId,
              skills: result.appliedSkills ?? [],
              category: this.deps.learning.normalizeTaskCategory(content),
              ts: Date.now(),
            });
          }
        } catch (e) {
          this.deps.log.warn('[ChatManager] checkpoint 续跑接受度登记失败(不阻塞)', e);
        }
        this.deps.broadcastConversationUpdate(conversationId);
        return;
      } finally {
        this.inFlightResumeRunIds.delete(recoverable.runId);
      }
    }

    await this.deps.sendMessage(conversationId, '请继续', conv.providerId, conv.modelId);
  }
}
