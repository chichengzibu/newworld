<template>
  <div class="d3-demo">
    <h2>D3 一句话远程 Demo (Channel + Agent + Connector)</h2>
    <p class="d3-hint">模拟飞书发消息 → Agent 解析 → Calendar 查询 → 飞书回复</p>

    <el-card class="d3-controls">
      <div class="d3-row">
        <el-input v-model="userMessage" placeholder="输入用户消息,例如:帮我查今天日程"></el-input>
      </div>
      <div class="d3-row">
        <el-input v-model="userId" placeholder="飞书 userId"></el-input>
      </div>
      <div class="d3-row d3-actions">
        <el-button type="primary" @click="runDemo" :loading="isRunning" :disabled="!canRun">
          模拟飞书消息
        </el-button>
      </div>
    </el-card>

    <el-card v-if="lastResult" class="d3-result">
      <h3>运行结果</h3>
      <p v-if="lastResult.reply">
        <strong>Agent 回复:</strong>
        <pre class="d3-reply">{{ lastResult.reply }}</pre>
      </p>
      <p v-if="!lastResult.ok" class="d3-error">
        <strong>失败:</strong> {{ lastResult.error }}
      </p>
      <p v-if="lastResult.ok">
        查询: {{ lastResult.queryOk ? '成功' : '失败' }}；送达: {{ lastResult.delivered ? '成功' : '失败' }}
      </p>
    </el-card>

    <el-card class="d3-flow">
      <h3>流程</h3>
      <ol class="d3-steps">
        <li>飞书发送消息 <code>{{ userMessage || '(空)' }}</code></li>
        <li>ChannelRouter 路由到 D3 skill</li>
        <li>正则识别意图（当前仅支持「查今天日程」）</li>
        <li>CalendarConnector.list_today（当前未接真实日历，失败关闭）</li>
        <li>ChannelRouter.send → 飞书回复 <code>{{ lastResult?.reply?.split('\n')[0] ?? '(待运行)' }}</code></li>
      </ol>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'

const userMessage = ref('帮我查今天日程')
const userId = ref('ou_test_user_001')
const isRunning = ref(false)
const lastResult = ref<{ ok: boolean; reply?: string; error?: string; queryOk?: boolean; delivered?: boolean } | null>(null)

const canRun = computed(() => userMessage.value.trim().length > 0)

async function runDemo() {
  isRunning.value = true
  try {
    const result = await (window as unknown as { electronAPI: { demo: { runD3: (args: { userMessage: string; userId: string; channelId: string }) => Promise<{ success: boolean; data?: typeof lastResult.value; error?: string }> } } }).electronAPI.demo.runD3({ userMessage: userMessage.value, userId: userId.value, channelId: 'd3-demo' })
    if (result.success && result.data) {
      lastResult.value = result.data
    } else {
      lastResult.value = { ok: false, error: result.error ?? 'unknown' }
    }
  } finally {
    isRunning.value = false
  }
}
</script>

<style lang="scss" scoped>
.d3-demo {
  padding: var(--content-padding);
  max-width: var(--content-max-width);
  margin: 0 auto;
}

.d3-hint {
  color: var(--fg-secondary);
  font-size: var(--font-size-body);
  margin-bottom: var(--space-lg);
}

.d3-row {
  margin-bottom: var(--space-md);
}

.d3-actions {
  display: flex;
  gap: var(--space-sm);
}

.d3-result, .d3-flow {
  margin-top: var(--space-lg);
}

.d3-reply {
  background: var(--bg-elevated);
  border-radius: var(--radius-sm);
  padding: var(--space-sm);
  font-size: var(--font-size-caption-1);
  white-space: pre-wrap;
  font-family: var(--font-family-mono);
}

.d3-error {
  color: #c92a2a; /* demo 专用色值, 无等值令牌, 保留 (inc-450F) */
}

.d3-steps {
  padding-left: var(--space-lg);
  font-size: var(--font-size-body);
  line-height: 1.8;
}

code {
  background: var(--bg-elevated);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
}
</style>
