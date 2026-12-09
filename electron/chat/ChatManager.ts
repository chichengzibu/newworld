/**
 * New World - 聊天管理器
 * 
 * 职责：
 * 1. 聊天消息处理（流式/非流式）
 * 2. 对话管理（新建/历史）
 */

import { createHash } from 'node:crypto';
import { BrowserWindow } from 'electron';
import { LogManager } from '../core/LogManager';
import { EventBus } from '../runtime/bridge/EventBus';
import { ChatConfig } from './ChatConfig';
import { ModelManager } from '../models/ModelManager';
import { toLlmProviderConfig, toLlmProviderType } from '../models/ModelProvider';
import { HermesMemory } from '../hermes/HermesMemory';
import { extractTitle, estimateTokens } from '../hermes/HermesMemory';
import { HermesAdapter, RECALL_CHAT_MIN_SCORE } from '../hermes/HermesAdapter';
import { HistoryAssembler } from './HistoryAssembler';
import { LlmAgentBrain } from '../agent/LlmAgentBrain';
import { GoalRunner } from '../agent/GoalRunner';
import {
  removeCheckpointConversation,
  type RecoverableRun,
} from '../agent/RunCheckpointManager';
import { RunRecoveryCoordinator } from './RunRecoveryCoordinator';
import { LearningSignalCoordinator } from './LearningSignalCoordinator';
import { SkillTrialCoordinator } from './SkillTrialCoordinator';
import { ConfirmationCoordinator, type ToolConfirmationEvent } from './ConfirmationCoordinator';
import { StreamCoordinator } from './StreamCoordinator';
import { AgentDispatchCoordinator } from './AgentDispatchCoordinator';
import type { AgentDispatchResult } from './AgentDispatchCoordinator';
export type { AgentDispatchResult };
import { TaskPipelineCoordinator } from './TaskPipelineCoordinator';
import type { TrialResult, TrialTask } from '../learning/SkillTrial';
import { SelfLearner } from '../learning/SelfLearner';
import { isProviderReadyForRequest } from '../llm/providerCredentials';
import { AcceptanceLog } from '../learning/AcceptanceLog';
import { ConfigStore } from '../core/ConfigStore';
import { AgentEventRelayBus } from '../agent/AgentEventRelay';
import { d1SkillDefinition } from '../skill/builtin/D1ScreenshotQA';
import { SkillContext } from '../runtime/skill/Context';
import type { Conversation, ChatMessage, ChatSettings, MessageRole, StreamChunk } from './ChatTypes';
import type { ConversationSearchHit, ConversationSearchOptions } from './ConversationSearch';
import type { AgentBrain, Disposable } from '../contracts/types';

/** agent 派发结果 —— handled=false 时调用方须回落旧管道 */


export class ChatManager {
  private static instance: ChatManager;
  private log = LogManager.getInstance();
  private config!: ChatConfig;
  private modelManager!: ModelManager;
  /**
   * 【P3】agent run 的中止句柄。此前 UI 点「停止」只 abort 旧流式管道的 controller,
   * agent 的 LLM 循环和工具照跑 —— 多 agent 并行后更危险(子任务停不下来)。
   * 这里按会话登记当前 run,stopGeneration 一并中止父 run 及其所有子任务。
   */
  private agentAborts: Map<string, Set<{ runId: string; abort: () => boolean }>> = new Map();
  // 正在恢复中的 checkpoint runId：同步加锁，防止并发 continueGeneration 重复恢复同一 checkpoint
  private inFlightResumeRunIds = new Set<string>();
  /** 确认门协调器（P1-10 拆出；依赖仅 log）—— 工具级确认 + 执行计划确认 + 相关广播 */
  private readonly confirmation = new ConfirmationCoordinator({ log: this.log });

  /** run checkpoint 恢复协调器（P1-10 拆出；依赖仅 log + 已注册 agent） */
  private readonly recovery = new RunRecoveryCoordinator({
    log: this.log,
    getRegisteredAgent: () => this.registeredAgent,
  });

  /** 学习信号协调器（P1-10 拆出；依赖仅 log） */
  private readonly learning = new LearningSignalCoordinator({ log: this.log });

  /** 技能效用对照实验协调器（P1-10 拆出；依赖仅三个惰性 getter） */
  private readonly trial = new SkillTrialCoordinator({
    getConfig: () => this.config,
    getModelManager: () => this.modelManager,
    dispatchToAgent: (conversationId, content, contextKind, suppressedSkills) =>
      this.dispatchToAgent(conversationId, content, contextKind, suppressedSkills),
  });

  /** 流式响应协调器（P1-10 拆出；依赖 log + 惰性 getter + 广播回调） */
  private readonly streaming = new StreamCoordinator({
    log: this.log,
    getConfig: () => this.config,
    getModelManager: () => this.modelManager,
    broadcastMessage: (conversationId, message) => this.broadcastMessage(conversationId, message),
    broadcastStreamChunk: (conversationId, messageId, delta, type) =>
      this.broadcastStreamChunk(conversationId, messageId, delta, type),
    broadcastConversationUpdate: (conversationId) => this.broadcastConversationUpdate(conversationId),
  });

  /** Agent 派发协调器(P1-10 拆出;恢复协调器实例与中止句柄表与 ChatManager 共享) */
  private readonly agentDispatch = new AgentDispatchCoordinator({
    log: this.log,
    getConfig: () => this.config,
    getModelManager: () => this.modelManager,
    getRegisteredAgent: () => this.registeredAgent,
    recovery: this.recovery,
    agentAborts: this.agentAborts,
    relay: AgentEventRelayBus,
    broadcastMessage: (conversationId, message) => this.broadcastMessage(conversationId, message),
    requestToolConfirmationForRun: (conversationId, runId, toolName, prompt, timeoutMs, onEvent) =>
      this.requestToolConfirmationForRun(conversationId, runId, toolName, prompt, timeoutMs, onEvent),
    rejectToolConfirmations: (predicate) => this.rejectToolConfirmations(predicate),
  });

  /** 任务管道协调器(P1-10 拆出;agent 派发未接管后的任务执行链:safe 门/步骤生成/计划确认/执行回写/M4-B 学习旁路) */
  private readonly taskPipeline = new TaskPipelineCoordinator({
    log: this.log,
    getConfig: () => this.config,
    broadcastMessage: (conversationId, message) => this.broadcastMessage(conversationId, message),
    broadcastConversationUpdate: (conversationId) => this.broadcastConversationUpdate(conversationId),
    getExecutionMode: () => this.getExecutionMode(),
    requestPlanConfirmation: (conversationId, instruction, steps, timeoutMs) =>
      this.requestPlanConfirmation(conversationId, instruction, steps, timeoutMs),
  });

  private constructor() {
    this.log.info('[ChatManager] 初始化');
    try {
      // 初始化核心组件，遇到单个组件失败不影响其他组件
      try {
        this.config = ChatConfig.getInstance();
      } catch (e) {
        this.log.error('[ChatManager] ChatConfig 初始化失败', e);
        // 如果 ChatConfig 失败，无法继续工作
        throw new Error('聊天配置初始化失败');
      }

      // 可选组件，即使失败不影响基本功能
      try {
        this.modelManager = ModelManager.getInstance();
      } catch (e) {
        this.log.warn('[ChatManager] ModelManager 初始化失败，部分功能不可用', e);
        // 创建一个空的 modelManager 占位符
        this.modelManager = {
          getProvider: () => null,
          getAllProviders: () => []
        } as any;
      }

      try {
        HermesMemory.getInstance();
      } catch (e) {
        this.log.warn('[ChatManager] HermesMemory 初始化失败，记忆功能不可用', e);
      }

      try {
        SelfLearner.getInstance();
      } catch (e) {
        this.log.warn('[ChatManager] SelfLearner 初始化失败，学习功能不可用', e);
      }

      this.log.info('[ChatManager] 初始化成功');
    } catch (error) {
      this.log.error('[ChatManager] 初始化失败', error);
      // 即使部分组件失败，也确保 ChatManager 实例可用
      if (!this.config) {
        // 如果 ChatConfig 没有初始化，尝试再次获取或创建一个空的
        try {
          this.config = ChatConfig.getInstance();
        } catch (e) {
          this.log.error('[ChatManager] ChatConfig 再次初始化失败，应用将无法正常工作', e);
        }
      }
    }
  }

  public static getInstance(): ChatManager {
    if (!ChatManager.instance) {
      ChatManager.instance = new ChatManager();
    }
    return ChatManager.instance;
  }

  /** W12.1 测试 helper:重置单例(测试间隔离用,生产代码勿调) */
  public static destroy(): void {
    ChatManager.instance = null as any;
  }

  // ============ 对话管理核心方法 ============

  public getAllConversations(): Conversation[] {
    return this.config.getAllConversations();
  }

  public getActiveConversations(): Conversation[] {
    return this.config.getAllConversations().filter(c => c.status === 'active');
  }

  public getConversation(id: string): Conversation | undefined {
    return this.config.getConversation(id);
  }

  public searchConversations(
    query: string,
    options?: ConversationSearchOptions,
  ): ConversationSearchHit[] {
    return this.config.searchConversations(query, options);
  }

  public createConversation(data?: { title?: string; providerId?: string; modelId?: string }): Conversation {
    this.log.info('[ChatManager] 创建新对话');
    return this.config.createConversation(data);
  }

  public updateConversation(id: string, updates: Partial<Conversation>): Conversation | null {
    return this.config.updateConversation(id, updates);
  }

  public deleteConversation(id: string): boolean {
    this.stopGeneration(id);
    this.streaming.forget(id);
    const deleted = this.config.deleteConversation(id);
    if (deleted) {
      const dir = this.recovery.getCheckpointDir();
      if (dir) {
        try {
          removeCheckpointConversation(dir, id);
        } catch (e) {
          this.log.warn(`[ChatManager] 删除会话 checkpoint 失败: ${id}`, e);
        }
      }
    }
    return deleted;
  }

  public archiveConversation(id: string): Conversation | null {
    return this.config.archiveConversation(id);
  }

  public pinConversation(id: string, pinned: boolean): Conversation | null {
    return this.config.pinConversation(id, pinned);
  }

  public getSettings(): ChatSettings {
    return this.config.getSettings();
  }

  public updateSettings(settings: Partial<ChatSettings>): ChatSettings {
    return this.config.updateSettings(settings);
  }

  public getMessage(conversationId: string, messageId: string): ChatMessage | undefined {
    return this.config.getMessage(conversationId, messageId);
  }

  public listRecoverableRuns(conversationId?: string): RecoverableRun[] {
    return this.recovery.listRecoverableRuns(conversationId);
  }

  public abandonRecoverableRun(conversationId: string, runId: string): boolean {
    return this.recovery.abandonRecoverableRun(conversationId, runId);
  }

  /**
   * 【M4-E】跑一次技能效用对照实验（薄委托；接线与门禁口径在 SkillTrialCoordinator）。
   */
  public async runSkillUtilityTrial(
    skillId: string,
    tasks: TrialTask[],
    opts: { enableJudge?: boolean; repeats?: number } = {},
  ): Promise<TrialResult> {
    return this.trial.runSkillUtilityTrial(skillId, tasks, opts);
  }

  /** 【M4-V】查当前裁判能不能用（薄委托；门禁口径在 SkillTrialCoordinator）。 */
  public getJudgeTrust(): { trusted: boolean; model: string; reason: string; basis?: string } {
    return this.trial.getJudgeTrust();
  }

  public addMessage(conversationId: string, message: ChatMessage): ChatMessage | null {
    return this.config.addMessage(conversationId, message);
  }

  public updateMessage(conversationId: string, messageId: string, updates: Partial<ChatMessage>): ChatMessage | null {
    return this.config.updateMessage(conversationId, messageId, updates);
  }

  public stopGeneration(conversationId: string): void {
    this.streaming.abort(conversationId);
    // agent 路径走的是 brain.abortRun(),与上面的旧流式 controller 不是一套。
    const agentRuns = this.agentAborts.get(conversationId);
    if (agentRuns) {
      for (const handle of Array.from(agentRuns)) {
        try { handle.abort() } catch { /* 单个 run 中止失败不影响其余 */ }
      }
      agentRuns.clear();
    }
    this.rejectToolConfirmations((pending) => pending.conversationId === conversationId);
  }

  // ============ 核心消息发送方法 ============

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
    const conv = this.config.getConversation(conversationId)
    if (!conv) throw new Error('会话不存在')

    const cleanQuestion = question.trim() || '请描述当前屏幕内容'
    if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(imageDataUrl)) {
      throw new Error('截图数据格式无效')
    }
    if (imageDataUrl.length > 24 * 1024 * 1024) {
      throw new Error('截图数据超过 24 MiB 输入上限')
    }

    if (providerId || modelId) {
      this.config.updateConversation(conversationId, { providerId, modelId })
    }

    // 与 sendMessage 同一幂等契约：clientMessageId 已存在时原地更新模型字段
    // 并清理失败残留，故障转移重试不会在落盘历史里制造重复用户消息。
    // placeUserMessage 内部已落盘并广播，无需再手动 addMessage/broadcast。
    this.placeUserMessage(
      conversationId,
      `[截图] ${cleanQuestion}`,
      providerId,
      modelId,
      clientMessageId,
      { screenshot: { capturedAt: Date.now() } },
    )

    const visionProvider = this.modelManager.getProvider(providerId || conv.providerId || '')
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
    this.config.addMessage(conversationId, assistantMessage)
    this.broadcastMessage(conversationId, assistantMessage)
    this.broadcastConversationUpdate(conversationId)
    return assistantMessage
  }

  public async sendMessage(
    conversationId: string,
    content: string,
    providerId?: string,
    modelId?: string,
    settings?: Partial<ChatSettings>,
    /** 【故障转移】幂等重试契约：同一逻辑消息的重试传同一 clientMessageId，
     *  用户消息原地更新并清理上次失败尝试的错误残留，绝不重复追加。 */
    clientMessageId?: string,
  ): Promise<ChatMessage> {
    const traceId = `msg_${Date.now()}`;
    this.log.info(`[ChatManager] [${traceId}] 收到消息发送请求`);
    this.log.info(`[ChatManager] 用户选择: provider=${providerId || '未指定'}, model=${modelId || '未指定'}`);

    // 上报用户活动 —— 记忆策展调度器据此判断"用户是否空闲"。
    // 用事件而非直接依赖：ChatManager 不需要知道有没有调度器存在，
    // 没有订阅方时 publish 是空操作，不会报错。
    void EventBus.getInstance().publish(
      'user:activity',
      { at: Date.now(), conversationId },
      'ChatManager',
    );

    /**
     * 【v4.9 /goal 目标模式】用户以 `/goal <目标>` 开头时，进入目标持续推进：
     * 分多批调用 brain.run，每批结束后判定目标是否达成，未达成继续，
     * 直到达成或达到批数/预算上限。
     *
     * 为什么做成前缀命令而不是开关：目标模式是"这一次我想让它一直做下去"，
     * 是一次性的意图，不该是一个需要记得关掉的全局状态。
     */
    const goalMatch = /^\/goal\s+([\s\S]+)$/i.exec(content.trim());
    if (goalMatch) {
      return this.runGoalMode(conversationId, goalMatch[1].trim(), providerId, modelId);
    }

    // 1. 检查是否是用户确认技能保存
    if (content.trim() === '是' || content.trim() === '确认' || content.trim() === 'yes') {
      const selfLearner = SelfLearner.getInstance();
      const pendingProposal = selfLearner.getPendingProposal();
      
      if (pendingProposal) {
        // 用户确认保存技能
        this.log.info('[ChatManager] 用户确认保存技能', { name: pendingProposal.name });
        
        // 添加用户消息
        const userMessage: ChatMessage = {
          id: `user_${Date.now()}`,
          role: 'user',
          content,
          timestamp: Date.now(),
          status: 'sent',
          providerId,
          modelId
        };
        this.config.addMessage(conversationId, userMessage);
        this.broadcastMessage(conversationId, userMessage);
        
        // 保存技能
        const saved = selfLearner.saveSkillFromProposal(pendingProposal);
        // 自进化闭环反向回路：技能落盘后写一条记忆，让下次召回知道"我会这个了"
        if (saved?.success) {
          void this.learning.recordSkillToMemory({
            name: pendingProposal.name,
            description: pendingProposal.description,
            triggerCondition: pendingProposal.triggerCondition,
            keywords: pendingProposal.keywords ?? [],
          });
        }
        
        // 回复用户
        const replyMessage: ChatMessage = {
          id: `assistant_${Date.now()}`,
          role: 'assistant',
          content: saved 
            ? `✅ 太棒了！我已经把这个操作保存为技能"${pendingProposal.name}"了。以后你可以直接用关键词触发它。`
            : '❌ 保存技能失败，请稍后重试。',
          timestamp: Date.now(),
          status: 'sent',
          providerId,
          modelId
        };
        
        this.config.addMessage(conversationId, replyMessage);
        this.broadcastMessage(conversationId, replyMessage);
        this.broadcastConversationUpdate(conversationId);
        
        // 通知前端有新技能提案
        const windows = BrowserWindow.getAllWindows();
        windows.forEach(w => {
          if (!w.isDestroyed()) {
            w.webContents.send('skills:new-proposal', pendingProposal);
          }
        });
        
        return replyMessage;
      }
    }

    // 2. 【M4-Q 修】把传入的 provider/model **落到会话上**。
    // 此前 sendMessage 收了 providerId 却只写进"用户消息"里,**从不写会话**;
    // 而 agent 路径(dispatchToAgent)读的是**会话上的** providerId
    // → 经 IPC 发消息(IM 通道 / 定时任务 / 语音 / 任何外部调用方)时
    //   agent 永远拿不到 provider → 每条消息都报
    //   「[LlmAgentBrain error] no LLM provider configured」→ 回落旧管道
    //   → **学习闭环(M4-B/M4-F)记到的全是这种失败**。
    // UI 路径没暴露这个问题,是因为模型选择器自己调了 store.setCurrentModel
    // (它会 updateConversation)—— 两条路径不一致。
    if (providerId || modelId) {
      const conv = this.config.getConversation(conversationId);
      if (conv && (conv.providerId !== providerId || conv.modelId !== modelId)) {
        this.config.updateConversation(conversationId, { providerId, modelId });
      }
    }

    // 3. 添加用户消息（含故障转移幂等重试语义，见 placeUserMessage）
    const userMessage = this.placeUserMessage(
      conversationId, content, providerId, modelId, clientMessageId,
    );

    // 2.5 【W5 接线 · M1-B】agent tool loop 优先
    //   真 tool-call 循环此前零生产调用方(死代码),现接入主链路。
    //   只有 agent 尚未接管时才允许回落旧管道；一旦 run 已开始，失败必须
    //   显式返回给用户，不能重放工具调用或静默改走另一套 provider 选择。
    //   执行模式为 'safe' 时跳过 agent(纯对话)。
    if (this.shouldUseAgentLoop()) {
      try {
        const agentResult = await this.dispatchToAgent(conversationId, content, 'ui');
        if (agentResult.handled) {
          /**
           * 【M4-B】agent loop 路径的观察 + 结果反馈。
           *
           * 依据业界调研的四组件模型(缺一环则闭环不成立):
           *   ① 轨迹捕获 ← agent 事件(已有)
           *   ② 结果追踪 ← 本行:把成败与失败模式写进 tracker
           *   ③ 诊断反馈 ← failure 分类(工具错/权限/超时/限流…)
           *   ④ 持久存储 ← skill-stats.json + observations.json(已有)
           *
           * 此前 agent loop 路径【完全不产生学习数据】—— 只有旧的
           * TaskExecutor 管道有观察端。这是最重要的能力路径,却是盲区。
           */
          this.learning.recordAgentOutcome(conversationId, content, agentResult);

          /**
           * 【M4-F】登记这次运行,等用户给出接受度信号。
           *
           * 用户信号是**事后**才有的(看到答复才可能点「重新生成」或纠正),
           * 所以必须先登记运行,信号来了才对得上号。
           */
          try {
            if (agentResult.messageId) {
              AcceptanceLog.getInstance().registerRun({
                conversationId,
                messageId: agentResult.messageId,
                skills: agentResult.appliedSkills ?? [],
                category: this.learning.normalizeTaskCategory(content),
                ts: Date.now(),
              });
            }
          } catch (e) {
            this.log.warn('[ChatManager] 接受度登记失败(不阻塞)', e);
          }

          this.broadcastConversationUpdate(conversationId);
          const done = agentResult.messageId
            ? this.config.getMessage(conversationId, agentResult.messageId)
            : null;
          return (done ?? userMessage) as ChatMessage;
        }
        if (agentResult.fallbackAllowed === false) {
          this.broadcastConversationUpdate(conversationId)
          const failed = agentResult.messageId
            ? this.config.getMessage(conversationId, agentResult.messageId)
            : null
          return (failed ?? userMessage) as ChatMessage
        }
        this.log.info(`[ChatManager] [${traceId}] agent loop 未接管(${agentResult.reason}),回落旧管道`);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e)
        this.log.error(
          `[ChatManager] [${traceId}] agent loop 启动异常，禁止回落旧管道`,
          e,
        )
        const reply: ChatMessage = {
          id: `assistant_agent_error_${Date.now()}`,
          role: 'assistant',
          content:
            'agent 执行启动异常，本次请求已停止，未切换到旧执行管道。\n\n' +
            `原因：${reason}\n\n` +
            '请重试；如果工具可能已经开始执行，请先检查文件或外部系统的实际结果。',
          timestamp: Date.now(),
          status: 'error',
          providerId,
          modelId,
        }
        this.config.addMessage(conversationId, reply)
        this.broadcastMessage(conversationId, reply)
        this.broadcastConversationUpdate(conversationId)
        return reply
      }
    }

    // 尝试用大模型生成操作步骤并执行(任务管道协调器,原第 3 步整簇)
    const pipeline = await this.taskPipeline.tryRunLegacyPipeline({
      conversationId,
      content,
      providerId,
      modelId,
      userMessageId: userMessage.id,
      traceId,
    });
    if (pipeline.handled) return pipeline.message as ChatMessage;

    // 3. 普通对话流（当任务执行失败或没有生成步骤时）
    return this.handleNormalChat(conversationId, content, providerId, modelId, settings, traceId);
  }

  // ============ 普通对话流 ============

  private async handleNormalChat(
    conversationId: string,
    content: string,
    providerId?: string,
    modelId?: string,
    settings?: Partial<ChatSettings>,
    _traceId?: string
  ): Promise<ChatMessage> {
    const conversation = this.config.getConversation(conversationId);
    if (!conversation) throw new Error('会话不存在');

    const effectiveProviderId = providerId || conversation.providerId;
    const effectiveModelId = modelId || conversation.modelId;

    if (!effectiveProviderId || !effectiveModelId) {
      throw new Error('请先选择模型');
    }

    const provider = this.modelManager.getProvider(effectiveProviderId);
    if (!provider) throw new Error('模型提供商不存在');

    this.log.info(`[ChatManager] 实际调用: provider=${provider.name}, type=${provider.type}, model=${effectiveModelId}, url=${provider.baseUrl || 'N/A'}`);

    // 创建助手消息占位
    const assistantMessageId = `assistant_${Date.now()}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
      providerId: effectiveProviderId,
      modelId: effectiveModelId
    };
    this.config.createStreamingMessage(conversationId, assistantPlaceholder);
    this.broadcastMessage(conversationId, assistantPlaceholder);

    try {
      const mergedSettings = { ...this.getSettings(), ...settings };
      const chatHistory = conversation.messages
        .filter(m => m.id !== assistantMessageId && m.role !== 'system')
        .map(m => ({ role: m.role, content: m.content }));

      const hermes = HermesMemory.getInstance();
      // #006.5 R-2 口径声明 (buildMemoryPrompt 内容清单 = HermesMemory.ts:182-201, 仅 2 段):
      //   段1 "## 用户核心记忆" — getCoreMemory() 读 USER.md 全文 (HermesMemory.ts:183/188-190)
      //   段2 "## 相关历史记忆" — retrieveRelevantMemories() 按 importance-时间 排序 (HermesMemory.ts:184/192-198)
      // 第 3 段 "## 相关记忆" 为 #006.5 叠加:召回方式由 HermesAdapter 按 embedding 配置自动选
      //   (无 embedding → 中文 bigram 关键词召回,零配置可用;配了真 embedding → 双路 RRF 融合);
      //   前 2 段【本体内容零动】 + 【其他消费者零动】 (S2 实查: 生产调用方仅本处 ChatManager.ts:437)
      const memoryPromptBase = hermes.buildMemoryPrompt(content);
      let memoryPrompt = memoryPromptBase;
      try {
        const adapter = HermesAdapter.getInstance();
        // useKeyword/useVector 不再在此硬关关键词路 —— 由 adapter 按当前 embedding 模式集中决策,
        // 否则未配置 embedding 的用户会因为伪向量过不了阈值而拿不到任何记忆。
        const recalled = await adapter.recall(content, { topK: 3, minScore: RECALL_CHAT_MIN_SCORE });
        if (recalled.length > 0) {
          // 【v4.18 渐进式披露】此前这里是 `- ${m.content}` —— 把召回结果**全文**拼进 prompt。
          // 现在只给索引：标题 + 大致 token + id，模型需要细节时用 memory_read 取。
          // 依据是 claude-mem 的做法（先给菜单，模型自己判断要不要展开），
          // 与本项目 load_skill 的 L1/L2 分层是同一套逻辑。
          //
          // 注意：adapter.recall 返回的是 contracts 里的 Memory（只有 id/content/createdAt/score），
          // 没有 type/importance/tags —— 那些是 HermesMemory.HermesItem 的字段。
          // 所以这里按实际字段构造，不硬凑不存在的属性。
          const entries = recalled.map((m) => ({
            id: m.id,
            type: 'experience' as const,
            title: extractTitle(m.content),
            approxTokens: estimateTokens(m.content),
            when: new Date(m.createdAt).toLocaleDateString('zh-CN'),
            importance: 50,
            tags: [] as string[],
          }));
          const rendered = hermes.renderMemoryIndex(entries);
          if (rendered) memoryPrompt = `${memoryPrompt}\n${rendered}\n`.trim();
        }
      } catch (e) {
        // R-2 容错: recall 失败不阻塞活跃链 chat 流 — 降级为仅前 2 段 (memoryPromptBase)
        this.log.warn('[ChatManager] #006.5 R-2 recall 降级: 相关记忆段失败, 核心记忆+历史记忆段仍生效', e);
      }

      let systemPrompt = '你是New World智能助手，一个专业的AI自动化助手，内置OpenClaw本地执行引擎。';
      if (memoryPrompt.trim()) {
        systemPrompt += `\n\n用户记忆:\n${memoryPrompt}`;
      }

      const fullMessages = [
        { role: 'system' as MessageRole, content: systemPrompt },
        ...chatHistory,
        { role: 'user' as MessageRole, content }
      ];

      await this.streamModelResponse(
        conversationId,
        assistantMessageId,
        effectiveProviderId,
        effectiveModelId,
        fullMessages,
        mergedSettings
      );

      this.config.setLastProvider(effectiveProviderId);
      this.config.setLastModel(effectiveModelId);

      const finalMsg = this.config.getMessage(conversationId, assistantMessageId);
      if (finalMsg?.content) {
        /**
         * 【M4.9 记忆沉淀升级：正则门控 → LLM 提炼】
         *
         * 旧实现：命中 /(文件|整理|创建|偏好|喜欢)/ 就把「用户原话 + 回复前 500 字」
         * 整段塞进记忆库。问题在于 ——
         *   · 与语义无关（"我以后都用中文" 没关键词，反而记不进去）
         *   · 存的是流水账，不是结论
         *   · 同一件事说五遍存五条，互相稀释
         *
         * 新实现：走 MemoryDistiller 做一次轻量 LLM 提炼，产出 0~2 条结构化记忆
         * （content + importance + kind）。没有值得记的就什么都不存。
         * LLM 不可用时【静默降级】为原来的正则路径，保证记忆功能不会因为
         * 没配模型就完全失效。
         */
        const distilled = await this.learning.distillMemories(content, finalMsg.content);

        if (distilled.length > 0) {
          // 提炼成功：只存结论，不存原文
          for (const d of distilled) {
            const idHash = createHash('sha256').update(`${conversationId}|${d.content}`).digest('hex').slice(0, 16);
            try {
              await HermesAdapter.getInstance().store({
                id: `mem-${idHash}`,
                content: d.content,
                score: d.importance,
                createdAt: Date.now(),
              });
            } catch (e) {
              this.log.warn('[ChatManager] 提炼记忆入库失败（不阻塞 chat 流）', e);
            }
          }
          this.log.info('[ChatManager] LLM 提炼记忆完成', { count: distilled.length });
        } else {
          // 降级：提炼不可用（无模型/超时/无值得记的）→ 走原正则门控兜底
          const shouldPrecipitate = /(文件|文件夹|目录|创建|写入|修改|删除|整理|习惯|偏好|喜欢)/.test(content)
            || /(文件|文件夹|目录|创建|写入|修改|删除|整理)/.test(finalMsg.content);

          if (shouldPrecipitate) {
            hermes.addConversationMemory(conversationId,
              `用户请求: ${content}\nAI回复: ${finalMsg.content.substring(0, 500)}${finalMsg.content.length > 500 ? '...' : ''}`,
              50
            );
            try {
              const adapter = HermesAdapter.getInstance();
              const content05 = `用户请求: ${content}\nAI回复: ${finalMsg.content.substring(0, 500)}${finalMsg.content.length > 500 ? '...' : ''}`;
              const idHash = createHash('sha256').update(`${conversationId}|${content05}`).digest('hex').slice(0, 16);
              await adapter.store({
                id: `chat-${idHash}`,
                content: content05,
                score: 50,
                createdAt: Date.now(),
              });
            } catch (e) {
              this.log.warn('[ChatManager] #006.5 W1 向量层沉淀失败 (不阻塞 chat 流)', e);
            }
          }
        }

        /**
         * 【M4-B 修正】普通对话流【不产生技能学习样本】。
         *
         * 门控是文本猜测，与真实执行无关 —— 用户说"整理一下思路"
         * 也会被记录，但没有任何执行发生；steps 恒为 [] → 分析器拿不到可学序列。
         * 真正的执行轨迹由两处产生：agent tool loop 与 TaskExecutor 任务流。
         * 普通对话没有执行，没有可学的东西，故不产生观察。
         *
         * 但「记住聊过什么」（记忆）与「学技能」（学习）是两件事：
         * 记忆沉淀保留（含上面的 LLM 提炼），学习样本不由对话产生。
         */
      }

      return finalMsg || assistantPlaceholder;
    } catch (error: any) {
      this.config.finalizeStreamingMessage(conversationId, assistantMessageId, 'error', error.message);
      const errorMsg = this.config.getMessage(conversationId, assistantMessageId);
      this.broadcastMessage(conversationId, errorMsg || {
        ...assistantPlaceholder, status: 'error', error: error.message
      });
      this.broadcastConversationUpdate(conversationId);
      throw error;
    }
  }

  // ============ 流式响应处理 ============
  /** 薄委托:流式响应簇已拆出 StreamCoordinator(P1-10),handleNormalChat 任务流分支消费,口径不变 */
  private streamModelResponse(
    conversationId: string,
    messageId: string,
    providerId: string,
    modelId: string,
    messages: Array<{ role: MessageRole; content: string }>,
    settings: ChatSettings
  ): Promise<void> {
    return this.streaming.streamModelResponse(conversationId, messageId, providerId, modelId, messages, settings);
  }

  public async continueGeneration(conversationId: string): Promise<void> {
    const conv = this.config.getConversation(conversationId);
    if (!conv) throw new Error('会话不存在');
    if ((this.agentAborts.get(conversationId)?.size ?? 0) > 0) {
      throw new Error('当前会话仍在执行，不能重复恢复');
    }

    const recoverable = this.shouldUseAgentLoop()
      ? this.recovery.findLatestRecoverable(conversationId)
      : null;
    if (recoverable) {
      if (this.recovery.isRunLive(recoverable.runId)) {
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
        this.config.addMessage(conversationId, userMessage);
        this.broadcastMessage(conversationId, userMessage);

        const result = await this.dispatchToAgent(
          conversationId,
          content,
          'ui',
          [],
          recoverable.runId,
        );
        if (!result.handled) {
          this.log.warn(`[ChatManager] checkpoint ${recoverable.runId} 续跑失败: ${result.reason ?? 'unknown'}`);
          return;
        }

        this.learning.recordAgentOutcome(conversationId, content, result);
        try {
          if (result.messageId) {
            AcceptanceLog.getInstance().registerRun({
              conversationId,
              messageId: result.messageId,
              skills: result.appliedSkills ?? [],
              category: this.learning.normalizeTaskCategory(content),
              ts: Date.now(),
            });
          }
        } catch (e) {
          this.log.warn('[ChatManager] checkpoint 续跑接受度登记失败(不阻塞)', e);
        }
        this.broadcastConversationUpdate(conversationId);
        return;
      } finally {
        this.inFlightResumeRunIds.delete(recoverable.runId);
      }
    }

    await this.sendMessage(conversationId, '请继续', conv.providerId, conv.modelId);
  }

  // ============ 事件广播方法 ============

  private broadcastMessage(conversationId: string, message: ChatMessage): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('chat:onMessage', { conversationId, message });
      }
    });
  }

  /**
   * Phase 3 Task 1: 真 LLM SSE 增量推送
   * 每收到一个 SSE data 行就立即广播一个增量 chunk 到 chat:streamUpdate,
   * 渲染进程 store 通过订阅 onStreamUpdate 把 delta 累积到消息 content,
   * 实现逐 token 平滑滚动而非节流整条消息重发。
   */
  private broadcastStreamChunk(
    conversationId: string,
    messageId: string,
    delta: string,
    type: 'content' | 'thinking' = 'content'
  ): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('chat:streamUpdate', { conversationId, messageId, delta, type });
      }
    });
  }

  private broadcastConversationUpdate(conversationId: string): void {
    const conversation = this.config.getConversation(conversationId);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed() && conversation) {
        w.webContents.send('chat:onConversationUpdate', { conversation });
      }
    });
  }

  public destroy(): void {
    this.streaming.abortAll();
    ChatManager.instance = null as any;
  }

  // ============ W4.6 新增:Agent 接入点(additive,不改既有方法) ============

  private registeredAgent: AgentBrain | null = null;
  private streamHandlers: Set<(chunk: StreamChunk) => void> = new Set();
  private streamSeq = 0;

  /**
   * 注册 Agent brain(由 Agent 域在启动时调用,ChatManager 后续可通过 dispatchToAgent 把消息转给 agent)
   * 只保留最后注册的 agent;重复注册会覆盖。
   */
  public registerAgent(brain: AgentBrain): void {
    this.log.info('[ChatManager] 注册 AgentBrain');
    this.registeredAgent = brain;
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
  private async runGoalMode(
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
    this.config.addMessage(conversationId, userMessage);
    this.broadcastMessage(conversationId, userMessage);

    // safe 模式（纯对话）下不允许持续推进 —— 与单次执行保持同一语义
    if (this.getExecutionMode() === 'safe') {
      const reply: ChatMessage = {
        id: `assistant_${Date.now()}`,
        role: 'assistant',
        content: '当前处于「纯对话」模式，不会执行任何操作，因此无法推进目标。请把执行模式切到「执行」。',
        timestamp: Date.now(),
        status: 'sent',
      };
      this.config.addMessage(conversationId, reply);
      this.broadcastMessage(conversationId, reply);
      this.broadcastConversationUpdate(conversationId);
      return reply;
    }

    const conv = this.config.getConversation(conversationId);
    const history = HistoryAssembler.buildHistory(conv?.messages ?? [], userMessage.id);
    const mp = providerId ? this.modelManager.getProvider(providerId) : (conv?.providerId ? this.modelManager.getProvider(conv.providerId) : undefined);
    const inlineProvider = mp ? toLlmProviderConfig(mp, modelId) : undefined;

    const placeholderId = `assistant_goal_${Date.now()}`;
    const placeholder: ChatMessage = {
      id: placeholderId,
      role: 'assistant',
      content: '🎯 目标模式已启动，正在推进…',
      timestamp: Date.now(),
      status: 'streaming',
    };
    this.config.addMessage(conversationId, placeholder);
    this.broadcastMessage(conversationId, placeholder);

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
          this.config.updateMessage(conversationId, placeholderId, {
            content: `${preview}\n\n（目标模式推进中，完成后显示最终结果）`,
            status: 'streaming',
          });
          this.broadcastMessage(conversationId, {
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

      this.config.updateMessage(conversationId, placeholderId, {
        content: finalContent,
        status: 'sent',
      });
      this.broadcastMessage(conversationId, { ...placeholder, content: finalContent, status: 'sent' });
      this.broadcastConversationUpdate(conversationId);
      return this.config.getMessage(conversationId, placeholderId) as ChatMessage;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.error('[ChatManager] runGoalMode 失败', e);
      const finalContent = `⚠️ 目标模式执行失败：${msg}`;
      this.config.updateMessage(conversationId, placeholderId, { content: finalContent, status: 'sent' });
      this.broadcastMessage(conversationId, { ...placeholder, content: finalContent, status: 'sent' });
      this.broadcastConversationUpdate(conversationId);
      return this.config.getMessage(conversationId, placeholderId) as ChatMessage;
    }
  }

  /**
   * 放置用户消息并承载故障转移幂等重试契约。
   *
   * clientMessageId 首次出现时直接作为消息 id（渲染层复用其本地临时消息 id，
   * 广播即可原地命中）；若该 id 已存在且是用户消息，则本次是重试：原地更新
   * 模型字段、清理其后的 assistant 错误残留，绝不向持久化会话再追加一条用户
   * 消息——否则故障转移重试会在落盘历史里制造重复消息。
   */
  private placeUserMessage(
    conversationId: string,
    content: string,
    providerId?: string,
    modelId?: string,
    clientMessageId?: string,
    /** 用户消息附加元数据（截图问答带 capturedAt；普通聊天省略） */
    metadata?: ChatMessage['metadata'],
  ): ChatMessage {
    const clientId = typeof clientMessageId === 'string' ? clientMessageId.trim() : '';
    const existing = clientId ? this.config.getMessage(conversationId, clientId) : undefined;
    if (existing && existing.role === 'user') {
      const updates: Partial<ChatMessage> = {};
      if (providerId !== undefined) updates.providerId = providerId;
      if (modelId !== undefined) updates.modelId = modelId;
      const updated = this.config.updateMessage(conversationId, existing.id, updates) ?? existing;
      this.removeFailedAssistantTail(conversationId, existing.id);
      this.broadcastMessage(conversationId, updated);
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
    this.config.addMessage(conversationId, userMessage);
    this.broadcastMessage(conversationId, userMessage);
    return userMessage;
  }

  /** 故障转移重试清理：只移除用户消息之后 status 为 'error' 的 assistant 消息，正常历史不动。 */
  private removeFailedAssistantTail(conversationId: string, userMessageId: string): void {
    const conv = this.config.getConversation(conversationId);
    if (!conv) return;
    const userIdx = conv.messages.findIndex(m => m.id === userMessageId);
    if (userIdx === -1) return;
    for (const msg of conv.messages.slice(userIdx + 1)) {
      if (msg.role === 'assistant' && msg.status === 'error') {
        this.config.removeMessage(conversationId, msg.id);
      }
    }
  }

  /**
   * 派发消息给已注册的 agent(薄委托;派发编排已拆出 AgentDispatchCoordinator,P1-10)。
   * 由 sendMessage / IpcServer / TaskExecutor 调用。未接管时返回 handled:false 且
   * fallbackAllowed=true;run 已开始后失败返回 handled:false 且 fallbackAllowed=false,
   * 调用方不得通过旧管道重放本轮。contextKind 由入口硬编码,绝不从 LLM 自报。
   */
  public dispatchToAgent(
    conversationId: string,
    content: string,
    contextKind: 'ui' | 'headless' | 'im_inbound' | 'scheduler' = 'ui',
    /** 【M4-E】本次运行禁用的技能 id(配对对照的「不带技能」变体) */
    suppressedSkills: string[] = [],
    /** 从指定未完成 run 的完整 messages/tool_state 续跑;缺省 = 新 run */
    restoreRunId?: string,
  ): Promise<AgentDispatchResult> {
    return this.agentDispatch.dispatchToAgent(conversationId, content, contextKind, suppressedSkills, restoreRunId);
  }

  /**
   * 请求用户确认一次 confirm 级工具执行(薄委托;fail-safe 与超时口径在 ConfirmationCoordinator)。
   */
  private requestToolConfirmationForRun(
    conversationId: string,
    runId: string,
    toolName: string,
    prompt: string,
    timeoutMs = 120_000,
    onEvent?: (event: ToolConfirmationEvent) => void,
  ): Promise<boolean> {
    return this.confirmation.requestToolConfirmationForRun(conversationId, runId, toolName, prompt, timeoutMs, onEvent);
  }

  /** 渲染层确认回传入口；未知 requestId 一律拒绝(薄委托)。 */
  public resolveToolConfirmation(requestId: string, confirmed: boolean): boolean {
    return this.confirmation.resolveToolConfirmation(requestId, confirmed);
  }

  private rejectToolConfirmations(predicate: (pending: {
    runId: string
    conversationId: string
  }) => boolean): void {
    this.confirmation.rejectToolConfirmations(predicate);
  }

  /**
   * 请求用户确认执行计划(薄委托;fail-safe 设计在 ConfirmationCoordinator)。
   */
  private async requestPlanConfirmation(
    conversationId: string,
    instruction: string,
    steps: Array<{ order: number; description: string; status: string; params: Record<string, unknown> }>,
    timeoutMs = 60_000,
  ): Promise<boolean> {
    return this.confirmation.requestPlanConfirmation(conversationId, instruction, steps, timeoutMs);
  }

  /**
   * 渲染层确认回调入口(IpcServer 转发 chat:task:confirm)。
   * 未知 planId 一律拒绝 —— 不给"误确认"留口子(薄委托)。
   */
  public resolveTaskConfirmation(planId: string, confirmed: boolean): boolean {
    return this.confirmation.resolveTaskConfirmation(planId, confirmed);
  }

  /**
   * 【M1-E】是否走 agent tool loop。
   * 判定链(任一为否即回落旧管道):
   *   1. 已注册 agent
   *   2. 存在任一已启用且带 apiKey 的 LLM provider(否则 LlmClient 无从调用)
   *   3. 执行模式 ≠ 'safe'(safe = 纯对话,拦截所有执行类指令)
   *
   * 【v4.6】safe 现在不仅在 agent loop 处跳过，旧管道入口（sendMessage 的
   * 第 3 步）也直接 return —— 两处都堵，safe 才名副其实。
   */
  private shouldUseAgentLoop(): boolean {
    if (!this.registeredAgent) return false;
    try {
      const mode = this.getExecutionMode();
      if (mode === 'safe') return false;
    } catch (e) {
      this.log.warn('[ChatManager] shouldUseAgentLoop: 执行模式读取失败,按 craft 处理');
    }
    try {
      const providers = this.modelManager.getAllProviders?.() ?? [];
      const hasReady = providers.some(provider => isProviderReadyForRequest({
        provider: toLlmProviderType(provider.type),
        enabled: provider.enabled,
        apiKey: provider.apiKey,
        apiBaseUrl: provider.baseUrl,
      }));
      if (!hasReady) {
        this.log.debug('[ChatManager] shouldUseAgentLoop: 无可用 LLM provider,回落旧管道');
        return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 【v4.6 两档收敛】读取执行模式。
   * 单一真源仍是 ConfigStore 'execution.mode'（与 IpcServer 同一键），
   * 但取值收敛为 safe / craft：历史 'plan' 归一到 'craft'（行为不变），
   * 非法值也回落 'craft'。
   */
  public getExecutionMode(): 'safe' | 'craft' {
    try {
      const store = ConfigStore.getInstance();
      const raw = store.get('execution.mode') as string | undefined;
      if (raw === 'safe') return 'safe';
    } catch { /* 配置不可用则用默认值 */ }
    return 'craft';
  }

  /**
   * 订阅流式 chunk(由渲染进程通过 IPC 订阅)
   * 返回 Disposable 用于取消订阅
   */
  public subscribeStream(handler: (chunk: StreamChunk) => void): Disposable {
    this.streamHandlers.add(handler);
    return {
      dispose: () => {
        this.streamHandlers.delete(handler);
      },
    };
  }

  /** W4.6 内部:产生一个 stream chunk 并通知所有订阅者(供 Chat 流使用) */
  public _emitStreamChunk(chunk: Omit<StreamChunk, 'seq' | 'timestamp'>): void {
    this.streamSeq += 1;
    const fullChunk: StreamChunk = { ...chunk, seq: this.streamSeq, timestamp: Date.now() };
    for (const h of Array.from(this.streamHandlers)) {
      try {
        h(fullChunk);
      } catch (e) {
        this.log.error('[ChatManager] stream handler error', e);
      }
    }
  }
}
