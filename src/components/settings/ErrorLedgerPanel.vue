<template>
  <section class="error-ledger" aria-labelledby="error-ledger-title">
    <header class="error-ledger__header">
      <div>
        <h3 id="error-ledger-title">{{ t('errorLedger.title') }}</h3>
        <p>{{ t('errorLedger.desc') }}</p>
      </div>
      <button
        type="button"
        class="error-ledger__icon-button"
        :title="t('errorLedger.refresh')"
        :aria-label="t('errorLedger.refresh')"
        :disabled="loading"
        @click="load"
      >
        <el-icon :class="{ 'is-spinning': loading }"><Refresh /></el-icon>
      </button>
    </header>

    <div v-if="unsupported" class="error-ledger__state">{{ t('errorLedger.unsupported') }}</div>
    <div v-else-if="loading && !loaded" class="error-ledger__state">
      <el-skeleton :rows="3" animated />
    </div>
    <div v-else-if="error" class="error-ledger__state error-ledger__state--error" role="alert">
      {{ error }}
    </div>
    <template v-else>
      <div class="error-ledger__overview">
        <span class="error-ledger__total">{{ t('errorLedger.total') }} {{ summary.total }}</span>
        <span v-for="[kind, count] in summary.counts" :key="kind" class="error-ledger__kind">
          {{ kind }} × {{ count }}
        </span>
      </div>
      <div v-if="summary.recent.length === 0" class="error-ledger__state">
        {{ t('errorLedger.empty') }}
      </div>
      <template v-else>
        <div class="error-ledger__recent-title">{{ t('errorLedger.recentTitle') }}</div>
        <div class="error-ledger__list">
          <article v-for="(rec, idx) in summary.recent" :key="idx" class="error-ledger__item">
            <div class="error-ledger__item-head">
              <span class="error-ledger__kind" :data-kind="rec.kind">{{ rec.kind }}</span>
              <time :datetime="formatIso(rec.ts)">{{ formatTime(rec.ts) }}</time>
            </div>
            <div class="error-ledger__message">{{ rec.message }}</div>
            <div v-if="rec.source" class="error-ledger__source">{{ rec.source }}</div>
          </article>
        </div>
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Refresh } from '@element-plus/icons-vue'

/**
 * 错误台账诊断面板(inc-179:error:summary 转活)。
 *
 * ErrorLedger(electron/core)把渲染端错误按 kind 分类计数落盘,handler 与 preload 桥
 * (errors.summary)早齐备,代码注释明示「给设置页/诊断页未来消费」,但渲染端零消费者——
 * 用户遇到异常时无处查看应用报过什么错,台账只能人工翻 userData JSON。本面板把它接进
 * 设置页「关于」:总记录数 + 按类型计数 + 最近记录(后端升序返回,展示层倒序最新在前)。
 * 只读视图:台账无清空/删除 API,不造不存在的能力。数据形状逐字段防御归一(坏行过滤,
 * 与 inc-177 定价表同口径);API 缺失呈「不支持」态(浏览器直挂开发环境时如实呈现,不抛错)。
 */
interface ErrorLedgerRecord {
  ts: number
  kind: string
  message: string
  source: string
}

interface ErrorLedgerSummary {
  total: number
  counts: Array<[string, number]>
  recent: ErrorLedgerRecord[]
}

const { t } = useI18n()
const unsupported = ref(false)
const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const summary = ref<ErrorLedgerSummary>({ total: 0, counts: [], recent: [] })

function normalizeSummary(data: unknown): ErrorLedgerSummary {
  const raw = (data ?? {}) as { total?: unknown; counts?: unknown; recent?: unknown }
  const total = typeof raw.total === 'number' && Number.isFinite(raw.total) ? raw.total : 0
  const counts: Array<[string, number]> = []
  if (raw.counts && typeof raw.counts === 'object') {
    for (const [kind, value] of Object.entries(raw.counts as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) counts.push([kind, value])
    }
  }
  const recent: ErrorLedgerRecord[] = []
  if (Array.isArray(raw.recent)) {
    for (const item of raw.recent) {
      const rec = item as Partial<ErrorLedgerRecord> | null | undefined
      if (!rec || typeof rec !== 'object') continue
      const ts = typeof rec.ts === 'number' ? rec.ts : Number(rec.ts)
      if (!Number.isFinite(ts)) continue
      recent.push({
        ts,
        kind: typeof rec.kind === 'string' && rec.kind ? rec.kind : 'unclassified',
        message: typeof rec.message === 'string' ? rec.message : '',
        source: typeof rec.source === 'string' ? rec.source : '',
      })
    }
  }
  recent.reverse() // 后端按时间升序,诊断视图最新在前
  return { total, counts, recent }
}

function formatTime(ts: number): string {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? String(ts) : date.toLocaleString()
}

function formatIso(ts: number): string | undefined {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

async function load(): Promise<void> {
  if (loading.value) return
  if (typeof window.electronAPI?.errors?.summary !== 'function') {
    unsupported.value = true
    return
  }
  loading.value = true
  error.value = ''
  try {
    const result = await window.electronAPI.errors.summary()
    if (!result?.success) {
      error.value = result?.error || t('errorLedger.loadFailed')
      return
    }
    summary.value = normalizeSummary(result.data)
    loaded.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : t('errorLedger.loadFailed')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<style lang="scss" scoped>
.error-ledger {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.error-ledger__header,
.error-ledger__item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.error-ledger__header {
  align-items: flex-start;

  h3 {
    margin: 0;
    font-size: var(--font-size-body);
    font-weight: 600;
    color: var(--fg-primary);
  }

  p {
    margin: 4px 0 0;
    font-size: var(--font-size-caption-1);
    line-height: 1.5;
    color: var(--fg-tertiary);
  }
}

.error-ledger__icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  color: var(--fg-secondary);
  cursor: pointer;
  font: inherit;

  &:hover:not(:disabled) {
    border-color: var(--accent-base);
    color: var(--accent-base);
  }

  &:disabled {
    cursor: wait;
    opacity: 0.65;
  }
}

.error-ledger__overview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.error-ledger__total {
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  font-weight: 600;
}

.error-ledger__kind {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-2);
  font-weight: 600;
}

.error-ledger__recent-title {
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
}

.error-ledger__state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 84px;
  padding: 16px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.error-ledger__state--error {
  color: var(--danger);
}

.error-ledger__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.error-ledger__item {
  padding: 12px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.error-ledger__item-head {
  margin-bottom: 8px;

  time {
    color: var(--fg-tertiary);
    font-size: var(--font-size-caption-2);
  }
}

.error-ledger__message {
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.error-ledger__source {
  margin-top: 6px;
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.is-spinning {
  animation: error-ledger-spin 0.8s linear infinite;
}

@keyframes error-ledger-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>