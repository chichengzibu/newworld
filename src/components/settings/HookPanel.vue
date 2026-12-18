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
 * userData/audit/hooks.audit.jsonl。「试运行」用合成载荷先核对再依赖。
 * 全程可选链防御：API 缺失（降级/测试环境）不崩溃,如实标注。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Delete, EditPen, Plus, VideoPlay } from '@element-plus/icons-vue'
import type { HookOutcome, HookRule, HookSnapshot } from '@/types/electron-api'

const EVENT_LABELS: Record<string, string> = {
  PreToolUse: '执行前拦截',
  PostToolUse: '执行后观察',
}

const DECISION_LABELS: Record<string, string> = {
  allow: '放行',
  block: '拦截',
  error: '错误(非阻断)',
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
  return EVENT_LABELS[event] ?? event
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
      ElMessage.success(value ? '已启用全部 hooks' : '已停用全部 hooks（规则保留）')
    } else {
      ElMessage.error(result?.error ?? '切换失败')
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
    ElMessage.error('matcher 不能为空')
    return
  }
  if (!form.command.trim()) {
    ElMessage.error('command 不能为空')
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
      ElMessage.success(dialogMode.value === 'add' ? '已添加 hook' : '已保存修改')
    } else {
      ElMessage.error(result?.error ?? '保存失败')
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
      ElMessage.error(result?.error ?? '切换失败')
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
      `确定删除 hook「${rule.matcher}」吗？命令：${rule.command}`,
      '删除 Hook',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' },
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
      ElMessage.success('已删除')
    } else {
      ElMessage.error(result?.error ?? '删除失败')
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
      ElMessage.error(result?.error ?? '试运行失败')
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
        <span class="hook-panel__title">生命周期 Hooks</span>
        <span v-if="!loading && !loadFailed && apiAvailable" class="hook-panel__count">
          共 {{ snapshot.rules.length }} 条<template v-if="snapshot.rules.length"> · 启用 {{ enabledCount }} 条</template>
        </span>
        <el-switch
          v-if="apiAvailable && !loading && !loadFailed && snapshot.rules.length > 0"
          :model-value="snapshot.enabled"
          :loading="busyMaster"
          size="small"
          active-text="总开关"
          inline-prompt
          data-testid="hook-master-switch"
          @update:model-value="onMasterToggle"
        />
      </div>
      <div class="hook-panel__toolbar-actions">
        <el-button size="small" type="primary" :disabled="!apiAvailable" @click="openAdd">
          <el-icon><Plus /></el-icon>
          新建 Hook
        </el-button>
      </div>
    </div>

    <p class="hook-panel__note">
      hook 是工具执行前后的用户扩展点（对齐 Claude Code hooks 语义）：
      <strong>执行前拦截</strong>在权限门放行后、工具执行前运行，命令退出码 2 或输出
      <code>{"decision":"block"}</code> 即拦截并把原因回喂模型；<strong>执行后观察</strong>只通知不拦截。
      命令经 stdin 收 JSON 载荷（工具名/参数/运行上下文），超时自动终止。
      <strong>命令以你的用户权限在本机执行，无沙箱隔离</strong>，请只配置可信命令；
      每次实际运行都记录在 <code>userData/audit/hooks.audit.jsonl</code>。
    </p>

    <div v-if="loading" class="hook-panel__empty">加载中…</div>
    <div v-else-if="!apiAvailable" class="hook-panel__empty">Hooks API 不可用（当前为降级环境）</div>
    <div v-else-if="loadFailed" class="hook-panel__empty">加载失败，请重启应用后重试</div>
    <div v-else-if="snapshot.rules.length === 0" class="hook-panel__empty" data-testid="hook-empty">
      还没有 hooks。点「新建 Hook」添加第一条规则，例如：matcher 填 <code>Bash</code>，命令填一条通知脚本，在每次命令执行前拦截或执行后记录。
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
            <span>超时 {{ Math.round(rule.timeoutMs / 1000) }}s</span>
            <span v-if="!snapshot.enabled">总开关已停用</span>
            <span v-else-if="!rule.enabled">本条已停用</span>
          </div>
          <div v-if="testResult && testResult.ruleId === rule.id" class="hook-test-result" :data-testid="`hook-test-result-${rule.id}`">
            <div class="hook-test-result__head">
              <el-tag :type="decisionType(testResult.outcome.decision)" size="small">
                试运行：{{ DECISION_LABELS[testResult.outcome.decision] ?? testResult.outcome.decision }}
              </el-tag>
              <span class="hook-test-result__meta">
                退出码 {{ testResult.outcome.exitCode ?? '—' }} · {{ testResult.outcome.durationMs }}ms
                <template v-if="testResult.outcome.timedOut"> · 超时终止</template>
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
            试运行
          </el-button>
          <el-button size="small" @click="openEdit(rule)">
            <el-icon><EditPen /></el-icon>
            编辑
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
            删除
          </el-button>
        </div>
      </div>
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogMode === 'add' ? '新建 Hook' : '编辑 Hook'"
      width="560px"
      :close-on-click-modal="false"
    >
      <el-form label-width="88px" label-position="left">
        <el-form-item label="触发时机">
          <el-select v-model="form.event" style="width: 100%">
            <el-option label="执行前拦截（PreToolUse）" value="PreToolUse" />
            <el-option label="执行后观察（PostToolUse）" value="PostToolUse" />
          </el-select>
        </el-form-item>
        <el-form-item label="匹配工具">
          <el-input v-model="form.matcher" placeholder="如 Bash / Read,Glob / web_* / *" data-testid="hook-form-matcher" />
          <div class="hook-form-hint">逗号分隔多个工具名；段尾 <code>*</code> 为前缀通配；<code>*</code> 匹配全部。</div>
        </el-form-item>
        <el-form-item label="命令">
          <el-input
            v-model="form.command"
            type="textarea"
            :rows="3"
            placeholder="以你的用户权限执行；JSON 载荷从 stdin 读入"
            data-testid="hook-form-command"
          />
          <div class="hook-form-hint">
            stdin JSON 字段：<code>hookEventName / tool_name / tool_input / tool_use_id / run_id / context_kind</code>（Post 另含 <code>ok / duration_ms / tool_result</code>）。
            退出码 0=放行，2=拦截（stderr 为原因），其他=非阻断错误。
          </div>
        </el-form-item>
        <el-form-item label="超时(秒)">
          <el-input-number v-model="form.timeoutSeconds" :min="1" :max="120" :step="1" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="hook-form-save" @click="saveDialog">保存</el-button>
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
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.hook-panel__count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.hook-panel__note {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}

.hook-panel__note code,
.hook-form-hint code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  font-size: 11px;
}

.hook-panel__empty {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  padding: 20px 0;
}

.hook-panel__empty code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  font-size: 11px;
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
  border-radius: 8px;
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
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 999px;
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
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  word-break: break-all;
}

.hook-card__command {
  min-width: 0;
}

.hook-card__command code {
  display: block;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
  word-break: break-all;
  white-space: pre-wrap;
}

.hook-card__meta {
  display: flex;
  gap: 10px;
  font-size: 11px;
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
  border-radius: 6px;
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
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.hook-test-result__reason {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.hook-test-result__output {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  padding: 6px 8px;
  border-radius: 4px;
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
  font-size: 11px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}
</style>
