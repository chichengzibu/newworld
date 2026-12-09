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

/** 预览用的颜色令牌顺序与中文名(与渲染器消费的 9 个令牌一一对应) */
const COLOR_TOKENS: Array<{ key: keyof OfficeTemplateTheme; label: string }> = [
  { key: 'primary', label: '主色' },
  { key: 'primaryDark', label: '主色·深' },
  { key: 'accent', label: '强调' },
  { key: 'highlight', label: '高亮' },
  { key: 'surface', label: '表面' },
  { key: 'surfaceAlt', label: '表面·次' },
  { key: 'text', label: '正文' },
  { key: 'muted', label: '弱化' },
  { key: 'border', label: '边框' },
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
      themeError.value = result?.error ?? '预览加载失败'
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
      ElMessage.success('已重新扫描模板目录')
    } else {
      ElMessage.error(result?.error ?? '重新扫描失败')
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
    ElMessage.error('模板 API 不可用(当前为降级环境)')
    return
  }
  const openFile = (window as any).electronAPI?.dialog?.openFile
  if (typeof openFile !== 'function') {
    ElMessage.error('当前环境不支持文件选择,无法导入母版')
    return
  }
  importing.value = true
  try {
    const picked = await openFile({
      properties: ['openFile'],
      title: '导入 Office 母版',
      filters: [{
        name: 'Office 模板与文档',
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
      ElMessage.success(`已导入母版模板 ${entry?.label ?? ''}`.trim())
      if (entry?.id) {
        selectedId.value = ''
        await select(entry.id)
      }
    } else {
      ElMessage.error(result?.error ?? '导入母版失败')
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
    ? `将删除用户模板「${entry.label}」(${entry.id})的文件与存档的母版原件,此操作不可撤销。`
    : `将删除用户模板「${entry.label}」(${entry.id})的文件,此操作不可撤销。`
  try {
    await ElMessageBox.confirm(detail, '删除用户模板', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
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
      ElMessage.success(`已删除模板 ${entry.label}`)
      if (selectedId.value === entry.id) {
        selectedId.value = ''
        theme.value = null
        const first = firstEntryId(view.value)
        if (first) void select(first)
      }
    } else {
      ElMessage.error(result?.error ?? '删除失败')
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
        <span class="office-template-panel__title">Office 模板</span>
        <span v-if="!loading && !loadFailed && apiAvailable && view" class="office-template-panel__count">
          内置 {{ view.builtin.length }} 个<template v-if="view.user.length"> · 用户 {{ view.user.length }} 个</template><template v-if="view.errors.length"> · 无效 {{ view.errors.length }} 个</template>
        </span>
      </div>
      <div class="office-template-panel__actions">
        <el-button size="small" :loading="importing" @click="importMaster">
          <el-icon><Upload /></el-icon>
          导入母版
        </el-button>
        <el-button size="small" :loading="refreshing" @click="refresh">
          <el-icon><Refresh /></el-icon>
          重新扫描目录
        </el-button>
      </div>
    </div>

    <p class="office-template-panel__note">
      用户模板是放到 <code>userData/office-templates/&lt;id&gt;.json</code> 的单个 JSON 文件
      (字体 + 颜色令牌,<strong>不含可执行代码</strong>),生成文档 / 表格 / 演示时可按 id 指定。
      也可以用「导入母版」直接选择真实的 .docx / .xlsx / .pptx 模板文件,自动提取其中的
      主题配色与字体;母版原件存档在 <code>masters/</code> 子目录供溯源。点击卡片预览主题令牌。
    </p>

    <div v-if="loading" class="office-template-panel__empty">加载中…</div>
    <div v-else-if="!apiAvailable" class="office-template-panel__empty">模板 API 不可用(当前为降级环境)</div>
    <div v-else-if="loadFailed" class="office-template-panel__empty">加载失败,请点击「重新扫描目录」重试</div>
    <template v-else-if="view">
      <div class="office-template-panel__sections">
        <section class="office-template-section">
          <div class="office-template-section__title">内置</div>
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
          <div class="office-template-section__title">用户</div>
          <div v-if="view.user.length === 0" class="office-template-section__empty">
            还没有用户模板。可以把 JSON 文件放到 userData/office-templates,也可以用「导入母版」直接选择真实的 Office 模板文件。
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
                  {{ MASTER_FORMAT_LABELS[entry.importedFormat] }} 母版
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
                删除
              </el-button>
            </div>
          </div>
        </section>
      </div>

      <div v-if="view.errors.length" class="office-template-panel__errors">
        <div class="office-template-panel__errors-title">无效模板文件(如实列出,不影响内置模板)</div>
        <div v-for="item in view.errors" :key="item.fileName" class="office-template-panel__error-item">
          <code>{{ item.fileName }}</code>:{{ item.error }}
        </div>
      </div>

      <div v-if="selectedId" class="office-template-preview">
        <div class="office-template-preview__title">主题预览 · {{ selectedId }}</div>
        <div v-if="themeLoading" class="office-template-preview__hint">加载主题…</div>
        <div v-else-if="themeFailed" class="office-template-preview__error">{{ themeError }}</div>
        <div v-else-if="theme" class="office-template-preview__body">
          <div class="office-template-preview__fonts">
            <span>正文:{{ theme.fontFamily }}</span>
            <span>标题:{{ theme.titleFontFamily }}</span>
            <span v-if="theme.description" class="office-template-preview__desc">{{ theme.description }}</span>
          </div>
          <div class="office-template-preview__swatches">
            <div v-for="token in COLOR_TOKENS" :key="token.key" class="office-swatch">
              <span class="office-swatch__chip" :style="{ background: `#${theme[token.key]}` }"></span>
              <span class="office-swatch__label">{{ token.label }}</span>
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
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-panel__count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.office-template-panel__note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.office-template-panel__note code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: 11px;
}

.office-template-panel__empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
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
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.office-template-section__empty {
  padding: 14px;
  border: 1px dashed var(--el-border-color-light);
  border-radius: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.office-template-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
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
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-card__id {
  padding: 0 6px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  font-size: 11px;
  line-height: 16px;
  color: var(--el-text-color-secondary);
}

.office-template-card__author {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.office-template-card__master {
  padding: 0 6px;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  font-size: 11px;
  line-height: 16px;
  color: var(--el-color-primary);
}

.office-template-panel__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.office-template-card__desc {
  font-size: 12px;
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
  border-radius: 6px;
  background: var(--el-color-danger-light-9);
}

.office-template-panel__errors-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-color-danger);
}

.office-template-panel__error-item {
  font-size: 12px;
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.office-template-panel__error-item code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  font-size: 11px;
}

.office-template-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.office-template-preview__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.office-template-preview__hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.office-template-preview__error {
  font-size: 12px;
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
  font-size: 12px;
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
  border-radius: 4px;
  border: 1px solid var(--el-border-color-light);
}

.office-swatch__label {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.office-swatch__hex {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  font-family: var(--el-font-family-mono, monospace);
}
</style>
