<template>
  <el-dialog
    v-model="visible"
    :title="t('commandConfirm.title')"
    width="520px"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :show-close="true"
    destroy-on-close
  >
    <el-alert
      type="warning"
      :closable="false"
      show-icon
      :title="t('commandConfirm.approvalTitle')"
      :description="t('commandConfirm.approvalDesc')"
      style="margin-bottom: 12px"
    />
    <div class="cmd-line">
      <span class="cmd-label">$</span>
      <code>{{ prettyCommand }}</code>
    </div>
    <div v-if="current?.cwd" class="cwd-line">
      <span class="cmd-label">cwd</span>
      <code>{{ current.cwd }}</code>
    </div>

    <!-- 【v4.7】越界警告：命令要动工作区外的文件 / 访问白名单外的网络。
         这两条此前只发给渲染层、界面上不显示 —— 等于用户被要求确认却看不到关键风险。
         现在显著展示，让用户在按"允许"之前真的知道自己在批准什么。 -->
    <el-alert
      v-if="current?.workspaceWarning"
      type="error"
      :closable="false"
      show-icon
      :title="t('commandConfirm.outsideWorkspaceTitle')"
      :description="current.workspaceWarning"
      style="margin-top: 12px"
    />
    <el-alert
      v-if="current?.networkWarning"
      type="warning"
      :closable="false"
      show-icon
      :title="t('commandConfirm.outsideNetworkTitle')"
      :description="current.networkWarning"
      style="margin-top: 12px"
    />
    <el-alert
      v-if="current?.executionWarning"
      type="error"
      :closable="false"
      show-icon
      :title="t('commandConfirm.arbitraryExecTitle')"
      :description="current.executionWarning"
      style="margin-top: 12px"
    />

    <template #footer>
      <el-button @click="respond(false)">{{ t('common.reject') }}</el-button>
      <el-button type="primary" @click="respond(true)">{{ t('common.allow') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'

interface ConfirmRequest {
  opId: string
  command: string
  args: string[]
  cwd?: string
  /** 【v4.7】参数含工作区外绝对路径 */
  workspaceWarning?: string
  /** 网络目标不在白名单内 */
  networkWarning?: string
  /** AppContainer 边界、默认断网和批准后临时代码/网络风险 */
  executionWarning?: string
}

/** 渲染端命令确认对话框 (v3 #5 弹窗, #002-v3 步骤 2.7)
 *  主进程经 BrowserWindow.webContents.send('command:confirm-request') 推送,
 *  本组件订阅 → 弹窗 → 用户按 允许/拒绝 → 主进程 ipcMain.on('command:confirm-reply') 收。
 *
 *  弹窗不关闭 (不自动 dismiss), 超时由主进程 30s 兜底拒, 回执后主进程 pending.resolve(false) 释放。
 */
const visible = ref(false)
const current = ref<ConfirmRequest | null>(null)
let unsubscribe: (() => void) | null = null
let responded = false

const prettyCommand = computed(() => {
  if (!current.value) return ''
  const base = current.value.command
  const args = (current.value.args ?? []).map((a) => (a.includes(' ') ? `"${a}"` : a))
  return [base, ...args].join(' ')
})

function respond(ok: boolean): void {
  if (responded) return
  responded = true
  try {
    const api = (window as any).electronAPI
    if (!api?.command?.replyConfirm) {
      throw new Error(t('commandConfirm.replyNotInjected'))
    }
    api.command.replyConfirm(current.value!.opId, ok)
    ElMessage[ok ? 'success' : 'warning'](t(ok ? 'commandConfirm.allowedToast' : 'commandConfirm.rejectedToast'))
  } catch (e: any) {
    ElMessage.error(t('commandConfirm.receiptFailed', { err: e?.message ?? e }))
    // 回执失败时重置 responded, 让用户可重按
    responded = false
  } finally {
    visible.value = false
    current.value = null
    // 下一请求来时需要能重新 respond
    setTimeout(() => { responded = false }, 0)
  }
}

onMounted(() => {
  const api = (window as any).electronAPI
  if (!api?.command?.onConfirmRequest) return
  unsubscribe = api.command.onConfirmRequest((req: ConfirmRequest) => {
    if (!req?.opId) return
    current.value = req
    visible.value = true
    responded = false
  })
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<style lang="scss" scoped>
.cmd-line, .cwd-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 8px;
  font-family: var(--font-family-mono);
  font-size: var(--font-size-callout);
  code {
    white-space: pre-wrap;
    word-break: break-all;
    flex: 1;
  }
  .cmd-label {
    color: var(--muted-foreground);
    font-weight: 600;
    min-width: 28px;
  }
}
</style>
