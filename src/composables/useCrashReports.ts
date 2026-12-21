/**
 * New World - 崩溃报告浏览 composable(inc-167,决策队列 D「崩溃详情不可达」收口)
 *
 * crash 域 list/get/clear/count 通道与 preload 投影此前齐备,但渲染端只消费
 * count(反馈弹窗计数徽章),详情不可达——用户遇到崩溃看不到本地记了什么。
 * 本簇把三个面接到 FeedbackModal:
 *   - refreshCrashCount: 计数徽章回读(保留 FeedbackModal 既有宽容口径:
 *     API 缺失/异常都落 0,徽章缺失不阻塞反馈表单)
 *   - loadReports: 列表回读(crash:list 投影载荷含完整 CrashReportData,
 *     详情展开无需二次请求;用户显式「查看」动作,失败/不可用显式提示不静默)
 *   - clearReports: 清除全部报告(ElMessageBox confirm 先行——实现口径为
 *     全删 userData/crash-reports 下报告文件、不可恢复;旧注释「只清已读
 *     列表」与实现相反,inc-167 已按实现语义修正)
 * crashGet 单条查询不接线:list 投影已含全量数据,冗余接线会复制零消费者
 * 通道(如实入目录账本,C 批可处置)。
 * 文案硬编码中文:FeedbackModal 全文无 i18n(既有口径),本簇从同口径,
 * 弹窗 i18n 化另行入账。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import type { CrashReportData } from '@/types/electron-api';
import i18n from '@/locales';

export interface CrashReportItem {
  id: string;
  data: CrashReportData;
}

export function useCrashReports() {
  const reports = ref<CrashReportItem[]>([]);
  const count = ref(0);
  const expandedId = ref<string | null>(null);

  /** 计数徽章回读;宽容口径与 FeedbackModal 旧实现一致(API 缺失/异常都落 0) */
  async function refreshCrashCount(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.task?.crashCount) {
      count.value = 0;
      return;
    }
    try {
      const res = await api.task.crashCount();
      count.value = res?.data?.count ?? 0;
    } catch (error) {
      console.error('加载崩溃报告计数失败:', error);
      count.value = 0;
    }
  }

  /** 列表回读(用户显式「查看」动作;失败/不可用显式提示);成功后 count 同步为列表长度 */
  async function loadReports(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.task?.crashList) {
      ElMessage.warning(i18n.global.t('crashReports.viewUnavailable'));
      return;
    }
    try {
      const res = await api.task.crashList();
      if (res?.success) {
        reports.value = res.data ?? [];
        count.value = reports.value.length;
        if (expandedId.value && !reports.value.some((r) => r.id === expandedId.value)) {
          expandedId.value = null;
        }
      } else {
        ElMessage.error(res?.error || i18n.global.t('crashReports.loadFailed'));
      }
    } catch (error) {
      console.error('加载崩溃报告失败:', error);
      ElMessage.error(i18n.global.t('crashReports.loadFailed'));
    }
  }

  /** 详情展开/收起(同 id 再点收起) */
  function toggleDetail(id: string): void {
    expandedId.value = expandedId.value === id ? null : id;
  }

  /** 清除全部报告;confirm 先行(实现口径为全删报告文件、不可恢复),成功后重置状态并提示 */
  async function clearReports(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.task?.crashClear) {
      ElMessage.warning(i18n.global.t('crashReports.clearUnavailable'));
      return;
    }
    try {
      await ElMessageBox.confirm(
        i18n.global.t('crashReports.clearConfirm', { count: count.value }),
        i18n.global.t('crashReports.clearTitle'),
        { confirmButtonText: i18n.global.t('common.delete'), cancelButtonText: i18n.global.t('common.cancel'), type: 'warning' }
      );
    } catch {
      return; // 用户取消,不动 IPC
    }
    try {
      const res = await api.task.crashClear();
      if (res?.success) {
        reports.value = [];
        expandedId.value = null;
        count.value = 0;
        ElMessage.success(i18n.global.t('crashReports.cleared', { count: res.data?.cleared ?? 0 }));
      } else {
        ElMessage.error(res?.error || i18n.global.t('crashReports.clearFailed'));
      }
    } catch (error) {
      console.error('清除崩溃报告失败:', error);
      ElMessage.error(i18n.global.t('crashReports.clearFailed'));
    }
  }

  return {
    reports,
    count,
    expandedId,
    refreshCrashCount,
    loadReports,
    toggleDetail,
    clearReports,
  };
}
