/**
 * New World - 技能库簇(自 SkillsView.vue 抽出)
 *
 * M4-X 开源技能库:即时搜索(300ms 防抖)/ 推荐 / 联网索引刷新 / 已安装判定(slug 或 name 口径)/
 * 安装前预览确认门(M4-AC: 列出可执行脚本, 用户确认后才安装)/ inc-415 安装信任门(hubInstallGate.ts 纯函数:安全扫描命中/可执行脚本/来源信任分级 合并为一次确认)/ 下载并安装;
 * M4-AD 来源管理:列表 / 添加 / 删除与 allSources 合并(builtin 标记)。
 * IPC 全走 window.electronAPI.skills.*(preload 契约不变);
 * skills 与 SkillsView 同一响应式源(已安装判定与安装后回写),
 * reloadSkills 委托 SkillsView 的 loadSkills(主进程未回传技能列表时兜底重加载);
 * M4-X/M4-AC 授权与确认门知识注释随代码迁入;行为与模板绑定名保持原样。
 */
import { computed, reactive, ref, type Ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { buildHubInstallGate } from './hubInstallGate';
import i18n from '@/locales';

export interface UseSkillHubOptions {
  /** SkillsView 已加载技能列表(已安装判定与安装后回写;与 SkillsView 同一响应式源)。 */
  skills: Ref<any[]>;
  /** 安装成功但主进程未回传技能列表时的重加载回调。 */
  reloadSkills: () => Promise<void>;
}

export function useSkillHub(options: UseSkillHubOptions) {
  // ══════════ 【M4-X】开源技能库 ══════════
  // 技能包从公开 GitHub 仓库下载(含 scripts/ 可执行脚本)——用户 2026-11-19 明确授权。
  // 执行仍走既有的 Bash 白名单 + 用户确认门,这里只是把包放进技能目录。
  const hubQuery = ref('');
  const hubItems = ref<any[]>([]);
  const hubIndex = ref<any>(null);
  const hubRefreshing = ref(false);
  const hubInstalling = ref('');
  const hubSearched = ref(false);
  const hubInstallError = ref('');
  let hubSearchTimer: ReturnType<typeof setTimeout> | null = null;

  /** 【P1 生态入口】即时搜索(300ms 防抖) —— 此前只有回车/清除才触发, 用户不知道要按回车 */
  const onHubQueryInput = (): void => {
    if (hubSearchTimer) clearTimeout(hubSearchTimer);
    hubSearchTimer = setTimeout(() => { void searchHub(); }, 300);
  };

  /** 评分只在索引真实提供时返回数字; 两个内置源都没有评分 → null → UI 显示"暂无评分" */
  const hubRating = (item: any): number | null => {
    const v = item?.rating ?? item?.stars;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };

  /** 已安装判定: 已装技能的 id 可能是 slug 或 name(见 SkillHub.installedSkillKeys) */
  const isHubInstalled = (item: any): boolean => {
    if (!item?.id) return false;
    const slug = String(item.slug ?? '').toLowerCase();
    const name = String(item.name ?? '').toLowerCase();
    return options.skills.value.some((s: any) => {
      const id = String(s.id ?? '').toLowerCase();
      const n = String(s.name ?? '').toLowerCase();
      return id === slug || id === name || id === String(item.id).toLowerCase() || n === name;
    });
  };

  /** 搜索开源技能库（索引是本地缓存的 → 断网也能搜） */
  const searchHub = async (): Promise<void> => {
    hubSearched.value = true;
    const q = hubQuery.value.trim();
    hubInstallError.value = '';
    try {
      // 搜索要能看到"已安装"态(推荐则保持只推未装的) —— 让用户搜到时知道不用重复下
      const res = await (window as any).electronAPI?.skills?.hubSearch?.({ q, limit: q ? 30 : 0, excludeInstalled: false });
      if (res?.success) hubItems.value = res.data ?? [];
    } catch (e) {
      console.error('searchHub failed', e);
    }
  };

  /** 无关键词时显示推荐（已装的不会重复推荐） */
  const loadHubRecommend = async (): Promise<void> => {
    try {
      const res = await (window as any).electronAPI?.skills?.hubRecommend?.({ limit: 12 });
      if (res?.success) {
        hubItems.value = res.data?.items ?? [];
        hubIndex.value = res.data?.index ?? null;
        hubSearched.value = false;
      }
    } catch (e) {
      console.error('loadHubRecommend failed', e);
    }
  };

  /** 联网刷新索引 */
  const refreshHubIndex = async (): Promise<void> => {
    hubRefreshing.value = true;
    try {
      const res = await (window as any).electronAPI?.skills?.hubRefresh?.();
      if (res?.success) {
        hubIndex.value = res.data;
        ElMessage.success(i18n.global.t('skillHub.indexUpdated', { count: res.data?.count ?? 0 }));
        await loadHubRecommend();
      } else {
        ElMessage.error(res?.error || i18n.global.t('skillHub.indexRefreshFailed'));
      }
    } catch (e) {
      console.error('refreshHubIndex failed', e);
      ElMessage.error(i18n.global.t('skillHub.indexRefreshFailed'));
    } finally {
      hubRefreshing.value = false;
    }
  };

  /** 下载并安装一个技能 */
  const installHubSkill = async (id: string): Promise<void> => {
    // 【M4-AC】装之前先看一眼包里会进来什么。
    // 【inc-415】确认门升级为信任门:安全扫描命中、可执行脚本、来源信任分级合并为一次披露。
    // 用户授权了「装完整包（含 scripts）」，但授权不等于闭眼装 ——
    // 列出可执行脚本几乎零成本，却能让人对"agent 接下来可能跑什么"有数。
    let preview: any = null;
    try {
      preview = await (window as any).electronAPI?.skills?.hubPreview?.(id);
    } catch {
      preview = null;
    }
    try {
      if (!preview?.success) {
        await ElMessageBox.confirm(
          i18n.global.t('skillHub.previewFailedMessage'),
          i18n.global.t('skillHub.previewFailedTitle'),
          { type: 'warning', confirmButtonText: i18n.global.t('common.installAnyway'), cancelButtonText: i18n.global.t('common.cancel') },
        );
      } else {
        // 【inc-415 安装信任门】安全扫描命中、可执行脚本、来源信任分级合并为
        // 单一确认门;文案拼装在纯函数 buildHubInstallGate 里(组合由单测钉住)。
        const gate = buildHubInstallGate(preview.data);
        if (gate) {
          await ElMessageBox.confirm(gate.message, gate.title, {
            type: gate.boxType,
            confirmButtonText: gate.confirmText,
            cancelButtonText: gate.cancelButtonText,
          });
        }
      }
    } catch {
      return; // 用户取消
    }

    hubInstalling.value = id;
    hubInstallError.value = '';
    try {
      const res = await (window as any).electronAPI?.skills?.hubInstall?.(id);
      if (res?.success) {
        ElMessage.success(i18n.global.t('skillsView.hub.installed'));
        if (Array.isArray(res.data?.skills)) options.skills.value = res.data.skills;
        else await options.reloadSkills();
        await loadHubRecommend();
      } else {
        hubInstallError.value = id;
        ElMessage.error(res?.error || i18n.global.t('skillHub.installFailed'));
      }
    } catch (e) {
      console.error('installHubSkill failed', e);
      hubInstallError.value = id;
      ElMessage.error(i18n.global.t('skillHub.installFailed'));
    } finally {
      hubInstalling.value = '';
    }
  };

  // ══════════ 【M4-AD】技能库来源管理 ══════════
  const sourcesDialog = ref(false);
  const sourceSaving = ref(false);
  const hubSources = ref<{ builtin: any[]; custom: any[] }>({ builtin: [], custom: [] });
  const sourceForm = reactive({ name: '', repo: '', branch: 'main', indexUrl: '', kind: 'shelf-index' });

  const allSources = computed(() =>
    [...hubSources.value.builtin.map(x => ({ ...x, builtin: true })), ...hubSources.value.custom.map(x => ({ ...x, builtin: false }))],
  );

  /**
   * 【inc-417】来源对话框行 = 源定义 × 最近一次索引的运行时状态。
   * reputation 是附加字段: 老缓存/抓取失败/未刷新的自定义源可能缺失 → 一律显示「—」, 不编造。
   */
  const sourceRows = computed(() => {
    const statusById = new Map<string, any>();
    for (const s of (hubIndex.value?.sources ?? [])) {
      if (s && typeof s.id === 'string') statusById.set(s.id, s);
    }
    return allSources.value.map((row: any) => {
      const rep = statusById.get(row.id)?.reputation;
      const coverage = typeof rep?.licenseCoverage === 'number' && Number.isFinite(rep.licenseCoverage)
        ? `${Math.round(rep.licenseCoverage * 100)}%`
        : '—';
      return {
        ...row,
        licenseCoverageText: coverage,
        latestDateText: rep?.latestDate ? String(rep.latestDate) : '—',
      };
    });
  });

  const loadHubSources = async (): Promise<void> => {
    try {
      const res = await (window as any).electronAPI?.skills?.hubSourcesList?.();
      if (res?.success) hubSources.value = res.data ?? { builtin: [], custom: [] };
    } catch (e) {
      console.error('loadHubSources failed', e);
    }
  };

  const openSourcesDialog = async (): Promise<void> => {
    sourcesDialog.value = true;
    await loadHubSources();
  };

  const addHubSource = async (): Promise<void> => {
    sourceSaving.value = true;
    try {
      const res = await (window as any).electronAPI?.skills?.hubSourcesAdd?.({ ...sourceForm });
      if (res?.success) {
        hubSources.value = res.data ?? hubSources.value;
        ElMessage.success(i18n.global.t('skillHub.sourceAdded'));
        sourceForm.name = '';
        sourceForm.repo = '';
        sourceForm.indexUrl = '';
      } else {
        ElMessage.error(res?.error || i18n.global.t('skillHub.addFailed'));
      }
    } catch (e) {
      console.error('addHubSource failed', e);
      ElMessage.error(i18n.global.t('skillHub.addFailed'));
    } finally {
      sourceSaving.value = false;
    }
  };

  const removeHubSource = async (id: string): Promise<void> => {
    try {
      const res = await (window as any).electronAPI?.skills?.hubSourcesRemove?.(id);
      if (res?.success) {
        hubSources.value = res.data ?? hubSources.value;
        ElMessage.success(i18n.global.t('skillHub.sourceDeleted'));
      } else {
        ElMessage.error(res?.error || i18n.global.t('error.deleteFailed'));
      }
    } catch (e) {
      console.error('removeHubSource failed', e);
      ElMessage.error(i18n.global.t('error.deleteFailed'));
    }
  };

  return {
    hubQuery, hubItems, hubIndex, hubRefreshing, hubInstalling, hubSearched, hubInstallError,
    onHubQueryInput, hubRating, isHubInstalled, searchHub, loadHubRecommend, refreshHubIndex, installHubSkill,
    sourcesDialog, sourceSaving, hubSources, sourceForm, allSources, sourceRows,
    loadHubSources, openSourcesDialog, addHubSource, removeHubSource,
  };
}
