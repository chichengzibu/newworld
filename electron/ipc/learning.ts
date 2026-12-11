/**
 * IPC 域：学习闭环（learning:*，10 个）
 *
 * 【承载】recordAcceptance / getAcceptance（用户接受度信号）、
 * get-stats / reset（学习统计）、save-skill-proposal /
 * get-pending-proposal / clear-pending-proposal（技能提案）、
 * revise-skill / skill-history / rollback-skill（技能自进化,SkillEvolver）。
 *
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 learningChannels(inc-121),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 *
 * 【两段物理位置】前 2 个曾夹在 skills 域旧位置附近，后 5 个在 Hermes 段。
 * 本轮把它们收拢到一处。
 *
 * 【口径】recordAcceptance 只在用户明确表达（重新生成 / 纠正词 / 认可词）时
 * 记信号，都没命中记 unknown —— 不猜。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { basename } from 'node:path'
import { SelfLearner } from '../learning/SelfLearner'
import { SkillEvolver } from '../skill/SkillEvolver'
import { SkillLoader } from '../skill/SkillLoader'
import { AcceptanceLog } from '../learning/AcceptanceLog'
import { learningChannels } from './channelRegistry'
import type { IpcContext } from './types'

const MAX_REVISION_ADDITIONS = 20
const MAX_REVISION_ADDITION_LENGTH = 2000
const MAX_REVISION_NOTE_LENGTH = 500

function trustedSkillFile(skillId: unknown): string | null {
  const id = String(skillId ?? '').trim()
  if (!id) return null
  const loader = SkillLoader.getInstance()
  const canonicalId = loader.resolveCanonicalSkillId(id)
  return canonicalId ? loader.getSkillFile(canonicalId) : null
}

function normalizedAdditions(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  if (value.length === 0 || value.length > MAX_REVISION_ADDITIONS) return null
  const additions = value.map((item) => String(item ?? '').trim()).filter(Boolean)
  if (additions.length === 0) return null
  if (additions.some((item) => item.length > MAX_REVISION_ADDITION_LENGTH)) return null
  return additions
}

export function registerLearningIpc(ctx: IpcContext): void {
    /**
     * 【M4-F】上报用户接受度信号。
     *
     * 用户对某条助手答复的反应:点了「重新生成」= 明确不要;下一条消息含
     * 纠正词 = 不满意;含认可词 = 满意;都没命中 = unknown(**不猜**)。
     */
    ipcMain.handle(learningChannels.recordAcceptance, async (_, payload: {
      conversationId: string; messageId: string; verdict: 'accepted' | 'rejected' | 'unknown'; reason?: string;
    }) => {
      try {
        const messageId = String(payload?.messageId ?? '').trim();
        if (!messageId) return { success: false, error: 'messageId 不能为空' };
        const verdict = payload?.verdict;
        if (verdict !== 'accepted' && verdict !== 'rejected' && verdict !== 'unknown') {
          return { success: false, error: 'verdict 必须是 accepted / rejected / unknown' };
        }
        AcceptanceLog.getInstance().recordVerdict(
          String(payload?.conversationId ?? ''),
          messageId,
          verdict,
          payload?.reason,
        );
        return { success: true };
      } catch (error) {
        ctx.log.error('learning:recordAcceptance 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 查接受度。
     *   给了 skillId → 该技能的汇总
     *   没给        → **全部技能的汇总**(界面要的是这个形态)
     */
    ipcMain.handle(learningChannels.getAcceptance, async (_, skillId?: string) => {
      try {
        const log = AcceptanceLog.getInstance();
        if (skillId) {
          return { success: true, data: log.skillAcceptance(skillId) };
        }
        // 汇总每个出现过的技能
        const ids = new Set<string>();
        for (const r of log.list()) for (const s of r.skills) ids.add(s);
        return { success: true, data: [...ids].map(id => log.skillAcceptance(id)) };
      } catch (error) {
        ctx.log.error('learning:getAcceptance 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== Hermes 学习统计 ==========

    ipcMain.handle(learningChannels.getStats, () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const stats = selfLearner.getStats();
        return { success: true, data: stats };
      } catch (error) {
        ctx.log.error('learning:get-stats 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(learningChannels.reset, () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        selfLearner.resetStats();
        ctx.log.info('学习统计已重置');
        return { success: true };
      } catch (error) {
        ctx.log.error('learning:reset 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== 技能提案管理 ==========

    ipcMain.handle(learningChannels.saveSkillProposal, (_, proposal: any) => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const result = selfLearner.saveSkillFromProposal(proposal);
        return { success: result.success, data: result };
      } catch (error) {
        ctx.log.error('learning:save-skill-proposal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(learningChannels.getPendingProposal, () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const proposal = selfLearner.getPendingProposal();
        return { success: true, data: proposal };
      } catch (error) {
        ctx.log.error('learning:get-pending-proposal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(learningChannels.clearPendingProposal, () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        selfLearner.clearPendingProposal();
        return { success: true };
      } catch (error) {
        ctx.log.error('learning:clear-pending-proposal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ---------- 技能自进化（SkillEvolver）----------
    // 【为什么要有这组 IPC】技能存下来后是固定的。用户在使用中发现"漏了一步"，
    // 此前只能重新生成一份新的（会丢掉所有累积修正）或手工改文件。
    // 这组接口提供正规的「增量修订 + 版本留存 + 回滚」路径。

    ipcMain.handle(
      learningChannels.reviseSkill,
      (_, args: { skillId: string; additions: string[]; note: string; source?: 'observation' | 'correction' }) => {
        try {
          const skillFile = trustedSkillFile(args?.skillId)
          if (!skillFile) return { success: false, error: '技能不存在或路径不可信' }
          const additions = normalizedAdditions(args?.additions)
          if (!additions) {
            return {
              success: false,
              error: `修订内容需为 1-${MAX_REVISION_ADDITIONS} 条，每条不超过 ${MAX_REVISION_ADDITION_LENGTH} 字`,
            }
          }
          const note = String(args?.note ?? '').trim()
          if (!note) return { success: false, error: '修订说明不能为空' }
          if (note.length > MAX_REVISION_NOTE_LENGTH) {
            return { success: false, error: `修订说明不能超过 ${MAX_REVISION_NOTE_LENGTH} 字` }
          }
          const result = SkillEvolver.getInstance().revise(
            skillFile,
            additions,
            note,
            args.source ?? 'correction',
          );
          if (result.ok) SkillLoader.getInstance().reloadSkills()
          return {
            success: result.ok,
            data: result.ok
              ? {
                  revision: result.revision,
                  historyId: result.historyFile ? basename(result.historyFile) : undefined,
                }
              : undefined,
            error: result.error,
          };
        } catch (error) {
          ctx.log.error('learning:revise-skill 失败', error);
          return { success: false, error: String(error) };
        }
      },
    );

    ipcMain.handle(learningChannels.skillHistory, (_, skillId: string) => {
      try {
        const skillFile = trustedSkillFile(skillId)
        if (!skillFile) return { success: false, error: '技能不存在或路径不可信' }
        const history = SkillEvolver.getInstance().listHistory(skillFile).map((entry) => ({
          id: basename(entry.file),
          revision: entry.revision,
          at: entry.at,
        }))
        return { success: true, data: history };
      } catch (error) {
        ctx.log.error('learning:skill-history 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(
      learningChannels.rollbackSkill,
      (_, args: { skillId: string; historyId: string }) => {
        try {
          const skillFile = trustedSkillFile(args?.skillId)
          if (!skillFile) return { success: false, error: '技能不存在或路径不可信' }
          const historyId = String(args?.historyId ?? '').trim()
          if (!/^rev-\d+-\d+\.md$/.test(historyId)) {
            return { success: false, error: '历史版本标识无效' }
          }
          const target = SkillEvolver.getInstance()
            .listHistory(skillFile)
            .find((entry) => basename(entry.file) === historyId)
          if (!target) return { success: false, error: '历史版本不存在' }
          const result = SkillEvolver.getInstance().rollback(skillFile, target.file);
          if (result.ok) SkillLoader.getInstance().reloadSkills()
          return {
            success: result.ok,
            data: result.ok ? { revision: result.revision } : undefined,
            error: result.error,
          };
        } catch (error) {
          ctx.log.error('learning:rollback-skill 失败', error);
          return { success: false, error: String(error) };
        }
      },
    );
}
