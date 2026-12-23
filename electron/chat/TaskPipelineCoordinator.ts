/**
 * 任务管道协调器(P1-10 从 ChatManager.sendMessage 第 3 步拆出)。
 *
 * 承接 agent 派发未接管后的任务执行链(历史上称「旧管道」):
 * safe 模式门 → 指令步骤生成 → 计划确认门 → TaskExecutor 执行
 * → 结果格式化回写 → M4-B 学习旁路(成功与失败样本都观察)。
 *
 * 行为口径:
 * - fail-safe 判定全部随簇保留:safe 拒绝 / 计划取消 / 取消落空(getMessage 为空)
 *   均视为 handled=true;未生成步骤或执行异常返回 handled=false,
 *   调用方必须回落普通对话流。
 * - 日志口径不变:仍用 [ChatManager] 前缀与原文案,
 *   既有日志检索与测试断言不受影响。
 */
import type { LogManager } from '../core/LogManager';
import type { ChatConfig } from './ChatConfig';
import { TaskExecutor } from '../task/TaskExecutor';
import { InstructionGenerator } from '../task/InstructionGenerator';
import { HistoryAssembler } from './HistoryAssembler';
import { SelfLearner } from '../learning/SelfLearner';
import { SkillEffectivenessTracker } from '../learning/SkillEffectivenessTracker';
import { classifyFailure } from '../learning/FailureClassifier';
import type { ChatMessage } from './ChatTypes';

/** 任务管道协调器依赖(全部经 ChatManager 注入,便于单测替身) */
export interface TaskPipelineDeps {
  /** 日志器 */
  log: LogManager;
  /** 会话/消息真源配置 */
  getConfig: () => ChatConfig;
  /** 广播消息到渲染层 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** 广播会话列表更新 */
  broadcastConversationUpdate: (conversationId: string) => void;
  /** 当前执行模式(safe 门判定) */
  getExecutionMode: () => 'safe' | 'craft';
  /** 计划确认门(委托 ConfirmationCoordinator;timeoutMs 缺省 60s) */
  requestPlanConfirmation: (
    conversationId: string,
    instruction: string,
    steps: Array<{ order: number; description: string; status: string; params: Record<string, unknown> }>,
    timeoutMs?: number,
  ) => Promise<boolean>;
}

/** 管道处理结果:handled=true 直接返回消息;false 由调用方回落普通对话流 */
export interface TaskPipelineOutcome {
  handled: boolean;
  message?: ChatMessage;
}

/** 任务管道协调器 —— 行为与拆分前的 sendMessage 第 3 步逐行等价 */
export class TaskPipelineCoordinator {
  private readonly deps: TaskPipelineDeps;

  constructor(deps: TaskPipelineDeps) {
    this.deps = deps;
  }

  /**
   * 尝试走任务管道(原 sendMessage 第 3 步整簇)。
   * 返回 handled=false 时(未生成步骤/执行异常),调用方须回落普通对话流。
   */
  public async tryRunLegacyPipeline(ctx: {
    conversationId: string;
    content: string;
    providerId?: string;
    modelId?: string;
    userMessageId: string;
    traceId: string;
  }): Promise<TaskPipelineOutcome> {
    const { conversationId, content, providerId, modelId, userMessageId, traceId } = ctx;
    // 尝试用大模型生成操作步骤并执行(原 sendMessage 第 3 步)
    try {
      /**
       * 【v4.6 safe 堵旧管道】此前 safe 只让 shouldUseAgentLoop() 返回 false
       * （跳过 agent loop），随后仍回落到这里用 TaskExecutor 真执行 ——
       * 只要权限集够宽，用户在"纯对话"模式下写文件、跑命令依然会发生。
       * 那条路径不读 execution.mode，只靠 PermissionManager 兜底。
       * 现在在旧管道入口直接拦住：safe = 纯对话，任何执行路径都不进入。
       */
      if (this.deps.getExecutionMode() === 'safe') {
        this.deps.log.info(`[ChatManager] [${traceId}] safe 模式：跳过旧管道执行`);
        const reply: ChatMessage = {
          id: `assistant_${Date.now()}`,
          role: 'assistant',
          content: '当前处于「纯对话」模式，我不会执行任何文件或命令操作。需要我动手时，请把执行模式切到「执行」。',
          timestamp: Date.now(),
          status: 'sent',
          providerId,
          modelId,
        };
        this.deps.getConfig().addMessage(conversationId, reply);
        this.deps.broadcastMessage(conversationId, reply);
        this.deps.broadcastConversationUpdate(conversationId);
        return { handled: true, message: reply };
      }

      const instructionGenerator = InstructionGenerator.getInstance();
      const taskExecutor = TaskExecutor.getInstance();

      // DEV-020 修冷启动: 从真源 (main 侧 ChatConfig.conversations[id].messages) 拉前 N-1 轮历史
      //   userMessage 已在 L235 addMessage 落真源 → 用 userMessage.id 排除, 防当前轮被重复拼
      //   HistoryAssembler: 窗口 10 轮 + 16000 字符, system 恒首位/当前 user 恒末位 (生成器侧拼装)
      const _conv = this.deps.getConfig().getConversation(conversationId);
      // 【inc-430】会话带回退标记时历史段按锚点切片(折叠轮次不进 LLM 上下文)
      const _history = HistoryAssembler.buildHistory(
        HistoryAssembler.sliceForRewind(_conv?.messages ?? [], _conv?.rewindTo),
        userMessageId,
      );

      const steps = await instructionGenerator.generateTaskSteps(content, providerId, modelId, _history);

      if (steps && steps.length > 0) {
        this.deps.log.info(`[ChatManager] [${traceId}] 大模型生成了 ${steps.length} 个步骤，准备执行`);

        // 创建助手占位消息
        const placeholderId = `assistant_${Date.now()}`;
        const placeholder: ChatMessage = {
          id: placeholderId,
          role: 'assistant',
          content: '🔧 正在执行操作...',
          timestamp: Date.now(),
          status: 'streaming',
          providerId,
          modelId
        };
        this.deps.getConfig().addMessage(conversationId, placeholder);
        this.deps.broadcastMessage(conversationId, placeholder);

        // 执行任务
        const task = {
          id: `task_${Date.now()}`,
          conversationId,
          messageId: placeholderId,
          instruction: content,
          steps: steps.map((step, i) => ({
            id: `step_${i}`,
            order: i + 1,
            type: step.action,
            description: step.description || `执行 ${step.action}`,
            params: step.params,
            requiredPermission: 'filesystem',
            requiredAction: 'write',
            status: 'pending'
          })),
          status: 'pending',
          createdAt: Date.now()
        };

        /**
         * 【M1-D】执行确认闸门。
         *
         * 修复前: 渲染层 Chat.vue 的"确认执行任务"弹窗是死代码
         * (showTaskConfirmDialog 从未被置 true),LLM 生成步骤后【立即执行】,
         * 用户全程黑盒。
         *
         * 现在: 非 'safe' 的 craft 模式先 emit 计划事件 → 等用户确认 → 才执行。
         * 无渲染窗口(定时任务/IM)或 60s 超时 → fail-safe 拒绝。
         *
         * 【v4.6】safe 已在旧管道入口 return，不会走到这里；
         * 保留本判断作为纵深防御（若将来有别的入口绕过上面的 return）。
         */
        if (this.deps.getExecutionMode() !== 'safe') {
          const confirmed = await this.deps.requestPlanConfirmation(
            conversationId,
            content,
            steps.map((s, i) => ({
              order: i + 1,
              description: s.description || `执行 ${s.action}`,
              status: 'pending' as const,
              params: s.params ?? {},
            })),
          );
          if (!confirmed) {
            this.deps.log.info(`[ChatManager] [${traceId}] 用户未确认执行,已取消`);
            this.deps.getConfig().updateMessage(conversationId, placeholderId, {
              content: '已取消执行。如果你不想这个计划,可以直接说明要调整的地方。',
              status: 'sent',
            });
            this.deps.broadcastMessage(conversationId, {
              ...placeholder,
              content: '已取消执行。如果你不想这个计划,可以直接说明要调整的地方。',
              status: 'sent',
            });
            this.deps.broadcastConversationUpdate(conversationId);
            return { handled: true, message: this.deps.getConfig().getMessage(conversationId, placeholderId) as ChatMessage };
          }
        }

        const result = await taskExecutor.executeTask(task as any, 'ui');

        // 更新助手消息 - 详细的任务结果格式
        // 构建详细步骤列表
        let resultContent = result.success ? '✅ 任务执行成功\n\n' : '❌ 任务执行失败\n\n';
        const taskResultSteps = result.result?.steps || [];

        // 构建步骤详情（用于存储和渲染）
        const taskSteps = taskResultSteps.map((step: any, index: number) => {
            const originalStep = steps[index];
            const stepInfo = {
                order: index + 1,
                description: step.description || originalStep?.description || `步骤 ${index + 1}`,
                status: step.status || 'success',
                duration: step.endTime && step.startTime ? step.endTime - step.startTime : 0,
                error: step.error || null,
                params: originalStep?.params || null
            };
            return stepInfo;
        });

        if (result.result?.steps) {
            for (let i = 0; i < result.result.steps.length; i++) {
                const stepResult = result.result.steps[i];
                const originalStep = steps[i];
                const statusIcon = stepResult.status === 'success' ? '✅' : '❌';
                resultContent += `${statusIcon} **步骤 ${i + 1}**：${originalStep.description || originalStep.action}\n`;

                // 如果有更详细的描述，追加显示
                if ((stepResult as any).description && (stepResult as any).description !== originalStep.description) {
                    resultContent += `   > ${(stepResult as any).description}\n`;
                }

                // 如果是文件操作，显示核心参数
                if (originalStep.params) {
                    if (originalStep.params.filePath || originalStep.params.path) {
                        resultContent += `   📁 路径：\`${originalStep.params.filePath || originalStep.params.path}\`\n`;
                    }
                    if (originalStep.params.content) {
                        const preview = originalStep.params.content.length > 100
                            ? originalStep.params.content.substring(0, 100) + '...'
                            : originalStep.params.content;
                        resultContent += `   📝 内容预览：\`${preview}\`\n`;
                    }
                }

                if (stepResult.result) {
                    resultContent += `   ⏱️ 耗时：${stepResult.result.duration || 'N/A'}ms\n`;
                }
                if (stepResult.error) {
                    resultContent += `   ❌ 错误：${stepResult.error}\n`;
                }
                resultContent += '\n';
            }
        }

        if (result.error) {
            resultContent += `\n❌ 任务错误：${result.error}`;
        }

        resultContent += `\n⏱️ 总耗时：${result.duration}ms`;

        const finalMsg: ChatMessage = {
          id: placeholderId,
          role: 'assistant',
          content: resultContent,
          timestamp: Date.now(),
          status: 'sent',
          providerId,
          modelId,
          taskResult: {
            success: result.success,
            status: result.success ? 'completed' : 'failed',
            steps: taskSteps,
            summary: result.summary,
            error: result.error,
            duration: result.duration
          }
        } as any;

        this.deps.getConfig().updateMessage(conversationId, placeholderId, finalMsg);
        this.deps.broadcastMessage(conversationId, finalMsg);
        this.deps.broadcastConversationUpdate(conversationId);

        // ============ Hermes 自我学习 ============
        /**
         * 【M4-B 修正】此前【只观察成功的执行】(if (result.success))——
         * 失败样本全被丢弃。而调研明确:「保留失败 —— 把事故转成评测用例,
         * 而不是让它们消失」。失败样本恰恰是最有学习价值的。
         *
         * 现在成功与失败都观察,并附带失败诊断。
         *
         * 【容错红线 — 整块包 try/catch】
         * 学习是【旁路】,不是主链路的一部分。前一版把 observeExecution 裸调,
         * 一旦它抛错(哪怕是被单测 mock 掉一个静态方法),整个任务流就抛 →
         * 被上层 catch → 回退普通对话流 → 用户看到的是"LLM 连不上"这种
         * 无关错误,而真正的失败原因(任务被拒/命令失败)被吞掉了。
         * 这违反 #006.5 W1 立的"catch→log, 不阻塞 chat 主流"红线。
         * 现在:整块兜住,任何异常只记日志,主流程结果一字不改。
         */
        try {
          const selfLearner = SelfLearner.getInstance();
          const resultSteps = (result.result?.steps ?? []) as Array<Record<string, any>>;
          const failedStep = resultSteps.find(
            (s) => s?.status === 'failed' || s?.error,
          );
          selfLearner.observeExecution(
            content,
            steps,
            result,
            {
              source: 'task_executor',
              toolsUsed: steps.map((s: any) => s?.action).filter(Boolean),
              ...(failedStep
                ? {
                    failure: {
                      stepIndex: resultSteps.indexOf(failedStep),
                      ...classifyFailure(failedStep?.error, failedStep?.description),
                    },
                  }
                : {}),
            },
          );

          // 效果反馈:每个步骤一条 —— 让 tracker 有数据可统计
          const tracker = SkillEffectivenessTracker.getInstance();
          for (const s of resultSteps) {
            tracker.record({
              skillName: s?.type ?? s?.description ?? 'unknown',
              unitType: 'tool',
              ts: Date.now(),
              durationMs: Math.max(0, (s?.endTime ?? 0) - (s?.startTime ?? 0)),
              success: s?.status !== 'failed' && !s?.error,
              conversationId,
            });
          }
        } catch (e) {
          this.deps.log.warn('[ChatManager] M4-B 学习记录失败(不阻塞 chat 流)', e);
        }

        return { handled: true, message: finalMsg };
      }

      // 未生成步骤(或步骤为空):交由调用方回落普通对话流
      return { handled: false };
    } catch (taskError) {
      this.deps.log.error(`[ChatManager] [${traceId}] 任务执行失败，回退普通对话:`, taskError);
      return { handled: false };
    }
  }
}
