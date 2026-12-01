/**
 * IPC 域：学习闭环（learning:*，7 个）
 *
 * 【承载】recordAcceptance / getAcceptance（用户接受度信号）、
 * get-stats / reset（学习统计）、save-skill-proposal /
 * get-pending-proposal / clear-pending-proposal（技能提案）。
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
import { SelfLearner } from '../learning/SelfLearner'
import { AcceptanceLog } from '../learning/AcceptanceLog'
import { SkillEvolver } from '../skill/SkillEvolver'
import type { IpcContext } from './types'

export function registerLearningIpc(ctx: IpcContext): void {
    /**
     * 【M4-F】上报用户接受度信号。
     *
     * 用户对某条助手答复的反应:点了「重新生成」= 明确不要;下一条消息含
     * 纠正词 = 不满意;含认可词 = 满意;都没命中 = unknown(**不猜**)。
     */
    ipcMain.handle('learning:recordAcceptance', async (_, payload: {
      conversationId: string; messageId: string; verdict: 'accepted' | 'rejected' | 'unknown'; reason?: string;
    }) => {
      try {
        const { AcceptanceLog } = await import('../learning/AcceptanceLog');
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
    ipcMain.handle('learning:getAcceptance', async (_, skillId?: string) => {
      try {
        const { AcceptanceLog } = await import('../learning/AcceptanceLog');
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
    
    ipcMain.handle('learning:get-stats', () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const stats = selfLearner.getStats();
        return { success: true, data: stats };
      } catch (error) {
        ctx.log.error('learning:get-stats 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('learning:reset', () => {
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
    
    ipcMain.handle('learning:save-skill-proposal', (_, proposal: any) => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const result = selfLearner.saveSkillFromProposal(proposal);
        return { success: result.success, data: result };
      } catch (error) {
        ctx.log.error('learning:save-skill-proposal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('learning:get-pending-proposal', () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const proposal = selfLearner.getPendingProposal();
        return { success: true, data: proposal };
      } catch (error) {
        ctx.log.error('learning:get-pending-proposal 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('learning:clear-pending-proposal', () => {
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
      'learning:revise-skill',
      (_, args: { skillFile: string; additions: string[]; note: string; source?: 'observation' | 'correction' }) => {
        try {
          const result = SkillEvolver.getInstance().revise(
            args.skillFile,
            args.additions,
            args.note,
            args.source ?? 'correction',
          );
          return { success: result.ok, data: result, error: result.error };
        } catch (error) {
          ctx.log.error('learning:revise-skill 失败', error);
          return { success: false, error: String(error) };
        }
      },
    );

    ipcMain.handle('learning:skill-history', (_, skillFile: string) => {
      try {
        return { success: true, data: SkillEvolver.getInstance().listHistory(skillFile) };
      } catch (error) {
        ctx.log.error('learning:skill-history 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(
      'learning:rollback-skill',
      (_, args: { skillFile: string; historyFile: string }) => {
        try {
          const result = SkillEvolver.getInstance().rollback(args.skillFile, args.historyFile);
          return { success: result.ok, data: result, error: result.error };
        } catch (error) {
          ctx.log.error('learning:rollback-skill 失败', error);
          return { success: false, error: String(error) };
        }
      },
    );
}
