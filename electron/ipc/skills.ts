/**
 * IPC 域：技能管理（skills:*，31 个请求 channel，inc-135 起收拢到 ./channelRegistry）
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 这是拆分中最大的单域 —— 但依赖很干净：只碰 SkillLoader / SkillHub /
 * SkillEffectivenessTracker / CostTracker / ChatManager 五个单例，
 * 无方法级共享状态。
 *
 * 【为什么原来散在 4 处】历史上分批追加（hub 系列、trial/judge 系列、
 * custom-dir 系列、merge 系列、clawhub 系列），每次追加都插在"最不碍事"
 * 的位置，久而久之就散开了。本文件把它们收拢到一处。
 *
 * 【注意】learning:* 与 insight:* 虽然物理上夹在中间，但属于各自领域，
 * 未纳入本文件 —— 搬错会让那两个域失去归属。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 skillsChannels(inc-135),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { SkillLoader } from '../skill/SkillLoader'
import { SkillEffectivenessTracker } from '../learning/SkillEffectivenessTracker'
import { ClawHubRegistry } from '../skill/ClawHubRegistry'
import { ModelManager } from '../models/ModelManager'
import { SelfLearner } from '../learning/SelfLearner'
import { ChatManager } from '../chat/ChatManager'
import { SkillHub } from '../skill/SkillHub'
import { requiredPairsForPower } from '../learning/TrialStatistics'
import { skillsChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerSkillsIpc(ctx: IpcContext): void {
    // ========== 技能管理 ==========
    ipcMain.handle(skillsChannels.list, async () => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const skills = skillLoader.getAllSkills();
        /**
         * 【M4-D】用【真实数据】覆盖技能卡上的使用统计。
         *
         * 此前 `usageCount` / `successRate` 来自 SkillLoader 的技能状态,
         * 而写这两个字段的 `recordSkillUsage()` **全仓零调用方** ——
         * 于是技能卡永远显示「0 次使用 / 100% 成功率」,
         * 那不是"还没数据",那是**编造的**。
         *
         * 现改为从 SkillEffectivenessTracker 取真实的应用记录:
         *   usageCount  = 该技能被应用的次数
         *   successRate = 应用时运行的成功率(无数据时为 null,UI 显示 "—")
         */
        const tracker = SkillEffectivenessTracker.getInstance();
        const enriched = skills.map((s: any) => {
          const stat = tracker.getSkillUsage(s.id);
          return {
            ...s,
            usageCount: stat?.runs ?? 0,
            successRate: stat?.successRate ?? null,
          };
        });
        return { success: true, data: enriched };
      } catch (error) {
        ctx.log.error('skills:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-E】跑一次技能效用对照实验。
     *
     * 【成本必须先告知用户】每个任务跑两遍(带/不带技能)→ token 翻倍。
     * 界面在调用前会先说明。
     */
    ipcMain.handle(skillsChannels.runUtilityTrial, async (_, payload: { skillId: string; tasks: Array<{ id: string; instruction: string; expectation?: any }>; enableJudge?: boolean; repeats?: number }) => {
      try {
        const skillId = String(payload?.skillId ?? '').trim();
        if (!skillId) return { success: false, error: '技能 id 不能为空' };
        const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
        if (tasks.length === 0) return { success: false, error: '至少要有一个任务' };
        const result = await ChatManager.getInstance().runSkillUtilityTrial(
          skillId,
          tasks as any,
          {
            // 【M4-V】裁判对照默认关(D7);用户显式开了才请求,且仍要过校准门禁
            enableJudge: payload?.enableJudge === true,
            // 【M4-AF】重复次数(默认 1;主进程还会封顶到 5)
            repeats: Number(payload?.repeats) || 1,
          },
        );
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('skills:runUtilityTrial 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-X】开源技能库 —— 搜索 / 推荐 / 下载安装。
     *
     * 【为什么要有它】
     * 此前**没有一条能用的路**:原有 ClawHubManager 是本地模拟市场(「下载」按钮是 stub,
     * 且其 4 个页签与后端已于 M4-X 删除),
     * ClawHubRegistry 指向 example.com 占位符。技能要么用户手工导入,
     * 要么没有 —— "联网自动去开源技能库寻找"这条需求是空的。
     *
     * 【离线也能用】索引落盘缓存 → 搜索/推荐是**纯本地**过滤,断网照常;
     * 只有"下载安装"需要网络。
     */
    ipcMain.handle(skillsChannels.hubSearch, async (_, payload: { q?: string; sourceId?: string; category?: string; limit?: number; excludeInstalled?: boolean }) => {
      try {
        const hub = SkillHub.getInstance();
        // 索引过期就在后台悄悄刷一次 —— 本次先用缓存返回,不让用户等网络
        if (hub.isStale()) void hub.refresh().catch(() => { /* 刷不到就用缓存 */ });
        return { success: true, data: hub.search({
          q: payload?.q,
          sourceId: payload?.sourceId,
          category: payload?.category,
          excludeInstalled: payload?.excludeInstalled,
          limit: payload?.limit,
        }) };
      } catch (error) {
        ctx.log.error('skills:hub:search 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.hubRecommend, async (_, payload: { limit?: number }) => {
      try {
        const hub = SkillHub.getInstance();
        if (hub.isStale()) void hub.refresh().catch(() => { /* 刷不到就用缓存 */ });
        const cached = hub.getCached();
        return {
          success: true,
          data: {
            items: hub.recommend({ limit: payload?.limit }),
            // 索引状态 —— 界面上要如实说"这是缓存/离线",别让用户以为是实时结果
            index: cached ? {
              fetchedAt: cached.fetchedAt,
              count: cached.entries.length,
              sources: cached.sources,
            } : null,
          },
        };
      } catch (error) {
        ctx.log.error('skills:hub:recommend 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.hubRefresh, async () => {
      try {
        const index = await SkillHub.getInstance().refresh();
        return { success: true, data: { fetchedAt: index.fetchedAt, count: index.entries.length, sources: index.sources } };
      } catch (error) {
        ctx.log.error('skills:hub:refresh 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-AD】自定义源管理。
     *
     * 【为什么要有】内置只有两个源。用户想加自己项目/社区的技能库时，
     * 之前只能改代码。现在存配置 + 校验 + 增删，重启后仍在。
     */
    ipcMain.handle(skillsChannels.hubSourcesList, async () => {
      try {
        return { success: true, data: SkillHub.getInstance().listSources() };
      } catch (error) {
        ctx.log.error('skills:hub:sources:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.hubSourcesAdd, async (_, payload: { name?: string; repo?: string; branch?: string; indexUrl?: string; kind?: string }) => {
      try {
        const res = SkillHub.getInstance().addExtraSource({
          name: payload?.name,
          repo: payload?.repo,
          branch: payload?.branch,
          indexUrl: payload?.indexUrl,
          kind: payload?.kind === 'anthropic-marketplace' ? 'anthropic-marketplace' : 'shelf-index',
        });
        if (!res.ok) return { success: false, error: res.error ?? '添加失败' };
        return { success: true, data: SkillHub.getInstance().listSources() };
      } catch (error) {
        ctx.log.error('skills:hub:sources:add 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.hubSourcesRemove, async (_, payload: { id: string }) => {
      try {
        const res = SkillHub.getInstance().removeExtraSource(String(payload?.id ?? ''));
        if (!res.ok) return { success: false, error: res.error ?? '删除失败' };
        return { success: true, data: SkillHub.getInstance().listSources() };
      } catch (error) {
        ctx.log.error('skills:hub:sources:remove 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-AC】安装前预览：列出包内文件，标出可执行脚本。
     *
     * 用户授权了「装完整包」，但授权不等于闭眼装 ——
     * 装之前让他看见"会进来哪些 .py/.sh"，成本几乎为零。
     *
     * 【inc-415】追加 SKILL.md 内容扫描(security)与来源信任级别(official/sourceName),
     * 渲染层确认门据此做信任披露;信封形状只增不改,旧渲染层不受影响。
     */
    ipcMain.handle(skillsChannels.hubPreview, async (_, payload: { id: string }) => {
      try {
        const hub = SkillHub.getInstance();
        const entry = hub.getCached()?.entries.find(e => e.id === payload?.id);
        if (!entry) return { success: false, error: '索引里找不到该技能(请先刷新索引)' };
        const res = await hub.previewInstall(entry);
        if (!res.ok) return { success: false, error: res.error ?? '预览失败' };
        // inc-415:透传内容扫描与来源信任元数据,确认门(useSkillHub)据此披露
        return {
          success: true,
          data: {
            files: res.files ?? [],
            executables: res.executables ?? [],
            security: res.security ?? null,
            official: res.official ?? false,
            sourceName: res.sourceName ?? '',
          },
        };
      } catch (error) {
        ctx.log.error('skills:hub:preview 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.hubInstall, async (_, payload: { id: string }) => {
      try {
        const hub = SkillHub.getInstance();
        const entry = hub.getCached()?.entries.find(e => e.id === payload?.id);
        if (!entry) return { success: false, error: '索引里找不到该技能(请先刷新索引)' };
        const res = await hub.install(entry);
        if (!res.ok) return { success: false, error: res.error ?? '安装失败' };
        // 装完立刻重扫 —— 否则用户得手动刷新才看得到新技能
        SkillLoader.getInstance().reloadSkills();
        const skills = SkillLoader.getInstance().getAllSkills();
        return { success: true, data: { skillId: res.skillId, skills } };
      } catch (error) {
        ctx.log.error('skills:hub:install 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-AG】开跑前的样本量指引 —— 动态算，不写死数字。
     *
     * 用户写任务时就能看到"要检出多大的差异、大概需要多少个任务"，
     * 而不是跑完才发现"样本不足"。数字来自 `requiredPairsForPower`
     * （配对二值的标准功效公式），与测试里的算法是同一个。
     */
    ipcMain.handle(skillsChannels.trialGuidance, async () => {
      try {
        const effects = [0.5, 0.3, 0.2];
        return {
          success: true,
          data: {
            // 6 = McNemar 精确检验的硬下限：5 个配对即使全对全错也只有 p=0.0625
            minTasks: 6,
            byEffect: effects.map(d => ({ delta: d, pairs: requiredPairsForPower(d) })),
          },
        };
      } catch (error) {
        ctx.log.error('skills:trialGuidance 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.judgeTrust, async () => {
      try {
        return { success: true, data: ChatManager.getInstance().getJudgeTrust() };
      } catch (error) {
        ctx.log.error('skills:judgeTrust 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.getEffectiveness, async () => {
      try {
        const tracker = SkillEffectivenessTracker.getInstance();
        return { success: true, data: tracker.listAllVerdicts() };
      } catch (error) {
        ctx.log.error('skills:getEffectiveness 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 【M4-D】技能的边际效用 —— 同类别任务下,带它 vs 不带它的成功率差。
     *
     * 这是「这个技能到底有没有用」目前能给出的最强信号。
     * 【口径】观察性对比,非受控实验(详见 SkillEffectivenessTracker.getMarginalUtility)。
     */
    ipcMain.handle(skillsChannels.getUtility, async () => {
      try {
        const tracker = SkillEffectivenessTracker.getInstance();
        return { success: true, data: tracker.listAllUtilities() };
      } catch (error) {
        ctx.log.error('skills:getUtility 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ══════════ 【M3-D】技能目录管理 ══════════
    // 这 6 个通道在 preload 里**早就声明了**,但主进程从没有实现、渲染层也从没调用 ——
    // 典型的"能力只有一张嘴":真调了会得到 "No handler registered"。
    // 现补齐实现(用户自定义技能目录的增删查 + 技能删除 + 存储信息)。

    ipcMain.handle(skillsChannels.addCustomDir, async (_, dirPath: string) => {
      try {
        const loader = SkillLoader.getInstance();
        const r = loader.addExtraDir(dirPath);
        return { success: r.ok, data: r.dirs, error: r.error };
      } catch (error) {
        ctx.log.error('skills:addCustomDir 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.removeCustomDir, async (_, dirPath: string) => {
      try {
        const loader = SkillLoader.getInstance();
        const r = loader.removeExtraDir(dirPath);
        return { success: true, data: r.dirs };
      } catch (error) {
        ctx.log.error('skills:removeCustomDir 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.getCustomDirs, async () => {
      try {
        const loader = SkillLoader.getInstance();
        return { success: true, data: loader.getExtraDirs() };
      } catch (error) {
        ctx.log.error('skills:getCustomDirs 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.getDirectoryPreview, async (_, dirPath: string) => {
      try {
        const loader = SkillLoader.getInstance();
        return { success: true, data: loader.previewDirectory(dirPath) };
      } catch (error) {
        ctx.log.error('skills:getDirectoryPreview 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.getStorageInfo, async () => {
      try {
        const loader = SkillLoader.getInstance();
        return { success: true, data: loader.getStorageInfo() };
      } catch (error) {
        ctx.log.error('skills:getStorageInfo 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.remove, async (_, skillId: string) => {
      try {
        const loader = SkillLoader.getInstance();
        const r = loader.removeSkill(skillId);
        return { success: r.ok, data: r, error: r.error };
      } catch (error) {
        ctx.log.error('skills:remove 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.toggle, async (_, skillId: string, enabled: boolean) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const success = skillLoader.toggleSkill(skillId, enabled);
        return { success };
      } catch (error) {
        ctx.log.error('skills:toggle 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // 【inc-83】高风险技能允许/撤销 —— 被安全扫描标记高危的技能默认门控,
    // 用户在技能面板显式允许后才进入 agent 可用清单。
    ipcMain.handle(skillsChannels.setSecurityApproval, async (_, skillId: string, approved: boolean) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const r = skillLoader.setSecurityApproval(skillId, approved === true);
        return { success: r.ok, data: r.ok, error: r.error };
      } catch (error) {
        ctx.log.error('skills:setSecurityApproval 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.reload, async () => {
      try {
        const skillLoader = SkillLoader.getInstance();
        skillLoader.reloadSkills();
        const skills = skillLoader.getAllSkills();
        return { success: true, data: skills };
      } catch (error) {
        ctx.log.error('skills:reload 失败', error);
        return { success: false, error: String(error) };
      }
    });

  ipcMain.handle(skillsChannels.importFile, async (_, filePath: string) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const result = await skillLoader.importSkillFromFile(filePath);
        // 导入成功后返回最新的技能列表
        const skills = skillLoader.getAllSkills();
        return { success: result.success, error: result.error, skillId: result.skillId, data: skills };
      } catch (error) {
        ctx.log.error('skills:importFile 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.importUrl, async (_, url: string) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const result = await skillLoader.importSkillFromUrl(url);
        // 导入成功后返回最新的技能列表
        const skills = skillLoader.getAllSkills();
        return { success: result.success, error: result.error, skillId: result.skillId, data: skills };
      } catch (error) {
        ctx.log.error('skills:importUrl 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.importZip, async (_, zipPath: string) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const result = await skillLoader.importSkillFromZip(zipPath);
        const skills = skillLoader.getAllSkills();
        return { success: result.success, error: result.error, skillId: result.skillId, data: skills };
      } catch (error) {
        ctx.log.error('skills:importZip 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.importFolder, async (_, folderPath: string) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const result = await skillLoader.importSkillFromFolder(folderPath);
        const skills = skillLoader.getAllSkills();
        return { success: result.success, error: result.error, skillId: result.skillId, data: skills };
      } catch (error) {
        ctx.log.error('skills:importFolder 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ========== 技能去重合并 ==========

    ipcMain.handle(skillsChannels.mergeCandidates, async () => {
      try {
        const selfLearner = SelfLearner.getInstance();
        const skillLoader = SkillLoader.getInstance();
        const modelManager = ModelManager.getInstance();

        const skills = skillLoader.getAllSkills();

        if (skills.length < 2) {
          return { success: true, data: [] };
        }

        const enabledProviders = modelManager.getEnabledProviders();
        const hasModel = enabledProviders.length > 0 && (enabledProviders[0].defaultModel || enabledProviders[0].models.length > 0);

        const candidates: Array<{ skillId1: string; skillName1: string; skillId2: string; skillName2: string; similarity: number }> = [];

        // 两两比较，找出相似的技能对
        for (let i = 0; i < skills.length; i++) {
          for (let j = i + 1; j < skills.length; j++) {
            const skill1 = skills[i];
            const skill2 = skills[j];

            let similarity = 0;
            if (hasModel) {
              try {
                similarity = await selfLearner.checkSkillSimilarity(
                  skill1.name,
                  skill1.description,
                  skill2.name,
                  skill2.description
                );
              } catch (modelError) {
                ctx.log.warn('技能相似度模型比较失败，使用关键词相似度', modelError);
                // 降级方案：简单的关键词相似度
                const keywords1 = new Set(skill1.triggerKeywords.map(k => k.toLowerCase()));
                const keywords2 = new Set(skill2.triggerKeywords.map(k => k.toLowerCase()));
                const intersection = [...keywords1].filter(x => keywords2.has(x));
                const union = [...new Set([...keywords1, ...keywords2])];
                similarity = union.length > 0 ? Math.round((intersection.length / union.length) * 100) : 0;
              }
            } else {
              // 没有模型可用，使用关键词相似度
              const keywords1 = new Set(skill1.triggerKeywords.map(k => k.toLowerCase()));
              const keywords2 = new Set(skill2.triggerKeywords.map(k => k.toLowerCase()));
              const intersection = [...keywords1].filter(x => keywords2.has(x));
              const union = [...new Set([...keywords1, ...keywords2])];
              similarity = union.length > 0 ? Math.round((intersection.length / union.length) * 100) : 0;
            }

            const threshold = hasModel ? 60 : 40; // 没有模型时用较低的阈值
            if (similarity >= threshold) {
              candidates.push({
                skillId1: skill1.id,
                skillName1: skill1.name,
                skillId2: skill2.id,
                skillName2: skill2.name,
                similarity: similarity
              });
            }
          }
        }

        // 按相似度排序，返回最高的
        candidates.sort((a, b) => b.similarity - a.similarity);

        ctx.log.info('技能合并候选检查完成', { candidateCount: candidates.length });

        return { success: true, data: candidates };
      } catch (error) {
        ctx.log.error('skills:merge-candidates 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(skillsChannels.performMerge, (_, skillId1: string, skillId2: string) => {
      try {
        const skillLoader = SkillLoader.getInstance();
        const skills = skillLoader.getAllSkills();

        const skill1 = skills.find(s => s.id === skillId1);
        const skill2 = skills.find(s => s.id === skillId2);

        if (!skill1 || !skill2) {
          return { success: false, error: '技能不存在' };
        }

        // 合并到第一个技能
        const mergedKeywords = [...new Set([...skill1.triggerKeywords, ...skill2.triggerKeywords])];
        const mergedSteps = [...new Set([...skill1.operationSteps, ...skill2.operationSteps])];

        // 构建合并提案
        const mergeProposal = {
          name: skill1.name,
          description: `${skill1.description} ${skill2.description}`,
          triggerCondition: (skill1 as any).triggerCondition || (skill2 as any).triggerCondition,
          keywords: mergedKeywords,
          operationSteps: mergedSteps
        };

        const success = skillLoader.mergeSkill(mergeProposal, skillId1);

        if (success) {
          // 可以删除第二个技能，或者保留备份
          return { success: true, data: { mergedTo: skillId1 } };
        }

        return { success: false, error: '合并失败' };
      } catch (error) {
        ctx.log.error('skills:perform-merge 失败', error);
        return { success: false, error: String(error) };
      }
    });

    // ClawHub 远程仓库 (registry): 列出可安装/可更新的技能
    ipcMain.handle(skillsChannels.clawhubRegistryList, async (_, baseUrl?: string) => {
      try {
        const registry = ClawHubRegistry.getInstance()
        const result = await registry.listResult(baseUrl)
        if (!result.success) {
          return { success: false, error: result.error, code: result.code }
        }
        return {
          success: true,
          data: result.items,
          registry: result.registry,
        }
      } catch (error) {
        ctx.log.error('skills:clawhub:registry:list 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // ClawHub 远程仓库 (registry): 下载 + 验签 + 安装某个技能
    ipcMain.handle(
      skillsChannels.clawhubRegistryInstall,
      async (_, entryId: string, baseUrl?: string) => {
        try {
          const registry = ClawHubRegistry.getInstance()
          const result = await registry.install(entryId, baseUrl)
          if (result.success) {
            const skills = SkillLoader.getInstance().getAllSkills()
            return { success: true, skillId: result.skillId, data: skills }
          }
          return { success: false, error: result.error }
        } catch (error) {
          ctx.log.error('skills:clawhub:registry:install 失败', error)
          return { success: false, error: String(error) }
        }
      },
    )
}
