/**
 * New World - 技能效用对照实验协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢 M4-E/M4-V 技能效用对照
 * 实验的接线边界 —— 变体执行（带/不带技能各跑一遍 agent）、试验会话生命周期、
 * 试验模型选择（沿用最后有效 provider / 回退最近更新可用 provider）、
 * 裁判配置解析与校准门禁（evaluateJudgeTrust → toJudgeGate → 门禁不放行
 * 裁判一次都不被调用）。依赖面只有三个惰性 getter：ChatConfig / ModelManager
 * 均在 ChatManager 构造后初始化，dispatchToAgent 须按 getter 读取；
 * 公共 API 形态与注释原样保留，ChatManager 的 runSkillUtilityTrial /
 * getJudgeTrust 保留为薄委托（IPC skills 域消费）。
 */
import type { ChatConfig } from './ChatConfig';
import type { ModelManager } from '../models/ModelManager';
import { runSkillTrial, type TrialExecutor, type TrialResult, type TrialTask, type TrialOptions } from '../learning/SkillTrial';
import { createPairwiseJudge } from '../learning/RunJudge';
import { evaluateJudgeTrust, toJudgeGate } from '../learning/JudgeTrust';
import { LlmConfigStore } from '../llm/LlmConfigStore';
import type { GradableRun } from '../learning/TaskGrader';
import type { AgentDispatchResult } from './ChatManager';

export interface SkillTrialDeps {
  getConfig: () => ChatConfig;
  getModelManager: () => ModelManager;
  /** ChatManager.dispatchToAgent —— 后置接线, 须按 getter 读取。 */
  dispatchToAgent: (
    conversationId: string,
    content: string,
    contextKind?: 'ui' | 'headless' | 'im_inbound' | 'scheduler',
    suppressedSkills?: string[],
  ) => Promise<AgentDispatchResult>;
}

export class SkillTrialCoordinator {
  private readonly deps: SkillTrialDeps;

  constructor(deps: SkillTrialDeps) {
    this.deps = deps;
  }

  /**
   * 【M4-E】跑一次技能效用对照实验的**单个变体**。
   *
   * 【为什么在主进程做】
   * 对照实验要真跑 agent(带/不带技能各一遍),而 agent 只在主进程里。
   * 渲染层只负责发起与展示。
   *
   * 【变体如何生效】
   * `suppressedSkills` 随 AgentContext 下传到工具层,`load_skill` 会拒绝该技能 ——
   * 这是「不带技能」变体唯一靠得住的做法:光把技能从提示词里摘掉不够,
   * 模型仍可能凭记忆用同样的做法。
   */
  private async runTrialVariant(
    conversationId: string,
    instruction: string,
    suppressedSkills: string[],
  ): Promise<GradableRun> {
    const content = instruction;
    this.deps.getConfig().addMessage(conversationId, {
      id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content,
      timestamp: Date.now(),
      status: 'sent',
    });

    const result = await this.deps.dispatchToAgent(conversationId, content, 'ui', suppressedSkills);
    const toolCalls = result.toolCalls ?? [];
    return {
      instruction,
      answer: result.content,
      toolsUsed: toolCalls.map(c => c.name),
      hadToolFailure: toolCalls.some(c => !c.ok),
      hadError: !result.handled,
      producedAnswer: !!result.content && result.content.length > 0,
    };
  }

  /**
   * 【M4-E】跑一次技能效用对照实验。
   *
   * 【成本提示】每个任务跑两遍 → token 翻倍。界面必须先告知用户。
   *
   * 【M4-V 裁判对照接线】此前这条路径**从不传 judge** —— 裁判层在生产上
   * 一次都没跑过(M4-N 只在单测里存在)。现在接上了,但**默认关闭**:
   *   - 用户显式开了 `enableJudge` 才请求裁判对照
   *   - 请求了还要过**校准门禁**(evaluateJudgeTrust):
   *     没归档过校准记录 / 任何一项指标不达标 → 裁判**不被调用**
   *   - 被拦下时,结果里会写明为什么(judgeStatus),不是静默没跑
   *
   * 【为什么裁判用「用户配置的模型」而不是写死的裁判模型】
   * 校准记录是**按模型**归档的 —— 换了模型,旧记录立刻失效(judge drift)。
   * 所以门禁查的就是用户当前实际在用的那个模型。
   */
  public async runSkillUtilityTrial(
    skillId: string,
    tasks: TrialTask[],
    opts: { enableJudge?: boolean; repeats?: number } = {},
  ): Promise<TrialResult> {
    const trialModel = this.resolveTrialModelSelection()

    /**
     * 【M4-AF】每次都开一个**新会话**。
     *
     * 之前整轮试验共用一个会话 —— 同任务的两个变体、以及重复跑的次数，
     * 会把上一轮的对话历史带进下一轮。模型能看到"刚才做过一遍"，
     * 结果就不再是独立样本（单次试验时看不出来，repeats>1 时直接毁掉重复的意义）。
     */
    const executor: TrialExecutor = async (task, o) => {
      const conv = this.deps.getConfig().createConversation({
        title: `技能验证:${skillId}`,
        ...trialModel,
      }).id;
      try {
        return await this.runTrialVariant(conv, task.instruction, o.suppressedSkills);
      } finally {
        try {
          this.deps.getConfig().deleteConversation(conv);
        } catch { /* 清理失败不影响结果 */ }
      }
    };

    const trialOpts: TrialOptions = {};
    // 【M4-AF】重复次数封顶 5 —— 成本是线性翻倍的，不能让一次误输入把额度烧光
    const repeats = Math.floor(Number(opts.repeats ?? 1));
    if (Number.isFinite(repeats) && repeats > 1) trialOpts.repeats = Math.min(5, repeats);
    if (opts.enableJudge) {
      const judgeCfg = this.resolveJudgeConfig();
      if (judgeCfg) {
        // 【门禁】只有门禁放行,才真的构造裁判并传下去
        const gate = toJudgeGate(evaluateJudgeTrust(judgeCfg.model));
        if (gate.trusted) {
          trialOpts.pairwiseJudge = createPairwiseJudge({ model: judgeCfg.model, provider: judgeCfg.provider });
        }
        trialOpts.pairwiseGate = gate;
      } else {
        // 没配模型 → 门禁无从查起,但**照样要把话说清楚**
        trialOpts.pairwiseGate = {
          trusted: false,
          reason: '没有可用的 LLM provider —— 无法构造裁判,也没有可查的校准记录',
        };
      }
    }
    return await runSkillTrial(skillId, tasks, executor, trialOpts);
  }

  /**
   * 对照实验会话必须有明确的 provider/model。
   *
   * 用户从技能页发起验证时，页面没有独立的模型选择器；此前新建会话只靠
   * ChatConfig 的 lastProviderId 兜底，首次使用或上次 provider 被删除/禁用时，
   * 两个变体都会因 "no LLM provider configured" 失败，实验却只能得到 0 差异。
   * 这里先沿用最后一次有效选择，失效时回退到最近更新的可用 provider；
   * “已启用但没有模型”的占位 provider 会被跳过，再失败就明确报错。
   */
  private resolveTrialModelSelection(): { providerId: string; modelId?: string } {
    const lastProviderId = this.deps.getConfig().getLastProvider();
    const lastProvider = lastProviderId
      ? this.deps.getModelManager().getProvider(lastProviderId)
      : undefined;
    const enabledProviders = this.deps.getModelManager().getEnabledProviders();
    const hasBoundModel = (candidate: typeof lastProvider): boolean => Boolean(
      candidate?.enabled
      && (
        (candidate.id === lastProviderId && this.deps.getConfig().getLastModel())
        || candidate.defaultModel
        || candidate.models?.some(model => !model.disabled)
      ),
    );
    const provider = hasBoundModel(lastProvider)
      ? lastProvider
      : enabledProviders
        .filter(hasBoundModel)
        .sort((a, b) => (b!.updatedAt ?? 0) - (a!.updatedAt ?? 0))[0];
    if (!provider) {
      if (enabledProviders.length > 0) {
        throw new Error('已启用的模型 provider 没有绑定模型，无法运行技能对照实验');
      }
      throw new Error('没有启用的模型 provider，无法运行技能对照实验');
    }

    const rememberedModel = provider.id === lastProviderId
      ? this.deps.getConfig().getLastModel()
      : null;
    const modelId = rememberedModel
      ?? provider.defaultModel
      ?? provider.models?.[0]?.id;
    return {
      providerId: provider.id,
      ...(modelId ? { modelId } : {}),
    };
  }

  /**
   * 解析"用哪个模型当裁判" —— 取用户当前**启用**的 provider。
   *
   * 【为什么取用户的 provider 而不是写死裁判模型】
   * 校准记录按模型归档:用户换模型 = 旧记录失效。
   * 写死模型会让门禁查一个跟实际调用不同的模型 → 放行形同虚设。
   */
  private resolveJudgeConfig(): { model: string; provider: any } | null {
    const active = LlmConfigStore.getInstance().getActive();
    if (!active) return null;
    const model = active.defaultModel;
    if (!model) return null;
    return { model, provider: active.provider };
  }

  /**
   * 【M4-V】查当前裁判能不能用 —— 界面用它来决定勾选框是否可勾。
   */
  public getJudgeTrust(): { trusted: boolean; model: string; reason: string; basis?: string } {
    const cfg = this.resolveJudgeConfig();
    if (!cfg) {
      return { trusted: false, model: '', reason: '没有启用任何 LLM provider —— 无法构造裁判' };
    }
    const verdict = evaluateJudgeTrust(cfg.model);
    return {
      trusted: verdict.trusted,
      model: verdict.model,
      reason: verdict.trusted ? (verdict.basis ?? '已通过校准门禁') : verdict.reasons.join('；'),
      basis: verdict.basis,
    };
  }
}
