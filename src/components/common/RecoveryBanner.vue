<template>
  <section
    v-if="appStore.recovery?.safeMode"
    class="recovery-banner"
    data-testid="safe-mode-banner"
    role="status"
  >
    <el-icon class="recovery-icon" :size="19"><Warning /></el-icon>
    <div class="recovery-copy">
      <strong>安全模式已启用</strong>
      <span>
        网关、MCP、IM、用户技能和自动更新已跳过；本地数据与配置未删除。
      </span>
      <span v-if="appStore.recovery.consecutiveUncleanStarts > 0" class="recovery-detail">
        检测到 {{ appStore.recovery.consecutiveUncleanStarts }} 次未完成的启动。
      </span>
      <span v-if="appStore.recovery.lastFailureReason" class="recovery-detail">
        上次启动失败: {{ appStore.recovery.lastFailureReason }}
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
        回滚并启动 v{{ appStore.recovery.updateRecovery.rollbackTargetVersion }}
      </el-button>
      <el-button text size="small" @click="openSettings">
        <el-icon><Setting /></el-icon>
        打开设置
      </el-button>
      <el-button
        size="small"
        type="warning"
        plain
        :loading="restarting"
        @click="restartNormal"
      >
        <el-icon><RefreshRight /></el-icon>
        恢复正常启动
      </el-button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { RefreshLeft, RefreshRight, Setting, Warning } from '@element-plus/icons-vue'
import { useAppStore } from '@/stores/app'

const appStore = useAppStore()
const router = useRouter()
const restarting = ref(false)
const rollingBack = ref(false)

function openSettings(): void {
  void router.push('/settings')
}

async function restartNormal(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '确认已修复导致启动失败的配置？应用将清除启动失败计数并重新启动。',
      '恢复正常启动',
      {
        confirmButtonText: '重新启动',
        cancelButtonText: '取消',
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
      ElMessage.error(result.error ?? '无法重新启动应用')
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
      `应用将退出并启动更新前保留的 v${targetVersion}。用户数据、配置和会话不会删除。`,
      '回滚更新',
      {
        confirmButtonText: `启动 v${targetVersion}`,
        cancelButtonText: '取消',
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
      ElMessage.error(result.error ?? '无法启动回滚版本')
      return
    }
    ElMessage.success(`正在启动 v${result.data?.targetVersion ?? targetVersion}`)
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
  font-size: var(--font-size-sm);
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
