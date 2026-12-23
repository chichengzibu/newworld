/**
 * New World - Agent 派发协调器
 *
 * 自 ChatManager 拆出(P1-10 代码结构拆分):收拢 agent 派发编排边界 ——
 * dispatchToAgent 全链(记忆/画像上下文组装、占位消息、事件中继订阅、运行指标、
 * token 记账、确认门桥接、checkpoint 恢复续跑、成品收集与消息收口、异常回落)
 * 与两个仅被派发链消费的窗口广播(broadcastUsage → chat:usage、
 * broadcastAgentEvent → agent:onEvent)。fail-safe 口径不变:run 已开始后
 * 失败返回 handled:false 且 fallbackAllowed=false,调用方不得经旧管道重放。
 * 日志口径不变(保留 [ChatManager] 前缀);公共 API 形态不变,ChatManager 的
 * dispatchToAgent 保留为薄委托(IPC / TaskExecutor / SkillTrialCoordinator 消费)。
 * 注:registeredAgent 改为入口快照读取(原实现在三处重读字段;注册仅发生于
 * 启动期,快照等价并消除派发中途被覆盖的竞态窗口)。
 */
import { BrowserWindow } from 'electron';
import type { LogManager } from '../core/LogManager';
import type { ChatConfig } from './ChatConfig';
import type { ModelManager } from '../models/ModelManager';
import { HistoryAssembler } from './HistoryAssembler';
import { HermesAdapter, RECALL_CHAT_MIN_SCORE } from '../hermes/HermesAdapter';
import { currentUserProfileSection } from '../hermes/UserProfile';
import { toLlmProviderConfig } from '../models/ModelProvider';
import { AgentRunMetrics, type AgentRunCostStatus, type AgentRunStart } from '../insight/AgentRunMetrics';
import { CostTracker } from '../insight/CostTracker';
import { type AgentRunEvent } from '../agent/AgentEventRelay';
import type { ProducedArtifact } from '../agent/tools/Tool';
import type { RunRecoveryCoordinator } from './RunRecoveryCoordinator';
import type { ToolConfirmationEvent } from './ConfirmationCoordinator';
import type { ChatMessage, MessageStatus } from './ChatTypes';
import type { AgentBrain } from '../contracts/types';

/** 事件中继最小面(AgentEventRelayBus 结构化兼容;测试可注入 fake) */
export interface AgentRunRelay {
  bindRun(runId: string, conversationId: string): void;
  subscribe(handler: (event: AgentRunEvent) => void): () => void;
  releaseRun(runId: string): void;
}

export interface AgentDispatchDeps {
  log: LogManager;
  getConfig: () => ChatConfig;
  getModelManager: () => ModelManager;
  /** ChatManager.registeredAgent —— 入口快照读取。 */
  getRegisteredAgent: () => AgentBrain | null;
  /** ChatManager 的 run checkpoint 恢复协调器实例(isRunLive/checkpoint 钩子/恢复标记)。 */
  recovery: RunRecoveryCoordinator;
  /** 与 ChatManager.stopGeneration / continueGeneration 共享的会话级中止句柄表。 */
  agentAborts: Map<string, Set<{ runId: string; abort: () => boolean }>>;
  /** 事件中继(生产接 AgentEventRelayBus 单例)。 */
  relay: AgentRunRelay;
  /** ChatManager.broadcastMessage —— chat:onMessage,簇外仍有大量调用方。 */
  broadcastMessage: (conversationId: string, message: ChatMessage) => void;
  /** ChatManager.requestToolConfirmationForRun(薄委托 → ConfirmationCoordinator)。 */
  requestToolConfirmationForRun: (
    conversationId: string,
    runId: string,
    toolName: string,
    prompt: string,
    timeoutMs: number,
    onEvent?: (event: ToolConfirmationEvent) => void,
  ) => Promise<boolean>;
  /** ChatManager.rejectToolConfirmations(薄委托 → ConfirmationCoordinator)。 */
  rejectToolConfirmations: (predicate: (pending: { runId: string; conversationId: string }) => boolean) => void;
}

export interface AgentDispatchResult {
  handled: boolean
  /**
   * False once an agent run has started. Callers must not replay the same user
   * turn through the legacy executor, because that can repeat tool side effects
   * or silently switch to a different provider.
   */
  fallbackAllowed?: boolean
  content?: string
  totalTokens?: number
  iterations?: number
  toolCalls?: Array<{ name: string; ok: boolean; durationMs: number; entity?: { kind: string; id: string } }>
  /**
   * 【M4-D】本次 run 实际应用过的技能 id。
   * 「技能被应用后有没有用」这个问题,前提是能说出哪些技能被应用了 ——
   * 由工具自己声明(LoadSkillTool 返回 appliedEntity),brain 汇总上抛。
   */
  appliedSkills?: string[]
  /** 助手占位消息 id(渲染层据此回填最终内容) */
  messageId?: string
  runId?: string
  reason?: string
}

export class AgentDispatchCoordinator {
  private readonly deps: AgentDispatchDeps;

  constructor(deps: AgentDispatchDeps) {
    this.deps = deps;
  }

  public async dispatchToAgent(
    conversationId: string,
    content: string,
    contextKind: 'ui' | 'headless' | 'im_inbound' | 'scheduler' = 'ui',
    /** 【M4-E】本次运行禁用的技能 id(配对对照的「不带技能」变体) */
    suppressedSkills: string[] = [],
    /** 从指定未完成 run 的完整 messages/tool_state 续跑；缺省 = 新 run */
    restoreRunId?: string,
  ): Promise<AgentDispatchResult> {
    const agent = this.deps.getRegisteredAgent();
    if (!agent) {
      this.deps.log.debug('[ChatManager] dispatchToAgent: 未注册 agent,跳过');
      return { handled: false, reason: 'no-agent' };
    }
    if (restoreRunId && this.deps.recovery.isRunLive(restoreRunId)) {
      this.deps.log.warn(`[ChatManager] 拒绝恢复活跃 run: ${restoreRunId}`);
      return { handled: false, reason: 'run-active' };
    }

    const conv = this.deps.getConfig().getConversation(conversationId);
    // 【inc-430】会话带回退标记时历史段按锚点切片(折叠轮次不进 LLM 上下文)
    const history = HistoryAssembler.buildHistory(
      HistoryAssembler.sliceForRewind(conv?.messages ?? [], conv?.rewindTo),
      '',
    );

    /**
     * 【M4-L】把会话选中的 provider 解析成 agent 可用的配置。
     *
     * 背景:用户自建的 provider 存在 **ModelManager**(设置 → 模型管理),
     * 而 agent 路径走 **LlmClient** —— 它只认 **LlmConfigStore**,
     * 且设置页**没有**后者的入口(`/settings/llm-config` 是孤岛路由)。
     * 两张表不同步 → agent 每次都拿不到 provider →
     * "no LLM provider configured" → 回落旧管道(每条消息先失败一次)。
     *
     * 这里按**会话**把用户选中的那个 provider 翻译成内联配置带下去,
     * 不写全局表(全局表按类型索引,同类型的多个用户 provider 会互相覆盖)。
     */
    const providerId = conv?.providerId ?? undefined;
    const modelId = conv?.modelId ?? undefined;
    const mp = providerId ? this.deps.getModelManager().getProvider(providerId) : undefined;
    const inlineProvider = mp ? toLlmProviderConfig(mp, modelId) : undefined;

    // 记忆上下文:HermesAdapter 按配置自动选路(无 embedding → 中文 bigram 关键词召回,
    // 有 embedding → 双路 RRF);召回失败不阻塞主链路,降级为空上下文。
    let memoryContext = '';
    try {
      const recalled = await HermesAdapter.getInstance().recall(content, { minScore: RECALL_CHAT_MIN_SCORE });
      if (Array.isArray(recalled) && recalled.length > 0) {
        memoryContext = recalled
          .slice(0, 5)
          .map(m => `- ${typeof m?.content === 'string' ? m.content : JSON.stringify(m)}`)
          .join('\n');
      }
    } catch (e) {
      this.deps.log.warn('[ChatManager] dispatchToAgent: 记忆召回失败,降级为空上下文');
    }

    // 用户画像: 从运行账本规则归纳的统计画像(无 LLM, 见 hermes/UserProfile);
    // 归纳失败降级为空, 不阻塞主链路(与记忆召回同一降级口径)。
    let userProfileContext = '';
    try {
      userProfileContext = currentUserProfileSection();
    } catch (e) {
      this.deps.log.warn('[ChatManager] dispatchToAgent: 用户画像归纳失败,降级为空');
    }

    // 执行过程占位消息 + 事件订阅(tool_call / tool_result 实时广播)
    const placeholderId = `assistant_agent_${Date.now()}`;
    const placeholder: ChatMessage = {
      id: placeholderId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
    };
    this.deps.getConfig().addMessage(conversationId, placeholder);
    this.deps.broadcastMessage(conversationId, placeholder);

    const traceId = `agent_${Date.now()}`;
    // 预先声明 runId 并绑定会话归属 —— brain 无状态(不持有 conversationId),
    // 事件归属由会话层在中继表登记,这是让 tool_call 可被渲染层消费的前提。
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.deps.relay.bindRun(runId, conversationId);
    let metricHandle: AgentRunStart | null = null
    try {
      metricHandle = AgentRunMetrics.getInstance().start({
        runId,
        source: contextKind,
        conversationId,
        messageId: placeholderId,
        provider: mp?.type,
        providerId,
        model: modelId,
      });
    } catch (e) {
      this.deps.log.warn('[ChatManager] Agent 运行指标启动失败(不阻塞任务)', e)
    }
    let sawRunAborted = false;
    let sawRunError = false;
    let approvalRequested = 0;
    let approvalApproved = 0;
    let approvalDenied = 0;
    let approvalTimedOut = 0;
    let metricCostUsd = 0;
    let metricCostStatus: AgentRunCostStatus = 'no-usage';
    const observedTools = new Map<string, { name: string; calls: number; failures: number }>();

    const checkpointDir = this.deps.recovery.getCheckpointDir();
    const restoredSnapshot = restoreRunId
      ? this.deps.recovery.getRestorableSnapshot(conversationId, restoreRunId)
      : null;
    if (restoreRunId && !restoredSnapshot) {
      this.deps.log.warn(`[ChatManager] checkpoint ${restoreRunId} 不可恢复，按新 run 处理`);
    }

    // 【P3】把 agent run 登记到会话的停止句柄表 —— 子任务由父 run 的 AbortSignal 级联中止。
    let agentAbortHandle: { runId: string; abort: () => boolean } | undefined;
    const brainAbort = (agent as { abortRun?: (id: string) => boolean }).abortRun;
    if (typeof brainAbort === 'function') {
      agentAbortHandle = {
        runId,
        abort: () => brainAbort.call(agent, runId),
      };
      let handles = this.deps.agentAborts.get(conversationId);
      if (!handles) {
        handles = new Set();
        this.deps.agentAborts.set(conversationId, handles);
      }
      handles.add(agentAbortHandle);
    }

    // 工具真实落盘的成品先攒在这里，最终写进消息 —— 事件是一次性的，消息才是可持久化的事实。
    const runArtifacts: ProducedArtifact[] = [];
    const unsubscribe = this.deps.relay.subscribe((ev) => {
      if (ev.conversationId !== conversationId) return;
      if (ev.runId === runId) {
        if (ev.type === 'run_aborted') sawRunAborted = true;
        if (ev.type === 'run_error') sawRunError = true;
        if (ev.type === 'tool_call') {
          const name = typeof ev.data.name === 'string' ? ev.data.name : ''
          if (name) {
            const current = observedTools.get(name) ?? { name, calls: 0, failures: 0 }
            current.calls += 1
            observedTools.set(name, current)
          }
        }
        if (ev.type === 'tool_result') {
          const arts = (ev.data as { artifacts?: ProducedArtifact[] })?.artifacts;
          if (Array.isArray(arts)) runArtifacts.push(...arts);
          const name = typeof ev.data.name === 'string' ? ev.data.name : ''
          if (name) {
            const isNew = !observedTools.has(name)
            const current = observedTools.get(name) ?? { name, calls: 0, failures: 0 }
            if (isNew) current.calls += 1
            if (ev.data.ok === false) current.failures += 1
            observedTools.set(name, current)
          }
        }
      }
      this.broadcastAgentEvent(conversationId, ev);
    });

    const finishMetric = (
      status: 'success' | 'failed' | 'cancelled',
      extra: {
        iterations?: number
        toolCalls?: Array<{ name: string; ok: boolean }>
        appliedSkills?: string[]
        errorCode?: string
        model?: string
        promptTokens?: number
        completionTokens?: number
        totalTokens?: number
      } = {},
    ): void => {
      if (!metricHandle) return
      const eventTools = [...observedTools.values()].flatMap((tool) =>
        Array.from({ length: tool.calls }, (_, index) => ({
          name: tool.name,
          ok: index >= tool.failures,
        })),
      )
      try {
        AgentRunMetrics.getInstance().finish(metricHandle, {
          status,
          iterations: extra.iterations ?? 0,
          toolCalls: extra.toolCalls ?? eventTools,
          approvalRequested,
          approvalApproved,
          approvalDenied,
          approvalTimedOut,
          promptTokens: extra.promptTokens ?? 0,
          completionTokens: extra.completionTokens ?? 0,
          totalTokens: extra.totalTokens ?? 0,
          costUsd: metricCostUsd,
          costStatus: metricCostStatus,
          appliedSkills: extra.appliedSkills ?? [],
          errorCode: extra.errorCode,
          model: extra.model,
        })
      } catch (e) {
        this.deps.log.warn('[ChatManager] Agent 运行指标写入失败(不阻塞任务)', e)
      }
    }
    let pendingMetricFinish: Parameters<typeof finishMetric> | null = null

    try {
      /**
       * 安全边界：Agent 的 confirm 级工具必须回到用户面前。
       * 此前 think() 未传该桥，ToolGate 在 UI 上下文只能 fail-safe 拒绝，
       * 导致所有写文件 / 浏览器写操作 / MCP 工具实际不可用。
       */
      const requestToolConfirmation = (toolName: string, prompt: string): Promise<boolean> =>
        this.deps.requestToolConfirmationForRun(
          conversationId,
          runId,
          toolName,
          prompt,
          120_000,
          (event) => {
            if (event === 'requested') approvalRequested += 1
            else if (event === 'approved') approvalApproved += 1
            else if (event === 'denied') approvalDenied += 1
            else approvalTimedOut += 1
          },
        )

      const decision = await agent.think({
        runId,
        conversationId,
        content,
        contextKind,
        history: history.map(m => ({ role: m.role, content: m.content })),
        ...(memoryContext ? { memoryContext } : {}),
        ...(userProfileContext ? { userProfileContext } : {}),
        // 【M4-L】把会话选中的 provider / model 带进 agent
        ...(inlineProvider ? { provider: inlineProvider.provider, config: inlineProvider } : {}),
        ...(modelId ? { model: modelId } : {}),
        // 【M4-E】配对对照:禁用的技能随 ctx 下传,由 load_skill 工具层拒绝
        ...(suppressedSkills.length > 0 ? { suppressedSkills } : {}),
        ...(checkpointDir ? { checkpoint: this.deps.recovery.createCheckpointHook(checkpointDir, runId) } : {}),
        ...(restoredSnapshot ? {
          restoreMessages: restoredSnapshot.messages,
          restoreIteration: restoredSnapshot.iteration,
          ...(restoredSnapshot.pendingToolGroup
            ? { restorePendingToolGroup: restoredSnapshot.pendingToolGroup }
            : {}),
        } : {}),
        requestToolConfirmation,
      } as never);

      const payload = (decision?.payload ?? {}) as {
        text?: string
        totalTokens?: number
        iterations?: number
        runId?: string
        toolCalls?: Array<{ name: string; ok: boolean; durationMs: number; entity?: { kind: string; id: string } }>
        /** 【M4-D】本次 run 实际应用过的技能 id */
        appliedSkills?: string[]
        /** 【M3-E】真实使用的 LLM 模型名(成本按它归集) */
        llmModel?: string
        /** 【M3-E】分项 token —— 此前只取 total,输入/输出混在一栏 */
        promptTokens?: number
        completionTokens?: number
        /** 【P2】思考 token —— 来自 provider 的 reasoning_tokens，不是估算值 */
        reasoningTokens?: number
        /** 【M4-H】来自兜底占位实现(未接入真实模型) */
        stub?: boolean
        /** 运行被明确的恢复安全边界终止，而不是生成了一个可展示的占位答复。 */
        failed?: boolean
        errorCode?: string
      };
      const text = payload.text ?? '';
      const totalTokens = payload.totalTokens ?? 0;
      const toolCalls = payload.toolCalls ?? [];

      /**
       * token 记账 —— run() 已吐出,此前在此处断链丢失。
       *
       * 【M3-E 修正两处记账失真】
       * ① model 此前恒为字面量 `'agent-loop'` —— 成本按**一个假模型名**归集,
       *    于是"哪个模型花了多少钱"根本查不出来(全部混在一栏)。
       *    现用载荷里的**真实模型名**(`llmModel`),取不到才回落。
       * ② inputTokens 此前塞的是 **totalTokens**,outputTokens 恒为 0 ——
       *    输入输出混在一栏,无法区分"提示词长"还是"回答长"。
       *    适配器本来就回传 promptTokens/completionTokens,此前被 brain 丢掉了,
       *    现已一路带上来。
       */
      if (totalTokens > 0) {
        try {
          const promptTokens = payload.promptTokens ?? 0;
          const completionTokens = payload.completionTokens ?? 0;
          // 分项缺失时(老 provider 不回传)按 total 兜底,不记成 0
          const inputTokens = promptTokens > 0 ? promptTokens : totalTokens;
          const outputTokens = completionTokens;
          const usageModel = payload.llmModel || 'agent-loop';
          const usage = CostTracker.getInstance().recordUsage({
            model: usageModel,
            inputTokens,
            outputTokens,
            conversationId,
          });
          metricCostUsd = usage.costUsd;
          metricCostStatus = CostTracker.getInstance().hasPricing(usageModel)
            ? 'known'
            : 'unpriced';

          // 【NW】把真实 usage 广播到渲染层,驱动生命体 Orb 的精确 token 遥测。
          // 与记账同源(同一份 payload),避免"账上一个数、界面另一个数"。
          this.broadcastUsage(conversationId, {
            promptTokens: inputTokens,
            completionTokens: outputTokens,
            totalTokens,
            reasoningTokens: payload.reasoningTokens,
            model: payload.llmModel || 'agent-loop',
            contextWindow: inlineProvider?.contextWindow
              ?? mp?.models?.find(model => model.id === modelId)?.contextWindow,
          });
        } catch (e) {
          this.deps.log.warn('[ChatManager] dispatchToAgent: token 记账失败', e);
          metricCostStatus = 'unavailable';
        }
      }

      /**
       * 【M4-H】占位回复要**在消息上留痕**,不能只靠正文里的一句话。
       *
       * 兜底实现的正文已经写明「未接入真实模型」,但如果它混在正常答复里,
       * 用户扫一眼很容易当成正常答复划过去。消息状态标成 'stub',
       * 让「这条是占位答复」成为**结构化事实**而不只是一段文字。
       */
      const msgStatus: MessageStatus = payload.failed === true
        ? 'error'
        : payload.stub === true ? 'stub' : 'sent';
      // 【P2】思考 token 落到消息本身 —— 这样刷新页面后 ThinkingBlock 的计数仍在,
      // 不依赖一次性 IPC 广播的到达时机。provider 没回传时干脆不带这个字段。
      const reasoningTokens = payload.reasoningTokens ?? 0;
      const finalUpdate: Partial<ChatMessage> = {
        content: text,
        status: msgStatus,
        ...(reasoningTokens > 0 ? { thinkingTokens: reasoningTokens } : {}),
        ...(runArtifacts.length > 0 ? { artifacts: runArtifacts } : {}),
      };
      this.deps.getConfig().updateMessage(conversationId, placeholderId, finalUpdate);
      this.deps.broadcastMessage(conversationId, { ...placeholder, ...finalUpdate });

      if (payload.failed) {
        this.deps.log.warn(
          `[ChatManager] [${traceId}] agent loop 被安全门禁终止: ` +
          `${payload.errorCode ?? 'unknown'}，${payload.iterations ?? 0} 轮，${toolCalls.length} 次工具调用`,
        );
      } else {
        this.deps.log.info(
          `[ChatManager] [${traceId}] agent loop 完成: ${payload.iterations ?? 0} 轮, ` +
          `${toolCalls.length} 次工具调用, ${totalTokens} tokens`,
        );
      }

      const metricStatus = sawRunAborted
        ? 'cancelled'
        : payload.failed === true || payload.stub === true || sawRunError
          ? 'failed'
          : 'success'
      pendingMetricFinish = [metricStatus, {
        iterations: payload.iterations ?? 0,
        toolCalls,
        appliedSkills: payload.appliedSkills ?? [],
        promptTokens: payload.promptTokens ?? (totalTokens > 0 ? totalTokens : 0),
        completionTokens: payload.completionTokens ?? 0,
        totalTokens,
        ...(payload.failed === true
          ? { errorCode: payload.errorCode ?? 'agent_fail_closed' }
          : payload.stub === true
            ? { errorCode: 'agent_stub' }
            : sawRunError
              ? { errorCode: 'agent_run_error' }
              : sawRunAborted
                ? { errorCode: 'agent_cancelled' }
                : {}),
        model: payload.llmModel,
      }]

      if (checkpointDir && restoredSnapshot && restoreRunId) {
        try {
          this.deps.recovery.markCheckpointResumed(
            checkpointDir,
            conversationId,
            restoreRunId,
            payload.runId ?? runId,
          );
        } catch (e) {
          this.deps.log.warn('[ChatManager] checkpoint 恢复完成标记写入失败', e);
        }
      }

      return {
        handled: true,
        content: text,
        messageId: placeholderId,
        runId: payload.runId,
        totalTokens,
        iterations: payload.iterations ?? 0,
        toolCalls,
        appliedSkills: payload.appliedSkills ?? [],
      };
    } catch (e) {
      this.deps.log.error('[ChatManager] dispatchToAgent 失败,交由调用方回落', e);
      pendingMetricFinish = ['failed', { errorCode: 'agent_exception' }]
      const content = `agent 执行失败:${(e as Error).message}`
      try {
        this.deps.getConfig().updateMessage(conversationId, placeholderId, {
          content,
          status: 'error',
        });
        this.deps.broadcastMessage(conversationId, {
          ...placeholder,
          content,
          status: 'error',
        });
      } catch { /* 回落消息失败不二次抛 */ }
      return {
        handled: false,
        fallbackAllowed: false,
        content,
        messageId: placeholderId,
        reason: (e as Error).message,
      };
    } finally {
      unsubscribe();
      this.deps.relay.releaseRun(runId);
      this.deps.rejectToolConfirmations((pending) => pending.runId === runId);
      if (pendingMetricFinish) finishMetric(...pendingMetricFinish);
      if (agentAbortHandle) this.deps.agentAborts.get(conversationId)?.delete(agentAbortHandle);
    }
  }

  /**
   * 【NW】真实 token usage 广播 → 渲染层生命体 Orb 精确遥测。
   * 载荷与 CostTracker 记账同源, 只推送给仍存活的窗口。
   */
  private broadcastUsage(conversationId: string, usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    /** provider 真实回传才有；缺失时渲染层不展示思考计数 */
    reasoningTokens?: number;
    model: string;
    /** 本次实际调用的上下文预算，供 UI 与后端裁剪口径保持一致 */
    contextWindow?: number;
  }): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('chat:usage', { conversationId, usage });
      }
    });
  }

  /** 把 agent 运行事件广播到渲染层(供工具调用可视化消费) */
  private broadcastAgentEvent(conversationId: string, event: AgentRunEvent): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('agent:onEvent', { conversationId, event });
      }
    });
  }
}
