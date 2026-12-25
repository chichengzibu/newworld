<template>
  <!-- 左侧会话列表面板 (P1-3b) -->
  <div class="sidebar" :style="{ width: chatSidebarWidth + 'px' }">
    <div class="sidebar-header">
      <span class="sidebar-title">{{ t('chat.conversations') }}</span>
      <el-button
        type="primary"
        size="small"
        :title="t('chat.newChat')"
        :aria-label="t('chat.newChat')"
        class="new-chat-btn"
        @click="emit('new-chat')"
      >
        <el-icon><Plus /></el-icon>
        <span class="new-chat-text">{{ t('chat.newButton') }}</span>
      </el-button>
    </div>

    <!-- 会话搜索框 -->
    <div class="search-box">
      <el-input
        v-model="searchKeyword"
        :placeholder="t('chat.searchConversation')"
        size="small"
        clearable
        @input="handleSearch"
      >
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>
    </div>

    <!-- 批量操作栏 -->
    <div v-if="chatStore.selectedConversations.length > 0" class="batch-actions">
      <span class="selected-count">{{ t('chat.selectedCount', { count: chatStore.selectedConversations.length }) }}</span>
      <el-button size="small" type="danger" @click="emit('batch-delete')">
        {{ t('chat.batchDelete') }}
      </el-button>
      <el-button size="small" @click="emit('batch-archive')">
        {{ t('chat.batchArchive') }}
      </el-button>
      <el-button size="small" text @click="chatStore.clearConversationSelection">
        {{ t('common.cancel') }}
      </el-button>
    </div>

    <el-scrollbar class="conversations-list">
      <!-- 搜索结果：命中列表 / 搜索中 / 未找到 三态 -->
      <template v-if="searchKeyword">
        <div v-if="chatStore.searchHits.length > 0" class="conversation-group">
          <div class="group-label">{{ t('chat.searchResult') }}</div>
          <div
            v-for="hit in chatStore.searchHits"
            :key="hit.conversationId"
            class="conversation-item search-hit"
            :class="{ active: hit.conversationId === chatStore.currentConversationId }"
            @click="emit('select', hit.conversationId)"
            tabindex="0"
            role="button"
            @keydown.enter.prevent="emit('select', hit.conversationId)"
            @keydown.space.prevent="emit('select', hit.conversationId)"
          >
            <el-checkbox
              :model-value="chatStore.selectedConversations.includes(hit.conversationId)"
              @click.stop
              @change="chatStore.toggleConversationSelection(hit.conversationId)"
            />
            <el-icon class="conversation-icon" :size="14"><Search /></el-icon>
            <div class="search-hit-body">
              <span class="conversation-title">{{ hit.title }}</span>
              <span v-if="hit.snippet" class="search-hit-snippet">{{ hit.snippet }}</span>
            </div>
            <span class="search-hit-time">{{ formatHitTime(hit.timestamp) }}</span>
          </div>
        </div>
        <div v-else-if="chatStore.searching" class="search-empty-hint">{{ t('chat.searching') }}</div>
        <div v-else class="search-empty-hint">{{ t('chat.searchEmpty') }}</div>
      </template>

      <!-- 置顶会话 -->
      <div v-if="chatStore.pinnedConversations.length > 0" class="conversation-group">
        <div class="group-label">{{ t('chat.pinned') }}</div>
        <div
          v-for="conv in chatStore.pinnedConversations"
          :key="conv.id"
          class="conversation-item"
          :class="{ active: conv.id === chatStore.currentConversationId }"
          :title="forkChildTitle(conv)"
          @click="emit('select', conv.id)"
          tabindex="0"
          role="button"
          @keydown.enter.prevent="emit('select', conv.id)"
          @keydown.space.prevent="emit('select', conv.id)"
        >
          <el-checkbox
            :model-value="chatStore.selectedConversations.includes(conv.id)"
            @click.stop
            @change="chatStore.toggleConversationSelection(conv.id)"
          />
          <el-icon class="conversation-icon" :size="14"><Star /></el-icon>
          <!-- 【inc-430】分叉血缘: fork 出的会话常驻「来自 · 步 N」子行(hover 插入会引发布局抖动) -->
          <div v-if="conv.forkInfo" class="conversation-body">
            <span class="conversation-title">{{ conv.title }}</span>
            <span class="conversation-fork-hint">
              <el-icon class="fork-hint-icon" :size="11"><Share /></el-icon>
              <span class="fork-hint-text">{{ forkHint(conv) }}</span>
            </span>
          </div>
          <span v-else class="conversation-title">{{ conv.title }}</span>
          <el-dropdown trigger="click" @command="(cmd: string) => emit('action', cmd, conv)">
            <el-icon class="more-icon"><MoreFilled /></el-icon>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="rename">{{ t('chat.rename') }}</el-dropdown-item>
                <el-dropdown-item command="unpin">{{ t('chat.unpin') }}</el-dropdown-item>
                <el-dropdown-item command="archive">{{ t('chat.archive') }}</el-dropdown-item>
                <el-dropdown-item command="export">{{ t('chat.export_') }}</el-dropdown-item>
                <el-dropdown-item command="delete" divided>{{ t('common.delete') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <!-- 最近会话 -->
      <div class="conversation-group">
        <div class="group-label">{{ t('chat.recent') }}</div>
        <div
          v-for="conv in displayedConversations"
          :key="conv.id"
          class="conversation-item"
          :class="{ active: conv.id === chatStore.currentConversationId }"
          :title="forkChildTitle(conv)"
          @click="emit('select', conv.id)"
          tabindex="0"
          role="button"
          @keydown.enter.prevent="emit('select', conv.id)"
          @keydown.space.prevent="emit('select', conv.id)"
        >
          <el-checkbox
            :model-value="chatStore.selectedConversations.includes(conv.id)"
            @click.stop
            @change="chatStore.toggleConversationSelection(conv.id)"
          />
          <el-icon class="conversation-icon" :size="14"><ChatDotRound /></el-icon>
          <div v-if="conv.forkInfo" class="conversation-body">
            <span class="conversation-title">{{ conv.title }}</span>
            <span class="conversation-fork-hint">
              <el-icon class="fork-hint-icon" :size="11"><Share /></el-icon>
              <span class="fork-hint-text">{{ forkHint(conv) }}</span>
            </span>
          </div>
          <span v-else class="conversation-title">{{ conv.title }}</span>
          <el-dropdown trigger="click" @command="(cmd: string) => emit('action', cmd, conv)">
            <el-icon class="more-icon"><MoreFilled /></el-icon>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="pin">{{ t('chat.pin') }}</el-dropdown-item>
                <el-dropdown-item command="rename">{{ t('chat.rename') }}</el-dropdown-item>
                <el-dropdown-item command="archive">{{ t('chat.archive') }}</el-dropdown-item>
                <el-dropdown-item command="export">{{ t('chat.export_') }}</el-dropdown-item>
                <el-dropdown-item command="delete" divided>{{ t('common.delete') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <div v-if="displayedConversations.length === 0" class="empty-hint">
          <span class="empty-hint-title">{{ t('chat.noConversations') }}</span>
          <span class="empty-hint-guide">{{ t('chat.emptyGuide') }}</span>
        </div>
      </div>

      <!-- 归档会话 -->
      <div v-if="chatStore.archivedConversations.length > 0" class="conversation-group">
        <div class="group-label">{{ t('chat.archived') }}</div>
        <div
          v-for="conv in chatStore.archivedConversations"
          :key="conv.id"
          class="conversation-item archived"
          @click="emit('select', conv.id)"
          tabindex="0"
          role="button"
          @keydown.enter.prevent="emit('select', conv.id)"
          @keydown.space.prevent="emit('select', conv.id)"
        >
          <el-icon class="conversation-icon" :size="14"><Box /></el-icon>
          <span class="conversation-title">{{ conv.title }}</span>
          <el-button size="small" text type="primary" @click.stop="emit('unarchive', conv.id)">
            {{ t('chat.unarchive') }}
          </el-button>
        </div>
      </div>
    </el-scrollbar>

    <div
      class="chat-sidebar-resize-handle"
      @mousedown="emit('start-resize', $event)"
    ></div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { Plus, Search, MoreFilled, Star, ChatDotRound, Box, Share } from '@element-plus/icons-vue';
import type { Conversation } from '@/stores/chat';
import { useChatStore } from '@/stores/chat';
import { useI18n } from 'vue-i18n';
import { formatClockTime, formatMonthDay } from '@/utils/localeFormat';

defineProps<{
  /** 侧栏宽度 (px) — 由 parent 控制拖拽 */
  chatSidebarWidth: number;
}>();

const { t } = useI18n();

const emit = defineEmits<{
  (e: 'new-chat'): void;
  (e: 'select', id: string): void;
  (e: 'action', cmd: string, conv: Conversation): void;
  (e: 'unarchive', id: string): void;
  (e: 'batch-delete'): void;
  (e: 'batch-archive'): void;
  (e: 'start-resize', evt: MouseEvent): void;
}>();

const chatStore = useChatStore();

const searchKeyword = ref('');
function handleSearch(): void {
  chatStore.setSearchKeyword(searchKeyword.value);
}

function formatHitTime(timestamp: number): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return formatClockTime(date);
  }
  return formatMonthDay(date);
}

// 显示的最近会话: 排除置顶 + 归档 (置顶和归档各自独立分组)
const displayedConversations = computed(() => {
  if (searchKeyword.value) return [];
  return chatStore.conversations.filter(c => !c.pinned && c.status !== 'archived');
});

// 【inc-430】分叉血缘: 子会话显示「来自 · 步 N」子行;父会话悬浮 title 提示子分叉数
const forkChildCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const c of chatStore.conversations) {
    const pid = c.forkInfo?.parentId;
    if (pid) counts.set(pid, (counts.get(pid) ?? 0) + 1);
  }
  return counts;
});

function forkChildTitle(conv: Conversation): string | undefined {
  const n = forkChildCounts.value.get(conv.id);
  return n ? t('chat.forkedChildren', { n }) : undefined;
}

function forkHint(conv: Conversation): string {
  const it = conv.forkInfo?.iteration;
  return it != null ? t('chat.forkedFrom', { n: it }) : t('chat.forkedFromFallback');
}
</script>

<style lang="scss" scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  background: var(--bg-elevated);
  border-right: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  min-width: 200px;
  max-width: 400px;
  overflow: hidden;
  position: relative;
}

.sidebar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm) var(--space-3);
  border-bottom: 1px solid var(--border-base);

  .sidebar-title {
    font-size: var(--font-size-callout);
    font-weight: var(--font-weight-semibold);
    color: var(--fg-primary);
    letter-spacing: -0.01em;
  }

  .new-chat-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
  }
}

.search-box {
  padding: var(--space-sm) var(--space-3);
}

.batch-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-3);
  background: var(--bg-hover);
  border-bottom: 1px solid var(--border-base);

  .selected-count {
    font-size: var(--font-size-caption-1);
    color: var(--fg-secondary);
    margin-right: auto;
  }
}

.conversations-list {
  flex: 1;
  min-height: 0;
}

.conversation-group {
  margin-bottom: var(--space-sm);

  .group-label {
    padding: var(--space-sm) var(--space-3) var(--space-xs);
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-weight: var(--font-weight-medium);
  }
}

.conversation-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-3);
  margin: 0 var(--space-xs);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
  position: relative;
  font-size: var(--font-size-callout);

  &:hover {
    background: var(--bg-hover);
  }

  &.active {
    background: var(--accent-soft);
    color: var(--accent-base);
    font-weight: var(--font-weight-medium);

    .conversation-icon { color: var(--accent-base); }
  }

  &.active::before {
    content: "";
    position: absolute;
    left: -4px; top: 6px; bottom: 6px;
    width: 2px;
    background: var(--accent-base);
    border-radius: 0 2px 2px 0;
  }

  &.archived {
    opacity: 0.55;
  }

  .conversation-icon {
    flex-shrink: 0;
    font-size: var(--icon-size-md);
    line-height: 1;
    color: var(--fg-tertiary);
  }

  .conversation-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  // 【inc-430】分叉血缘子行: 标题+子行两列布局,标题保持 ellipsis,子行 tertiary 小字号
  .conversation-body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 1px;

    .conversation-title { flex: none; }
  }

  .conversation-fork-hint {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);

    .fork-hint-icon { flex-shrink: 0; }

    .fork-hint-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .more-icon {
    flex-shrink: 0;
    opacity: 0.4;
    transition: opacity var(--duration-fast) var(--ease-standard);
  }

  &:hover .more-icon { opacity: 1; }
}

.search-hit {
  align-items: flex-start;

  .search-hit-body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }

  .conversation-title {
    flex: none;
  }

  .search-hit-snippet {
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .search-hit-time {
    flex-shrink: 0;
    margin-left: var(--space-sm);
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
  }
}

.search-empty-hint {
  padding: var(--space-3);
  text-align: center;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

/* 【P0 迭代】空态也是设计: 收紧留白 + 主标题/引导文案两级层次 */
.empty-hint {
  padding: var(--space-3) var(--space-md);
  text-align: center;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
  display: flex;
  flex-direction: column;
  gap: 4px;

  .empty-hint-title {
    color: var(--fg-secondary);
  }
  .empty-hint-guide {
    font-size: var(--font-size-caption-2);
    color: var(--fg-quaternary);
    line-height: 1.5;
  }
}

/* 用户视角走查修复: 浅色主题下 --fg-quaternary 过淡,
   空态引导文案「发送第一条消息…」几乎看不见 → 提一级到 tertiary */
:root[data-theme='light'] .empty-hint .empty-hint-guide {
  color: var(--fg-tertiary);
}

.chat-sidebar-resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  width: 4px;
  height: 100%;
  cursor: ew-resize;
  background: transparent;
  transition: background var(--duration-fast) var(--ease-standard);

  &:hover { background: var(--accent-base); }
}
</style>
