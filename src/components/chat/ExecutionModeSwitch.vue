/**
 * New World - 执行模式切换器 (M1-E)
 *
 * 【v4.6 两档收敛】原来三档 safe/plan/craft 里 plan 与 craft 行为完全相同
 * （都走完整计划确认门），UI 等于给了个假选项。现在只留两档：
 * 纯对话 / 执行。"问不问"由审批层（ToolGate 确认桥、命令三级判定、
 * 沙箱档位）决定，模式只管"开不开执行"。
 *
 * 对自动化助手来说这是安全底线问题: 用户必须随时知道自己给 agent
 * 多大的权限。本组件把模式变成【常驻可见 + 一键可切】,并对"执行"档
 * 做二次确认 —— 因为"允许执行"本身就是一个需要慎重的事。
 */
<template>
  <div class="mode-switch">
    <!-- 【报错修复】el-dropdown 必须有默认插槽触发节点(否则 [ElOnlyChild] 警告)。
         原来 button 在 el-tooltip 里、dropdown 无触发节点 → 现在 button 直接作为
         dropdown 触发器, hover 提示改用原生 title(语义等价, 少一层 popper 机制) -->
    <el-dropdown
      v-model:visible="dropdownVisible"
      trigger="click"
      placement="top-start"
      @command="onSelect"
    >
      <button
        class="mode-badge"
        :class="[`mode-${currentMode}`, { 'is-high-risk': currentMode === 'craft' }]"
        :aria-label="`${t('executionMode.tooltipPrefix')}:${config?.name ?? currentMode}`"
        :title="tooltipText"
        @click="dropdownVisible = !dropdownVisible"
      >
        <span class="mode-dot" aria-hidden="true"></span>
        <span class="mode-name">{{ config?.name ?? currentMode }}</span>
        <el-icon class="mode-caret"><ArrowDown /></el-icon>
      </button>

      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item
            v-for="m in modes"
            :key="m.mode"
            :command="m.mode"
            :class="{ 'is-active': m.mode === currentMode }"
          >
            <div class="mode-option">
              <div class="mode-option-head">
                <span class="mode-option-name">{{ t(m.nameKey) }}</span>
                <el-tag
                  v-if="m.mode === 'craft'"
                  size="small"
                  type="danger"
                  effect="dark"
                >
{{ t('executionMode.riskTag') }}
</el-tag>
              </div>
              <div class="mode-option-desc">{{ t(m.descKey) }}</div>
            </div>
          </el-dropdown-item>
          <el-dropdown-item divided command="__about__">
            <span class="mode-about">{{ t('executionMode.about') }}</span>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown } from '@element-plus/icons-vue'
import { useExecutionModeStore, type ExecutionMode } from '@/stores/executionMode'

const { t } = useI18n()
const store = useExecutionModeStore()
const dropdownVisible = ref(false)

const modes = [
  { mode: 'safe' as ExecutionMode, nameKey: 'executionMode.safe', descKey: 'executionMode.safeDesc' },
  { mode: 'craft' as ExecutionMode, nameKey: 'executionMode.craft', descKey: 'executionMode.craftDesc' },
]

const currentMode = computed(() => store.currentMode)
const config = computed(() => store.currentModeConfig)

const tooltipText = computed(() => {
  const name = config.value?.name ?? currentMode.value
  const desc = config.value?.description ?? ''
  return `${t('executionMode.tooltipPrefix')}:${name} — ${desc}`
})

async function onSelect(cmd: string): Promise<void> {
  dropdownVisible.value = false
  if (cmd === '__about__') {
    ElMessageBox.alert(
      t('executionMode.aboutDetail'),
      t('executionMode.about'),
      { confirmButtonText: t('common.ok') },
    )
    return
  }
  const mode = cmd as ExecutionMode
  if (mode === currentMode.value) return

  // 【安全设计】切到全量模式 = 放开大部分执行限制,这本身需要用户明确知情
  if (mode === 'craft') {
    try {
      await ElMessageBox.confirm(
        t('executionMode.craftConfirm'),
        t('executionMode.craftConfirmTitle'),
        {
          type: 'warning',
          confirmButtonText: t('executionMode.craftConfirmOk'),
          cancelButtonText: t('common.cancel'),
        },
      )
    } catch {
      return // 用户取消,模式不变
    }
  }

  const ok = await store.setMode(mode)
  if (ok) {
    ElMessage.success(t('executionMode.switched'))
  } else {
    ElMessage.error(t('executionMode.switchFailed'))
  }
}

onMounted(() => { void store.fetchMode() })
</script>

<style scoped>
.mode-switch { position: relative; display: inline-flex; }

/* 【P0 迭代】chip 语言统一: 与 ChatInput 的 memory-pill
   同底(透明)/同描边(1px border-base)/同圆角(9999px)/同高(28px)/同字号(12px);
   inc-442 起模型选择改为 32px 箱子按钮 + 弹出面板,
   模式状态只靠点的颜色(绿/橙/红)表达 */
.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-base, var(--el-border-color, #dcdfe6));
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0; /* 工具栏 flex 环境中禁止被挤压换行 */
  white-space: nowrap;
  font-size: 12px;
  line-height: 18px;
  color: var(--fg-tertiary, var(--el-text-color-regular, #606266));
  transition: border-color var(--duration-fast, 120ms) var(--ease-standard, ease), color .15s;
}
.mode-badge:hover { border-color: var(--accent-base, var(--el-color-primary, #7c8db5)); }

.mode-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.mode-safe .mode-dot  { background: var(--success); }  /* 绿:不执行 */
.mode-plan  .mode-dot  { background: var(--warning); }  /* 橙:确认后执行 */
.mode-craft .mode-dot  { background: var(--danger); }  /* 红:自动执行 */

/* v4.9：高危模式的提示保留（安全语义），但降低饱和度 —— 不再是刺眼的高饱和红 */
.mode-craft.is-high-risk {
  border-color: var(--el-color-danger, #f56c6c);
  color: var(--el-color-danger, #f56c6c);
  opacity: 0.88;
}
.mode-caret { font-size: 11px; opacity: .6; }

.mode-option { max-width: 300px; padding: 2px 0; }
.mode-option-head { display: flex; align-items: center; gap: 6px; }
.mode-option-name { font-weight: 600; }
.mode-option-desc { font-size: 11px; color: var(--el-text-color-secondary, #909399); margin-top: 2px; }
.mode-about { font-size: 11px; opacity: .7; }
.is-active { font-weight: 600; }
</style>