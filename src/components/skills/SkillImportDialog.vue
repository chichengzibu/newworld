<template>
  <el-dialog
    v-model="visible"
    :title="t('skillsView.importTitle')"
    width="560px"
    :close-on-click-modal="false"
    @closed="handleClosed"
  >
    <el-tabs v-model="activeTab">
      <el-tab-pane :label="t('skillsView.tabLocal')" name="file">
        <div class="upload-area">
          <div
            class="upload-drop-zone"
            :class="{ 'is-dragover': dragover }"
            @click="openFileDialog"
            tabindex="0"
            role="button"
            @keydown.enter.prevent="openFileDialog"
            @keydown.space.prevent="openFileDialog"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="onDragLeave"
            @drop.prevent="onDrop"
          >
            <el-icon class="upload-icon"><Upload /></el-icon>
            <div class="upload-text">
              {{ t('skillsView.dropHint') }}
            </div>
            <div class="upload-tip">
              {{ t('skillsView.dropSubHint') }}
            </div>
          </div>

          <div v-if="selectedFilePath" class="selected-file">
            <el-icon><Document /></el-icon>
            <span class="file-name">{{ selectedFilePath.split(/[\/\\]/).pop() }}</span>
            <el-tag v-if="selectedFileType === 'zip'" size="small" type="success">{{ t('skillsView.zipTag') }}</el-tag>
            <el-tag v-else-if="selectedFileType === 'md'" size="small" type="info">Markdown</el-tag>
            <el-tag v-else-if="selectedFileType === 'folder'" size="small" type="warning">{{ t('skillsView.folderTag') }}</el-tag>
            <el-button size="small" text @click="clearFile">
              <el-icon><Close /></el-icon>
            </el-button>
          </div>

          <div class="upload-secondary">
            <el-button text type="primary" @click="openFolderDialog">
              <el-icon><Folder /></el-icon> {{ t('skillsView.chooseFolder') }}
            </el-button>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="t('skillsView.tabClawhub')" name="url">
        <div class="url-area">
          <el-input
            v-model="skillUrl"
            :placeholder="t('skillsView.nameOrUrlPlaceholder')"
            clearable
            size="large"
          >
            <template #prefix>
              <el-icon><Link /></el-icon>
            </template>
          </el-input>

          <div class="url-hint">
            <el-icon><InfoFilled /></el-icon>
            <span>{{ t('skillsView.clawhubHint') }}</span>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="visible = false">{{ t('common.cancel') }}</el-button>
        <el-button
          type="primary"
          :loading="importing"
          :disabled="!canImport"
          @click="handleImport"
        >
          {{ t('common.import_') }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { ref, computed } from 'vue';
import i18n from '@/locales';
import { Upload, Document, Close, Link, InfoFilled, Folder } from '@element-plus/icons-vue';
import { ElMessage } from "element-plus/es/components/message/index";
import { describeSkillQualityIssues, describeSecurityIssues } from '@/utils/skillQuality';
import { clauseSeparator } from '@/utils/localeFormat';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits(['update:modelValue', 'success']);

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
});

const activeTab = ref('file');
const selectedFilePath = ref<string | null>(null);
const selectedFileType = ref<'md' | 'zip' | 'folder' | ''>('');
const skillUrl = ref('');
const importing = ref(false);
const dragover = ref(false);

const canImport = computed(() => {
  if (activeTab.value === 'file') {
    return selectedFilePath.value !== null;
  } else {
    return skillUrl.value.trim().length > 0;
  }
});

const setSelected = (filePath: string, type: 'md' | 'zip' | 'folder') => {
  selectedFilePath.value = filePath;
  selectedFileType.value = type;
};

const clearFile = () => {
  selectedFilePath.value = null;
  selectedFileType.value = '';
};

const openFileDialog = async () => {
  const dialogResult = await (window as any).electronAPI?.dialog?.openFile({
    filters: [
      { name: i18n.global.t('skillsView.filterSkillPack'), extensions: ['zip', 'md'] },
      { name: 'Markdown', extensions: ['md'] },
      { name: i18n.global.t('skillsView.filterZip'), extensions: ['zip'] }
    ],
    properties: ['openFile']
  });

  if (dialogResult && !dialogResult.canceled && dialogResult.filePaths && dialogResult.filePaths.length > 0) {
    const p = dialogResult.filePaths[0];
    setSelected(p, /\.zip$/i.test(p) ? 'zip' : 'md');
  }
};

const openFolderDialog = async () => {
  const dialogResult = await (window as any).electronAPI?.dialog?.openFile({
    properties: ['openDirectory']
  });

  if (dialogResult && !dialogResult.canceled && dialogResult.filePaths && dialogResult.filePaths.length > 0) {
    setSelected(dialogResult.filePaths[0], 'folder');
  }
};

const onDragOver = () => {
  dragover.value = true;
};

const onDragLeave = () => {
  dragover.value = false;
};

const onDrop = (e: DragEvent) => {
  dragover.value = false;
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const p = (file as any).path || file.name;
  if (/\.zip$/i.test(file.name)) {
    setSelected(p, 'zip');
  } else if (/\.md$/i.test(file.name)) {
    setSelected(p, 'md');
  } else {
    ElMessage.warning(t('skillsView.dropWarn'));
  }
};

const handleImport = async () => {
  if (!canImport.value) return;

  importing.value = true;

  try {
    let result: any;

    if (activeTab.value === 'file') {
      if (!selectedFilePath.value) {
        ElMessage.warning(t('skillsView.chooseWarn'));
        return;
      }
      if (selectedFileType.value === 'zip') {
        result = await (window as any).electronAPI?.skills?.importZip(selectedFilePath.value);
      } else if (selectedFileType.value === 'folder') {
        result = await (window as any).electronAPI?.skills?.importFolder(selectedFilePath.value);
      } else {
        result = await (window as any).electronAPI?.skills?.importFile(selectedFilePath.value);
      }
    } else if (activeTab.value === 'url' && skillUrl.value) {
      result = await (window as any).electronAPI?.skills?.importUrl(skillUrl.value);
    }

    if (result?.success) {
      ElMessage.success(t('skillsView.importSuccess'));
      // 【inc-81】导入技能的结构健康反馈 —— quality 在加载时已计算(inc-79),
      // 这里把该技能的结构问题如实提示,用户可立即修正或重新导入;
      // 找不到该技能或无质量数据时保持静默(fail-soft,不阻塞成功路径)。
      // 【inc-82】安全扫描发现(security)并入同一条提示。
      const imported = Array.isArray(result?.data) && result?.skillId
        ? result.data.find((s: any) => s?.id === result.skillId)
        : undefined;
      const qualityText = describeSkillQualityIssues(imported?.quality);
      const securityText = describeSecurityIssues(imported?.security);
      const issueText = [qualityText, securityText].filter(Boolean).join(clauseSeparator());
      if (issueText) {
        ElMessage.warning({
          message: t('skillsView.issueMessage', { name: imported?.name ?? result.skillId, issues: issueText }),
          duration: 8000,
        });
      }
      visible.value = false;

      if (result?.data) {
        emit('success', result.data);
      } else {
        emit('success');
      }
    } else {
      ElMessage.error(result?.error || t('skillsView.importFailed'));
    }
  } catch (error: any) {
    ElMessage.error(error?.message || t('skillsView.importFailed'));
  } finally {
    importing.value = false;
  }
};

const handleClosed = () => {
  selectedFilePath.value = null;
  selectedFileType.value = '';
  skillUrl.value = '';
  activeTab.value = 'file';
};
</script>

<style lang="scss" scoped>
.upload-area {
  padding: 8px 0;
}

.upload-drop-zone {
  border: 2px dashed var(--el-border-color-darker);
  border-radius: var(--radius-md);
  padding: 40px 20px;
  text-align: center;
  cursor: pointer;
  transition: border-color var(--duration-base) var(--ease-standard), background-color var(--duration-base) var(--ease-standard);

  &:hover {
    border-color: var(--el-color-primary);
    background-color: var(--el-fill-color-light);
  }

  &.is-dragover {
    border-color: var(--el-color-success);
    background-color: var(--el-color-success-light-9);
  }
}

.upload-secondary {
  margin-top: 12px;
  text-align: center;
}

.upload-icon {
  font-size: 48px; /* 图标光学尺寸: 无精确令牌档, 保留裸值 (inc-447 先例) */
  color: var(--el-color-primary);
  margin-bottom: 16px;
}

.upload-text {
  font-size: var(--font-size-body);
  color: var(--fg-secondary);
  margin-bottom: 8px;
}

.upload-tip {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-placeholder);
}

.selected-file {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  padding: 12px;
  background: var(--el-fill-color-light);
  border-radius: var(--radius-md);
}

.file-name {
  flex: 1;
  font-size: var(--font-size-body);
  color: var(--fg-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.url-area {
  padding: 8px 0;
}

.url-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  font-size: var(--font-size-callout);
  color: var(--el-text-color-placeholder);
}

.url-hint .el-icon {
  color: var(--el-color-primary);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
