<script setup lang="ts">
/**
 * 插件管理（设置 → 插件）
 *
 * 插件 SDK v1 的管理面：列出 userData/plugins 下的插件、启用/停用、
 * 重新扫描目录，以及通过 zip 包导入安装（解压经 safeArchive 加固）。
 * 数据全部来自 plugin 域 IPC。
 *
 * 信任模型如实呈现：启用插件在主进程内执行、无沙箱，工具强制命名空间
 * 并经 ToolGate 确认门。清单无效的插件标红、禁止启用，不静默吞掉。
 * 全程可选链防御：API 缺失（降级/测试环境）不崩溃，如实标注。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Refresh, Upload } from '@element-plus/icons-vue'
import type { PluginRecord } from '@/types/electron-api'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const STATE_KEYS: Record<string, string> = {
  disabled: 'disabled',
  active: 'active',
  error: 'error',
  deactivated: 'deactivated',
}

const plugins = ref<PluginRecord[]>([])
const loading = ref(true)
const loadFailed = ref(false)
const busyId = ref('')
const rescanning = ref(false)
const installing = ref(false)

const apiAvailable = computed(() => typeof window.electronAPI?.plugin?.list === 'function')

const activeCount = computed(() => plugins.value.filter((p) => p.state === 'active').length)
const errorCount = computed(() => plugins.value.filter((p) => p.state === 'error').length)

function stateLabel(state: string): string {
  const key = STATE_KEYS[state]
  return key ? t(`settingsPanels.plugin.state.${key}`) : state
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const result = await window.electronAPI?.plugin?.list?.()
    if (result?.success) {
      plugins.value = result.data ?? []
      loadFailed.value = false
    } else {
      plugins.value = []
      loadFailed.value = true
      if (result) console.warn('[Plugin] 列表加载失败:', result.error)
    }
  } catch (error) {
    plugins.value = []
    loadFailed.value = true
    console.warn('[Plugin] 列表加载异常:', error)
  } finally {
    loading.value = false
  }
}

async function toggle(plugin: PluginRecord): Promise<void> {
  if (busyId.value) return
  const enabling = plugin.state !== 'active'
  busyId.value = plugin.manifest.id
  try {
    const result = enabling
      ? await window.electronAPI?.plugin?.enable?.(plugin.manifest.id)
      : await window.electronAPI?.plugin?.disable?.(plugin.manifest.id)
    if (result?.success) {
      ElMessage.success(enabling ? t('settingsPanels.plugin.enabledToast', { name: plugin.manifest.name }) : t('settingsPanels.plugin.disabledToast', { name: plugin.manifest.name }))
      await load()
    } else {
      ElMessage.error(result?.error ?? (enabling ? t('settingsPanels.plugin.enableFailed') : t('settingsPanels.plugin.disableFailed')))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busyId.value = ''
  }
}

async function rescan(): Promise<void> {
  if (rescanning.value) return
  rescanning.value = true
  try {
    const result = await window.electronAPI?.plugin?.refresh?.()
    if (result?.success) {
      plugins.value = result.data?.plugins ?? []
      loadFailed.value = false
      ElMessage.success(t('settingsPanels.plugin.rescanDone'))
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.plugin.rescanFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    rescanning.value = false
  }
}

/** 选择 zip 包导入安装：dialog 选文件 → plugin:install → 刷新列表 */
async function onInstall(): Promise<void> {
  if (installing.value) return
  const installFn = window.electronAPI?.plugin?.install
  if (typeof installFn !== 'function') {
    ElMessage.error(t('settingsPanels.plugin.apiUnavailableToast'))
    return
  }
  const openFile = (window as any).electronAPI?.dialog?.openFile
  if (typeof openFile !== 'function') {
    ElMessage.error(t('settingsPanels.plugin.noFilePicker'))
    return
  }
  installing.value = true
  try {
    const picked = await openFile({
      properties: ['openFile'],
      title: t('settingsPanels.plugin.pickTitle'),
      filters: [{ name: t('settingsPanels.plugin.zipFilter'), extensions: ['zip'] }],
    }) as { canceled?: boolean; filePaths?: string[]; path?: string } | undefined
    if (!picked || picked.canceled) return
    const zipPath = picked.filePaths?.[0] ?? picked.path
    if (!zipPath) return
    const result = await installFn(zipPath)
    if (result?.success) {
      ElMessage.success(t('settingsPanels.plugin.importedToast', { id: result.data?.pluginId ?? '' }))
      plugins.value = result.data?.plugins ?? []
      loadFailed.value = false
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.plugin.importFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    installing.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="plugin-panel">
    <div class="plugin-panel__toolbar">
      <div class="plugin-panel__heading">
        <span class="plugin-panel__title">{{ t('settingsPanels.plugin.title') }}</span>
        <span v-if="!loading && !loadFailed && apiAvailable" class="plugin-panel__count">
          {{ t('settingsPanels.plugin.count', { count: plugins.length, active: activeCount }) }}<template v-if="errorCount">{{ t('settingsPanels.plugin.countErrors', { errors: errorCount }) }}</template>
        </span>
      </div>
      <div class="plugin-panel__toolbar-actions">
        <el-button size="small" type="primary" :loading="installing" @click="onInstall">
          <el-icon><Upload /></el-icon>
          {{ t('settingsPanels.plugin.import') }}
        </el-button>
        <el-button size="small" :loading="rescanning" @click="rescan">
          <el-icon><Refresh /></el-icon>
          {{ t('settingsPanels.plugin.rescan') }}
        </el-button>
      </div>
    </div>

    <p class="plugin-panel__note">
      {{ t('settingsPanels.plugin.noteIntro') }}<code>userData/plugins/&lt;id&gt;/</code>{{ t('settingsPanels.plugin.noteMid') }}<code>plugin.json</code>{{ t('settingsPanels.plugin.noteAfterManifest') }}
      <strong>{{ t('settingsPanels.plugin.noteNoSandbox') }}</strong>{{ t('settingsPanels.plugin.noteTail') }}
    </p>

    <div v-if="loading" class="plugin-panel__empty">{{ t('settingsPanels.plugin.loading') }}</div>
    <div v-else-if="!apiAvailable" class="plugin-panel__empty">{{ t('settingsPanels.plugin.apiUnavailable') }}</div>
    <div v-else-if="loadFailed" class="plugin-panel__empty">{{ t('settingsPanels.plugin.loadFailed') }}</div>
    <div v-else-if="plugins.length === 0" class="plugin-panel__empty">
      {{ t('settingsPanels.plugin.empty') }}
    </div>
    <div v-else class="plugin-panel__list">
      <div v-for="plugin in plugins" :key="plugin.manifest.id" class="plugin-card">
        <div class="plugin-card__main">
          <div class="plugin-card__name">
            <span class="plugin-card__name-text">{{ plugin.manifest.name }}</span>
            <span class="plugin-card__version">v{{ plugin.manifest.version }}</span>
            <span :class="['plugin-card__badge', `plugin-card__badge--${plugin.state}`]">{{ stateLabel(plugin.state) }}</span>
          </div>
          <div class="plugin-card__desc">{{ plugin.manifest.description || t('settingsPanels.plugin.noDesc') }}</div>
          <div class="plugin-card__meta">
            <span>ID：{{ plugin.manifest.id }}</span>
            <span v-if="plugin.state === 'active'">{{ t('settingsPanels.plugin.toolsCount', { count: plugin.tools.length }) }}</span>
            <span v-if="plugin.manifest.author">{{ t('settingsPanels.plugin.author') }}{{ plugin.manifest.author }}</span>
          </div>
          <div v-if="plugin.state === 'error' && plugin.error" class="plugin-card__error">{{ plugin.error }}</div>
        </div>
        <div class="plugin-card__action">
          <el-button
            v-if="plugin.state !== 'error'"
            size="small"
            :type="plugin.state === 'active' ? 'warning' : 'primary'"
            :loading="busyId === plugin.manifest.id"
            @click="toggle(plugin)"
          >
            {{ plugin.state === 'active' ? t('settingsPanels.plugin.stop') : t('settingsPanels.plugin.enable') }}
          </el-button>
          <el-button v-else size="small" disabled :title="t('settingsPanels.plugin.manifestBroken')">{{ t('settingsPanels.plugin.cannotEnable') }}</el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.plugin-panel__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.plugin-panel__toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.plugin-panel__heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.plugin-panel__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.plugin-panel__count {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.plugin-panel__note {
  margin: 0;
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.plugin-panel__note code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
}

.plugin-panel__empty {
  padding: 24px 0;
  text-align: center;
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
}

.plugin-panel__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.plugin-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--radius-sm);
  background: var(--el-bg-color);
}

.plugin-card__main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.plugin-card__name {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.plugin-card__name-text {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.plugin-card__version {
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.plugin-card__badge {
  padding: 1px 8px;
  border-radius: var(--radius-lg);
  font-size: var(--font-size-caption-2);
  line-height: 18px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
}

.plugin-card__badge--active {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}

.plugin-card__badge--error {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.plugin-card__badge--deactivated {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}

.plugin-card__desc {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.plugin-card__meta {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.plugin-card__error {
  font-size: var(--font-size-caption-1);
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}

.plugin-card__action {
  flex-shrink: 0;
}
</style>
