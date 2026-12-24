<template>
  <el-dialog
    v-model="visible"
    :title="t('elicitation.title')"
    width="560px"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    destroy-on-close
    @close="respond('cancel')"
  >
    <el-alert
      type="warning"
      :closable="false"
      show-icon
      :title="t('elicitation.serverTitle')"
      :description="t('elicitation.serverDesc')"
      style="margin-bottom: 14px"
    />

    <div class="server-line">
      <span>{{ t('elicitation.sourceLabel') }}</span>
      <code>{{ current?.server }}</code>
    </div>
    <div class="prompt-message">{{ current?.message }}</div>

    <el-form label-position="top" class="elicitation-form">
      <el-form-item
        v-for="[key, field] in fields"
        :key="key"
        :label="field.title || key"
        :required="isRequired(key)"
      >
        <el-select
          v-if="field.enum?.length"
          :model-value="values[key]"
          style="width: 100%"
          @update:model-value="(value: McpElicitationPrimitive) => values[key] = value"
        >
          <el-option
            v-for="option in field.enum"
            :key="String(option)"
            :label="String(option)"
            :value="option"
          />
        </el-select>
        <el-switch
          v-else-if="field.type === 'boolean'"
          :model-value="values[key] === true"
          @update:model-value="(value: boolean) => values[key] = value"
        />
        <el-input-number
          v-else-if="field.type === 'number' || field.type === 'integer'"
          :model-value="typeof values[key] === 'number' ? values[key] : undefined"
          :min="field.minimum"
          :max="field.maximum"
          :step="field.type === 'integer' ? 1 : undefined"
          :precision="field.type === 'integer' ? 0 : undefined"
          style="width: 100%"
          @update:model-value="(value: number | undefined) => values[key] = value"
        />
        <el-input
          v-else
          :model-value="typeof values[key] === 'string' ? values[key] : ''"
          :type="field.format === 'password' ? 'password' : 'text'"
          :show-password="field.format === 'password'"
          :maxlength="field.maxLength"
          autocomplete="off"
          @update:model-value="(value: string) => values[key] = value"
        />
        <div v-if="field.description" class="field-description">
          {{ field.description }}
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="respond('cancel')">{{ t('common.cancel') }}</el-button>
      <el-button @click="respond('decline')">{{ t('common.reject') }}</el-button>
      <el-button type="primary" :disabled="!canAccept" @click="respond('accept')">
        {{ t('common.submit') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type {
  McpElicitationPrimitive,
  McpElicitationPrompt,
} from '@/types/electron-api'

const visible = ref(false)
const current = ref<McpElicitationPrompt | null>(null)
const values = reactive<Record<string, McpElicitationPrimitive | undefined>>({})
let unsubscribe: (() => void) | null = null
let responded = false

const fields = computed(() => Object.entries(current.value?.requestedSchema.properties ?? {}))
const canAccept = computed(() => {
  const required = current.value?.requestedSchema.required ?? []
  return required.every((key) => {
    const value = values[key]
    return value !== undefined && value !== ''
  })
})

function isRequired(key: string): boolean {
  return current.value?.requestedSchema.required?.includes(key) === true
}

function resetValues(prompt: McpElicitationPrompt): void {
  for (const key of Object.keys(values)) delete values[key]
  for (const [key, field] of Object.entries(prompt.requestedSchema.properties)) {
    if (field.default !== undefined) {
      values[key] = field.default
    } else if (field.type === 'boolean' && prompt.requestedSchema.required?.includes(key)) {
      values[key] = false
    }
  }
}

function respond(action: 'accept' | 'decline' | 'cancel'): void {
  if (responded || !current.value) return
  responded = true
  const requestId = current.value.requestId
  const content: Record<string, McpElicitationPrimitive> = {}
  if (action === 'accept') {
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== '') content[key] = value
    }
  }
  try {
    window.electronAPI?.mcp?.replyElicitation(requestId, {
      action,
      ...(action === 'accept' ? { content } : {}),
    })
  } finally {
    for (const key of Object.keys(values)) delete values[key]
    visible.value = false
    current.value = null
    setTimeout(() => { responded = false }, 0)
  }
}

onMounted(() => {
  // 非 Electron 环境(纯浏览器预览/单测)无 preload 桥:静默跳过订阅,避免触发全局渲染错误兜底
  if (!window.electronAPI?.mcp) return
  unsubscribe = window.electronAPI.mcp.onElicitationRequest((prompt) => {
    if (!prompt?.requestId || !prompt.requestedSchema?.properties) return
    current.value = prompt
    resetValues(prompt)
    responded = false
    visible.value = true
  })
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<style lang="scss" scoped>
.server-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  color: var(--muted-foreground);
  font-size: var(--font-size-caption-1);

  code {
    color: var(--fg-primary);
    font-family: var(--font-family-mono);
    word-break: break-all;
  }
}

.prompt-message {
  margin-bottom: 18px;
  padding: 10px 12px;
  border-left: 3px solid var(--el-color-warning);
  background: var(--el-color-warning-light-9);
  white-space: pre-wrap;
  word-break: break-word;
}

.elicitation-form {
  max-height: 52vh;
  overflow-y: auto;
  padding-right: 4px;
}

.field-description {
  width: 100%;
  margin-top: 4px;
  color: var(--muted-foreground);
  font-size: var(--font-size-caption-1);
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
