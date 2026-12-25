<template>
  <el-dialog
    :model-value="modelValue"
    :title="t('settings.emailInboxTitle')"
    width="920px"
    top="6vh"
    :close-on-click-modal="false"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
    @open="onOpen"
  >
    <div class="email-inbox" :class="{ 'is-degraded': !apiAvailable }">
      <!-- inc-454: 降级环境提示(Web 预览不展示搜索栏与列表, 避免误导空态) -->
      <div v-if="!apiAvailable" class="email-inbox__degraded">
        {{ t('settings.emailApiUnavailable') }}
      </div>
      <div class="email-inbox__toolbar">
        <el-button data-testid="email-inbox-refresh" :loading="listLoading" @click="loadList">
          <el-icon><Refresh /></el-icon>
          <span>{{ t('common.refresh') }}</span>
        </el-button>
        <span v-if="mailboxLabel" class="email-inbox__mailbox">{{ mailboxLabel }}</span>
      </div>

      <!-- inc-67 搜索栏：IMAP UID SEARCH 只读（不置已读）；条件语义校验在连接器层 -->
      <div class="email-inbox__search">
        <el-input
          v-model="searchForm.from"
          size="small"
          :placeholder="t('settings.emailInboxSearchFrom')"
          data-testid="email-inbox-search-from"
        />
        <el-input
          v-model="searchForm.subject"
          size="small"
          :placeholder="t('settings.emailInboxSearchSubject')"
          data-testid="email-inbox-search-subject"
        />
        <el-input
          v-model="searchForm.since"
          size="small"
          :placeholder="t('settings.emailInboxSearchSince')"
          data-testid="email-inbox-search-since"
        />
        <el-checkbox v-model="searchForm.unseen" data-testid="email-inbox-search-unseen">
          {{ t('settings.emailInboxSearchUnseen') }}
        </el-checkbox>
        <el-button size="small" type="primary" data-testid="email-inbox-search-submit" :loading="listLoading" @click="runSearch">
          {{ t('settings.emailInboxSearchSubmit') }}
        </el-button>
        <el-button v-if="searchActive" size="small" data-testid="email-inbox-back" @click="backToList">
          {{ t('settings.emailInboxBack') }}
        </el-button>
      </div>

      <el-alert
        v-if="listError"
        type="error"
        :closable="false"
        show-icon
        class="email-inbox__alert"
        :title="listError"
        data-testid="email-inbox-list-error"
      />

      <div class="email-inbox__body">
        <div class="email-inbox__list" data-testid="email-inbox-list">
          <el-skeleton v-if="listLoading && messages.length === 0" :rows="6" animated />
          <p v-else-if="messages.length === 0" class="email-inbox__empty" data-testid="email-inbox-empty">
            {{ searchActive ? t('settings.emailInboxSearchEmpty') : t('settings.emailInboxEmpty') }}
          </p>
          <button
            v-for="m in messages"
            :key="m.uid"
            type="button"
            class="email-inbox__item"
            :class="{ 'is-active': selectedUid === m.uid }"
            :data-testid="'email-inbox-item-' + m.uid"
            @click="selectMessage(m)"
          >
            <span class="email-inbox__subject">{{ m.subject || t('settings.emailInboxNoSubject') }}</span>
            <span class="email-inbox__meta">{{ m.from }}</span>
            <span class="email-inbox__meta">{{ m.date }}</span>
          </button>
        </div>

        <div class="email-inbox__detail" data-testid="email-inbox-detail">
          <el-skeleton v-if="detailLoading" :rows="8" animated />
          <el-alert
            v-else-if="detailError"
            type="error"
            :closable="false"
            show-icon
            :title="detailError"
            data-testid="email-inbox-detail-error"
          />
          <p v-else-if="!detail" class="email-inbox__hint">{{ t('settings.emailInboxSelect') }}</p>
          <template v-else>
            <h3 class="email-inbox__detail-subject">{{ detail.subject || t('settings.emailInboxNoSubject') }}</h3>
            <p class="email-inbox__detail-meta">
              {{ t('settings.emailInboxFrom') }}: {{ detail.from || '(unknown)' }}<br />
              {{ t('settings.emailInboxTo') }}: {{ detail.to || '(unknown)' }}<br />
              {{ t('settings.emailInboxDate') }}: {{ detail.date || '(unknown)' }}
            </p>
            <el-alert
              v-if="detail.htmlTruncated"
              type="warning"
              :closable="false"
              :title="t('settings.emailInboxHtmlTruncated')"
              class="email-inbox__alert"
            />
            <!-- inc-66: 原始 HTML 经 EMAIL_SANITIZE_CONFIG 消毒后渲染；消毒失败回退纯文本（宁失版式不执行） -->
            <div v-if="detailHtml" class="email-inbox__html" data-testid="email-inbox-html" v-html="detailHtml"></div>
            <pre v-else class="email-inbox__text" data-testid="email-inbox-text">{{ detail.text || t('settings.emailInboxEmptyBody') }}</pre>
            <p v-if="detail.html" class="email-inbox__note">{{ t('settings.emailInboxHtmlNote') }}</p>
            <div v-if="detail.attachments && detail.attachments.length" class="email-inbox__attachments">
              <h4>{{ t('settings.emailInboxAttachments') }} ({{ detail.attachments.length }})</h4>
              <div v-for="(a, i) in detail.attachments" :key="i" class="email-inbox__attachment">
                <div class="email-inbox__attachment-head">
                  <span>{{ a.filename || t('settings.emailInboxNoFilename') }} | {{ a.contentType }} | {{ formatSize(a.size) }}</span>
                  <!-- inc-68: 主进程保存对话框 + 'wx' 防覆盖；取消静默，成败如实反馈 -->
                  <el-button
                    size="small"
                    :loading="downloadingIndex === i"
                    :data-testid="'email-inbox-att-download-' + i"
                    @click="downloadAttachment(i)"
                  >
                    <el-icon><Download /></el-icon>
                    <span>{{ t('settings.emailInboxDownload') }}</span>
                  </el-button>
                </div>
                <pre v-if="typeof a.text === 'string'" class="email-inbox__attachment-text">{{ a.text }}</pre>
                <span v-else class="email-inbox__attachment-binary">{{ t('settings.emailInboxBinary') }}</span>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
/**
 * New World - 邮箱收件箱查看对话框（inc-66）
 *
 * 【承载】设置页邮箱面板的「收件箱」入口：列举最近邮件、读取单封正文、
 * 下载附件（inc-68：主进程保存对话框由用户显式选路径 + 'wx' 不覆盖既有文件，
 * 取消静默，成败如实反馈）。其余保持只读：复用 connector:email:list / read /
 * search（BODY.PEEK 不置已读，搜索走 IMAP UID SEARCH），无发送/删除。
 *
 * 【安全】read 返回的 html 是原始 HTML 正文 —— 渲染前必须经
 * EMAIL_SANITIZE_CONFIG 消毒（src/utils/sanitize.ts：禁脚本/表单/图片与
 * 一切远程资源标签与 style 属性）；消毒或加载失败时回退纯文本展示，
 * 宁失版式不执行。链接经 <a> 钩子 target=_blank 交系统浏览器，
 * 页内导航由 navigationGuard 拦截。
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DOMPurify from 'dompurify'
import { Download, Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { EMAIL_SANITIZE_CONFIG, sanitizeHtml } from '@/utils/sanitize'
import type { EmailInboxMessage, EmailMessageDetail } from '@/types/electron-api'

defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()

const { t } = useI18n()

const listLoading = ref(false)
const listError = ref('')
const mailboxLabel = ref('')
const messages = ref<EmailInboxMessage[]>([])
const selectedUid = ref('')
const detail = ref<EmailMessageDetail | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailHtml = ref('')

// inc-454: Web 预览邮件连接器缺失 —— 打开不拉列表, 面板内降级提示
const apiAvailable = computed(() => typeof window.electronAPI?.connectorEmail?.list === 'function')

function onOpen(): void {
  if (!apiAvailable.value) return
  void loadList()
}

async function loadList(): Promise<void> {
  // inc-454: 降级环境不发 IPC
  if (!apiAvailable.value) return
  listLoading.value = true
  listError.value = ''
  try {
    const result = await window.electronAPI.connectorEmail.list({ limit: 20 })
    if (result.success && result.data) {
      mailboxLabel.value = result.data.mailbox
      messages.value = result.data.messages
    } else {
      listError.value = result.error ?? t('settings.emailInboxLoadFailed')
    }
  } catch (error) {
    listError.value = error instanceof Error ? error.message : t('settings.emailInboxLoadFailed')
  } finally {
    listLoading.value = false
  }
}

/** inc-67 搜索表单与结果态（searchActive 决定空态文案与「回收件箱」按钮显隐） */
const searchForm = reactive({ from: '', subject: '', unseen: false, since: '' })
const searchActive = ref(false)

async function runSearch(): Promise<void> {
  listLoading.value = true
  listError.value = ''
  try {
    const result = await window.electronAPI.connectorEmail.search({
      ...(searchForm.from.trim() ? { from: searchForm.from.trim() } : {}),
      ...(searchForm.subject.trim() ? { subject: searchForm.subject.trim() } : {}),
      ...(searchForm.since.trim() ? { since: searchForm.since.trim() } : {}),
      ...(searchForm.unseen ? { unseen: true } : {}),
      limit: 20,
    })
    if (result.success && result.data) {
      mailboxLabel.value = result.data.mailbox
      messages.value = result.data.messages
      searchActive.value = true
    } else {
      listError.value = result.error ?? t('settings.emailInboxLoadFailed')
    }
  } catch (error) {
    listError.value = error instanceof Error ? error.message : t('settings.emailInboxLoadFailed')
  } finally {
    listLoading.value = false
  }
}

function backToList(): void {
  searchActive.value = false
  searchForm.from = ''
  searchForm.subject = ''
  searchForm.unseen = false
  searchForm.since = ''
  void loadList()
}

async function selectMessage(m: EmailInboxMessage): Promise<void> {
  selectedUid.value = m.uid
  detail.value = null
  detailHtml.value = ''
  detailError.value = ''
  detailLoading.value = true
  try {
    const result = await window.electronAPI.connectorEmail.read({ uid: m.uid })
    if (!result.success || !result.data) {
      detailError.value = result.error ?? t('settings.emailInboxLoadFailed')
      return
    }
    detail.value = result.data
    if (result.data.html) {
      try {
        detailHtml.value = sanitizeHtml(DOMPurify, result.data.html, EMAIL_SANITIZE_CONFIG)
      } catch {
        // 消毒失败：回退纯文本（宁失版式不执行）
        detailHtml.value = ''
      }
    }
  } catch (error) {
    detailError.value = error instanceof Error ? error.message : t('settings.emailInboxLoadFailed')
  } finally {
    detailLoading.value = false
  }
}

/** inc-68 附件下载：主进程保存对话框 + 'wx' 落盘；取消静默，失败如实回显 */
const downloadingIndex = ref(-1)

async function downloadAttachment(index: number): Promise<void> {
  if (!detail.value || downloadingIndex.value >= 0) return
  downloadingIndex.value = index
  try {
    const result = await window.electronAPI.connectorEmail.download({ uid: detail.value.uid, index })
    if (!result.success) {
      ElMessage.error(result.error ?? t('settings.emailInboxDownloadFailed'))
      return
    }
    if (result.data?.canceled) return
    ElMessage.success(t('settings.emailInboxDownloadSaved', {
      filename: result.data?.filename ?? '',
      path: result.data?.filePath ?? '',
    }))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('settings.emailInboxDownloadFailed'))
  } finally {
    downloadingIndex.value = -1
  }
}

/** 字节数人性化（与工具层同口径：B/KB/MB 一位小数） */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
</script>

<style lang="scss" scoped>
/* inc-454: 降级环境隐藏收件箱全部区块, 仅保留提示条 */
.email-inbox.is-degraded > :not(.email-inbox__degraded) {
  display: none;
}

.email-inbox__degraded {
  padding: var(--space-xl) 0;
  text-align: center;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}
.email-inbox {
  display: flex;
  flex-direction: column;
  gap: 12px;

  &__toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  &__search {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;

    .el-input {
      width: 150px;
    }
  }

  &__mailbox {
    color: var(--el-text-color-secondary);
    font-size: var(--font-size-caption-1);
  }

  &__alert {
    margin: 0;
  }

  &__body {
    display: grid;
    grid-template-columns: 300px 1fr;
    gap: 12px;
    min-height: 320px;
    max-height: 62vh;
  }

  &__list {
    overflow-y: auto;
    border-right: 1px solid var(--el-border-color-light);
    padding-right: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  &__item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    padding: 8px 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;

    &:hover {
      background: var(--el-fill-color-light);
    }

    &.is-active {
      border-color: var(--el-color-primary);
      background: var(--el-color-primary-light-9);
    }
  }

  &__subject {
    font-weight: 600;
    font-size: var(--font-size-callout);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__detail {
    overflow-y: auto;
    padding-right: 4px;
  }

  &__detail-subject {
    margin: 0 0 8px;
    font-size: var(--font-size-body);
  }

  &__detail-meta {
    margin: 0 0 12px;
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
    line-height: 1.7;
  }

  &__html {
    font-size: var(--font-size-callout);
    line-height: 1.7;
    word-break: break-word;
    overflow-wrap: anywhere;

    :deep(table) {
      border-collapse: collapse;
      max-width: 100%;

      td,
      th {
        border: 1px solid var(--el-border-color);
        padding: 4px 8px;
      }
    }

    :deep(a) {
      color: var(--el-color-primary);
    }
  }

  &__text {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-size: var(--font-size-callout);
    line-height: 1.7;
    font-family: inherit;
  }

  &__note {
    margin: 10px 0 0;
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
  }

  &__empty,
  &__hint {
    color: var(--el-text-color-secondary);
    font-size: var(--font-size-callout);
    margin: 8px 0;
  }

  &__attachments {
    margin-top: 14px;

    h4 {
      margin: 0 0 6px;
      font-size: var(--font-size-callout);
    }
  }

  &__attachment {
    font-size: var(--font-size-caption-1);
    margin-bottom: 6px;
  }

  &__attachment-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  &__attachment-text {
    margin: 4px 0 0;
    padding: 6px 8px;
    background: var(--el-fill-color-light);
    border-radius: var(--radius-xs);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: var(--font-size-caption-1);
  }

  &__attachment-binary {
    color: var(--el-text-color-secondary);
  }
}
</style>
