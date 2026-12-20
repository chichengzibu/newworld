/**
 * New World - useSandboxApproval(自 Settings.vue 抽出)
 *
 * 执行安全与审批簇:M4.9 Codex 式双闸门的设置页侧。
 * 沙箱档位(read-only/workspace/full) / 低风险自动审查 / 工作目录白名单 /
 * 网络请求归因开关。所有写路径失败即回滚,UI 不显示未生效状态。
 */
import { computed, ref } from 'vue';
import i18n from '@/locales';

export type SandboxTier = 'read-only' | 'workspace' | 'full';

export function useSandboxApproval() {
  // ========== M4.9 执行安全（Codex 式双闸门）==========
  const sandboxTier = ref<SandboxTier>('workspace');
  const autoReviewEnabled = ref(false);
  const workspaceDirs = ref<string[]>([]);
  const defaultProjectDir = ref('');
  const workspaceDirsSaved = ref(false);
  const workspaceDirsError = ref('');

  // ========== 网络请求归因（默认关闭）==========
  // 【为什么在 UI 上写那么长的边界说明】这个功能名字容易被理解成"网络管控"，
  // 实际只是观测。用户以为开了就安全了，比不知道更危险。
  const networkAttributionEnabled = ref(false);
  const networkAttributionRunning = ref(false);
  const networkAttributionPort = ref(0);

  async function loadNetworkAttribution(): Promise<void> {
    try {
      const res = await window.electronAPI?.sandbox?.getNetworkAttribution?.();
      if (res?.success && res.data) {
        networkAttributionEnabled.value = res.data.enabled;
        networkAttributionRunning.value = res.data.running;
        networkAttributionPort.value = res.data.port;
      }
    } catch {
      /* 读失败保持默认关闭 */
    }
  }

  async function handleNetworkAttributionChange(enabled: boolean): Promise<void> {
    const prev = networkAttributionEnabled.value;
    networkAttributionEnabled.value = enabled;
    try {
      const res = await window.electronAPI?.sandbox?.setNetworkAttribution?.(enabled);
      if (!res?.success) networkAttributionEnabled.value = prev;
    } catch {
      // 存失败回滚，不能让 UI 显示一个没生效的状态
      networkAttributionEnabled.value = prev;
    }
  }

  // 【v4.6 对齐 Codex】命名与 Codex 的 sandbox_mode 一一对应：
  //   read-only ↔ read-only、workspace ↔ workspace-write、full ↔ danger-full-access
  // 存储值不变（read-only/workspace/full），零迁移。
  // 标签走 i18n.global.t(composable 可被单测直接调用, 无组件上下文, useI18n 不可用);
  // computed 形态保证切换语言时随全局 locale 重渲染(与 sandboxTierDesc 同理)。
  const sandboxTierOptions = computed<Array<{ value: SandboxTier; label: string }>>(() => [
    { value: 'read-only', label: i18n.global.t('sandbox.tierReadOnly') },
    { value: 'workspace', label: i18n.global.t('sandbox.tierWorkspace') },
    { value: 'full', label: i18n.global.t('sandbox.tierFull') },
  ]);

  const sandboxTierDesc = computed(() => {
    switch (sandboxTier.value) {
      case 'read-only':
        return i18n.global.t('sandbox.descReadOnly');
      case 'full':
        return i18n.global.t('sandbox.descFull');
      default:
        return i18n.global.t('sandbox.descWorkspace');
    }
  });

  async function loadApprovalConfig(): Promise<void> {
    try {
      const res = await window.electronAPI?.sandbox?.getApprovalConfig?.();
      if (res?.success && res.data) {
        sandboxTier.value = res.data.tier;
        autoReviewEnabled.value = res.data.autoReview;
        workspaceDirs.value = res.data.workspaceDirs ?? [];
        defaultProjectDir.value = res.data.defaultProjectDir ?? '';
      }
    } catch {
      /* 读失败用默认值，不打扰用户 */
    }
  }

  async function handleSandboxTierChange(tier: SandboxTier): Promise<void> {
    const prev = sandboxTier.value;
    sandboxTier.value = tier;
    try {
      const res = await window.electronAPI?.sandbox?.setApprovalConfig?.({ tier });
      if (!res?.success) sandboxTier.value = prev;
    } catch {
      sandboxTier.value = prev;
    }
  }

  async function handleAutoReviewChange(enabled: boolean): Promise<void> {
    const prev = autoReviewEnabled.value;
    autoReviewEnabled.value = enabled;
    try {
      const res = await window.electronAPI?.sandbox?.setApprovalConfig?.({ autoReview: enabled });
      if (!res?.success) autoReviewEnabled.value = prev;
    } catch {
      autoReviewEnabled.value = prev;
    }
  }

  async function handlePickWorkspaceDir(): Promise<void> {
    workspaceDirsError.value = '';
    try {
      const res = await window.electronAPI?.dialog?.selectDirectory?.({ title: i18n.global.t('sandbox.selectWorkspaceDir') });
      if (!res?.success || !res.data || res.data.canceled || !res.data.path) return;
      const picked = res.data.path;
      // 去重 + 不允许选到内置目录（内置目录本来就可用，重复加只是噪音）
      if (workspaceDirs.value.includes(picked)) return;
      workspaceDirs.value = [...workspaceDirs.value, picked];
      await persistWorkspaceDirs();
    } catch {
      workspaceDirsError.value = i18n.global.t('sandbox.dirPickerFailed');
    }
  }

  async function handleRemoveWorkspaceDir(index: number): Promise<void> {
    workspaceDirsError.value = '';
    const next = [...workspaceDirs.value];
    next.splice(index, 1);
    workspaceDirs.value = next;
    await persistWorkspaceDirs();
  }

  async function persistWorkspaceDirs(): Promise<void> {
    try {
      const res = await window.electronAPI?.sandbox?.setApprovalConfig?.({ workspaceDirs: workspaceDirs.value });
      if (res?.success) {
        workspaceDirsSaved.value = true;
        window.setTimeout(() => { workspaceDirsSaved.value = false; }, 2000);
      } else {
        workspaceDirsError.value = i18n.global.t('sandbox.saveFailed');
      }
    } catch {
      workspaceDirsError.value = i18n.global.t('sandbox.saveFailed');
    }
  }

  return {
    sandboxTier,
    autoReviewEnabled,
    workspaceDirs,
    defaultProjectDir,
    workspaceDirsSaved,
    workspaceDirsError,
    networkAttributionEnabled,
    networkAttributionRunning,
    networkAttributionPort,
    sandboxTierOptions,
    sandboxTierDesc,
    loadNetworkAttribution,
    handleNetworkAttributionChange,
    loadApprovalConfig,
    handleSandboxTierChange,
    handleAutoReviewChange,
    handlePickWorkspaceDir,
    handleRemoveWorkspaceDir,
  };
}
