<template>
  <!-- Hermes 记忆管理抽屉 -->
  <!-- 祖先链核查 (inc-447H): el-drawer 为 fixed 定位, 祖先 (.messages-container / .chat-main /
       .chat-layout / .chat-page / .main-content) 均无 transform/backdrop-filter/contain/will-change,
       不存在包含块陷阱或裁切; .chat-header 的 backdrop-filter 为兄弟节点, 视图入场动画仅 opacity。
       故无需 append-to-body, 保留原地渲染。 -->
  <el-drawer
    v-model="hermesMemoryStore.showMemoryDrawer"
    :title="t('chat.hermesMemoryTitle')"
    :size="480"
    direction="rtl"
  >
    <div class="memory-drawer-content">
      <!-- 记忆开关 -->
      <div class="memory-section">
        <div class="section-title">{{ t('chat.memoryFunctionSwitch') }}</div>
        <div class="switch-container">
          <el-switch
            v-model="hermesMemoryStore.memoryEnabled"
            :active-text="t('chat.memoryEnableInjection')"
            :inactive-text="t('chat.memoryDisableInjection')"
          />
        </div>
        <div class="help-text" v-if="hermesMemoryStore.memoryEnabled">
          {{ t('chat.memoryInjectionHint') }}
        </div>
      </div>

      <!-- 核心记忆编辑 -->
      <div class="memory-section">
        <div class="section-title">{{ t('chat.memoryCoreMemory') }}</div>
        <el-input
          v-model="hermesMemoryStore.editingCoreMemory"
          type="textarea"
          :rows="8"
          :placeholder="t('chat.memoryCorePlaceholder')"
          @input="handleCoreMemoryChange"
        />
        <div class="help-text">
          {{ t('chat.memoryCoreHelp') }}
        </div>
      </div>

      <!-- 本次对话注入预览 -->
      <div class="memory-section" v-if="hermesMemoryStore.memoryEnabled">
        <div class="section-title">{{ t('chat.memoryPreview') }}</div>
        <div class="preview-box">
          <div v-if="!hermesMemoryStore.generateInjectedMemory()" class="empty-preview">
            {{ t('chat.memoryEmpty') }}
          </div>
          <div v-else class="memory-preview">
            {{ hermesMemoryStore.generateInjectedMemory() }}
          </div>
        </div>
      </div>

      <!-- 经验记忆（只读） -->
      <div class="memory-section" v-if="hermesMemoryStore.experienceMemory">
        <div class="section-title">{{ t('chat.memoryExperience') }}</div>
        <div class="readonly-box">
          {{ hermesMemoryStore.experienceMemory }}
        </div>
      </div>

      <!-- 对话记忆（只读） -->
      <div class="memory-section" v-if="hermesMemoryStore.memories.length > 0">
        <div class="section-title">{{ t('chat.memoryDialogue') }}</div>
        <div class="memory-list-preview">
          <div
            v-for="mem in hermesMemoryStore.memories.slice(-5).reverse()"
            :key="mem.id"
            class="memory-item-preview"
          >
            <div class="memory-time">{{ new Date(mem.timestamp).toLocaleString() }}</div>
            <div class="memory-text">{{ mem.content }}</div>
          </div>
        </div>
      </div>

      <div class="memory-section">
        <MemoryAuditPanel />
      </div>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { useHermesMemoryStore } from '@/stores/hermesMemory';
import MemoryAuditPanel from '@/components/settings/MemoryAuditPanel.vue';

const hermesMemoryStore = useHermesMemoryStore();

// 核心记忆编辑防抖保存（500ms）
let memorySaveTimer: ReturnType<typeof setTimeout> | null = null;
function handleCoreMemoryChange(value: string): void {
  if (memorySaveTimer) clearTimeout(memorySaveTimer);
  memorySaveTimer = setTimeout(async () => {
    await hermesMemoryStore.updateCoreMemory(value);
  }, 500);
}
</script>

<style lang="scss" scoped>
.memory-drawer-content {
  padding: 0 4px;
}

.memory-section {
  margin-bottom: 24px;

  .section-title {
    font-size: var(--font-size-callout);
    font-weight: 600;
    color: var(--el-text-color-regular);
    margin-bottom: 10px;
  }

  .switch-container {
    margin-bottom: 6px;
  }

  .help-text {
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
    line-height: 1.5;
    margin-top: 6px;
  }

  .preview-box,
  .readonly-box {
    background: var(--el-fill-color-light);
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--radius-sm);
    padding: 12px;
    font-size: var(--font-size-callout);
    line-height: 1.6;
    max-height: 200px;
    overflow-y: auto;
    white-space: pre-wrap;
  }

  .empty-preview {
    color: var(--el-text-color-placeholder);
    text-align: center;
    padding: 12px 0;
  }

  .memory-list-preview {
    max-height: 240px;
    overflow-y: auto;

    .memory-item-preview {
      padding: 8px 10px;
      border-bottom: 1px solid var(--el-border-color-lighter);

      &:last-child {
        border-bottom: none;
      }

      .memory-time {
        font-size: var(--font-size-caption-2);
        color: var(--el-text-color-secondary);
        margin-bottom: 2px;
      }

      .memory-text {
        font-size: var(--font-size-caption-1);
        color: var(--el-text-color-regular);
      }
    }
  }
}
</style>
