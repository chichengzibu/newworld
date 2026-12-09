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

const STATE_LABELS: Record<string, string> = {
  disabled: '未启用',
  active: '已启用',
  error: '清单错误',
  deactivated: '已停用',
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
  return STATE_LABELS[state] ?? state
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
      ElMessage.success(enabling ? `已启用插件 ${plugin.manifest.name}` : `已停用插件 ${plugin.manifest.name}`)
      await load()
    } else {
      ElMessage.error(result?.error ?? (enabling ? '启用失败' : '停用失败'))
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
      ElMessage.success('已重新扫描插件目录')
    } else {
      ElMessage.error(result?.error ?? '重新扫描失败')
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
    ElMessage.error('插件 API 不可用（当前为降级环境）')
    return
  }
  const openFile = (window as any).electronAPI?.dialog?.openFile
  if (typeof openFile !== 'function') {
    ElMessage.error('当前环境不支持文件选择，无法导入插件')
    return
  }
  installing.value = true
  try {
    const picked = await openFile({
      properties: ['openFile'],
      title: '选择插件压缩包',
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    }) as { canceled?: boolean; filePaths?: string[]; path?: string } | undefined
    if (!picked || picked.canceled) return
    const zipPath = picked.filePaths?.[0] ?? picked.path
    if (!zipPath) return
    const result = await installFn(zipPath)
    if (result?.success) {
      ElMessage.success(`已导入插件 ${result.data?.pluginId ?? ''}`.trim())
      plugins.value = result.data?.plugins ?? []
      loadFailed.value = false
    } else {
      ElMessage.error(result?.error ?? '导入插件失败')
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
        <span class="plugin-panel__title">插件</span>
        <span v-if="!loading && !loadFailed && apiAvailable" class="plugin-panel__count">
          共 {{ plugins.length }} 个 · 已启用 {{ activeCount }} 个<template v-if="errorCount"> · 清单错误 {{ errorCount }} 个</template>
        </span>
      </div>
      <div class="plugin-panel__toolbar-actions">
        <el-button size="small" type="primary" :loading="installing" @click="onInstall">
          <el-icon><Upload /></el-icon>
          导入插件
        </el-button>
        <el-button size="small" :loading="rescanning" @click="rescan">
          <el-icon><Refresh /></el-icon>
          重新扫描目录
        </el-button>
      </div>
    </div>

    <p class="plugin-panel__note">
      插件放在 <code>userData/plugins/&lt;id&gt;/</code>（清单 <code>plugin.json</code> + 入口模块），
      可点「导入插件」选择 zip 包安装，也可手动放置目录后重新扫描。
      启用的插件会在主进程内执行代码，<strong>没有沙箱隔离</strong>；工具强制命名空间并经权限确认门。
      请只启用可信来源的插件。
    </p>

    <div v-if="loading" class="plugin-panel__empty">加载中…</div>
    <div v-else-if="!apiAvailable" class="plugin-panel__empty">插件 API 不可用（当前为降级环境）</div>
    <div v-else-if="loadFailed" class="plugin-panel__empty">加载失败，请点击「重新扫描目录」重试</div>
    <div v-else-if="plugins.length === 0" class="plugin-panel__empty">
      还没有插件。点「导入插件」选择 zip 包，或把插件目录放到 userData/plugins 后点「重新扫描目录」。
    </div>
    <div v-else class="plugin-panel__list">
      <div v-for="plugin in plugins" :key="plugin.manifest.id" class="plugin-card">
        <div class="plugin-card__main">
          <div class="plugin-card__name">
            <span class="plugin-card__name-text">{{ plugin.manifest.name }}</span>
            <span class="plugin-card__version">v{{ plugin.manifest.version }}</span>
            <span :class="['plugin-card__badge', `plugin-card__badge--${plugin.state}`]">{{ stateLabel(plugin.state) }}</span>
          </div>
          <div class="plugin-card__desc">{{ plugin.manifest.description || '（无描述）' }}</div>
          <div class="plugin-card__meta">
            <span>ID：{{ plugin.manifest.id }}</span>
            <span v-if="plugin.state === 'active'">{{ plugin.tools.length }} 个工具</span>
            <span v-if="plugin.manifest.author">作者：{{ plugin.manifest.author }}</span>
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
            {{ plugin.state === 'active' ? '停用' : '启用' }}
          </el-button>
          <el-button v-else size="small" disabled title="清单校验失败，请修正 plugin.json">无法启用</el-button>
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
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.plugin-panel__count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.plugin-panel__note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.plugin-panel__note code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: 11px;
}

.plugin-panel__empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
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
  border-radius: 6px;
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
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.plugin-card__version {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.plugin-card__badge {
  padding: 1px 8px;
  border-radius: 10px;
  font-size: 11px;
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
  font-size: 12px;
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.plugin-card__meta {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.plugin-card__error {
  font-size: 12px;
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}

.plugin-card__action {
  flex-shrink: 0;
}
</style>
