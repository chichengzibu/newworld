<!--
  ToolCallCard — agent 工具调用可视化 (M1-C)

  【为什么需要这个组件】
  审计发现: LlmAgentBrainEvents 定义了 10 种事件(含 tool_call / tool_result),
  但此前【零生产订阅者】 —— 全部 emit 进虚空。用户看到的是一个输入框,
  发一句话后不知道 agent 在读哪个文件、跑什么命令、调哪个 MCP 工具。

  对"AI 自动化助手"来说,执行过程可见性是唯一真正重要的事。
  这个组件把 agent 的工具调用变成可读、可展开的时间线。

  设计取舍:
    - 默认折叠:普通用户关心"结果是什么",不是"怎么做的"
    - 展开可见:参数 + 返回值 + 耗时,开发者能定位失败原因
    - 失败高亮:失败的工具调用必须显眼,不能混在一堆成功里
    - 参数截断:大对象(文件内容/长列表)只显示摘要 + 字节数,
      避免把整个 tool result 塞进 DOM
-->
<template>
  <div class="tool-trace">
    <button
      v-if="entries.length > 0"
      type="button"
      class="trace-toggle"
      :aria-expanded="expanded"
      :aria-label="t(expanded ? 'chat.toolCollapse' : 'chat.toolExpand')"
      @click="expanded = !expanded"
    >
      <el-icon class="trace-icon"><Tools /></el-icon>
      <span class="trace-label">
        {{ t(running > 0 ? 'chat.toolCalling' : 'chat.toolCalled') }}
      </span>
      <span class="trace-summary">
        {{ t('chat.toolSuccess', { n: successCount }) }}<template v-if="failCount > 0">{{ t('chat.toolFail', { n: failCount }) }}</template>
        {{ t('chat.toolTotal', { n: pairedEntries.length }) }}
      </span>
      <span class="trace-total" v-if="totalDurationMs > 0">
        · {{ formatDuration(totalDurationMs) }}
      </span>
      <!-- 【inc-420】原型 pg 契约: 工具运行中 12 枚墨块逐枚点亮(70ms 错峰, steps 硬切) ——
         进度用「墨块逐枚亮起」表达, 而不是 spinner 空转 -->
    <span v-if="running > 0" class="pg-run" aria-hidden="true">
      <i v-for="n in 12" :key="n" :style="{ animationDelay: (n - 1) * 70 + 'ms' }"></i>
    </span>
    <el-icon class="trace-chevron">
        <ArrowUp v-if="expanded" /><ArrowDown v-else />
      </el-icon>
    </button>

    <div v-if="expanded" class="trace-body">
      <div
        v-for="(entry, idx) in pairedEntries"
        :key="`${entry.runId}-${entry.name}-${idx}`"
        class="trace-item"
        :class="entry.status"
      >
        <span class="trace-status-icon">
          <el-icon v-if="entry.status === 'ok'"><CircleCheck /></el-icon>
          <el-icon v-else-if="entry.status === 'failed'"><CircleClose /></el-icon>
          <el-icon v-else class="is-spin"><Loading /></el-icon>
        </span>

        <div class="trace-content">
          <div class="trace-head">
            <span class="trace-tool-name">{{ entry.name }}</span>
            <span v-if="entry.durationMs" class="trace-duration">
              {{ formatDuration(entry.durationMs) }}
            </span>
          </div>

          <div v-if="entry.status === 'running'" class="trace-progress">
            <div
              v-if="entry.total && entry.total > 0 && entry.progress !== undefined"
              class="trace-progress-row"
            >
              <div
                class="trace-progress-track"
                role="progressbar"
                :aria-valuemin="0"
                :aria-valuemax="entry.total"
                :aria-valuenow="entry.progress"
              >
                <span
                  class="trace-progress-fill"
                  :style="{ width: `${progressPercent(entry)}%` }"
                />
              </div>
              <span class="trace-progress-value">
                {{ entry.progress }}/{{ entry.total }} · {{ progressPercent(entry) }}%
              </span>
            </div>
            <span v-else class="trace-progress-label">{{ t('chat.runningShort') }}</span>
            <span v-if="entry.message" class="trace-progress-message">{{ entry.message }}</span>
          </div>

          <details v-if="entry.args && Object.keys(entry.args).length > 0" class="trace-detail">
            <summary class="trace-detail-label">{{ t('chat.paramsLabel') }}</summary>
            <pre class="trace-pre">{{ truncate(formatJson(entry.args)) }}</pre>
          </details>

          <details v-if="entry.error" class="trace-detail is-error" open>
            <summary class="trace-detail-label">{{ t('common.error') }}</summary>
            <pre class="trace-pre is-error">{{ truncate(entry.error) }}</pre>
          </details>
        </div>
      </div>

      <p v-if="pairedEntries.length === 0" class="trace-empty">
        {{ t('chat.noToolYet') }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed, ref } from 'vue'
import {
  Tools, ArrowDown, ArrowUp, CircleCheck, CircleClose, Loading,
} from '@element-plus/icons-vue'
import type { AgentTraceEntry } from '@/stores/chat'

const props = defineProps<{ entries: AgentTraceEntry[] }>()
const expanded = ref(false)

type TraceStatus = 'ok' | 'failed' | 'running'
type PairedTraceEntry = AgentTraceEntry & { status: TraceStatus }

/** 优先按 toolCallId 配对；无 id 的旧事件回落到最后一个同名运行项。 */
const pairedEntries = computed(() => {
  const out: PairedTraceEntry[] = []
  const findMatch = (entry: AgentTraceEntry): number => {
    if (entry.toolCallId) {
      return out.findIndex(item => item.runId === entry.runId && item.toolCallId === entry.toolCallId)
    }
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].runId === entry.runId && out[i].name === entry.name && out[i].status === 'running') {
        return i
      }
    }
    return -1
  }

  for (const e of props.entries) {
    if (e.type === 'tool_call') {
      out.push({ ...e, status: 'running' })
      continue
    }
    const index = findMatch(e)
    if (e.type === 'tool_progress') {
      if (index >= 0) {
        out[index] = {
          ...out[index],
          ...(e.progress === undefined ? {} : { progress: e.progress }),
          ...(e.total === undefined ? {} : { total: e.total }),
          ...(e.message ? { message: e.message } : {}),
        }
      }
      continue
    }
    const resultPatch = {
      status: e.ok ? 'ok' as const : 'failed' as const,
      durationMs: e.durationMs,
      error: e.error,
    }
    if (index >= 0) {
      out[index] = { ...out[index], ...resultPatch }
    } else {
      out.push({ ...e, ...resultPatch })
    }
  }
  return out
})

const successCount = computed(() => pairedEntries.value.filter(e => e.status === 'ok').length)
const failCount = computed(() => pairedEntries.value.filter(e => e.status === 'failed').length)
const running = computed(() => pairedEntries.value.filter(e => e.status === 'running').length)
const totalDurationMs = computed(() =>
  pairedEntries.value.reduce((sum, e) => sum + (e.durationMs ?? 0), 0),
)

function formatJson(v: unknown): string {
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

/** 大返回值不塞进 DOM —— 只给摘要和体积,详情可走 trace 查看器 */
function truncate(s: string, max = 800): string {
  if (s.length <= max) return s
  return `${s.slice(0, max)}\n${t('chat.truncatedNote', { n: s.length })}`
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function progressPercent(entry: AgentTraceEntry): number {
  if (entry.progress === undefined || !entry.total || entry.total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((entry.progress / entry.total) * 100)))
}
</script>

<style scoped>
.tool-trace {
  margin: 6px 0;
  border-left: 2px solid var(--border-base);
}

.trace-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: transparent;
  border: none;
  cursor: pointer;
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  border-radius: var(--radius-xs);
}
.trace-toggle:hover { background: var(--bg-hover); }
.trace-icon { font-size: var(--font-size-callout); }
.trace-summary, .trace-total { opacity: .75; }
.trace-chevron { font-size: var(--font-size-caption-2); }

.trace-body {
  margin-top: 4px;
  padding-left: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.trace-item {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: var(--font-size-caption-1);
}
.trace-status-icon { flex: none; margin-top: 2px; }
.trace-item.ok .trace-status-icon { color: var(--el-color-success); }
.trace-item.failed .trace-status-icon { color: var(--el-color-danger); }
.trace-item.running .trace-status-icon { color: var(--el-color-primary); }

.is-spin { animation: nw-spin 1s linear infinite; }

.trace-content { flex: 1; min-width: 0; }
.trace-head { display: flex; align-items: baseline; gap: 8px; }
.trace-tool-name { font-family: var(--font-family-mono); font-weight: 600; }
.trace-duration { font-size: var(--font-size-caption-2); opacity: .6; }

.trace-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 18px;
  margin-top: 3px;
  font-size: var(--font-size-caption-2);
}
.trace-progress-row { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.trace-progress-track {
  width: min(220px, 100%);
  height: 5px;
  flex: 1;
  overflow: hidden;
  background: var(--bg-hover);
  border-radius: var(--radius-pill);
}
.trace-progress-fill {
  display: block;
  height: 100%;
  background: var(--el-color-primary);
  border-radius: inherit;
  transition: width .18s ease;
}
.trace-progress-label, .trace-progress-value { flex: none; opacity: .72; }
.trace-progress-message {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: .68;
}

.trace-detail { margin-top: 2px; }
.trace-detail-label {
  cursor: pointer;
  font-size: var(--font-size-caption-2);
  opacity: .7;
  user-select: none;
}
.trace-pre {
  margin: 4px 0 0;
  padding: 6px 8px;
  background: var(--bg-hover);
  border-radius: var(--radius-xs);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  line-height: 1.5;
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.trace-pre.is-error { color: var(--el-color-danger); }

.trace-empty { font-size: var(--font-size-caption-2); opacity: .6; margin: 4px 0; }

/* 【inc-420】原型 pg-on 契约: 8px 墨块逐枚点亮 —— steps(1,end) 硬切 + forwards 驻留,
   未轮到的块保持 border-base 底色, 形成「进度在推进」的确定感 */
.pg-run {
  display: inline-flex;
  gap: 3px;
  margin-left: 2px;
}

.pg-run i {
  width: 8px;
  height: 8px;
  background: var(--border-base);
  animation: nw-pg-on 200ms steps(1, end) forwards;
}

@keyframes nw-pg-on {
  from { background: var(--border-base); }
  to { background: var(--fg-primary); }
}

@media (prefers-reduced-motion: reduce) {
  .pg-run i { animation: none; background: var(--fg-primary); }
}
</style>
