<template>
  <div class="d5-demo">
    <h2>D5 录屏转技能</h2>

    <el-card class="d5-controls">
      <div class="d5-row">
        <el-input
          v-model="triggerPhrase"
          placeholder="触发短语(例如:批量重命名)"
        ></el-input>
      </div>
      <div class="d5-row">
        <el-input
          v-model="description"
          type="textarea"
          :rows="3"
          placeholder="描述你的操作步骤(可选)"
        ></el-input>
      </div>
      <div class="d5-row d5-actions">
        <el-button
          type="danger"
          :disabled="isRecording"
          @click="startRecording"
          :loading="isStarting"
        >
          开始录制
        </el-button>
        <el-button
          :disabled="!isRecording"
          @click="stopAndGenerate"
          :loading="isGenerating"
        >
          结束 & 生成 Skill
        </el-button>
      </div>
    </el-card>

    <el-card v-if="lastResult" class="d5-result">
      <h3>生成结果</h3>
      <p v-if="lastResult.ok">
        <strong>Skill 名称:</strong> <code>{{ lastResult.skillName }}</code><br />
        <strong>草稿路径:</strong> <code>{{ lastResult.draftPath }}</code><br />
        <strong>可执行:</strong> {{ lastResult.executable ? '是' : '否（仅草稿）' }}<br />
        <strong>帧数:</strong> {{ lastResult.frameCount }}<br />
        <strong>视觉分析帧数:</strong> {{ lastResult.analyzedFrameCount }}<br />
        <strong>时长:</strong> {{ lastResult.durationMs }}ms
      </p>
      <p v-if="lastResult.ok && lastResult.warning" class="d5-warning">
        {{ lastResult.warning }}
      </p>
      <p v-else class="d5-error">
        <strong>失败:</strong> {{ lastResult.error }}
      </p>
    </el-card>

    <div v-if="frames.length > 0" class="d5-frames">
      <h3>帧预览(共 {{ frames.length }} 帧)</h3>
      <div class="d5-frames-grid">
        <img
          v-for="(f, i) in frames"
          :key="i"
          :src="f.dataUrl"
          :alt="`frame-${i}`"
          class="d5-frame"
        />
      </div>
    </div>

    <div class="d5-log" v-if="logEntries.length > 0">
      <h3>日志</h3>
      <ul>
        <li
          v-for="(e, i) in logEntries"
          :key="i"
          :class="`d5-log-item d5-log-${e.kind}`"
        >
          <span class="d5-log-time">{{ e.time }}</span>
          <span class="d5-log-content">{{ e.content }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

interface D5Frame {
  dataUrl: string
  ts: number
}

interface D5Result {
  ok: boolean
  status?: 'draft-only'
  skillName?: string
  draftPath?: string
  executable?: false
  frameCount?: number
  analyzedFrameCount?: number
  durationMs?: number
  warning?: string
  error?: string
}

interface LogEntry {
  time: string
  content: string
  kind: 'info' | 'error'
}

const triggerPhrase = ref('')
const description = ref('')
const isRecording = ref(false)
const isStarting = ref(false)
const isGenerating = ref(false)
const frames = ref<D5Frame[]>([])
const lastResult = ref<D5Result | null>(null)
const logEntries = ref<LogEntry[]>([])

function appendLog(content: string, kind: 'info' | 'error' = 'info'): void {
  const now = new Date().toLocaleTimeString('zh-CN')
  logEntries.value.push({ time: now, content, kind })
}

async function startRecording(): Promise<void> {
  if (!window.electronAPI) {
    appendLog('当前非 Electron 环境,无法录制', 'error')
    return
  }
  isStarting.value = true
  try {
    frames.value = []
    lastResult.value = null
    appendLog('开始录制:结束时由主进程通过 ScreenVision 采样并生成 SKILL.md 草稿', 'info')
    isRecording.value = true
  } finally {
    isStarting.value = false
  }
}

async function stopAndGenerate(): Promise<void> {
  isGenerating.value = true
  try {
    appendLog('录制结束,生成 skill...', 'info')
    isRecording.value = false
    if (!window.electronAPI) {
      appendLog('当前非 Electron 环境', 'error')
      lastResult.value = { ok: false, error: 'non-electron' }
      return
    }
    const result = await (window as unknown as { electronAPI: { demo: { runD5: (args: { triggerPhrase: string; description?: string }) => Promise<{ success: boolean; data?: D5Result; error?: string }> } } }).electronAPI.demo.runD5({ triggerPhrase: triggerPhrase.value, description: description.value })
    if (result.success && result.data) {
      lastResult.value = result.data
      appendLog(`D5 草稿已生成: skillName=${result.data.skillName ?? '(空)'}, executable=false`, 'info')
    } else {
      lastResult.value = { ok: false, error: result.error ?? 'unknown' }
      appendLog(`D5 失败: ${result.error ?? 'unknown'}`, 'error')
    }
  } finally {
    isGenerating.value = false
  }
}
</script>

<style lang="scss" scoped>
.d5-demo {
  padding: var(--content-padding);
  max-width: var(--content-max-width);
  margin: 0 auto;
}

.d5-row {
  margin-bottom: var(--space-md);
}

.d5-actions {
  display: flex;
  gap: var(--space-sm);
}

.d5-result {
  margin-top: var(--space-lg);
}

.d5-error {
  color: #c92a2a; /* demo 专用色值, 无等值令牌, 保留 (inc-450F) */
}

.d5-warning {
  color: #8a5a00; /* demo 专用色值, 无等值令牌, 保留 (inc-450F) */
  font-size: var(--font-size-callout);
}

.d5-frames {
  margin-top: var(--space-lg);
}

.d5-frames-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: var(--space-sm);
}

.d5-frame {
  width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
}

.d5-log {
  margin-top: var(--space-lg);
}

.d5-log-item {
  list-style: none;
  padding: 4px 0;
  font-size: var(--font-size-callout);
}

.d5-log-time {
  margin-right: 8px;
  color: #888; /* demo 专用色值, 无等值令牌, 保留 (inc-450F) */
}

.d5-log-error {
  color: #c92a2a; /* demo 专用色值, 无等值令牌, 保留 (inc-450F) */
}
</style>
