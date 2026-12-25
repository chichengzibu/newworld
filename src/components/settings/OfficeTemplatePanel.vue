<script setup lang="ts">
/**
 * Office 模板管理(设置 → Office 模板)
 *
 * 用户 Office 模板目录的管理 UI:内置与用户模板两组卡片,点击卡片经
 * officeTemplate:preview 惰性加载主题并预览字体与颜色令牌;用户模板可
 * 删除(内置拒绝,删除前确认);清单无效的文件如实列出,不静默丢弃。
 * 模板是惰性数据(字体 + 颜色令牌,不含可执行代码),风险面远小于插件域。
 * 全程可选链防御:API 缺失(降级/测试环境)不崩溃,如实标注。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Delete, Refresh, Upload } from '@element-plus/icons-vue'
import type {
  OfficeTemplateCatalogEntry,
  OfficeTemplateCatalogView,
  OfficeTemplateTheme,
} from '@/types/electron-api'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

/** 预览用的颜色令牌顺序与中文名(与渲染器消费的 9 个令牌一一对应) */
const COLOR_TOKENS: Array<{ key: keyof OfficeTemplateTheme }> = [
  { key: 'primary' },
  { key: 'primaryDark' },
  { key: 'accent' },
  { key: 'highlight' },
  { key: 'surface' },
  { key: 'surfaceAlt' },
  { key: 'text' },
  { key: 'muted' },
  { key: 'border' },
]

/** 母版格式徽章(与主进程 officeMasterImport 的口径一致) */
const MASTER_FORMAT_LABELS: Record<string, string> = {
  word: 'Word',
  spreadsheet: 'Excel',
  presentation: 'PowerPoint',
}

const view = ref<OfficeTemplateCatalogView | null>(null)
const loading = ref(true)
const loadFailed = ref(false)
const refreshing = ref(false)
const importing = ref(false)
const busyId = ref('')

const selectedId = ref('')
const theme = ref<OfficeTemplateTheme | null>(null)
const themeLoading = ref(false)
const themeFailed = ref(false)
const themeError = ref('')

const apiAvailable = computed(() => typeof window.electronAPI?.officeTemplate?.list === 'function')

/** 目录里的第一个可用模板(内置优先),用于加载后默认选中与删除后回退 */
function firstEntryId(current: OfficeTemplateCatalogView | null): string {
  return current?.builtin[0]?.id ?? current?.user[0]?.id ?? ''
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const result = await window.electronAPI?.officeTemplate?.list?.()
    if (result?.success) {
      view.value = result.data ?? null
      loadFailed.value = false
      if (!selectedId.value) {
        const first = firstEntryId(view.value)
        if (first) void select(first)
      }
    } else {
      view.value = null
      loadFailed.value = true
      if (result) console.warn('[OfficeTemplate] 列表加载失败:', result.error)
    }
  } catch (error) {
    view.value = null
    loadFailed.value = true
    console.warn('[OfficeTemplate] 列表加载异常:', error)
  } finally {
    loading.value = false
  }
}

async function select(id: string): Promise<void> {
  if (selectedId.value === id && theme.value) return
  selectedId.value = id
  theme.value = null
  themeFailed.value = false
  themeError.value = ''
  themeLoading.value = true
  try {
    const result = await window.electronAPI?.officeTemplate?.preview?.(id)
    if (result?.success && result.data) {
      theme.value = result.data
    } else {
      themeFailed.value = true
      themeError.value = result?.error ?? t('settingsPanels.office.previewFailed')
    }
  } catch (error) {
    themeFailed.value = true
    themeError.value = error instanceof Error ? error.message : String(error)
  } finally {
    themeLoading.value = false
  }
}

async function refresh(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const result = await window.electronAPI?.officeTemplate?.refresh?.()
    if (result?.success) {
      view.value = result.data ?? null
      loadFailed.value = false
      ElMessage.success(t('settingsPanels.office.rescanDone'))
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.office.rescanFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    refreshing.value = false
  }
}

async function importMaster(): Promise<void> {
  if (importing.value) return
  const importFn = window.electronAPI?.officeTemplate?.importMaster
  if (typeof importFn !== 'function') {
    ElMessage.error(t('settingsPanels.office.apiUnavailableToast'))
    return
  }
  const openFile = (window as any).electronAPI?.dialog?.openFile
  if (typeof openFile !== 'function') {
    ElMessage.error(t('settingsPanels.office.noFilePicker'))
    return
  }
  importing.value = true
  try {
    const picked = await openFile({
      properties: ['openFile'],
      title: t('settingsPanels.office.pickTitle'),
      filters: [{
        name: t('settingsPanels.office.filterName'),
        extensions: ['dotx', 'dotm', 'docx', 'docm', 'potx', 'potm', 'ppsx', 'pptx', 'xltx', 'xltm', 'xlsm', 'xlsx'],
      }],
    }) as { canceled?: boolean; filePaths?: string[]; path?: string } | undefined
    if (!picked || picked.canceled) return
    const filePath = picked.filePaths?.[0] ?? picked.path
    if (!filePath) return
    const result = await importFn(filePath)
    if (result?.success) {
      view.value = result.data?.view ?? null
      loadFailed.value = false
      const entry = result.data?.entry
      ElMessage.success(t('settingsPanels.office.importedToast', { label: entry?.label ?? '' }))
      if (entry?.id) {
        selectedId.value = ''
        await select(entry.id)
      }
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.office.importFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    importing.value = false
  }
}

async function removeTemplate(entry: OfficeTemplateCatalogEntry): Promise<void> {
  if (busyId.value) return
  const detail = entry.importedFormat
    ? t('settingsPanels.office.deleteDetailWithMaster', { label: entry.label, id: entry.id })
    : t('settingsPanels.office.deleteDetailPlain', { label: entry.label, id: entry.id })
  try {
    await ElMessageBox.confirm(detail, t('settingsPanels.office.deleteTitle'), {
      confirmButtonText: t('settingsPanels.office.confirmDelete'), cancelButtonText: t('settingsPanels.office.confirmCancel'), type: 'warning',
    })
  } catch {
    return // 用户取消
  }
  busyId.value = entry.id
  try {
    const result = await window.electronAPI?.officeTemplate?.remove?.(entry.id)
    if (result?.success) {
      view.value = result.data ?? null
      loadFailed.value = false
      ElMessage.success(t('settingsPanels.office.deletedToast', { label: entry.label }))
      if (selectedId.value === entry.id) {
        selectedId.value = ''
        theme.value = null
        const first = firstEntryId(view.value)
        if (first) void select(first)
      }
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.office.deleteFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busyId.value = ''
  }
}

onMounted(load)
</script>

<template>
  <div class="office-template-panel">
    <div class="office-template-panel__toolbar">
      <div class="office-template-panel__heading">
        <span class="office-template-panel__title">{{ t('settingsPanels.office.title') }}</span>
        <span v-if="!loading && !loadFailed && apiAvailable && view" class="office-template-panel__count">
          {{ t('settingsPanels.office.countBuiltin', { n: view.builtin.length }) }}<template v-if="view.user.length">{{ t('settingsPanels.office.countUser', { n: view.user.length }) }}</template><template v-if="view.errors.length">{{ t('settingsPanels.office.countErrors', { n: view.errors.length }) }}</template>
        </span>
      </div>
      <div class="office-template-panel__actions">
        <el-button size="small" :loading="importing" @click="importMaster">
          <el-icon><Upload /></el-icon>
          {{ t('settingsPanels.office.importMaster') }}
        </el-button>
        <el-button size="small" :loading="refreshing" @click="refresh">
          <el-icon><Refresh /></el-icon>
          {{ t('settingsPanels.office.rescan') }}
        </el-button>
      </div>
    </div>

    <p class="office-template-panel__note">
      {{ t('settingsPanels.office.noteIntro') }}<code>userData/office-templates/&lt;id&gt;.json</code>{{ t('settingsPanels.office.noteMid') }}<strong>{{ t('settingsPanels.office.noteNoCode') }}</strong>{{ t('settingsPanels.office.noteAfterStrong') }}<code>masters/</code>{{ t('settingsPanels.office.noteMasters') }}
    </p>

    <div v-if="loading" class="office-template-panel__empty">{{ t('settingsPanels.office.loading') }}</div>
    <div v-else-if="!apiAvailable" class="office-template-panel__empty">{{ t('settingsPanels.office.apiUnavailable') }}</div>
    <div v-else-if="loadFailed" class="office-template-panel__empty">{{ t('settingsPanels.office.loadFailed') }}</div>
    <template v-else-if="view">
      <div class="office-template-panel__sections">
        <section class="office-template-section">
          <div class="office-template-section__title">{{ t('settingsPanels.office.sectionBuiltin') }}</div>
          <div
            v-for="entry in view.builtin"
            :key="entry.id"
            :class="['office-template-card', { 'office-template-card--selected': selectedId === entry.id }]"
            role="button"
            tabindex="0"
            @click="select(entry.id)"
            @keydown.enter="select(entry.id)"
          >
            <div class="office-template-card__name">
              <span class="office-template-card__name-text">{{ entry.label }}</span>
              <span class="office-template-card__id">{{ entry.id }}</span>
            </div>
            <div class="office-template-card__desc">{{ entry.description }}</div>
          </div>
        </section>

        <section class="office-template-section">
          <div class="office-template-section__title">{{ t('settingsPanels.office.sectionUser') }}</div>
          <div v-if="view.user.length === 0" class="office-template-section__empty">
            {{ t('settingsPanels.office.emptyUser') }}
          </div>
          <div
            v-for="entry in view.user"
            :key="entry.id"
            :class="['office-template-card', { 'office-template-card--selected': selectedId === entry.id }]"
            role="button"
            tabindex="0"
            @click="select(entry.id)"
            @keydown.enter="select(entry.id)"
          >
            <div class="office-template-card__main">
              <div class="office-template-card__name">
                <span class="office-template-card__name-text">{{ entry.label }}</span>
                <span class="office-template-card__id">{{ entry.id }}</span>
                <span v-if="entry.importedFormat" class="office-template-card__master">
                  {{ t('settingsPanels.office.masterBadge', { format: MASTER_FORMAT_LABELS[entry.importedFormat] }) }}
                </span>
                <span v-if="entry.author" class="office-template-card__author">{{ entry.author }}</span>
              </div>
              <div class="office-template-card__desc">{{ entry.description }}</div>
            </div>
            <div class="office-template-card__action">
              <el-button
                size="small"
                type="danger"
                plain
                :loading="busyId === entry.id"
                @click.stop="removeTemplate(entry)"
              >
                <el-icon><Delete /></el-icon>
                {{ t('settingsPanels.office.delete') }}
              </el-button>
            </div>
          </div>
        </section>
      </div>

      <div v-if="view.errors.length" class="office-template-panel__errors">
        <div class="office-template-panel__errors-title">{{ t('settingsPanels.office.errorsTitle') }}</div>
        <div v-for="item in view.errors" :key="item.fileName" class="office-template-panel__error-item">
          <code>{{ item.fileName }}</code>:{{ item.error }}
        </div>
      </div>

      <div v-if="selectedId" class="office-template-preview">
        <div class="office-template-preview__title">{{ t('settingsPanels.office.previewTitle', { id: selectedId }) }}</div>
        <div v-if="themeLoading" class="office-template-preview__hint">{{ t('settingsPanels.office.themeLoading') }}</div>
        <div v-else-if="themeFailed" class="office-template-preview__error">{{ themeError }}</div>
        <div v-else-if="theme" class="office-template-preview__body">
          <div class="office-template-preview__fonts">
            <span>{{ t('settingsPanels.office.fontBody') }}{{ theme.fontFamily }}</span>
            <span>{{ t('settingsPanels.office.fontTitle') }}{{ theme.titleFontFamily }}</span>
            <span v-if="theme.description" class="office-template-preview__desc">{{ theme.description }}</span>
          </div>
          <div class="office-template-preview__swatches">
            <div v-for="token in COLOR_TOKENS" :key="token.key" class="office-swatch">
              <span class="office-swatch__chip" :style="{ background: `#${theme[token.key]}` }"></span>
              <span class="office-swatch__label">{{ t(`settingsPanels.office.tokens.${token.key}`) }}</span>
              <span class="office-swatch__hex">#{{ theme[token.key] }}</span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.office-template-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.office-template-panel__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.office-template-panel__heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.office-template-panel__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-panel__count {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.office-template-panel__note {
  margin: 0;
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.office-template-panel__note code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
}

.office-template-panel__empty {
  padding: 24px 0;
  text-align: center;
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
}

.office-template-panel__sections {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}

.office-template-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.office-template-section__title {
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.office-template-section__empty {
  padding: 14px;
  border: 1px dashed var(--el-border-color-light);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.office-template-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--radius-sm);
  background: var(--el-bg-color);
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.office-template-card:hover {
  border-color: var(--el-color-primary-light-5);
}

.office-template-card--selected {
  border-color: var(--el-color-primary);
}

.office-template-card__main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.office-template-card__name {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.office-template-card__name-text {
  font-size: var(--font-size-callout);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-card__id {
  padding: 0 6px;
  border-radius: var(--radius-md);
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
  line-height: 16px;
  color: var(--el-text-color-secondary);
}

.office-template-card__author {
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.office-template-card__master {
  padding: 0 6px;
  border-radius: var(--radius-md);
  background: var(--el-color-primary-light-9);
  font-size: var(--font-size-caption-2);
  line-height: 16px;
  color: var(--el-color-primary);
}

.office-template-panel__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.office-template-card__desc {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.office-template-card__action {
  flex-shrink: 0;
}

.office-template-panel__errors {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: var(--radius-sm);
  background: var(--el-color-danger-light-9);
}

.office-template-panel__errors-title {
  font-size: var(--font-size-caption-1);
  font-weight: 600;
  color: var(--el-color-danger);
}

.office-template-panel__error-item {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.office-template-panel__error-item code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
}

.office-template-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--radius-sm);
  background: var(--el-fill-color-blank);
}

.office-template-preview__title {
  font-size: var(--font-size-callout);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-preview__hint {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.office-template-preview__error {
  font-size: var(--font-size-caption-1);
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}

.office-template-preview__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.office-template-preview__fonts {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-regular);
}

.office-template-preview__desc {
  color: var(--el-text-color-secondary);
}

.office-template-preview__swatches {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 8px;
}

.office-swatch {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.office-swatch__chip {
  display: block;
  height: 22px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--el-border-color-light);
}

.office-swatch__label {
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.office-swatch__hex {
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-placeholder);
  font-family: var(--el-font-family-mono, monospace);
}
</style>
