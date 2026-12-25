<script setup lang="ts">
/**
 * 生命周期 Hooks（设置 → 插件页签,inc-413,G3 生态三件套之 hooks 最小先行）
 *
 * 用户级 PreToolUse/PostToolUse 拦截点（语义对齐 Claude Code hooks）：
 * Pre 在权限门放行后、工具执行前运行,exit 2 或 {"decision":"block"} 拦截并
 * 把原因回喂模型;Post 只观察不拦截。命令经 stdin 收 JSON 载荷,超时杀进程树。
 *
 * 信任模型如实呈现：hook 命令以用户权限在本机 shell 执行,无沙箱 ——
 * 只配置可信命令;总开关可一键停用全部规则;每次实际运行落
 * userData/audit/openclaw.audit.jsonl（统一审计账本,kind:'hook',inc-428）。
 * 「试运行」用合成载荷先核对再依赖。
 * 全程可选链防御：API 缺失（降级/测试环境）不崩溃,如实标注。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Delete, EditPen, Plus, VideoPlay } from '@element-plus/icons-vue'
import type { HookOutcome, HookRule, HookSnapshot } from '@/types/electron-api'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const EVENT_KEYS: Record<string, string> = {
  PreToolUse: 'eventPre',
  PostToolUse: 'eventPost',
}

const DECISION_KEYS: Record<string, string> = {
  allow: 'decisionAllow',
  block: 'decisionBlock',
  error: 'decisionError',
}

const snapshot = ref<HookSnapshot>({ enabled: true, rules: [] })
const loading = ref(true)
const loadFailed = ref(false)
const busyMaster = ref(false)
const busyId = ref('')
const testingId = ref('')
const testResult = ref<{ ruleId: string; outcome: HookOutcome } | null>(null)

const dialogVisible = ref(false)
const dialogMode = ref<'add' | 'edit'>('add')
const editingId = ref('')
const saving = ref(false)
const form = reactive({
  event: 'PreToolUse' as HookRule['event'],
  matcher: '',
  command: '',
  timeoutSeconds: 10,
  enabled: true,
})

const apiAvailable = computed(() => typeof window.electronAPI?.hooks?.list === 'function')
const enabledCount = computed(() => snapshot.value.rules.filter((r) => r.enabled).length)

function eventLabel(event: string): string {
  const key = EVENT_KEYS[event]
  return key ? t(`settingsPanels.hook.${key}`) : event
}

function decisionLabel(decision: string): string {
  const key = DECISION_KEYS[decision]
  return key ? t(`settingsPanels.hook.${key}`) : decision
}

function decisionType(decision: string): 'success' | 'danger' | 'warning' {
  if (decision === 'block') return 'danger'
  if (decision === 'error') return 'warning'
  return 'success'
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const result = await window.electronAPI?.hooks?.list?.()
    if (result?.success && result.data) {
      snapshot.value = result.data
      loadFailed.value = false
    } else {
      loadFailed.value = true
      if (result) console.warn('[Hooks] 列表加载失败:', result.error)
    }
  } catch (error) {
    loadFailed.value = true
    console.warn('[Hooks] 列表加载异常:', error)
  } finally {
    loading.value = false
  }
}

async function onMasterToggle(value: boolean): Promise<void> {
  if (busyMaster.value) return
  busyMaster.value = true
  try {
    const result = await window.electronAPI?.hooks?.setEnabled?.(value)
    if (result?.success && result.data) {
      snapshot.value = result.data
      ElMessage.success(value ? t('settingsPanels.hook.masterOn') : t('settingsPanels.hook.masterOff'))
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.hook.toggleFailed'))
      await load()
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busyMaster.value = false
  }
}

function openAdd(): void {
  dialogMode.value = 'add'
  editingId.value = ''
  form.event = 'PreToolUse'
  form.matcher = ''
  form.command = ''
  form.timeoutSeconds = 10
  form.enabled = true
  dialogVisible.value = true
}

function openEdit(rule: HookRule): void {
  dialogMode.value = 'edit'
  editingId.value = rule.id
  form.event = rule.event
  form.matcher = rule.matcher
  form.command = rule.command
  form.timeoutSeconds = Math.round(rule.timeoutMs / 1000)
  form.enabled = rule.enabled
  dialogVisible.value = true
}

async function saveDialog(): Promise<void> {
  if (saving.value) return
  if (!form.matcher.trim()) {
    ElMessage.error(t('settingsPanels.hook.matcherEmpty'))
    return
  }
  if (!form.command.trim()) {
    ElMessage.error(t('settingsPanels.hook.commandEmpty'))
    return
  }
  saving.value = true
  try {
    const payload = {
      event: form.event,
      matcher: form.matcher.trim(),
      command: form.command.trim(),
      timeoutMs: form.timeoutSeconds * 1000,
      enabled: form.enabled,
    }
    const result =
      dialogMode.value === 'add'
        ? await window.electronAPI?.hooks?.add?.(payload)
        : await window.electronAPI?.hooks?.update?.(editingId.value, payload)
    if (result?.success && result.data) {
      snapshot.value = result.data
      dialogVisible.value = false
      ElMessage.success(dialogMode.value === 'add' ? t('settingsPanels.hook.added') : t('settingsPanels.hook.saved'))
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.hook.saveFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

async function toggleRule(rule: HookRule, value: boolean): Promise<void> {
  if (busyId.value) return
  busyId.value = rule.id
  try {
    const result = await window.electronAPI?.hooks?.update?.(rule.id, { enabled: value })
    if (result?.success && result.data) {
      snapshot.value = result.data
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.hook.toggleFailed'))
      await load()
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busyId.value = ''
  }
}

async function removeRule(rule: HookRule): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settingsPanels.hook.deleteConfirm', { matcher: rule.matcher, command: rule.command }),
      t('settingsPanels.hook.deleteTitle'),
      { confirmButtonText: t('settingsPanels.hook.confirmDelete'), cancelButtonText: t('settingsPanels.hook.confirmCancel'), type: 'warning' },
    )
  } catch {
    return // 用户取消
  }
  if (busyId.value) return
  busyId.value = rule.id
  try {
    const result = await window.electronAPI?.hooks?.remove?.(rule.id)
    if (result?.success && result.data) {
      snapshot.value = result.data
      if (testResult.value?.ruleId === rule.id) testResult.value = null
      ElMessage.success(t('settingsPanels.hook.deleted'))
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.hook.deleteFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busyId.value = ''
  }
}

async function testRule(rule: HookRule): Promise<void> {
  if (testingId.value) return
  testingId.value = rule.id
  testResult.value = null
  try {
    const result = await window.electronAPI?.hooks?.test?.(rule.id)
    if (result?.success && result.data) {
      testResult.value = { ruleId: rule.id, outcome: result.data.outcome }
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.hook.testFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    testingId.value = ''
  }
}

onMounted(load)
</script>

<template>
  <div class="hook-panel" data-testid="hook-panel">
    <div class="hook-panel__toolbar">
      <div class="hook-panel__heading">
        <span class="hook-panel__title">{{ t('settingsPanels.hook.title') }}</span>
        <span v-if="!loading && !loadFailed && apiAvailable" class="hook-panel__count">
          {{ t('settingsPanels.hook.count', { count: snapshot.rules.length }) }}<template v-if="snapshot.rules.length">{{ t('settingsPanels.hook.countEnabled', { count: enabledCount }) }}</template>
        </span>
        <el-switch
          v-if="apiAvailable && !loading && !loadFailed && snapshot.rules.length > 0"
          :model-value="snapshot.enabled"
          :loading="busyMaster"
          size="small"
          :active-text="t('settingsPanels.hook.masterSwitch')"
          inline-prompt
          data-testid="hook-master-switch"
          @update:model-value="onMasterToggle"
        />
      </div>
      <div class="hook-panel__toolbar-actions">
        <el-button size="small" type="primary" :disabled="!apiAvailable" @click="openAdd">
          <el-icon><Plus /></el-icon>
          {{ t('settingsPanels.hook.add') }}
        </el-button>
      </div>
    </div>

    <p class="hook-panel__note">
      {{ t('settingsPanels.hook.noteIntro') }}
      <strong>{{ t('settingsPanels.hook.notePre') }}</strong>{{ t('settingsPanels.hook.notePreMid') }}<code>{"decision":"block"}</code>{{ t('settingsPanels.hook.notePreAfterCode') }}<strong>{{ t('settingsPanels.hook.notePost') }}</strong>{{ t('settingsPanels.hook.notePostMid') }}
      <strong>{{ t('settingsPanels.hook.noteNoSandbox') }}</strong>{{ t('settingsPanels.hook.noteTail') }}<code>userData/audit/openclaw.audit.jsonl</code>{{ t('settingsPanels.hook.noteAuditTail') }}
    </p>

    <div v-if="loading" class="hook-panel__empty">{{ t('settingsPanels.hook.loading') }}</div>
    <div v-else-if="!apiAvailable" class="hook-panel__empty">{{ t('settingsPanels.hook.apiUnavailable') }}</div>
    <div v-else-if="loadFailed" class="hook-panel__empty">{{ t('settingsPanels.hook.loadFailed') }}</div>
    <div v-else-if="snapshot.rules.length === 0" class="hook-panel__empty" data-testid="hook-empty">
      {{ t('settingsPanels.hook.emptyA') }}<code>Bash</code>{{ t('settingsPanels.hook.emptyB') }}
    </div>
    <div v-else class="hook-panel__list">
      <div
        v-for="rule in snapshot.rules"
        :key="rule.id"
        :class="['hook-card', { 'hook-card--disabled': !rule.enabled || !snapshot.enabled }]"
        :data-testid="`hook-card-${rule.id}`"
      >
        <div class="hook-card__main">
          <div class="hook-card__name">
            <span :class="['hook-card__badge', `hook-card__badge--${rule.event === 'PreToolUse' ? 'pre' : 'post'}`]">
              {{ eventLabel(rule.event) }}
            </span>
            <code class="hook-card__matcher">{{ rule.matcher }}</code>
            <el-switch
              :model-value="rule.enabled"
              :loading="busyId === rule.id"
              size="small"
              :data-testid="'hook-rule-switch-' + rule.id"
              @update:model-value="toggleRule(rule, $event)"
            />
          </div>
          <div class="hook-card__command"><code>{{ rule.command }}</code></div>
          <div class="hook-card__meta">
            <span>{{ t('settingsPanels.hook.timeout', { s: Math.round(rule.timeoutMs / 1000) }) }}</span>
            <span v-if="!snapshot.enabled">{{ t('settingsPanels.hook.masterDisabled') }}</span>
            <span v-else-if="!rule.enabled">{{ t('settingsPanels.hook.ruleDisabled') }}</span>
          </div>
          <div v-if="testResult && testResult.ruleId === rule.id" class="hook-test-result" :data-testid="`hook-test-result-${rule.id}`">
            <div class="hook-test-result__head">
              <el-tag :type="decisionType(testResult.outcome.decision)" size="small">
                {{ t('settingsPanels.hook.testResult', { decision: decisionLabel(testResult.outcome.decision) }) }}
              </el-tag>
              <span class="hook-test-result__meta">
                {{ t('settingsPanels.hook.exitCode', { code: testResult.outcome.exitCode ?? '—', ms: testResult.outcome.durationMs }) }}
                <template v-if="testResult.outcome.timedOut">{{ t('settingsPanels.hook.timedOut') }}</template>
              </span>
            </div>
            <div v-if="testResult.outcome.reason" class="hook-test-result__reason">{{ testResult.outcome.reason }}</div>
            <pre v-if="testResult.outcome.stdout" class="hook-test-result__output">{{ testResult.outcome.stdout }}</pre>
            <pre v-if="testResult.outcome.stderr" class="hook-test-result__output hook-test-result__output--err">{{ testResult.outcome.stderr }}</pre>
          </div>
        </div>
        <div class="hook-card__action">
          <el-button
            size="small"
            :loading="testingId === rule.id"
            :data-testid="'hook-test-btn-' + rule.id"
            @click="testRule(rule)"
          >
            <el-icon><VideoPlay /></el-icon>
            {{ t('settingsPanels.hook.test') }}
          </el-button>
          <el-button size="small" @click="openEdit(rule)">
            <el-icon><EditPen /></el-icon>
            {{ t('settingsPanels.hook.edit') }}
          </el-button>
          <el-button
            size="small"
            type="danger"
            plain
            :loading="busyId === rule.id"
            :data-testid="'hook-delete-btn-' + rule.id"
            @click="removeRule(rule)"
          >
            <el-icon><Delete /></el-icon>
            {{ t('settingsPanels.hook.delete') }}
          </el-button>
        </div>
      </div>
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogMode === 'add' ? t('settingsPanels.hook.dialogTitleAdd') : t('settingsPanels.hook.dialogTitleEdit')"
      width="560px"
      :close-on-click-modal="false"
    >
      <el-form label-width="88px" label-position="left">
        <el-form-item :label="t('settingsPanels.hook.trigger')">
          <el-select v-model="form.event" style="width: 100%">
            <el-option :label="t('settingsPanels.hook.optionPre')" value="PreToolUse" />
            <el-option :label="t('settingsPanels.hook.optionPost')" value="PostToolUse" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settingsPanels.hook.matcher')">
          <el-input v-model="form.matcher" :placeholder="t('settingsPanels.hook.matcherPlaceholder')" data-testid="hook-form-matcher" />
          <div class="hook-form-hint">{{ t('settingsPanels.hook.matcherHintIntro') }}<code>*</code>{{ t('settingsPanels.hook.matcherHintMid') }}<code>*</code>{{ t('settingsPanels.hook.matcherHintTail') }}</div>
        </el-form-item>
        <el-form-item :label="t('settingsPanels.hook.command')">
          <el-input
            v-model="form.command"
            type="textarea"
            :rows="3"
            :placeholder="t('settingsPanels.hook.commandPlaceholder')"
            data-testid="hook-form-command"
          />
          <div class="hook-form-hint">
            {{ t('settingsPanels.hook.commandHintLine1') }}<code>hookEventName / tool_name / tool_input / tool_use_id / run_id / context_kind</code>{{ t('settingsPanels.hook.commandHintLine2') }}<code>ok / duration_ms / tool_result</code>{{ t('settingsPanels.hook.commandHintLine3') }}
          </div>
        </el-form-item>
        <el-form-item :label="t('settingsPanels.hook.timeoutLabel')">
          <el-input-number v-model="form.timeoutSeconds" :min="1" :max="120" :step="1" />
        </el-form-item>
        <el-form-item :label="t('settingsPanels.hook.enable')">
          <el-switch v-model="form.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">{{ t('settingsPanels.hook.cancel') }}</el-button>
        <el-button type="primary" :loading="saving" data-testid="hook-form-save" @click="saveDialog">{{ t('settingsPanels.hook.save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hook-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.hook-panel__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.hook-panel__toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.hook-panel__heading {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.hook-panel__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.hook-panel__count {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.hook-panel__note {
  margin: 0;
  font-size: var(--font-size-caption-1);
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}

.hook-panel__note code,
.hook-form-hint code {
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
}

.hook-panel__empty {
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
  padding: 20px 0;
}

.hook-panel__empty code {
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: var(--el-fill-color-light);
  font-size: var(--font-size-caption-2);
}

.hook-panel__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hook-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--radius-md);
  background: var(--el-bg-color);
}

.hook-card--disabled {
  opacity: 0.6;
}

.hook-card__main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hook-card__name {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.hook-card__badge {
  font-size: var(--font-size-caption-2);
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  white-space: nowrap;
}

.hook-card__badge--pre {
  color: var(--el-color-danger);
  background: var(--el-color-danger-light-9);
}

.hook-card__badge--post {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.hook-card__matcher {
  font-size: var(--font-size-caption-1);
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--el-fill-color-light);
  word-break: break-all;
}

.hook-card__command {
  min-width: 0;
}

.hook-card__command code {
  display: block;
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
  color: var(--el-text-color-regular);
  word-break: break-all;
  white-space: pre-wrap;
}

.hook-card__meta {
  display: flex;
  gap: 10px;
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.hook-card__action {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.hook-test-result {
  border: 1px dashed var(--el-border-color);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hook-test-result__head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.hook-test-result__meta {
  font-size: var(--font-size-caption-2);
  color: var(--el-text-color-secondary);
}

.hook-test-result__reason {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-regular);
}

.hook-test-result__output {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.5;
  padding: 6px 8px;
  border-radius: var(--radius-xs);
  background: var(--el-fill-color-light);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 120px;
  overflow: auto;
}

.hook-test-result__output--err {
  color: var(--el-color-danger);
}

.hook-form-hint {
  font-size: var(--font-size-caption-2);
  line-height: 1.6;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}
</style>
