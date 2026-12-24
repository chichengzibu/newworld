<template>
  <section
    v-if="appStore.recovery?.safeMode"
    class="recovery-banner"
    data-testid="safe-mode-banner"
    role="status"
  >
    <el-icon class="recovery-icon" :size="19"><Warning /></el-icon>
    <div class="recovery-copy">
      <strong>{{ t('recovery.safeModeTitle') }}</strong>
      <span>
        {{ t('recovery.safeModeDesc') }}
      </span>
      <span v-if="appStore.recovery.consecutiveUncleanStarts > 0" class="recovery-detail">
        {{ t('recovery.uncleanStarts', { count: appStore.recovery.consecutiveUncleanStarts }) }}
      </span>
      <span v-if="appStore.recovery.lastFailureReason" class="recovery-detail">
        {{ t('recovery.lastFailure', { reason: appStore.recovery.lastFailureReason }) }}
      </span>
    </div>
    <div class="recovery-actions">
      <el-button
        v-if="appStore.recovery.updateRecovery?.rollbackAvailable"
        size="small"
        type="danger"
        plain
        :loading="rollingBack"
        data-testid="rollback-update-button"
        @click="rollbackUpdate"
      >
        <el-icon><RefreshLeft /></el-icon>
        {{ t('recovery.rollbackAction', { version: appStore.recovery.updateRecovery.rollbackTargetVersion }) }}
      </el-button>
      <el-button text size="small" @click="openSettings">
        <el-icon><Setting /></el-icon>
        {{ t('recovery.openSettings') }}
      </el-button>
      <el-button
        size="small"
        type="warning"
        plain
        :loading="restarting"
        @click="restartNormal"
      >
        <el-icon><RefreshRight /></el-icon>
        {{ t('recovery.restartNormalAction') }}
      </el-button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { RefreshLeft, RefreshRight, Setting, Warning } from '@element-plus/icons-vue'
import { useAppStore } from '@/stores/app'

const appStore = useAppStore()
const router = useRouter()
const { t } = useI18n()
const restarting = ref(false)
const rollingBack = ref(false)

function openSettings(): void {
  void router.push('/settings')
}

async function restartNormal(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('recovery.restartConfirmMessage'),
      t('recovery.restartConfirmTitle'),
      {
        confirmButtonText: t('recovery.restartConfirmOk'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }

  restarting.value = true
  try {
    const result = await appStore.restartNormal()
    if (!result.success) {
      restarting.value = false
      ElMessage.error(result.error ?? t('recovery.restartFail'))
    }
  } catch (error) {
    restarting.value = false
    ElMessage.error(String(error))
  }
}

async function rollbackUpdate(): Promise<void> {
  const targetVersion = appStore.recovery?.updateRecovery?.rollbackTargetVersion
  if (!targetVersion) return
  try {
    await ElMessageBox.confirm(
      t('recovery.rollbackConfirmMessage', { version: targetVersion }),
      t('recovery.rollbackConfirmTitle'),
      {
        confirmButtonText: t('recovery.rollbackConfirmOk', { version: targetVersion }),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }

  rollingBack.value = true
  try {
    const result = await appStore.rollbackUpdate()
    if (!result.success) {
      rollingBack.value = false
      ElMessage.error(result.error ?? t('recovery.rollbackFail'))
      return
    }
    ElMessage.success(t('recovery.rollbackStarting', { version: result.data?.targetVersion ?? targetVersion }))
  } catch (error) {
    rollingBack.value = false
    ElMessage.error(String(error))
  }
}
</script>

<style scoped>
.recovery-banner {
  animation: nw-slide-down var(--motion-enter) var(--ease-enter) both;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 8px 18px;
  border-bottom: 1px solid color-mix(in srgb, var(--warning) 42%, var(--border-base));
  background: var(--bg-elevated);
  color: var(--fg-primary);
}

.recovery-icon {
  color: var(--warning);
}

.recovery-copy {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  font-size: var(--font-size-callout);
}

.recovery-copy strong {
  font-weight: var(--font-weight-semibold);
}

.recovery-copy span {
  color: var(--fg-secondary);
}

.recovery-detail {
  color: var(--warning);
}

.recovery-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

@media (max-width: 980px) {
  .recovery-banner {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .recovery-actions {
    grid-column: 2;
    justify-content: flex-start;
  }
}
</style>
