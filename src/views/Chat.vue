<template>
  <div class="chat-page">
    <div class="chat-layout">
      <!-- 左侧会话列表 — 已抽出到 src/components/chat/ChatSidebar.vue -->
      <ChatSidebar
        :chat-sidebar-width="chatSidebarWidth"
        @new-chat="handleNewChat"
        @select="handleSelectConversation"
        @action="handleConversationAction"
        @unarchive="handleUnarchive"
        @batch-delete="handleBatchDelete"
        @batch-archive="handleBatchArchive"
        @start-resize="startChatSidebarResize"
      />

      <!-- 右侧聊天区域 -->
      <div class="chat-main">
        <template v-if="chatStore.currentConversation">
          <div class="chat-header">
            <div class="chat-info">
              <span class="chat-title">{{ chatStore.currentConversation.title }}</span>
              <el-tag v-if="chatStore.currentConversation.modelId" size="small" type="info">
                {{ getModelName(chatStore.currentConversation.providerId, chatStore.currentConversation.modelId) }}
              </el-tag>
            </div>
            <!-- NOVA #002: 生命体 Orb 状态区 (28px + i18n statusText; 纯展示, 不动消息逻辑) -->
            <div class="nova-orb-status nova-tech-surface nova-hud-corner" role="status" :aria-label="t(orbStore.statusText)" :title="orbTooltip">
              <NovaOrb
                :size="28"
                :state="orbStore.state"
                :breath-ms="orbStore.breathDuration"
                :activity="orbStore.activity"
                :token-rate="orbStore.tokenRate"
                :context-usage="orbStore.contextUsage"
                :pulse-seq="orbStore.pulseSeq"
              />
              <span class="nova-orb-text">{{ t(orbStore.statusText) }}<span v-if="orbStore.tokenRate > 0" class="nova-orb-rate"> · {{ orbStore.tokenRate }} tok/s<span v-if="orbStore.usageSource === 'exact'" class="nova-orb-exact" title="主进程真实 usage"> ✦</span></span></span>
            </div>
          </div>

           <div class="messages-container" ref="messagesContainer" @scroll="handleScroll">
             <!-- Hermes 记忆管理抽屉 — 已抽出到 src/components/chat/HermesMemoryDrawer.vue -->
             <HermesMemoryDrawer />

             <!-- Hermes记忆面板 -->
             <div v-if="hermesMemoryStore.showMemoryPanel" class="memory-panel">
               <div class="memory-panel-header">
                 <div class="memory-panel-title">
                   <el-icon class="memory-panel-icon" :size="16"><Memo /></el-icon>
                   <span>Hermes 记忆注入</span>
                 </div>
                 <div class="memory-panel-actions">
                   <el-switch 
                     v-model="hermesMemoryStore.memoryEnabled" 
                     active-text="启用" 
                     inactive-text="禁用"
                     size="small"
                   />
                   <el-button size="small" text @click="hermesMemoryStore.toggleMemoryPanel">
                     <el-icon><Close /></el-icon>
                   </el-button>
                 </div>
               </div>
               <div class="memory-panel-content">
                 <div v-if="!hermesMemoryStore.memoryEnabled" class="memory-disabled-hint">
                   记忆功能已禁用，模型无法访问您的偏好和习惯
                 </div>
                 <div v-else-if="!hermesMemoryStore.hasMemory" class="memory-empty-hint">
                   暂无记忆内容，您可以在系统设置中添加核心记忆
                 </div>
                 <div v-else class="memory-content">
                   <div v-if="hermesMemoryStore.coreMemory" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><EditPen /></el-icon> 核心记忆</div>
                     <div class="memory-section-content">{{ hermesMemoryStore.coreMemory }}</div>
                   </div>
                   <div v-if="hermesMemoryStore.experienceMemory" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><MagicStick /></el-icon> 经验记忆</div>
                     <div class="memory-section-content">{{ hermesMemoryStore.experienceMemory }}</div>
                   </div>
                   <div v-if="hermesMemoryStore.memories.length > 0" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><ChatDotRound /></el-icon> 对话记忆 ({{ hermesMemoryStore.memories.length }})</div>
                     <div class="memory-list">
                       <div 
                         v-for="mem in hermesMemoryStore.memories.slice(-5).reverse()" 
                         :key="mem.id" 
                         class="memory-item"
                       >
                         <div class="memory-item-time">{{ new Date(mem.timestamp).toLocaleString('zh-CN') }}</div>
                         <div class="memory-item-content">{{ mem.content }}</div>
                       </div>
                     </div>
                   </div>
                 </div>
               </div>
             </div>

             <!-- Phase 6: 任务执行状态显示 -->
             <div v-if="chatStore.executingTask" class="task-execution-status">
              <div class="task-status-header">
                <el-icon class="task-status-icon" :size="14"><Lightning /></el-icon>
                <span class="task-status-text">任务执行中...</span>
                <div class="task-status-spinner"></div>
              </div>
              <div v-if="chatStore.currentTaskResult?.steps?.length" class="task-steps-list">
                <div
                  v-for="step in chatStore.currentTaskResult.steps"
                  :key="step.order"
                  class="task-step-item"
                  :class="step.status"
                >
                  <span class="step-icon">
                    <el-icon :size="14" :class="['step-icon-svg', `is-${step.status}`]">
                      <component :is="stepStatusIcon(step.status)" />
                    </el-icon>
                  </span>
                  <span class="step-desc">{{ step.description }}</span>
                </div>
              </div>
            </div>

            <!-- 虚拟滚动列表:长对话只渲染可视区+缓冲,避免全量 DOM (大厂 Chat 体感优化) -->
            <div class="messages-list" @scroll="handleScroll">
              <div
                class="messages-virtual-inner"
                :style="{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }"
              >
                <div
                  v-for="row in virtualRows"
                  :key="row.message.id"
                  :data-index="row.index"
                  :ref="(el) => measureRow(el)"
                  class="message-outer"
                  :style="{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${row.start}px)` }"
                >
                  <div
                    class="message"
                    :class="[row.message.role, { streaming: row.message.status === 'streaming' }]"
                  >
                  <div class="message-avatar" :class="row.message.role">
                    <span v-if="row.message.role === 'assistant'" class="pixel-avatar">
                      <div class="pixel-avatar-inner">
                        <el-icon class="pixel-pip" :size="20" color="var(--accent-base)"><MagicStick /></el-icon>
                      </div>
                    </span>
                    <span v-else class="user-avatar"><el-icon :size="20"><User /></el-icon></span>
                  </div>
                <div class="message-content">
                  <!-- P1-4: thinking 可视化改用 ThinkingBlock (替代原 inline 实现) -->
                  <!-- 【P2】reasoningTokens 来自 provider 真实 usage,未回传时组件不显示计数 -->
                  <ThinkingBlock
                    v-if="row.message.thinking"
                    :reasoning="row.message.thinking"
                    :streaming="row.message.status === 'streaming'"
                    :reasoning-tokens="row.message.thinkingTokens"
                  />
                  <!-- 【M1-C】agent 工具调用可视化 —— 让用户看到 agent 在调用什么 -->
                  <ToolCallCard
                    v-if="chatStore.agentTrace.length > 0"
                    :entries="chatStore.agentTrace"
                  />
                  <!-- 【P3】并行子任务状态 —— 与工具轨迹并列，用户可以看见分派与完成情况 -->
                  <SubtaskPanel
                    v-if="chatStore.subtaskTrace.length > 0"
                    :entries="chatStore.subtaskTrace"
                  />
                  <!-- 任务执行结果详情 -->
                  <TaskResultCard 
                    v-if="row.message.taskResult"
                    :success="row.message.taskResult.success"
                    :duration="row.message.taskResult.duration"
                    :summary="row.message.taskResult.summary"
                    :error="row.message.taskResult.error"
                    :steps="row.message.taskResult.steps || []"
                    :defaultExpanded="false"
                  />
                  <!-- 【P3-补短】真实成品交付 —— 只有主进程 stat 过的文件才出现在这里 -->
                  <ArtifactPanel
                    v-if="row.message.artifacts && row.message.artifacts.length > 0"
                    :artifacts="row.message.artifacts"
                  />
                  <!-- 普通消息文本 -->
                  <div class="message-text" v-if="row.message.content && !row.message.taskResult">
                    <span v-html="renderMarkdown(row.message.content)"></span>
                    <span v-if="row.message.status === 'streaming'" class="typing-cursor">▋</span>
                  </div>
                  <div class="message-text loading" v-else-if="row.message.status === 'streaming'">
                    <span class="typing-cursor">▋</span>
                  </div>
                  <div class="message-text loading" v-else-if="row.message.status === 'sending'">
                    <span class="loading-dots">...</span>
                  </div>
                  <div class="message-error" v-if="row.message.error">
                    {{ row.message.error }}
                  </div>
                  <div class="message-actions" v-if="row.message.role === 'assistant' && row.message.content">
                    <el-tooltip :content="row.message.thinking ? '复制全部（含思考过程）' : '复制'">
                      <el-button size="small" text @click="handleCopy(row.message)">
                        <el-icon><CopyDocument /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <el-tooltip content="重新生成">
                      <el-button size="small" text @click="handleRegenerate(row.message.id)" :disabled="chatStore.sending">
                        <el-icon><RefreshRight /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <el-tooltip content="继续">
                      <el-button size="small" text @click="handleContinue" :disabled="chatStore.sending">
                        <el-icon><DArrowRight /></el-icon>
                      </el-button>
                    </el-tooltip>
                  </div>
                  <!-- 用户消息操作按钮 -->
                  <div class="message-actions" v-if="row.message.role === 'user' && row.message.content">
                    <el-tooltip content="复制">
                      <el-button size="small" text @click="handleCopy(row.message)">
                        <el-icon><CopyDocument /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <!-- 暂时隐藏未完善的功能 -->
                  </div>
                  <div class="message-meta">
                    <span class="message-time">{{ formatTime(row.message.timestamp) }}</span>
                    <el-tag v-if="row.message.modelId" size="small" type="info" class="model-tag">
                      {{ getModelName(row.message.providerId, row.message.modelId) }}
                    </el-tag>
                    <!-- 消息状态标签 -->
                    <span v-if="row.message.role === 'assistant'" class="message-status-tag">
                      <el-icon v-if="row.message.status === 'streaming'" class="status-icon"><Loading /></el-icon>
                      <span v-if="row.message.status === 'streaming'"> 生成中</span>
                      <span v-else-if="row.message.status === 'stopped'" class="status-stopped">（已停止生成）</span>
                      <span v-else-if="row.message.status === 'error'" class="status-error">{{ row.message.error }}</span>
                    </span>
                  </div>
                </div>
                </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 输入区已抽到 src/components/chat/ChatInput.vue -->
          <ChatInput
            v-model:model-value-provider="currentProviderId"
            v-model:model-value-model="currentModelId"
            v-model:model-value-input="inputMessage"
            :enabled-providers="enabledProviders"
            :current-models="currentModels"
            :can-select-model="canSelectModel"
            :attached-files="attachedFiles"
            :is-generating="chatStore.isGenerating"
            :quoted-message="chatStore.quotedMessage"
            @provider-change="handleProviderChange"
            @send="handleSend"
            @shift-enter="handleShiftEnter"
            @stop-generation="chatStore.stopGeneration"
            @drag-over="handleDragOver"
            @drop="handleDrop"
            @paste="handlePaste"
            @remove-attached="removeAttachedFile"
            @clear-attached="clearAllAttachedFiles"
            @clear-quoted="chatStore.clearQuotedMessage"
            @files-picked="processFiles"
          />
        </template>

        <div class="empty-chat" v-else>
          <div class="empty-content">
            <!-- NOVA #002: 空态 72px 生命体 Orb (缩小, 输入框才是主角) -->
            <div class="nova-empty-orb">
              <NovaOrb
                :size="72"
                :state="orbStore.state"
                :breath-ms="orbStore.breathDuration"
                :activity="orbStore.activity"
                :token-rate="orbStore.tokenRate"
                :context-usage="orbStore.contextUsage"
                :pulse-seq="orbStore.pulseSeq"
              />
            </div>
            <div class="empty-greeting">
              <h2 class="empty-title">{{ greetingText }}</h2>
              <p class="empty-desc">直接输入问题开始对话,或从下面的建议挑一个。</p>
            </div>

            <!-- NOVA #002: 3 条建议 chips (按能力/状态动态生成, 见 suggestionKeys; 点击填入输入框并发送) -->
            <div class="nova-suggest-chips" v-if="enabledProviders.length > 0" role="list">
              <button
                v-for="key in suggestionKeys"
                :key="key"
                class="nova-chip nova-tech-surface"
                role="listitem"
                @click="handleNovaSuggestion(key)"
              >
                {{ t(`orb.suggestions.${key}`) }}
              </button>
            </div>

            <!-- 空态同屏渲染输入框: 发送时 chatStore.sendMessage 自动创建会话 -->
            <div class="empty-input-host">
              <ChatInput
                v-model:model-value-provider="currentProviderId"
                v-model:model-value-model="currentModelId"
                v-model:model-value-input="inputMessage"
                :enabled-providers="enabledProviders"
                :current-models="currentModels"
                :can-select-model="canSelectModel"
                :attached-files="attachedFiles"
                :is-generating="chatStore.isGenerating"
                :quoted-message="chatStore.quotedMessage"
                @provider-change="handleProviderChange"
                @send="handleSend"
                @shift-enter="handleShiftEnter"
                @stop-generation="chatStore.stopGeneration"
                @drag-over="handleDragOver"
                @drop="handleDrop"
                @paste="handlePaste"
                @remove-attached="removeAttachedFile"
                @clear-attached="clearAllAttachedFiles"
                @clear-quoted="chatStore.clearQuotedMessage"
            @files-picked="processFiles"
              />
            </div>

            <div class="empty-tip" v-if="enabledProviders.length === 0">
              <el-icon><WarningFilled /></el-icon>
              <span>还没有配置 LLM 模型 — 先到 <a @click="$router.push('/models')">模型管理</a> 添加 OpenAI / Anthropic / 智谱 / Ollama 等</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 设置对话框 -->
    <el-dialog v-model="showSettings" title="对话设置" width="500px" transition-name="fade-scale">
      <el-form label-width="100px">
        <el-form-item label="温度 (Temperature)">
          <el-slider
            v-model="localSettings.temperature"
            :min="0"
            :max="2"
            :step="0.1"
            :format-tooltip="(val: number) => val.toFixed(1)"
          />
          <span class="setting-value">{{ localSettings.temperature.toFixed(1) }}</span>
        </el-form-item>
        <el-form-item label="最大长度 (Max Tokens)">
          <el-input-number
            v-model="localSettings.maxTokens"
            :min="100"
            :max="8192"
            :step="100"
          />
        </el-form-item>
        <el-form-item label="Top P">
          <el-slider
            v-model="localSettings.topP"
            :min="0"
            :max="1"
            :step="0.05"
            :format-tooltip="(val: number) => val.toFixed(2)"
          />
          <span class="setting-value">{{ localSettings.topP.toFixed(2) }}</span>
        </el-form-item>
        <el-form-item label="频率惩罚">
          <el-slider
            v-model="localSettings.frequencyPenalty"
            :min="-2"
            :max="2"
            :step="0.1"
            :format-tooltip="(val: number) => val.toFixed(1)"
          />
          <span class="setting-value">{{ localSettings.frequencyPenalty.toFixed(1) }}</span>
        </el-form-item>
        <el-form-item label="存在惩罚">
          <el-slider
            v-model="localSettings.presencePenalty"
            :min="-2"
            :max="2"
            :step="0.1"
            :format-tooltip="(val: number) => val.toFixed(1)"
          />
          <span class="setting-value">{{ localSettings.presencePenalty.toFixed(1) }}</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showSettings = false">取消</el-button>
        <el-button type="primary" @click="handleSaveSettings">保存</el-button>
      </template>
     </el-dialog>

     <!-- 任务确认对话框 -->
     <el-dialog
       v-model="chatStore.showTaskConfirmDialog"
       title="确认执行任务"
       width="600px"
       :close-on-click-modal="false"
       :close-on-press-escape="false"
     >
       <div class="task-confirm-content">
         <div class="task-confirm-instruction">
           <div class="task-confirm-label">执行指令：</div>
           <div class="task-confirm-text">{{ chatStore.pendingTaskPlan?.instruction }}</div>
         </div>
         
         <div class="task-confirm-steps">
           <div class="task-confirm-label">执行计划：</div>
           <div class="task-steps-preview">
             <div
               v-for="(step, index) in chatStore.pendingTaskPlan?.steps"
               :key="index"
               class="task-step-preview"
             >
               <span class="step-number">{{ step.order }}</span>
               <span class="step-desc">{{ step.description }}</span>
             </div>
           </div>
         </div>

         <el-alert
           type="info"
           :closable="false"
           class="task-confirm-alert"
         >
           <template #title>
             确认后将执行上述操作，请确保您已授予相应的权限
           </template>
         </el-alert>
       </div>

       <template #footer>
         <div class="task-confirm-actions">
           <el-button @click="chatStore.cancelExecuteTask">
             取消
           </el-button>
           <el-button 
             type="primary" 
             @click="handleConfirmExecute"
             :loading="chatStore.executingTask"
           >
             确认执行
           </el-button>
         </div>
       </template>
     </el-dialog>

     <!-- Phase 2: 任务预览确认对话框 -->
     <el-dialog
       v-model="showPreviewDialog"
       title="确认执行任务"
       width="700px"
       :close-on-click-modal="false"
       :close-on-press-escape="false"
     >
       <div class="preview-content">
         <div class="preview-instruction">
           <div class="preview-label">执行指令：</div>
           <div class="preview-text">{{ previewData?.originalInstruction }}</div>
         </div>

         <div class="preview-steps">
           <div class="preview-label">执行计划：</div>
           <div class="preview-steps-list">
             <div
               v-for="(step, index) in previewData?.steps"
               :key="index"
               class="preview-step-item"
             >
               <span class="preview-step-order">{{ step.order }}</span>
               <span class="preview-step-desc">{{ step.description }}</span>
             </div>
           </div>
         </div>

         <div v-if="hasEditableContent" class="preview-content-edit">
           <div class="preview-label">生成内容：</div>
           <el-input
             v-model="editedContent"
             type="textarea"
             :rows="10"
             placeholder="AI生成的内容显示在此..."
           />
         </div>

         <el-alert
           type="info"
           :closable="false"
           class="preview-alert"
         >
           <template #title>
             请确认上述操作和内容，您可以编辑内容或取消执行
           </template>
         </el-alert>
       </div>

       <template #footer>
         <div class="preview-actions">
           <el-button @click="handlePreviewCancel">
             <el-icon><Close /></el-icon>
             取消
           </el-button>
           <el-button 
             type="primary" 
             @click="handlePreviewConfirm"
             :loading="chatStore.executingTask"
           >
             <el-icon><Promotion /></el-icon>
             确认执行
           </el-button>
         </div>
       </template>
     </el-dialog>
   </div>
 </template>

<script setup lang="ts">
import { ref, computed, reactive, onMounted, watch, nextTick, onUnmounted } from 'vue';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { Promotion, CopyDocument, RefreshRight, DArrowRight, Close, Loading, WarningFilled, Memo, EditPen, MagicStick, ChatDotRound, Lightning, User, CircleCheck, CircleClose, Refresh, Clock } from '@element-plus/icons-vue';
// P1-6: marked + highlight.js 改动态导入,避免 vendor-text 988KB 进首屏
// (用户进入 Chat 页才会触发首条消息渲染,延迟加载 ≈0 感知)

import TaskResultCard from '@/components/chat/TaskResultCard.vue';
import HermesMemoryDrawer from '@/components/chat/HermesMemoryDrawer.vue';
import ThinkingBlock from '@/components/chat/ThinkingBlock.vue';
import ToolCallCard from '@/components/chat/ToolCallCard.vue';
import SubtaskPanel from '@/components/chat/SubtaskPanel.vue';
import ArtifactPanel from '@/components/chat/ArtifactPanel.vue';
import ChatSidebar from '@/components/chat/ChatSidebar.vue';
import ChatInput from '@/components/chat/ChatInput.vue';
import NovaOrb from '@/components/nova/NovaOrb.vue';
import { useChatStore } from '@/stores/chat';
import { useModelsStore } from '@/stores/models';
import { useExecutionModeStore } from '@/stores/executionMode';
import { useModelRouterStore } from '@/stores/modelRouter';
import { useHermesMemoryStore } from '@/stores/hermesMemory';
import { useGatewayStore } from '@/stores/gateway';
import { usePermissionsStore } from '@/stores/permissions';
import { useOrbStore } from '@/stores/orb';

// P1-6: marked + highlight.js/core 首次渲染消息时再加载
// 用 lib/core (不带全语言注册),仅按需注册 10 种常用语言
// 避免 import 'highlight.js' 触发全 190+ 语言自动注册 (chunk ~947KB)
const COMMON_LANGS = [
  'javascript', 'typescript', 'python', 'java', 'go',
  'json', 'xml', 'sql', 'bash', 'css',
] as const;

let markedInstance: typeof import('marked')['marked'] | null = null;
let hljsInstance: typeof import('highlight.js').default | null = null;
let markdownReady: Promise<void> | null = null;
async function ensureMarkdownLoaded(): Promise<void> {
  if (markdownReady) return markdownReady;
  markdownReady = (async () => {
    // 静态导入 (避免动态模板字符串在浏览器运行时的 specifier 解析失败:
    //   "Failed to resolve module specifier 'highlight.js/lib/languages/javascript'")
    // 浏览器原生 dynamic import 不支持裸路径模板字符串拼接, 必须静态化或用 import.meta.glob
    const [{ marked }, hljsMod, jsLang, tsLang, pyLang, javaLang, goLang,
      jsonLang, xmlLang, sqlLang, bashLang, cssLang] = await Promise.all([
      import('marked'),
      import('highlight.js/lib/core'),
      import('highlight.js/lib/languages/javascript'),
      import('highlight.js/lib/languages/typescript'),
      import('highlight.js/lib/languages/python'),
      import('highlight.js/lib/languages/java'),
      import('highlight.js/lib/languages/go'),
      import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/xml'),
      import('highlight.js/lib/languages/sql'),
      import('highlight.js/lib/languages/bash'),
      import('highlight.js/lib/languages/css'),
    ])
    hljsInstance = hljsMod.default
    // 注册常用 10 种语言
    hljsInstance.registerLanguage('javascript', jsLang.default)
    hljsInstance.registerLanguage('typescript', tsLang.default)
    hljsInstance.registerLanguage('python', pyLang.default)
    hljsInstance.registerLanguage('java', javaLang.default)
    hljsInstance.registerLanguage('go', goLang.default)
    hljsInstance.registerLanguage('json', jsonLang.default)
    hljsInstance.registerLanguage('xml', xmlLang.default)
    hljsInstance.registerLanguage('sql', sqlLang.default)
    hljsInstance.registerLanguage('bash', bashLang.default)
    hljsInstance.registerLanguage('css', cssLang.default)
    marked.setOptions({ breaks: true, gfm: true })
    marked.use({
      renderer: {
        code(code: string, lang?: string): string {
          if (lang && hljsInstance!.getLanguage(lang)) {
            return `<pre><code class="hljs language-${lang}">${hljsInstance!.highlight(code, { language: lang }).value}</code></pre>`
          }
          // 未知 / 未注册语言: 跳过高亮,escape HTML
          return `<pre><code class="hljs">${escapeHtml(code)}</code></pre>`
        }
      }
    } as unknown as Parameters<typeof marked.use>[0])
    markedInstance = marked
  })()
  return markdownReady
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
}

// 提前开始加载,利用 idle 时间
void ensureMarkdownLoaded();

const chatStore = useChatStore();
const modelsStore = useModelsStore();
const executionModeStore = useExecutionModeStore();
const modelRouterStore = useModelRouterStore();
const hermesMemoryStore = useHermesMemoryStore();
const gatewayStore = useGatewayStore();
const permissionsStore = usePermissionsStore();
// NOVA #002: Orb 状态机 (M4 预留 listening/speaking; 本版 Chat 只驱动 thinking/idle)
const orbStore = useOrbStore();
const { t } = useI18n();
const route = useRoute();

// NW: 上下文占用
// 【v4.9 修正数据源优先级】此前这里无条件用「字符数/4 ÷ 128k」覆盖 contextUsage ——
// 即使主进程已经把 provider 回传的真实 promptTokens 送来了，也会被估算值盖掉。
// 现在：真实 usage 优先（setExactUsage 写入），这里只在"还没有真实值"时兜底估算。
// 窗口容量归 orb store 管（contextLimit，可由 provider 的 contextWindow 更新）。
watch(
  () => {
    const msgs = chatStore.currentConversation?.messages ?? [];
    let chars = 0;
    for (const m of msgs) chars += (m.content?.length ?? 0) + (m.thinking?.length ?? 0);
    return chars;
  },
  (chars) => {
    // 估算兜底：provider 不回传 usage 时至少有个大致概念（真实值到了自动覆盖）
    orbStore.setEstimatedContext((chars / 4));
  },
  { immediate: true },
);

// NW: 生命体征悬浮说明 — 呼吸快慢/神经放电/token 消耗都有数据含义
const orbTooltip = computed(() => {
  const ctx = Math.round(orbStore.contextUsage * 100);
  const exact = orbStore.usageSource === 'exact';
  const source = exact ? '真实 usage' : '流式估算';
  const lines = [
    `状态: ${t(orbStore.statusText)}`,
    `呼吸周期: ${(orbStore.breathDuration / 1000).toFixed(2)}s`,
    `神经激活: ${Math.round(orbStore.activity * 100)}%`,
    `生成速率: ${orbStore.tokenRate} tok/s（${source}）`,
    `上下文占用: ${ctx}%（累计 ${orbStore.tokenCount} tokens）`,
  ];
  if (exact) {
    lines.push(`输入: ${orbStore.exactPromptTokens} / 输出: ${orbStore.exactCompletionTokens} tokens`);
    // 只在 provider 真回传时显示 —— 没有数据就别拿估算值冒充
    if (orbStore.exactReasoningTokens > 0) lines.push(`思考: ${orbStore.exactReasoningTokens} tokens`);
    if (orbStore.usageModel) lines.push(`模型: ${orbStore.usageModel}`);
  }
  return lines.join('\n');
});
const router = useRouter();

const inputMessage = ref('');
const chatSidebarWidth = ref(280);
const CHAT_SIDEBAR_MIN_WIDTH = 200;

// P5-UX: 快速提示词模板组件已在首屏精简中移除(与建议 chips 重复)

const greetingText = computed(() => {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了 — 还有我能帮的吗?'
  if (hour < 12) return '早上好'
  if (hour < 14) return '中午好,该吃饭啦'
  if (hour < 18) return '下午好,继续加油'
  if (hour < 22) return '晚上好,辛苦了一天'
  return '深夜了 — 别忘了休息'
})

/** 任务步骤状态 → Element Plus icon 名 */
function stepStatusIcon(status: string): string {
  switch (status) {
    case 'success': return 'CircleCheck'
    case 'failed': return 'CircleClose'
    case 'running': return 'Refresh'
    default: return 'Clock'
  }
}

const CHAT_SIDEBAR_MAX_WIDTH = 400;
let isChatSidebarResizing = false;

function startChatSidebarResize(_e: MouseEvent): void {
  isChatSidebarResizing = true;
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', handleChatSidebarResize);
  document.addEventListener('mouseup', stopChatSidebarResize);
}

function handleChatSidebarResize(e: MouseEvent): void {
  if (!isChatSidebarResizing) return;
  
  const newWidth = e.clientX;
  if (newWidth >= CHAT_SIDEBAR_MIN_WIDTH && newWidth <= CHAT_SIDEBAR_MAX_WIDTH) {
    chatSidebarWidth.value = newWidth;
  }
}

function stopChatSidebarResize(): void {
  isChatSidebarResizing = false;
  document.body.style.userSelect = '';
  document.removeEventListener('mousemove', handleChatSidebarResize);
  document.removeEventListener('mouseup', stopChatSidebarResize);
  // 保存宽度到本地存储
  localStorage.setItem('chatSidebarWidth', chatSidebarWidth.value.toString());
}

interface AttachedFile {
  id: string;
  name: string;
  size: number;
  type: 'image' | 'document';
  mimeType: string;
  url?: string;
  base64?: string;
  path?: string;
  content?: string;
}

const attachedFiles = ref<AttachedFile[]>([]);
const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const ALLOWED_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h',
  '.html', '.css', '.scss', '.vue', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg',
  '.log', '.csv', '.sql',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico',
  '.pdf',
  '.xlsx', '.xls', '.docx', '.doc'
]);

const showSettings = ref(false);
const messagesContainer = ref<HTMLElement | null>(null);

// ============ 虚拟滚动 (大厂 Chat 体感优化) ============
// 长对话只渲染可视区 + overscan 缓冲,避免全量 DOM 导致滚动卡顿。
const messages = computed(() => chatStore.currentConversation?.messages ?? []);
// 【M4-K 修复 —— 这是个藏了 36 天的 P0】
// `useVirtualizer` 返回的是 **Ref<Virtualizer>**,不是 Virtualizer 实例。
//   · 模板里写 `virtualizer.getTotalSize()` **没事** —— Vue 模板会自动解包顶层 ref
//   · 脚本里写 `virtualizer.getVirtualItems()` **必炸** —— 脚本不解包
// 实测症状:打开任何**有消息的会话** → `getVirtualItems is not a function` →
// paintFatalError 盖一层全屏红框 → **整个聊天界面不可用**(2026-10-09 引入,
// 一直带在 master 上;之前没人发现,是因为实跑只覆盖了首屏空状态)。
//
// 为什么 typecheck 一直是绿的:上一版用 `as unknown as Virtualizer<...>`
// 断言把类型错误一并吞了。**断言能骗过 tsc,骗不过运行期** —— 现已删掉断言,
// 让类型系统继续守着这条线。
//
// 【顺手修掉原注释里的已知限制】count 之前是**初始长度快照**
// (options 是普通对象 → vue-virtual 只监听 options 的**对象引用**,不追踪 count 字段)
// → 会话消息动态增减时 count 不重算 → 新消息可能不渲染。
// vue-virtual 的正确用法是**把整个 options 作为响应式源**:
//   useVirtualizer(computed(() => ({...})))
// 它的 watch(() => unref(options)) 会在 options 变化时 setOptions → count 跟上。
const virtualizer = useVirtualizer(computed(() => ({
  count: messages.value.length,
  getScrollElement: () => messagesContainer.value,
  estimateSize: () => 140,
  overscan: 8,
  getItemKey: (index) => messages.value[index]?.id ?? index,
})));
// 模板 ref 回调的 el 类型偏宽 (Element | ComponentPublicInstance | null),
// measureElement 只要 Element | null —— 收窄包装 (el 为 null 时返回 null, 组件实例丢弃)
const measureRow = (el: unknown): void => {
  const node = (el instanceof Element ? el : null) as Element | null
  virtualizer.value.measureElement(node)
}
// 把每条消息对象挂到虚拟行上,模板用 row.message 访问
const virtualRows = computed(() =>
  virtualizer.value.getVirtualItems().map((vi) => ({
    ...vi,
    message: messages.value[vi.index],
  }))
);
// (P1-4: expandedThinking 移除 — ThinkingBlock 内部管理展开状态)
const isAtBottom = ref(true); // 用户是否在聊天底部


// Phase 2: 任务预览确认状态
const showPreviewDialog = ref(false);
const previewData = ref<any>(null);
const editedContent = ref('');
let previewResolve: ((result: { confirmed: boolean; editedContent?: string }) => void) | null = null;

const hasEditableContent = computed(() => {
  if (!previewData.value?.steps) return false;
  return previewData.value.steps.some((step: any) => step.contentFull);
});

function handlePreviewCancel() {
  showPreviewDialog.value = false;
  if (previewResolve) {
    previewResolve({ confirmed: false });
    previewResolve = null;
  }
}

async function handlePreviewConfirm() {
  showPreviewDialog.value = false;
  if (previewResolve) {
    previewResolve({ confirmed: true, editedContent: hasEditableContent.value ? editedContent.value : undefined });
    previewResolve = null;
  }
}

// 监听预览事件
function listenForPreviewEvents() {
  if (typeof window.electronAPI?.task?.onPreview !== 'function') return;

  const unsubscribe = window.electronAPI.task.onPreview((data: any) => {
    previewData.value = data;
    showPreviewDialog.value = true;

    if (hasEditableContent.value && data.steps.length > 0) {
      const firstStep = data.steps[0];
      editedContent.value = firstStep.contentFull || firstStep.contentPreview || '';
    }

    return new Promise((resolve) => {
      previewResolve = resolve;
    });
  });

  return unsubscribe;
}

const localSettings = reactive({
  temperature: 0.7,
  maxTokens: 4096,
  topP: 1.0,
  frequencyPenalty: 0.0,
  presencePenalty: 0.0
});

const enabledProviders = computed(() => {
  const result = modelsStore.enabledProviders;
  console.log('[Chat] enabledProviders:', result.map(p => ({
    id: p.id,
    name: p.name,
    type: p.type,
    enabled: p.enabled,
    models: p.models
  })));
  return result;
});

/**
 * 当前选择的 Provider ID
 * 直接绑定到当前会话的 providerId，如果没有则使用全局最后使用的
 */
const currentProviderId = computed({
  get: () => chatStore.currentConversation?.providerId || chatStore.lastProviderId,
  set: (val: string | null) => {
    if (val && chatStore.currentConversationId) {
      console.log('[Chat] 切换供应商: provider=' + val);
      chatStore.setCurrentModel(val, '');
    } else if (val) {
      chatStore.lastProviderId = val;
    }
  }
});

const currentModelId = computed({
  get: () => chatStore.currentConversation?.modelId || chatStore.lastModelId,
  set: (val: string | null) => {
    if (val && chatStore.currentProviderId && chatStore.currentConversationId) {
      console.log('[Chat] 切换模型: provider=' + chatStore.currentProviderId + ', model=' + val);
      chatStore.setCurrentModel(chatStore.currentProviderId, val);
    } else if (val && chatStore.currentProviderId) {
      chatStore.lastModelId = val;
    }
  }
});

/**
 * 当前 Provider 下的模型列表
 */
const currentModels = computed(() => {
  if (!currentProviderId.value) return [];
  const provider = modelsStore.getProviderById(currentProviderId.value);
  return provider?.models || [];
});

/**
 * 是否可以选择模型
 */
const canSelectModel = computed(() => !!currentProviderId.value);

// 检查当前选择的模型是否在可用模型列表中
watch([currentProviderId, currentModels], () => {
  if (currentProviderId.value && currentModelId.value) {
    const modelExists = currentModels.value.some(m => m.id === currentModelId.value);
    if (!modelExists) {
      // 当前选择的模型不在可用列表中，需要重置
      console.log('[Chat] 当前选择的模型不再可用，重置选择');
      if (currentModels.value.length > 0) {
        const provider = modelsStore.getProviderById(currentProviderId.value);
        if (provider?.defaultModel && currentModels.value.some(m => m.id === provider.defaultModel)) {
          currentModelId.value = provider.defaultModel;
        } else {
          currentModelId.value = currentModels.value[0].id;
        }
      } else {
        currentModelId.value = null;
      }
      ElMessage.warning('当前选择的模型不再可用，已自动重置');
    }
  }
});

// (P1-3b: displayedConversations / searchKeyword / handleSearch / recentConversations 已抽到 ChatSidebar.vue)

/**
 * 当前选择的权限集ID
 */
// (currentPermissionSetId unused: was 用于 v-model 绑定,模板未使用)

/**
 * 获取权限集图标
 */
// (getSetIcon unused: 模板未使用)

/**
 * 处理权限集变更
 */
// (handlePermissionSetChange unused: 模板未使用)

onMounted(async () => {
  chatStore.initialize();
  await modelsStore.fetchProviders();
  await executionModeStore.fetchMode();
  await hermesMemoryStore.fetchMemories();
  await permissionsStore.fetchPermissionSets();

  if (chatStore.settings) {
    Object.assign(localSettings, chatStore.settings);
  }

  // 如果当前会话有模型配置，确保选择器显示正确
  const currentConv = chatStore.currentConversation;
  if (currentConv?.providerId) {
    console.log('[Chat] 初始化模型选择:', currentConv.providerId, currentConv.modelId);
  }
  
  // Phase 2: 启动预览事件监听
  listenForPreviewEvents();
  
  // 处理从首页跳转过来的示例指令
  if (route.query.prompt) {
    inputMessage.value = route.query.prompt as string;
  }
  
  // 从本地存储恢复聊天侧边栏宽度
  const savedChatSidebarWidth = localStorage.getItem('chatSidebarWidth');
  if (savedChatSidebarWidth) {
    const parsedWidth = parseInt(savedChatSidebarWidth);
    if (parsedWidth >= CHAT_SIDEBAR_MIN_WIDTH && parsedWidth <= CHAT_SIDEBAR_MAX_WIDTH) {
      chatSidebarWidth.value = parsedWidth;
    }
  }

  // 监听命令面板事件 (Cmd+K 联动)
  window.addEventListener('cmd:new-chat', handleNewChat)
  window.addEventListener('cmd:fill-chat', handleFillChat as EventListener)

  // 初始加载完成后，滚动到底部（即时）
  nextTick(() => {
    scrollToBottom(true, true);
  });
});

function handleFillChat(e: CustomEvent<{ text: string }>): void {
  const text = e.detail?.text || ''
  inputMessage.value = text
  nextTick(() => {
    const el = document.querySelector('.input-area textarea') as HTMLTextAreaElement | null
    el?.focus()
  })
}

onUnmounted(() => {
  document.removeEventListener('mousemove', handleChatSidebarResize);
  document.removeEventListener('mouseup', stopChatSidebarResize);
  window.removeEventListener('cmd:new-chat', handleNewChat);
  window.removeEventListener('cmd:fill-chat', handleFillChat as EventListener);
});

// 监听对话切换
watch(() => chatStore.currentConversationId, () => {
  // 切换对话时即时滚动到底部
  nextTick(() => {
    scrollToBottom(true, true);
  });
});

/**
 * 检测用户是否在聊天底部（50px 阈值）
 */
function checkIsAtBottom(): boolean {
  if (!messagesContainer.value) return true;
  const container = messagesContainer.value;
  const threshold = 50; // 距离底部 50px 以内认为是在底部
  return container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
}

/**
 * 滚动到底部（智能判断）
 */
function scrollToBottom(force = false, instant = false): void {
  nextTick(() => {
    const len = messages.value.length;
    if (len === 0) return;
    // 智能判断：如果用户向上滚动超过 50px，且不是强制滚动，则不滚动
    if (!force && !checkIsAtBottom()) {
      return;
    }
    // 虚拟滚动:滚动到最后一条(对齐底部),流式输出时持续跟随
    virtualizer.value.scrollToIndex(len - 1, {
      align: 'end',
      behavior: instant ? 'auto' : 'smooth',
    });
    isAtBottom.value = true;
  });
}

/**
 * 处理滚动事件，更新isAtBottom状态
 */
function handleScroll(): void {
  isAtBottom.value = checkIsAtBottom();
}

// 监听消息数量变化
watch(() => chatStore.currentConversation?.messages.length, () => {
  // 消息数量变化时，滚动到底部（只有在用户原本在底部时才滚动）
  scrollToBottom(false);
});

// 监听每条消息的内容变化（针对流式输出）
watch(() => {
  const conv = chatStore.currentConversation;
  if (!conv || conv.messages.length === 0) return null;
  // 只检查最后一条助手消息的长度变化
  const lastMsg = conv.messages[conv.messages.length - 1];
  if (lastMsg.role === 'assistant') {
    return lastMsg.content?.length || 0;
  }
  return null;
}, (newLength, oldLength) => {
  // 只有在内容增加且用户在底部时才滚动
  if (newLength && oldLength && newLength > oldLength && isAtBottom.value) {
    // 节流：只有内容增长一定长度才滚动
    if (newLength - oldLength > 5) {
      scrollToBottom(false);
    }
  }
}, { deep: true });

// NOVA #002: 流式回复结束 → Orb 回 idle (监听最后一条 assistant 消息 status 退出 streaming)
watch(() => {
  const conv = chatStore.currentConversation;
  const msgs = conv?.messages ?? [];
  const last = msgs[msgs.length - 1];
  return last && last.role === 'assistant' ? last.status : null;
}, (status) => {
  if (status && status !== 'streaming' && status !== 'sending') {
    // M1 语义: 回复结束/失败/停止 → 一次交互结束 → 归位 idle (finish 为生命周期出口,
    // 不走 setState 优先级判定 — thinking/speaking/listening 可回 idle, idle/hidden 幂等)
    orbStore.finish('nova#002 reply settled');
  }
});

function getModelName(providerId?: string, modelId?: string): string {
  if (!providerId || !modelId) return '未知模型';
  const provider = modelsStore.getProviderById(providerId);
  if (!provider) return modelId;
  const model = provider.models.find(m => m.id === modelId);
  return model?.name || modelId;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function renderMarkdown(content: string): string {
  // 异步加载时 fallback: 简单转义,不让用户看到空白
  if (!markedInstance) {
    // 异步触发加载,本次返回转义后纯文本
    void ensureMarkdownLoaded();
    return content.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  }
  return markedInstance.parse(content) as string;
}

async function handleCopy(message: any): Promise<void> {
  try {
    let text = '';
    
    // 如果有思考过程，添加到复制内容中
    if (message.thinking) {
      text += '【思考过程】\n' + message.thinking + '\n\n';
    }
    
    // 添加正文
    text += message.content;
    
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制');
  } catch {
    ElMessage.error('复制失败');
  }
}

async function handleRegenerate(messageId: string): Promise<void> {
  const conv = chatStore.currentConversation;
  if (!conv) return;

  /**
   * 【M4-F】用户点「重新生成」= 明确不要上一条答复。
   * 这是可采集的**最强负面信号**(比任何关键词判断都硬)——
   * 用户主动花了一次 token 来换答案,就是不满意。
   */
  try {
    void (window as any).electronAPI?.learning?.recordAcceptance?.({
      conversationId: conv.id,
      messageId,
      verdict: 'rejected',
      reason: '用户点击了「重新生成」',
    });
  } catch (e) {
    console.warn('[Chat] 上报接受度信号失败', e);
  }

  // 执行前校验并启动网关
  await gatewayStore.ensureRunning();

  const msgIndex = conv.messages.findIndex(m => m.id === messageId);
  if (msgIndex > 0) {
    const userMsg = conv.messages[msgIndex - 1];
    if (userMsg.role === 'user') {
      await chatStore.sendMessage(userMsg.content, userMsg.providerId!, userMsg.modelId!);
    }
  }
}

async function handleContinue(): Promise<void> {
  // 执行前校验并启动网关
  await gatewayStore.ensureRunning();
  await chatStore.continueGeneration();
}

// (P1-4: toggleThinking / expandedThinking watcher 移除 — ThinkingBlock 自管理展开状态)

/**
 * 监听当前会话变化
 * 当切换到新会话时，确保全局最后使用的模型被更新
 */
watch(() => chatStore.currentConversationId, (newId, oldId) => {
  if (newId && newId !== oldId) {
    const conv = chatStore.currentConversation;
    if (conv?.providerId && conv?.modelId) {
      // 同步到全局
      chatStore.lastProviderId = conv.providerId;
      chatStore.lastModelId = conv.modelId;
      console.log('[Chat] 切换会话，同步全局模型:', conv.providerId, conv.modelId);
    }
    // 切换会话时，强制滚动到底部
    scrollToBottom(true);
  }
});

async function handleNewChat(): Promise<void> {
  // 新建对话时，会自动继承上一个对话的模型（在 store 中处理）
  const conv = await chatStore.createConversation({
    providerId: currentProviderId.value || undefined,
    modelId: currentModelId.value || undefined
  });
  if (conv) {
    ElMessage.success('新对话已创建');
  }
}

function handleSelectConversation(id: string): void {
  // 切换会话时，模型选择器会自动通过 computed 属性更新
  // 不需要手动同步
  chatStore.selectConversation(id);
}

async function handleConversationAction(command: string, conv: any): Promise<void> {
  switch (command) {
    case 'pin':
      await chatStore.pinConversation(conv.id, true);
      ElMessage.success('已置顶');
      break;
    case 'unpin':
      await chatStore.pinConversation(conv.id, false);
      ElMessage.success('已取消置顶');
      break;
    case 'rename':
      const { value } = await ElMessageBox.prompt('输入新名称', '重命名', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        inputValue: conv.title
      });
      if (value) {
        await chatStore.updateConversation(conv.id, { title: value });
        ElMessage.success('已重命名');
      }
      break;
    case 'archive':
      await chatStore.archiveConversation(conv.id);
      ElMessage.success('已归档');
      break;
    case 'export':
      await handleExportSingle(conv, 'markdown');
      break;
    case 'delete':
      try {
        await ElMessageBox.confirm('确定要删除这个会话吗？', '删除确认', {
          confirmButtonText: '删除',
          cancelButtonText: '取消',
          type: 'warning'
        });
        await chatStore.deleteConversation(conv.id);
        ElMessage.success('已删除');
      } catch {}
      break;
  }
}

async function handleExportSingle(conv: any, format: string): Promise<void> {
  try {
    const result = await window.electronAPI?.conversation?.export(conv, format as any);
    if (result?.success) {
      ElMessage.success(`已导出到: ${result.data?.filePath}`);
    } else {
      ElMessage.error(result?.error || '导出失败');
    }
  } catch (err: any) {
    ElMessage.error(err.message || '导出失败');
  }
}

async function handleBatchDelete(): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定要删除选中的 ${chatStore.selectedConversations.length} 个会话吗？`, '批量删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    });
    await chatStore.batchDeleteConversations(chatStore.selectedConversations);
    ElMessage.success('批量删除完成');
  } catch {}
}

async function handleBatchArchive(): Promise<void> {
  for (const id of chatStore.selectedConversations) {
    await chatStore.archiveConversation(id);
  }
  chatStore.clearConversationSelection();
  ElMessage.success('批量归档完成');
}

async function handleUnarchive(id: string): Promise<void> {
  await chatStore.unarchiveConversation(id);
  ElMessage.success('已恢复');
}

// ========== 多模态输入处理 ==========
function handleDragOver(e: DragEvent): void {
  e.dataTransfer!.dropEffect = 'copy';
}

async function handleDrop(e: DragEvent): Promise<void> {
  const files = Array.from(e.dataTransfer?.files || []);
  await processFiles(files);
}

async function handlePaste(e: ClipboardEvent): Promise<void> {
  const items = e.clipboardData?.items;
  if (!items) return;

  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        await processFiles([file]);
      }
    }
  }
}

async function processFiles(files: File[]): Promise<void> {
  for (const file of files) {
    const ext = '.' + file.name.split('.').pop()?.toLowerCase() || '';
    
    // 校验格式
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      ElMessage.warning(`不支持的文件格式: ${ext}`);
      continue;
    }
    
    // 校验大小
    if (file.size > MAX_FILE_SIZE) {
      ElMessage.warning(`文件大小超过限制 (${MAX_FILE_SIZE / 1024 / 1024}MB)`);
      continue;
    }

    const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'].includes(ext);
    
    // 读取文件内容
    const fileData = await readFileAsData(file, isImage);
    
    attachedFiles.value.push({
      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
      name: file.name,
      size: file.size,
      type: isImage ? 'image' : 'document',
      mimeType: file.type,
      ...fileData
    });
  }
}

function readFileAsData(file: File, isImage: boolean): Promise<{ url?: string; base64?: string }> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const result = e.target?.result as string;
      if (isImage) {
        const base64 = result.split(',')[1];
        resolve({ base64, url: result });
      } else {
        resolve({});
      }
    };
    if (isImage) {
      reader.readAsDataURL(file);
    } else {
      resolve({});
    }
  });
}

function removeAttachedFile(index: number): void {
  attachedFiles.value.splice(index, 1);
}

function clearAllAttachedFiles(): void {
  attachedFiles.value = [];
}

function handleProviderChange(): void {
  // 切换 Provider 时自动清空 Model 选择
  currentModelId.value = null;

  // 获取当前 provider
  if (!currentProviderId.value) return;
  const provider = modelsStore.getProviderById(currentProviderId.value);
  
  // 如果该 provider 有模型并且有默认模型，则自动选择
  if (provider?.models && provider.models.length > 0) {
    if (provider.defaultModel && provider.models.some(m => m.id === provider.defaultModel)) {
      currentModelId.value = provider.defaultModel;
    } else {
      // 没有有效的默认模型，选择第一个模型
      currentModelId.value = provider.models[0].id;
    }
  } else if (provider?.models.length === 0) {
    // 如果该 provider 没有模型，给出提示
    ElMessage.warning(`${provider.name} 暂无可用模型，请先配置模型`);
  }
}

async function handleConfirmExecute(): Promise<void> {
  console.log('[Chat] 用户点击确认执行任务');
  // 执行前校验并启动网关
  await gatewayStore.ensureRunning();
  await chatStore.confirmExecuteTask();
}

// NOVA #002: 空状态建议 chip 点击 → 填入输入框并发射 (复用既有 handleSend 链路, 零新逻辑)
function handleNovaSuggestion(key: string): void {
  const text = key ? t(`orb.suggestions.${key}`) : '';
  if (!text) return;
  inputMessage.value = text;
  void handleSend();
}

/** 【P1 迭代】建议 chips 按能力/状态动态生成(不再写死 s1-s3):
 *  - 新用户(无会话) → s1 文件清单打头; 老用户 → s2 整理截图打头
 *  - 未开记忆 → s3(记住偏好, 顺带推荐记忆体验); 已开记忆 → s4(任务回顾)
 *  - 补足到 3 条, 池子始终来自已翻译的 s1-s4 */
const suggestionKeys = computed<string[]>(() => {
  const isNew = (chatStore.conversations?.length ?? 0) === 0;
  const keys: string[] = [isNew ? 's1' : 's2'];
  keys.push(hermesMemoryStore.memoryEnabled ? 's4' : 's3');
  keys.push(isNew ? 's2' : 's1');
  return keys.slice(0, 3);
});

async function handleSend(): Promise<void> {
  const content = inputMessage.value.trim();
  if ((!content && attachedFiles.value.length === 0) || chatStore.sending) return;

  // NOVA #002: 发送 → Orb 进入 thinking (thinking 优先级 > idle, 允许升级)
  orbStore.setState('thinking', 'nova#002 user sent');

  console.log('[Chat.vue] ========== handleSend 被调用 ==========');
  console.log('[Chat.vue] 消息内容:', content);
  
  // 不再强制启动网关，本地执行不需要

  // 记忆注入：如果记忆功能启用，生成记忆内容并记录
  let injectedMemory = '';
  if (hermesMemoryStore.memoryEnabled) {
    injectedMemory = hermesMemoryStore.generateInjectedMemory();
    hermesMemoryStore.setCurrentConversationMemory(injectedMemory);
    console.log('[Chat] 记忆已注入:', injectedMemory ? injectedMemory.substring(0, 100) + '...' : '无记忆内容');
  }

  inputMessage.value = '';
  
  // 构建包含附件的消息
  let fullContent = content;
  
  // 处理文档附件 - 简单拼接内容（实际项目中需更复杂处理）
  for (const file of attachedFiles.value) {
    if (file.type === 'document' && file.content) {
      fullContent += `\n\n---\n【附件：${file.name}】\n${file.content}`;
    }
  }
  
  // Auto 模式：智能选择模型
  let providerId = currentProviderId.value;
  let modelId = currentModelId.value;
  
  if (modelRouterStore.isAutoMode) {
    const selectedModel = modelRouterStore.getModelForMessage(fullContent, attachedFiles.value.length > 0);
    if (selectedModel) {
      providerId = selectedModel.providerId;
      modelId = selectedModel.modelId;
    } else {
      // 无可用模型时给出提示
      ElMessage.warning('未找到可用的模型，请先在模型管理中配置并连接测试模型');
      inputMessage.value = content;
      return;
    }
  }
  
  // 发送消息
  await chatStore.sendMessage(fullContent || '请查看附件', providerId ?? '', modelId ?? undefined);
  
  // 强制滚动到底部（发送新消息后）
  scrollToBottom(true);
  
  // 清空附件
  clearAllAttachedFiles();
}

function handleShiftEnter(): void {}

// (handleTestDetection unused: 测试入口未使用,功能可通过 dev tools 调用)
// (handleOpenDevTools unused: 调试用,模板未绑定)
// (handleStop unused: 模板未引用,功能可通过其他方式触发)

async function handleSaveSettings(): Promise<void> {
  await chatStore.updateSettings(localSettings);
  showSettings.value = false;
  ElMessage.success('设置已保存');
}

// (handleCoreMemoryChange + memorySaveTimer 已抽出到 HermesMemoryDrawer.vue)
</script>

<style lang="scss" scoped>
@use "@/styles/variables.scss" as *;

.chat-page {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.chat-layout {
  display: flex;
  height: 100%;
  gap: var(--content-padding);
}

.sidebar {
  flex-shrink: 0;
  background: var(--el-bg-color);
  border-radius: var(--radius-md);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.sidebar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-md);
  border-bottom: 1px solid var(--el-border-color-light);
  gap: 8px;
}

.new-chat-btn {
  display: flex;
  align-items: center;
  gap: 4px;
}

.new-chat-btn .new-chat-text {
  font-size: 12px;
  margin-left: 2px;
}

.sidebar-title {
  font-weight: var(--font-weight-semibold);
  font-size: var(--font-size-body);
  color: var(--text-color);
}

.conversations-list {
  flex: 1;
  padding: var(--space-sm);
}

.conversation-group {
  margin-bottom: var(--space-md);
}

.group-label {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  padding: var(--space-xs) var(--space-sm);
  text-transform: uppercase;
}

.conversation-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: all var(--duration-fast) var(--ease-standard);
  margin-bottom: var(--space-xs);

  &:hover {
    background: var(--el-fill-color-light);
  }

  &.active {
    background: var(--el-color-primary-light-9);
    border: 1px solid var(--el-color-primary-light-5);
  }
}

.conversation-icon {
  font-size: var(--icon-size-md);
  flex-shrink: 0;
}

.conversation-title {
  flex: 1;
  font-size: var(--font-size-callout);
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.more-icon {
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-standard);
}

.conversation-item:hover .more-icon {
  opacity: 1;
}

.empty-hint {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-placeholder);
  padding: var(--space-sm);
  text-align: center;
}

.chat-main {
  flex: 1;
  background: linear-gradient(180deg, var(--el-bg-color) 0%, var(--el-bg-color-page) 100%);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
  box-shadow: var(--shadow-sm);
}

.chat-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm) var(--space-lg);
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-material);
  backdrop-filter: blur(10px);
}

.chat-info {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.chat-title {
  font-weight: var(--font-weight-semibold);
  font-size: var(--font-size-body);
  color: var(--text-color);
}

.messages-container {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-lg);
  scroll-behavior: smooth;
  /* 自定义滚动条 */
  &::-webkit-scrollbar {
    width: var(--space-sm);
  }

  &::-webkit-scrollbar-track {
    background: var(--el-fill-color-lighter);
    border-radius: var(--radius-sm);
  }

  &::-webkit-scrollbar-thumb {
    background: var(--el-color-primary-light-5);
    border-radius: var(--radius-sm);
    transition: background var(--duration-fast) var(--ease-standard);

    &:hover {
      background: var(--el-color-primary-light-4);
    }
  }
}

.messages-list {
  /* 虚拟化透传容器: 实际滚动发生在外层 .messages-container */
  display: block;
  width: 100%;
}

/* 虚拟行: 用 padding-bottom 模拟原 flex gap 间距, 保证 measureElement 测到行高包含间距 */
.message-outer {
  box-sizing: border-box;
  padding-bottom: var(--space-lg);
}

.message {
  display: flex;
  gap: var(--space-sm);
  max-width: 85%;
}

.message.user {
  flex-direction: row-reverse;
  margin-left: auto;
}

/* 消息入场动画 */
.message-enter-from {
  opacity: 0;
  transform: translateY(var(--space-lg));
}

.message-enter-active {
  opacity: 1;
  transform: translateY(0);
  transition: all var(--duration-base) var(--ease-standard);
}

.message-leave-from {
  opacity: 1;
  transform: translateY(0);
}

.message-leave-active {
  opacity: 0;
  transform: translateY(calc(-1 * var(--space-lg)));
  transition: all var(--duration-base) var(--ease-standard);
}

.message.streaming .message-content {
  position: relative;
}

.message-avatar {
  width: var(--space-2xl);
  height: var(--space-2xl);
  border-radius: var(--radius-pill);
  background: var(--el-fill-color);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-title-2);
  flex-shrink: 0;
  overflow: hidden;
  position: relative;

  &.user {
    background: var(--el-color-primary-light-8);
  }

  &.assistant {
    background: linear-gradient(135deg, var(--el-color-primary) 0%, var(--el-color-primary-dark-2) 100%);
  }
}

.pixel-avatar {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #fef3c7 0%, #fcd34d 100%);
  position: relative;
  
  &::before {
    content: '';
    position: absolute;
    inset: 0;
    background-image: 
      radial-gradient(circle at 30% 40%, rgba(255, 150, 0, 0.3) 2px, transparent 2px),
      radial-gradient(circle at 70% 30%, rgba(255, 200, 0, 0.25) 1px, transparent 1px),
      radial-gradient(circle at 50% 60%, rgba(255, 180, 0, 0.2) 2px, transparent 2px);
    background-size: 8px 8px, 6px 6px, 10px 10px;
  }
}

.pixel-avatar-inner {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  transform: scale(1);
}

.pixel-pip {
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.2));
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.user-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-base);
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.message-content {
  flex: 1;
  min-width: 0;
}

// (P1-4: .thinking-section / .thinking-header / .thinking-icon / .thinking-indicator /
//  .thinking-spinner / @keyframes spin / .thinking-content / .thinking-pre 删除 —
//  thinking UI 已迁移到 src/components/chat/ThinkingBlock.vue 组件)

.message-text {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: var(--font-size-body);
  line-height: var(--line-height-normal);
  color: var(--fg-primary);
  word-break: break-word;
  word-wrap: break-word;
  transition: all var(--duration-fast) var(--ease-standard);
  /* 防止流式输出抖动的关键样式 */
  min-height: 2.5em;
  white-space: pre-wrap;
  overflow-wrap: break-word;

  &:hover {
    border-color: var(--border-base);
  }

  .message.user & {
    background: var(--accent-base);
    border-color: var(--accent-base);
    color: var(--fg-on-accent);
    border-bottom-right-radius: var(--radius-xs);
  }

  .message.assistant & {
    background: var(--bg-elevated);
    border-color: var(--border-subtle);
    border-bottom-left-radius: var(--radius-xs);
  }

  :deep(pre) {
    background: var(--el-fill-color);
    padding: var(--space-sm);
    border-radius: var(--radius-md);
    overflow-x: auto;
    margin: var(--space-sm) 0;
  }

  :deep(code) {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-callout);
  }

  :deep(pre code) {
    background: transparent;
    padding: 0;
  }

  :deep(p) {
    margin: 0 0 var(--space-sm);

    &:last-child {
      margin-bottom: 0;
    }
  }

  :deep(ul), :deep(ol) {
    margin: var(--space-sm) 0;
    padding-left: var(--space-lg);
  }

  :deep(table) {
    border-collapse: collapse;
    width: 100%;
    margin: var(--space-sm) 0;
  }

  :deep(th), :deep(td) {
    border: 1px solid var(--el-border-color);
    padding: var(--space-sm);
    text-align: left;
  }

  :deep(blockquote) {
    margin: var(--space-sm) 0;
    padding-left: var(--space-sm);
    border-left: var(--space-xs) solid var(--el-color-primary-light-5);
    color: var(--el-text-color-secondary) !important;
  }

  .message.user & {
    background: linear-gradient(135deg, var(--el-color-primary-light-9) 0%, var(--el-color-primary-light-8) 100%);
    color: var(--el-text-color-primary) !important;
    border-bottom-right-radius: var(--radius-sm);
  }

  .message.assistant & {
    background: var(--el-fill-color-light);
    border-bottom-left-radius: var(--radius-sm);
  }
}

.message-text.loading {
  color: var(--el-text-color-secondary);
}

.loading-dots {
  animation: pulse 1.5s infinite;
}

.typing-cursor {
  display: inline-block;
  width: 2px;
  height: 1.2em;
  background-color: var(--el-color-primary);
  margin-left: 2px;
  border-radius: 1px;
  animation: breathe 1.2s ease-in-out infinite;
  vertical-align: -3px;
  box-shadow: 0 0 8px rgba(245, 158, 11, 0.3);
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

@keyframes breathe {
  0%, 100% { opacity: 0.2; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1); }
}

.message-error {
  color: var(--el-color-danger);
  font-size: var(--font-size-callout);
  margin-top: var(--space-xs);
}

.message-meta {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  margin-top: var(--space-xs);
  display: flex;
  align-items: center;
  gap: var(--space-sm);

  .message.user & {
    flex-direction: row-reverse;
  }
}

.model-tag {
  font-size: var(--font-size-caption-2);
}

.message-actions {
  display: flex;
  gap: var(--space-1);
  margin-top: var(--space-2);
  opacity: 0.5;
  transition: opacity var(--duration-fast) var(--ease-standard);

  .message:hover & {
    opacity: 1;
  }

  .el-icon {
    font-size: var(--icon-size-md);
  }
}

.message-time {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
}

.message-status-tag {
  font-size: var(--font-size-caption-1);
  display: flex;
  align-items: center;
  gap: var(--space-xs);

  .status-icon {
    animation: spin 1s linear infinite;
  }

  .status-stopped {
    color: var(--el-text-color-secondary);
    font-style: italic;
  }

  .status-error {
    color: var(--el-color-danger);
  }
}

.input-area {
  padding: var(--space-md) var(--space-lg);
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-material);
  backdrop-filter: blur(10px);
}

/* 旧版 .model-selector 死 CSS 已删除 — 输入区已抽到 ChatInput.vue(审计残留清查) */

.input-row {
  display: flex;
  gap: var(--space-sm);
  align-items: flex-end;
  background: var(--el-fill-color-lighter);
  border-radius: var(--radius-xl);
  padding: var(--space-xs);
  border: 1px solid var(--el-border-color-lighter);
  transition: border-color var(--duration-fast) var(--ease-standard), box-shadow var(--duration-fast) var(--ease-standard);

  &:focus-within {
    border-color: var(--el-color-primary-light-5);
    box-shadow: 0 0 0 var(--space-xs) rgba(102, 126, 234, 0.1);
  }

  .el-textarea {
    .el-textarea__inner {
      border: none;
      box-shadow: none;
      background: transparent;
      resize: none;
      font-size: var(--font-size-body);
      line-height: var(--line-height-relaxed);
      padding: var(--space-sm) var(--space-sm);
    }
  }
}

.input-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: var(--space-xs);
}

.mode-selector-btn {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  padding: 0 var(--space-sm);
}

.mode-icon {
  font-size: var(--icon-size-md);
}

.mode-name {
  font-size: var(--font-size-callout);
}

:deep(.mode-active) {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.mode-item-icon {
  font-size: var(--icon-size-md);
  margin-right: var(--space-xs);
}

.mode-item-name {
  font-size: var(--font-size-callout);
}

.input-row {
  display: flex;
  gap: var(--space-sm);
  align-items: flex-end;

  .el-textarea {
    flex: 1;
  }
}

.input-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.empty-chat {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-xl);
}

.empty-content {
  width: 100%;
  max-width: 720px;
  text-align: center;
  padding: var(--space-2xl);
}

.empty-greeting {
  margin-bottom: var(--space-md);
}

.empty-title {
  /* 【P0 迭代】字重梯度: 问候语抬到 display 档(34px), 与 15px 副标题拉开两级层次 */
  font-size: var(--font-size-display, 34px);
  font-weight: var(--font-weight-semibold);
  color: var(--text-color);
  margin: 0 0 var(--space-sm);
  letter-spacing: -0.02em;
}

.empty-desc {
  font-size: var(--font-size-body);
  /* 灰度再压一档: 主标题(实色) → 副标题(次灰), 层次差更大 */
  color: var(--fg-tertiary, var(--el-text-color-secondary));
  margin: 0;
  line-height: var(--line-height-relaxed);
}

/* 空态输入框宿主: 与会话内输入区同宽, 发送即建会话 */
.empty-input-host {
  max-width: 720px;
  margin: var(--space-lg) auto 0;
  text-align: left;
}

.empty-tip {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-md);
  background: var(--bg-elevated);
  border: 1px solid var(--warning, #d97706);
  border-radius: var(--radius-md);
  font-size: 12px;
  color: var(--fg-secondary);
  text-align: left;
  margin-top: var(--space-md);

  a {
    color: var(--accent-base);
    cursor: pointer;
    text-decoration: underline;
  }

  .el-icon {
    color: var(--warning, #d97706);
    font-size: 16px;
  }
}

/* Phase 6: 任务执行状态样式 */
.task-execution-status {
  background: var(--bg-tertiary);
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: var(--radius-lg);
  padding: var(--space-md);
  margin-bottom: var(--space-md);
}

.task-status-header {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-body);
  color: var(--el-color-primary);
  font-weight: var(--font-weight-medium);
}

.task-status-icon {
  display: inline-flex;
  align-items: center;
  color: var(--accent-base);
}

.task-status-spinner {
  width: var(--space-md);
  height: var(--space-md);
  border: 2px solid var(--el-color-primary-light-5);
  border-top-color: var(--el-color-primary);
  border-radius: var(--radius-pill);
  animation: spin 1s linear infinite;
  margin-left: auto;
}

.task-steps-list {
  margin-top: var(--space-sm);
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.task-step-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-sm);
  background: var(--el-bg-color);
  border-radius: var(--radius-md);
  font-size: var(--font-size-callout);
}

.task-step-item.success .step-desc {
  color: var(--el-color-success);
}

.task-step-item.failed .step-desc {
  color: var(--el-color-danger);
}

.task-step-item.running {
  background: var(--el-color-primary-light-9);
}

/* 调试信息样式 */
.debug-info {
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--el-border-color);
  border-radius: var(--radius-md);
  padding: var(--space-sm);
  margin-top: var(--space-sm);
}

.debug-title {
  font-weight: var(--font-weight-semibold);
  font-size: var(--font-size-callout);
  color: var(--el-color-primary);
  margin-bottom: var(--space-sm);
}

.debug-content {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
  line-height: var(--line-height-relaxed);
  white-space: pre-wrap;
  color: var(--el-text-color-regular);
  background: var(--el-bg-color);
  padding: var(--space-sm);
  border-radius: var(--radius-sm);
}

.step-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.step-icon-svg.is-success { color: var(--el-color-success); }
.step-icon-svg.is-failed  { color: var(--el-color-danger); }
.step-icon-svg.is-running { color: var(--accent-base); animation: nw-spin 1.2s linear infinite; }
.step-icon-svg.is-pending { color: var(--fg-tertiary); }

.step-desc {
  color: var(--text-color);
}

/* Phase 6: 任务结果详情样式 */
.task-result-detail {
  margin-top: var(--space-sm);
  background: var(--el-fill-color-light);
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid var(--el-border-color-light);
}

.task-result-detail .el-tag {
  margin-left: var(--space-sm);
}

.task-result-header {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  padding: var(--space-sm) var(--space-md);
  background: var(--el-bg-color-page);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard);
}

.task-result-header:hover {
  background: var(--el-fill-color-lighter);
}

.result-icon {
  font-size: var(--icon-size-md);
}

.result-title {
  color: var(--text-color);
  flex: 1;
}

.result-duration {
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-caption-1);
}

.toggle-icon {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  transition: transform var(--duration-fast) var(--ease-standard);
}

.result-summary {
  padding: var(--space-sm) var(--space-md);
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
  border-top: 1px solid var(--el-border-color-light);
}

.result-steps {
  padding: 0 var(--space-md) var(--space-sm);
  border-top: 1px solid var(--el-border-color-light);
}

.result-steps-title {
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  color: var(--el-text-color-primary);
  padding: var(--space-sm) 0 var(--space-sm);
}

.result-step-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-sm);
  background: var(--el-bg-color);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-callout);
  margin-bottom: var(--space-sm);
}

.result-step-item:last-child {
  margin-bottom: 0;
}

.step-index {
  width: var(--space-lg);
  height: var(--space-lg);
  border-radius: var(--radius-pill);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-caption-1);
  font-weight: var(--font-weight-semibold);
  flex-shrink: 0;
}

.step-status {
  font-size: var(--font-size-body);
}

.step-description {
  flex: 1;
  color: var(--text-color);
}

.setting-value {
  min-width: 50px;
  text-align: right;
  margin-left: var(--space-sm);
  color: var(--el-text-color-secondary);
}

/* Hermes记忆面板样式 */
.memory-panel {
  background: var(--bg-secondary);
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: var(--radius-lg);
  margin-bottom: var(--space-md);
  overflow: hidden;
}

.memory-panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm) var(--space-md);
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--el-color-primary-light-7);
}

.memory-panel-title {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  color: var(--el-color-primary);
}

.memory-panel-icon {
  display: inline-flex;
  align-items: center;
  color: var(--accent-base);
}

.memory-panel-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.memory-panel-content {
  padding: var(--space-md);
  max-height: 300px;
  overflow-y: auto;
}

.memory-disabled-hint,
.memory-empty-hint {
  text-align: center;
  padding: var(--space-lg);
  color: var(--el-text-color-secondary);
  font-size: var(--font-size-callout);
}

.memory-section {
  margin-bottom: var(--space-md);

  &:last-child {
    margin-bottom: 0;
  }
}

.memory-section-title {
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  color: var(--el-text-color-primary);
  margin-bottom: var(--space-sm);
  display: flex;
  align-items: center;
  gap: 6px;
}

.memory-section-content {
  background: var(--el-bg-color);
  padding: var(--space-sm);
  border-radius: var(--radius-md);
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
  line-height: var(--line-height-relaxed);
  white-space: pre-wrap;
  word-break: break-word;
}

.memory-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.memory-item {
  background: var(--el-bg-color);
  padding: var(--space-sm) var(--space-sm);
  border-radius: var(--radius-md);
}

.memory-item-time {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-placeholder);
  margin-bottom: var(--space-xs);
}

.memory-item-content {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  line-height: var(--line-height-normal);
}

/* 任务确认对话框样式 */
.task-confirm-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.task-confirm-label {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  color: var(--el-text-color-primary);
  margin-bottom: var(--space-sm);
}

.task-confirm-instruction {
  background: var(--el-bg-color-page);
  padding: var(--space-md);
  border-radius: var(--radius-md);
}

.task-confirm-text {
  font-size: var(--font-size-body);
  color: var(--el-text-color-regular);
  line-height: var(--line-height-relaxed);
  word-break: break-word;
}

.task-confirm-steps {
  background: var(--el-bg-color-page);
  padding: var(--space-md);
  border-radius: var(--radius-md);
}

/* 记忆管理抽屉样式 */
.memory-drawer-content {
  padding: var(--space-lg);
}

.memory-section {
  margin-bottom: var(--space-lg);

  &:last-child {
    margin-bottom: 0;
  }
}

.section-title {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  color: var(--el-text-color-primary);
  margin-bottom: var(--space-sm);
}

.switch-container {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.help-text {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  margin-top: var(--space-sm);
}

.preview-box,
.readonly-box {
  background: var(--el-fill-color-light);
  padding: var(--space-sm);
  border-radius: var(--radius-md);
  font-size: var(--font-size-callout);
  color: var(--el-text-color-secondary);
  line-height: var(--line-height-relaxed);
  white-space: pre-wrap;
  word-break: break-word;
}

.empty-preview {
  color: var(--el-text-color-placeholder);
  text-align: center;
}

.memory-list-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.memory-item-preview {
  background: var(--el-bg-color);
  padding: var(--space-sm) var(--space-sm);
  border-radius: var(--radius-md);
}

.memory-time {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-placeholder);
  margin-bottom: var(--space-xs);
}

.memory-text {
  font-size: var(--font-size-caption-1);
  color: var(--el-text-color-secondary);
  line-height: var(--line-height-normal);
}

.task-steps-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.task-step-preview {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-sm);
  background: var(--el-bg-color);
  border-radius: var(--radius-sm);
  border: 1px solid var(--el-border-color-light);
}

.step-number {
  width: var(--space-lg);
  height: var(--space-lg);
  border-radius: var(--radius-pill);
  background: var(--el-color-primary);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  flex-shrink: 0;
}

.step-desc {
  flex: 1;
  font-size: var(--font-size-body);
  color: var(--el-text-color-regular);
  line-height: var(--line-height-normal);
}

.task-confirm-alert {
  margin-top: var(--space-sm);
}

.task-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
}

/* Phase 2: 预览对话框样式 */
.preview-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.preview-instruction,
.preview-steps {
  background: var(--el-bg-color-page);
  padding: var(--space-md);
  border-radius: var(--radius-md);
}

.preview-label {
  font-weight: var(--font-weight-semibold);
  font-size: var(--font-size-body);
  color: var(--el-text-color-primary);
  margin-bottom: var(--space-sm);
}

.preview-text {
  font-size: var(--font-size-body);
  color: var(--el-text-color-regular);
  line-height: var(--line-height-relaxed);
  word-break: break-word;
}

.preview-steps-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.preview-step-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-sm);
  background: var(--el-bg-color);
  border-radius: var(--radius-sm);
  border: 1px solid var(--el-border-color-light);
}

.preview-step-order {
  width: var(--space-lg);
  height: var(--space-lg);
  border-radius: var(--radius-pill);
  background: var(--el-color-primary);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  flex-shrink: 0;
}

.preview-step-desc {
  flex: 1;
  font-size: var(--font-size-body);
  color: var(--el-text-color-regular);
  line-height: var(--line-height-relaxed);
}

.preview-content-edit {
  background: var(--el-bg-color-page);
  padding: var(--space-md);
  border-radius: var(--radius-md);
}

.preview-alert {
  margin-top: var(--space-sm);
}

.preview-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
}

.chat-sidebar-resize-handle {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: var(--space-xs);
  cursor: col-resize;
  background-color: transparent;
  transition: background-color var(--duration-fast) var(--ease-standard);
  z-index: 10;
}

.chat-sidebar-resize-handle:hover {
  background-color: var(--el-color-primary-light-5);
}
/* NOVA #002 皮肤层消费 (.nova-tech-surface / .nova-hud-corner 定义在 tokens.css 追加段;
   此处仅 Chat 页局部布局, 不动既有 .chat-header — 其 flex/space-between 已在 L1530) */
.nova-orb-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm, 8px);
  padding: 4px 10px 4px 8px;
  flex: 0 0 auto;
  user-select: none;
}
.nova-orb-text {
  font-size: var(--font-size-xs, 11px);
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
}
.nova-orb-rate {
  color: #ffb454;
  font-variant-numeric: tabular-nums;
  text-transform: none;
}
.nova-orb-exact {
  color: var(--accent-base);
  font-size: 12px;
}
.nova-empty-orb {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-sm, 8px);
  margin-bottom: var(--space-md, 16px);
}
.nova-suggest-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm, 8px);
  justify-content: center;
  margin: var(--space-lg, 24px) auto;
  max-width: 720px;
}
.nova-chip {
  appearance: none;
  font-family: inherit;
  font-size: var(--font-size-sm, 12px);
  line-height: 1.5;
  padding: 8px 14px;
  border-radius: var(--radius-pill, 9999px);
  cursor: pointer;
  transition: transform var(--nova-dur-fast, 180ms) var(--ease-standard, ease),
              box-shadow var(--nova-dur-fast, 180ms) var(--ease-standard, ease);
  text-align: center;
}
.nova-chip:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 18px rgba(160, 168, 186, 0.20), inset 0 0 0 1px rgba(160, 168, 186, 0.35);
}
.nova-chip:focus-visible {
  outline: 2px solid var(--accent-base, #7c8db5);
  outline-offset: 2px;
}

/* 用户视角走查修复: .nova-chip 同时挂了全局 .nova-tech-surface
   (强制深色玻璃面 + 白字)。浅色主题下整页是白底, 仍套深底玻璃面 →
   胶囊发黑、文字对比度极低, 三条建议几乎读不出来。
   这里按主题切换成浅色描边 chip; scoped 选择器优先级高于全局类。 */
:root[data-theme='light'] .nova-chip {
  background: rgba(15, 23, 42, 0.045);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border: 1px solid rgba(15, 23, 42, 0.16);
  box-shadow: none;
  color: #1f2937;
}
:root[data-theme='light'] .nova-chip:hover {
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.10), inset 0 0 0 1px rgba(160, 168, 186, 0.45);
}
</style>
