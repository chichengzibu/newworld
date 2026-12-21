/**
 * New World - 权限状态管理 (Pinia Store)
 */

import { defineStore } from 'pinia';
import { ref, computed } from 'vue';

export type PermissionCategory = 'filesystem' | 'network' | 'process' | 'system' | 'clipboard' | 'shell' | 'environment';
export type PermissionLevel = 'none' | 'read' | 'write' | 'execute' | 'all';
export type PermissionTemplate = 'safe' | 'standard' | 'permissive' | 'custom';

export interface PermissionRule {
  id: string;
  category: PermissionCategory;
  name: string;
  description: string;
  level: PermissionLevel;
  allowedPaths?: string[];
  deniedPaths?: string[];
  allowedDomains?: string[];
  deniedDomains?: string[];
}

export interface PermissionSet {
  id: string;
  name: string;
  template: PermissionTemplate;
  description: string;
  rules: PermissionRule[];
  createdAt: number;
  updatedAt: number;
}

export interface PermissionCheckResult {
  allowed: boolean;
  reason?: string;
  requiresConfirmation?: boolean;
}

// 【inc-427】删除 PERMISSION_CATEGORIES / PERMISSION_LEVELS / TEMPLATE_NAMES:
// 生产零消费方（Permissions.vue 已走 permissions.* 语言包键）, 仅测试引用;
// 保留会造成硬编码中文与视图键双份漂移。类型定义保留。

export const usePermissionsStore = defineStore('permissions', () => {
  const permissionSets = ref<PermissionSet[]>([]);
  const activeSetId = ref<string | null>(null);
  const loading = ref(false);

  const activeSet = computed(() =>
    permissionSets.value.find(s => s.id === activeSetId.value)
  );

  const presetSets = computed(() =>
    permissionSets.value.filter(s => s.template !== 'custom')
  );

  const customSets = computed(() =>
    permissionSets.value.filter(s => s.template === 'custom')
  );

  async function fetchPermissionSets(): Promise<void> {
    loading.value = true;
    try {
      const result = await (window as any).electronAPI?.permissions?.list();
      if (result?.success && result.data) {
        permissionSets.value = result.data;
      }

      const activeResult = await (window as any).electronAPI?.permissions?.active();
      if (activeResult?.success && activeResult.data) {
        activeSetId.value = activeResult.data.id;
      }
    } catch (err) {
      console.error('获取权限集列表失败:', err);
    } finally {
      loading.value = false;
    }
  }

  async function getPermissionSet(id: string): Promise<PermissionSet | null> {
    try {
      const result = await (window as any).electronAPI?.permissions?.get(id);
      if (result?.success && result.data) {
        return result.data;
      }
    } catch (err) {
      console.error('获取权限集失败:', err);
    }
    return null;
  }

  async function setActiveSet(id: string): Promise<boolean> {
    try {
      const result = await (window as any).electronAPI?.permissions?.setActive(id);
      if (result?.success) {
        activeSetId.value = id;
        return true;
      }
    } catch (err) {
      console.error('设置激活权限集失败:', err);
    }
    return false;
  }

  async function createPermissionSet(data: {
    name: string;
    template: PermissionTemplate;
    description: string;
    rules?: PermissionRule[];
  }): Promise<PermissionSet | null> {
    loading.value = true;
    try {
      const result = await (window as any).electronAPI?.permissions?.create(data);
      if (result?.success && result.data) {
        permissionSets.value.push(result.data);
        return result.data;
      }
    } catch (err) {
      console.error('创建权限集失败:', err);
    } finally {
      loading.value = false;
    }
    return null;
  }

  async function updatePermissionSet(id: string, updates: Partial<PermissionSet>): Promise<PermissionSet | null> {
    loading.value = true;
    try {
      const result = await (window as any).electronAPI?.permissions?.update(id, updates);
      if (result?.success && result.data) {
        const index = permissionSets.value.findIndex(s => s.id === id);
        if (index !== -1) {
          permissionSets.value[index] = result.data;
        }
        return result.data;
      }
    } catch (err) {
      console.error('更新权限集失败:', err);
    } finally {
      loading.value = false;
    }
    return null;
  }

  async function updatePermissionRule(setId: string, ruleId: string, updates: Partial<PermissionRule>): Promise<PermissionRule | null> {
    try {
      const result = await (window as any).electronAPI?.permissions?.updateRule(setId, ruleId, updates);
      if (result?.success && result.data) {
        const set = permissionSets.value.find(s => s.id === setId);
        if (set) {
          const ruleIndex = set.rules.findIndex(r => r.id === ruleId);
          if (ruleIndex !== -1) {
            set.rules[ruleIndex] = result.data;
          }
        }
        return result.data;
      }
    } catch (err) {
      console.error('更新权限规则失败:', err);
    }
    return null;
  }

  async function deletePermissionSet(id: string): Promise<boolean> {
    loading.value = true;
    try {
      const result = await (window as any).electronAPI?.permissions?.delete(id);
      if (result?.success) {
        const index = permissionSets.value.findIndex(s => s.id === id);
        if (index !== -1) {
          permissionSets.value.splice(index, 1);
        }
        if (activeSetId.value === id) {
          activeSetId.value = permissionSets.value.length > 0 ? permissionSets.value[0].id : null;
        }
        return true;
      }
    } catch (err) {
      console.error('删除权限集失败:', err);
    } finally {
      loading.value = false;
    }
    return false;
  }

  async function duplicatePermissionSet(id: string, newName: string): Promise<PermissionSet | null> {
    loading.value = true;
    try {
      const result = await (window as any).electronAPI?.permissions?.duplicate(id, newName);
      if (result?.success && result.data) {
        permissionSets.value.push(result.data);
        return result.data;
      }
    } catch (err) {
      console.error('复制权限集失败:', err);
    } finally {
      loading.value = false;
    }
    return null;
  }

  async function checkPermission(request: {
    category: PermissionCategory;
    action: string;
    resource?: string;
  }): Promise<PermissionCheckResult | null> {
    try {
      const result = await (window as any).electronAPI?.permissions?.check(request);
      if (result?.success && result.data) {
        return result.data;
      }
    } catch (err) {
      console.error('权限检查失败:', err);
    }
    return null;
  }

  /** 重置权限配置到出厂安全态（IPC 已存在，此前缺 store 透传与 UI 入口） */
  async function resetPermissions(): Promise<boolean> {
    try {
      const result = await (window as any).electronAPI?.permissions?.reset();
      if (result?.success) {
        await fetchPermissionSets();
        return true;
      }
    } catch (err) {
      console.error('重置权限失败:', err);
    }
    return false;
  }

  return {
    permissionSets,
    activeSetId,
    loading,
    activeSet,
    presetSets,
    customSets,
    fetchPermissionSets,
    getPermissionSet,
    setActiveSet,
    createPermissionSet,
    updatePermissionSet,
    updatePermissionRule,
    deletePermissionSet,
    duplicatePermissionSet,
    checkPermission,
    resetPermissions
  };
});
