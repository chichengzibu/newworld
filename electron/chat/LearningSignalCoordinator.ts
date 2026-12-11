/**
 * New World - 学习信号协调器
 *
 * 自 ChatManager 拆出（P1-10 代码结构拆分）：收拢学习信号写入边界 ——
 * LLM 记忆提炼（M4.9）、技能落盘反哺记忆（自进化闭环反向回路）、agent loop
 * 轨迹观察与工具级效果反馈（M4-B）、技能级效用信号（M4-D）与任务类别归一。
 * 依赖只有日志；单例依赖（MemoryDistiller / HermesAdapter / SelfLearner /
 * SkillEffectivenessTracker）均在调用时现取，日志口径与降级语义原样保留
 * （任何失败只记日志，不阻塞 chat 主流程）。
 */
import { createHash } from 'node:crypto';
import type { LogManager } from '../core/LogManager';
import { HermesAdapter } from '../hermes/HermesAdapter';
import { MemoryDistiller, type DistilledMemory } from '../hermes/MemoryDistiller';
import { SelfLearner } from '../learning/SelfLearner';
import { SkillEffectivenessTracker } from '../learning/SkillEffectivenessTracker';
import { classifyFailure } from '../learning/FailureClassifier';
import { normalizeTaskCategory } from '../learning/TaskCategory';
import type { AgentDispatchResult } from './ChatManager';

export interface LearningSignalDeps {
  log: LogManager;
}

export class LearningSignalCoordinator {
  private readonly log: LogManager;

  constructor(deps: LearningSignalDeps) {
    this.log = deps.log;
  }

  /**
   * LLM 提炼记忆（M4.9）。
   *
   * 与正则门控的区别：让模型判断"这段对话有没有值得长期记住的用户信息"，
   * 并产出结构化结论。任何失败（无模型/超时/解析失败）都返回 []，
   * 由调用方降级到原正则路径 —— 记忆功能不会因为没配模型就整体失效。
   */
  async distillMemories(userText: string, assistantText: string): Promise<DistilledMemory[]> {
    try {
      return await MemoryDistiller.getInstance().distill(userText, assistantText);
    } catch (e) {
      this.log.warn('[ChatManager] 记忆提炼异常，降级为正则门控', e);
      return [];
    }
  }

  /**
   * 技能落盘后反哺记忆（自进化闭环的反向回路）。
   *
   * SelfLearner 写完 SKILL.md 即结束，记忆库原本完全不知道；
   * 下次遇到同类任务召回不到"我以前把这事固化成技能了"。
   * 这里写一条 procedure 记忆补上这条回路。失败不影响技能保存。
   */
  async recordSkillToMemory(proposal: { name: string; description: string; triggerCondition: string; keywords: string[] }): Promise<void> {
    try {
      const d = MemoryDistiller.getInstance().buildSkillMemory(proposal);
      const idHash = createHash('sha256').update(`skill|${proposal.name}|${d.content}`).digest('hex').slice(0, 16);
      await HermesAdapter.getInstance().store({
        id: `skill-${idHash}`,
        content: d.content,
        score: d.importance,
        createdAt: Date.now(),
      });
      this.log.info('[ChatManager] 技能已反哺记忆库', { skill: proposal.name });
    } catch (e) {
      this.log.warn('[ChatManager] 技能反哺记忆失败（不影响技能保存）', e);
    }
  }

  /**
   * 【M4-B】记录 agent loop 的一次执行:轨迹观察 + 效果反馈。
   *
   * 调研依据:「按整条轨迹评分,而非只看最终答案」——
   * 经由失败的工具调用得到的正确答案,是潜伏的生产事故。
   * 因此这里同时记录:
   *   - 轨迹(工具调用序列 + 每步成败)
   *   - 最终结果
   *   - 失败诊断(首个失败步骤 + 分类)
   * 并把每次工具调用写进 SkillEffectivenessTracker —— 它此前零调用方,
   * 意味着"技能被调用后效果如何"这个闭环信号从未被采集。
   */
  /**
   * 【M4-D】任务类别归一 —— 与 SelfLearner 共用同一实现(TaskCategory.ts)。
   * 两边规则必须一致,否则对比组会漏记录。
   */
  normalizeTaskCategory(instruction: string): string {
    return normalizeTaskCategory(instruction);
  }

  recordAgentOutcome(
    conversationId: string,
    instruction: string,
    result: AgentDispatchResult,
  ): void {
    const toolCalls = result.toolCalls ?? [];
    const failed = toolCalls.find(c => !c.ok);
    const outcome: 'ok' | 'fail' | 'partial' = failed
      ? (toolCalls.some(c => c.ok) ? 'partial' : 'fail')
      : 'ok';

    try {
      // ① 轨迹观察
      const failure = failed
        ? {
            stepIndex: toolCalls.indexOf(failed),
            ...classifyFailure(failed.name),
          }
        : undefined;

      SelfLearner.getInstance().observeExecution(
        instruction,
        toolCalls.map(c => ({ name: c.name, ok: c.ok, durationMs: c.durationMs })),
        outcome,
        {
          trajectoryId: result.runId,
          toolsUsed: toolCalls.map(c => c.name),
          source: 'agent_loop',
          ...(failure ? { failure } : {}),
        },
      );

      // ② 效果反馈:每个工具调用一条记录 → tracker 才有数据可统计
      //    unitType='tool' —— 这是【工具级】信号,不是技能级效用。
      const tracker = SkillEffectivenessTracker.getInstance();
      for (const c of toolCalls) {
        tracker.record({
          skillName: c.name,
          unitType: 'tool',
          ts: Date.now(),
          durationMs: c.durationMs,
          success: c.ok,
          conversationId,
        });
      }

      /**
       * 【M4-D】③ 技能级效用信号 —— 「技能 S 被应用了,这次运行成功没」。
       *
       * 这是"这个技能到底有没有用"这个问题能被回答的**前提**:
       * 没有"哪些技能被应用"的记录,就只剩"工具调用的成败",无从谈技能的效用。
       *
       * 【category 是关键】记下归一化后的任务类别,才能做
       * 「同类别任务下:带该技能 vs 不带该技能」的对比 ——
       * 只看绝对成功率会把"任务本身难"误判成"技能没用"。
       */
      const appliedSkills = result.appliedSkills ?? [];
      if (appliedSkills.length > 0) {
        const category = this.normalizeTaskCategory(instruction);
        for (const skillId of appliedSkills) {
          tracker.record({
            skillName: skillId,
            unitType: 'skill',
            ts: Date.now(),
            durationMs: 0,
            success: outcome === 'ok',
            conversationId,
            category,
          });
        }
      }
    } catch (e) {
      // 记录失败不得影响主流程
      this.log.warn('[ChatManager] recordAgentOutcome 失败(不阻塞)', e);
    }
  }
}
