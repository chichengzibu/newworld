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
              <span class="nova-orb-text">{{ t(orbStore.statusText) }}<span v-if="orbStore.tokenRate > 0" class="nova-orb-rate"> · {{ orbStore.tokenRate }} tok/s<span v-if="orbStore.usageSource === 'exact'" class="nova-orb-exact" :title="t('chat.realUsage')"> ✦</span></span></span>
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
                   <span>{{ t('chat.hermesMemoryPanel') }}</span>
                 </div>
                 <div class="memory-panel-actions">
                   <el-switch
                     v-model="hermesMemoryStore.memoryEnabled"
                     :active-text="t('chat.memoryEnabled')"
                     :inactive-text="t('chat.memoryDisabled')"
                     size="small"
                   />
                   <el-button size="small" text @click="hermesMemoryStore.toggleMemoryPanel">
                     <el-icon><Close /></el-icon>
                   </el-button>
                 </div>
               </div>
               <div class="memory-panel-content">
                 <div v-if="!hermesMemoryStore.memoryEnabled" class="memory-disabled-hint">
                   {{ t('chat.memoryDisabledHint') }}
                 </div>
                 <div v-else-if="!hermesMemoryStore.hasMemory" class="memory-empty-hint">
                   {{ t('chat.memoryEmptyHint') }}
                 </div>
                 <div v-else class="memory-content">
                   <div v-if="hermesMemoryStore.coreMemory" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><EditPen /></el-icon> {{ t('chat.memoryCoreMemory') }}</div>
                     <div class="memory-section-content">{{ hermesMemoryStore.coreMemory }}</div>
                   </div>
                   <div v-if="hermesMemoryStore.experienceMemory" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><MagicStick /></el-icon> {{ t('chat.memoryExperiencePlain') }}</div>
                     <div class="memory-section-content">{{ hermesMemoryStore.experienceMemory }}</div>
                   </div>
                   <div v-if="hermesMemoryStore.memories.length > 0" class="memory-section">
                     <div class="memory-section-title"><el-icon :size="13"><ChatDotRound /></el-icon> {{ t('chat.memoryDialogueCount', { count: hermesMemoryStore.memories.length }) }}</div>
                     <div class="memory-list">
                       <div
                         v-for="mem in hermesMemoryStore.memories.slice(-5).reverse()"
                         :key="mem.id"
                         class="memory-item"
                       >
                         <div class="memory-item-time">{{ formatDateTime(mem.timestamp) }}</div>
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
                <span class="task-status-text">{{ t('chat.taskExecuting') }}</span>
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

            <!-- 【inc-420】会话顶栏状态条(原型 .chat-top 契约): 自 composer 工具栏上移 ——
                 模型 chip / 上下文仪表 / 网关在线; 工具栏只留工具与发送, 空间还给输入 -->
            <div class="chat-top" role="status">
              <span class="chat-top-chip" :title="t('chatTop.currentModelTitle', { model: chatTopModelLabel })">
                <el-icon :size="13"><Cpu /></el-icon>
                <span class="chat-top-chip-text">{{ chatTopModelLabel }}</span>
              </span>
              <ContextMeter
                :used="orbStore.contextTokens"
                :limit="orbStore.contextLimit"
                :source="orbStore.usageSource"
                :prompt-tokens="orbStore.exactPromptTokens"
                :completion-tokens="orbStore.exactCompletionTokens"
                :model="orbStore.usageModel"
                @reset="orbStore.resetContext()"
              />
              <span class="chat-top-chip">
                <span class="chat-top-dot" :class="`is-${gatewayStore.status.state}`" aria-hidden="true"></span>
                <span>{{ gatewayOnlineLabel }}</span>
              </span>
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
                  <!-- 【inc-430】折叠收拢:折叠行内容 v-if 摘除(行外壳保留供虚拟滚动测量,
                       ResizeObserver 自动重测高度);展开后以幽灵样式内联呈现 -->
                  <div
                    v-if="!isRowCollapsed(row.message)"
                    class="message"
                    :class="[row.message.role, { streaming: row.message.status === 'streaming', ghost: isRowFolded(row.message) }]"
                  >
                <div class="message-content">
                  <!-- P1-4: thinking 可视化改用 ThinkingBlock (替代原 inline 实现) -->
                  <!-- 【P2】reasoningTokens 来自 provider 真实 usage,未回传时组件不显示计数 -->
                  <!-- inc-169: 设置页「显示思维链」开关为渲染门(appStore.showThinking,持久化共享) -->
                  <ThinkingBlock
                    v-if="row.message.thinking && appStore.showThinking"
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
                    <span v-if="row.message.status === 'streaming'" class="typing-cursor" aria-hidden="true"></span>
                  </div>
                  <!-- 【inc-420】原型 think 态契约: 像素地球 + 思考中 + 三墨块(tb-pulse steps),
                       替代旧单光标 —— 状态语义是「模型在思考, 尚未出字」 -->
                  <div v-else-if="row.message.status === 'streaming'" class="think-row" role="status">
                    <PixelGlobe :size="22" :speed="2.6" />
                    <span class="think-label">{{ t('orb.status.thinking') }}</span>
                    <span class="tb" aria-hidden="true"></span>
                    <span class="tb" style="animation-delay: 0.2s" aria-hidden="true"></span>
                    <span class="tb" style="animation-delay: 0.4s" aria-hidden="true"></span>
                  </div>
                  <div class="message-text loading" v-else-if="row.message.status === 'sending'">
                    <span class="loading-dots">...</span>
                  </div>
                  <!-- 正文已经承载可诊断原因时不再重复渲染整段错误。 -->
                  <div class="message-error" v-if="row.message.error && !row.message.content">
                    {{ row.message.error }}
                  </div>
                  <div class="message-actions" v-if="row.message.role === 'assistant' && row.message.content && !isRowFolded(row.message)">
                    <el-tooltip :content="row.message.thinking ? t('chat.copyAllWithThinking') : t('common.copy')">
                      <el-button size="small" text @click="handleCopy(row.message)">
                        <el-icon><CopyDocument /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <el-tooltip :content="t('chat.regenerate')">
                      <el-button size="small" text @click="handleRegenerate(row.message.id)" :disabled="chatStore.sending">
                        <el-icon><RefreshRight /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <el-tooltip :content="t('chat.continue')">
                      <el-button size="small" text @click="handleContinue" :disabled="chatStore.sending">
                        <el-icon><DArrowRight /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <!-- 【inc-430】消息动作「从此分叉」:仅挂在有检查点的助手消息上 -->
                    <el-tooltip v-if="anchorCheckpoints(row.message.id).length > 0" :content="t('chat.forkFromHere')">
                      <el-button size="small" text :disabled="chatStore.sending" @click="handleForkMessage(row.message.id)">
                        <el-icon><Share /></el-icon>
                      </el-button>
                    </el-tooltip>
                  </div>
                  <!-- 用户消息操作按钮 -->
                  <div class="message-actions" v-if="row.message.role === 'user' && row.message.content && !isRowFolded(row.message)">
                    <el-tooltip :content="t('common.copy')">
                      <el-button size="small" text @click="handleCopy(row.message)">
                        <el-icon><CopyDocument /></el-icon>
                      </el-button>
                    </el-tooltip>
                    <!-- 暂时隐藏未完善的功能 -->
                  </div>
                  <div class="message-meta">
                    <!-- 【inc-420】原型 done 契约: 完成圆点 + 「完成」—— 确定性完成信号。
                         ChatMessage 未持久化 durationMs, 秒数如实不展示;
                         pop 仅对「刚完成」(5 秒内)生效, 避免虚拟滚动重挂载时完成点反复弹跳 -->
                    <span
                      v-if="row.message.role === 'assistant' && row.message.status === 'sent' && row.message.content"
                      class="done-line"
                    >
                      <span
                        class="done-dot"
                        :class="{ pop: Date.now() - row.message.timestamp < 5000 }"
                        aria-hidden="true"
                      ></span>{{ t('chat.done') }}
                    </span>
                    <span class="message-time">{{ formatTime(row.message.timestamp) }}</span>
                    <el-tag v-if="row.message.modelId" size="small" type="info" class="model-tag">
                      {{ getModelName(row.message.providerId, row.message.modelId) }}
                    </el-tag>
                    <!-- 消息状态标签 -->
                    <span v-if="row.message.role === 'assistant'" class="message-status-tag">
                      <el-icon v-if="row.message.status === 'streaming'" class="status-icon"><Loading /></el-icon>
                      <span v-if="row.message.status === 'streaming'"> {{ t('chat.generating') }}</span>
                      <span v-else-if="row.message.status === 'stopped'" class="status-stopped">{{ t('chat.stoppedTag') }}</span>
                      <span
                        v-else-if="row.message.status === 'error'"
                        class="status-error"
                        :title="row.message.error"
                      >{{ t('common.fail') }}</span>
                    </span>
                    <!-- 【inc-430】折叠消息标记(幽灵样式行) -->
                    <span v-if="isRowFolded(row.message)" class="ghost-tag">{{ t('chat.ghostTag') }}</span>
                  </div>
                  <!-- 【inc-430】检查点链条带:助手消息上的安全点可见面(运行中禁用回退入口) -->
                  <CheckpointChainStrip
                    v-if="row.message.role === 'assistant'"
                    :checkpoints="anchorCheckpoints(row.message.id)"
                    :disabled="rewindRunning"
                    :disabled-hint="t('chat.rewindDisabledRunning')"
                    :current-checkpoint-id="rewindMarker ? rewindMarker.checkpointId : ''"
                    @rewind="chatStore.requestRewind($event)"
                    @fork="chatStore.forkFromCheckpoint($event)"
                  />
                  <!-- 【inc-430】回退折叠分割线(仅锚点行):展开查看 = 幽灵内联展开,不删除 -->
                  <div v-if="isRewindAnchor(row.message.id)" class="rewind-divider">
                    <span class="rewind-divider-line" aria-hidden="true"></span>
                    <span class="rewind-divider-text">
                      {{ t('chat.rewindDivider', { time: rewindTimeText, n: foldedCount }) }}
                    </span>
                    <button class="rewind-divider-toggle" type="button" @click="foldedExpanded = !foldedExpanded">
                      {{ foldedExpanded ? t('chat.collapseView') : t('chat.expandView') }}
                    </button>
                  </div>
                </div>
                </div>
                </div>
              </div>
            </div>
          </div>

          <div
            v-if="recoveryBannerVisible"
            class="checkpoint-recovery-banner"
            role="status"
          >
            <el-icon><WarningFilled /></el-icon>
            <div class="checkpoint-recovery-copy">
              <strong>{{ t(chatStore.currentRecoverableRun.requiresReconciliation ? 'recovery.reconTitle' : 'recovery.lastRunTitle') }}</strong>
              <span v-if="chatStore.currentRecoverableRun.requiresReconciliation">
                {{ t('recovery.reconHint') }}
              </span>
              <span v-else>{{ t('recovery.savedHint') }}</span>
            </div>
            <!-- 【inc-430】横幅回退选项:回退到该 run 的最后一个可定位检查点(无检查点则禁用) -->
            <el-button
              size="small"
              :disabled="!bannerCheckpoint || rewindRunning"
              :title="bannerCheckpoint ? t('recovery.rewindBtn') : t('recovery.rewindBtnDisabled')"
              @click="handleBannerRewind"
            >
              <el-icon><RefreshLeft /></el-icon>
              {{ t('recovery.rewindBtn') }}
            </el-button>
            <el-button
              v-if="chatStore.currentRecoverableRun.requiresReconciliation"
              size="small"
              type="warning"
              @click="handleAbandonRecovery"
            >
              <el-icon><CircleCheck /></el-icon>
              {{ t('recovery.abandonBtn') }}
            </el-button>
            <el-button v-else size="small" type="primary" @click="handleContinue">
              <el-icon><RefreshRight /></el-icon>
              {{ t('recovery.resumeBtn') }}
            </el-button>
          </div>

          <!-- 【inc-430】回退 UX 三合一(确认对话框 / 撤销 toast / 检查点历史,全部 store 驱动) -->
          <RewindUX />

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
          <div class="empty-content stagger-enter">
            <!-- NOVA #002: 空态 72px 生命体 Orb (缩小, 输入框才是主角) -->
            <div class="nova-empty-orb">
              <!-- 【inc-420】原型契约: 主标题上方换像素块地球(boot 同源, 持续慢转);
                   「活」的信号改由地球转速与顶栏状态条承载 -->
              <PixelGlobe :size="120" :speed="1" />
            </div>
            <div class="empty-greeting">
              <h2 class="empty-title">{{ greetingText }}</h2>
              <p class="empty-desc">{{ t('chat.emptyDesc') }}</p>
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

            <div class="empty-tip" v-if="enabledProviders.length === 0">
              <el-icon><WarningFilled /></el-icon>
              <span>{{ t('chat.noModelsLead') }}<a @click="$router.push('/models')">{{ t('nav.models') }}</a>{{ t('chat.noModelsTail') }}</span>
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
          </div>
        </div>
      </div>
    </div>

    <!-- 设置对话框 -->
    <el-dialog v-model="showSettings" :title="t('chat.settingsTitle')" width="500px" transition-name="fade-scale">
      <el-form label-width="100px">
        <el-form-item :label="t('chat.tempLabel')">
          <el-slider
            v-model="localSettings.temperature"
            :min="0"
            :max="2"
            :step="0.1"
            :format-tooltip="(val: number) => val.toFixed(1)"
          />
          <span class="setting-value">{{ localSettings.temperature.toFixed(1) }}</span>
        </el-form-item>
        <el-form-item :label="t('chat.maxTokensLabel')">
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
        <el-form-item :label="t('chat.freqPenalty')">
          <el-slider
            v-model="localSettings.frequencyPenalty"
            :min="-2"
            :max="2"
            :step="0.1"
            :format-tooltip="(val: number) => val.toFixed(1)"
          />
          <span class="setting-value">{{ localSettings.frequencyPenalty.toFixed(1) }}</span>
        </el-form-item>
        <el-form-item :label="t('chat.presencePenalty')">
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
        <el-button @click="showSettings = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="handleSaveSettings">{{ t('common.save') }}</el-button>
      </template>
     </el-dialog>

     <!-- 任务确认对话框 -->
     <el-dialog
       v-model="chatStore.showTaskConfirmDialog"
       :title="t('chat.taskConfirmTitle')"
       width="600px"
       :close-on-click-modal="false"
       :close-on-press-escape="false"
     >
       <div class="task-confirm-content">
         <div class="task-confirm-instruction">
           <div class="task-confirm-label">{{ t('chat.taskInstructionLabel') }}</div>
           <div class="task-confirm-text">{{ chatStore.pendingTaskPlan?.instruction }}</div>
         </div>

         <div class="task-confirm-steps">
           <div class="task-confirm-label">{{ t('chat.taskPlanLabel') }}</div>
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
             {{ t('chat.taskConfirmAlert') }}
           </template>
         </el-alert>
       </div>

       <template #footer>
         <div class="task-confirm-actions">
           <el-button @click="chatStore.cancelExecuteTask">
             {{ t('common.cancel') }}
           </el-button>
           <el-button
             type="primary"
             @click="handleConfirmExecute"
             :loading="chatStore.executingTask"
           >
             {{ t('chat.taskConfirmOk') }}
           </el-button>
         </div>
       </template>
     </el-dialog>

      <!-- confirm 级工具执行确认 -->
      <el-dialog
        v-model="chatStore.showToolConfirmDialog"
        :title="t('chat.toolConfirmTitle')"
        width="600px"
        :close-on-click-modal="false"
        :close-on-press-escape="false"
        :show-close="false"
      >
        <div class="task-confirm-content">
          <div class="task-confirm-instruction">
            <div class="task-confirm-label">{{ t('chat.toolLabel') }}</div>
            <div class="task-confirm-text">{{ chatStore.pendingToolConfirmation?.toolName }}</div>
          </div>
          <div class="task-confirm-instruction">
            <div class="task-confirm-label">{{ t('chat.toolDetailLabel') }}</div>
            <div class="task-confirm-text tool-confirm-prompt">{{ chatStore.pendingToolConfirmation?.prompt }}</div>
          </div>
          <el-alert
            type="warning"
            :closable="false"
            class="task-confirm-alert"
          >
            <template #title>
              {{ t('chat.toolConfirmAlert') }}
            </template>
          </el-alert>
        </div>

        <template #footer>
          <div class="task-confirm-actions">
            <el-button @click="chatStore.rejectToolRequest">{{ t('common.reject') }}</el-button>
            <el-button type="primary" @click="chatStore.confirmToolRequest">
              {{ t('chat.toolConfirmOk') }}
            </el-button>
          </div>
        </template>
      </el-dialog>
   </div>
 </template>

<script setup lang="ts">
import { ref, computed, reactive, onMounted, watch, nextTick, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ElMessage } from "element-plus/es/components/message/index"
import { CopyDocument, RefreshRight, DArrowRight, Close, Loading, WarningFilled, Memo, EditPen, MagicStick, ChatDotRound, Lightning, CircleCheck, Cpu, RefreshLeft, Share } from '@element-plus/icons-vue';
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
import PixelGlobe from '@/components/common/PixelGlobe.vue';
import ContextMeter from '@/components/chat/ContextMeter.vue';
import CheckpointChainStrip from '@/components/chat/CheckpointChainStrip.vue';
import RewindUX from '@/components/chat/RewindUX.vue';
import { useChatStore } from '@/stores/chat';
import { useModelsStore } from '@/stores/models';
import { useExecutionModeStore } from '@/stores/executionMode';
import { useModelRouterStore } from '@/stores/modelRouter';
import { useHermesMemoryStore } from '@/stores/hermesMemory';
import { useGatewayStore } from '@/stores/gateway';
import { useAppStore } from '@/stores/app';
import { usePermissionsStore } from '@/stores/permissions';
import { useOrbStore } from '@/stores/orb';
import { ensureMarkdownLoaded, renderMarkdown } from '@/utils/markdownRenderer';
import { formatDateTime } from '@/utils/localeFormat';
import { useConversationActions } from '@/composables/useConversationActions';
import { useChatAttachments } from '@/composables/useChatAttachments';
import { useModelSelection } from '@/composables/useModelSelection';
import { useMessageActions } from '@/composables/useMessageActions';
import { useChatScroll } from '@/composables/useChatScroll';
import { useChatSidebarResize } from '@/composables/useChatSidebarResize';
import { useChatPresentation } from '@/composables/useChatPresentation';
import { createChatDeepLinkHandler } from '@/composables/useChatDeepLink';

const chatStore = useChatStore();
const modelsStore = useModelsStore();
const executionModeStore = useExecutionModeStore();
const modelRouterStore = useModelRouterStore();
const hermesMemoryStore = useHermesMemoryStore();
const gatewayStore = useGatewayStore();
const appStore = useAppStore();
const permissionsStore = usePermissionsStore();
// NOVA #002: Orb 状态机 (M4 预留 listening/speaking; 本版 Chat 只驱动 thinking/idle)
const orbStore = useOrbStore();
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
// inc-408: 命令面板/外部深链 ?c=<会话id> → 真正切换到目标会话(修复 ?c 从未被消费的断链)
const { consumeConversationDeepLink } = createChatDeepLinkHandler({
  chatStore,
  route,
  router: router as unknown as Parameters<typeof createChatDeepLinkHandler>[0]['router'],
});

// P1-6: 提前开始加载 markdown 渲染管线, 利用 idle 时间(原 Chat.vue 内联口径)
void ensureMarkdownLoaded();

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

// 呈现文案簇(useChatPresentation):orbTooltip(生命体征悬浮)/greetingText(时段问候)/
// stepStatusIcon(步骤状态图标) —— 模板绑定名不变
const { orbTooltip, greetingText, stepStatusIcon } = useChatPresentation({ t });
const inputMessage = ref('');

// P5-UX: 快速提示词模板组件已在首屏精简中移除(与建议 chips 重复)

// 侧栏宽度簇(useChatSidebarResize):宽度状态(默认 280/边界 200-400)/拖拽 resize/停止持久化/
// localStorage 恢复/卸载解绑监听 —— 行为与口径与抽出源完全一致
const { chatSidebarWidth, startChatSidebarResize, restoreSavedWidth, detachResizeListeners } = useChatSidebarResize();

const showSettings = ref(false);
const messagesContainer = ref<HTMLElement | null>(null);

const recoveryBannerVisible = computed(
  () => !!chatStore.currentRecoverableRun && !chatStore.isGenerating
);

// ===== 【inc-430】回退/分叉消息流接线面 =====
// 锚点 → 检查点分组(store.checkpointsByAnchor 已过滤无锚摘要;链条带只挂有锚点的消息)
function anchorCheckpoints(messageId: string) {
  return chatStore.checkpointsByAnchor.get(messageId) ?? [];
}

// 当前回退态(rewindTo 有可定位锚点才成立)
const rewindMarker = computed(() => {
  const m = chatStore.currentConversation?.rewindTo;
  return m && m.anchorMessageId ? m : null;
});

// 该行是否回退锚点(锚点行底部分割线)
function isRewindAnchor(messageId: string): boolean {
  return !!rewindMarker.value && rewindMarker.value.anchorMessageId === messageId;
}

// 锚点消息下标(-1 = 未回退或锚点缺失;缺失时一切折叠判定退化为不折叠,fail-open)
const anchorIndex = computed(() => {
  const m = rewindMarker.value;
  if (!m) return -1;
  return (chatStore.currentConversation?.messages ?? []).findIndex((msg) => msg.id === m.anchorMessageId);
});

// 折叠消息 id 集:锚点之后且落盘早于回退时刻 —— 与后端 HistoryAssembler.sliceForRewind 同口径;
// 回退后新追加的消息(ts > at)不折叠。单遍计算,避免逐行 findIndex 的 O(n²)。
const foldedIds = computed(() => {
  const m = rewindMarker.value;
  const msgs = chatStore.currentConversation?.messages ?? [];
  const set = new Set<string>();
  if (!m || anchorIndex.value < 0) return set;
  for (let i = anchorIndex.value + 1; i < msgs.length; i++) {
    if (msgs[i].timestamp <= m.at) set.add(msgs[i].id);
  }
  return set;
});

function isRowFolded(message: { id: string }): boolean {
  return foldedIds.value.has(message.id);
}

// 折叠行缺省收拢(分割线「展开查看」以幽灵样式内联展开)
const foldedExpanded = ref(false);
function isRowCollapsed(message: { id: string }): boolean {
  return isRowFolded(message) && !foldedExpanded.value;
}

const foldedCount = computed(() => foldedIds.value.size);

// 回退标记变化(新回退/撤销/会话切换)时折叠态复位为收拢
watch(
  () => chatStore.currentConversation?.rewindTo,
  () => { foldedExpanded.value = false; },
);

// 分割线文案时间(回退发生时刻)
const rewindTimeText = computed(() => (rewindMarker.value ? formatTime(rewindMarker.value.at) : ''));

// 运行中禁用回退入口(副作用提交期间不可回退)
const rewindRunning = computed(() => chatStore.sending || chatStore.isGenerating);

// 横幅回退选项:该 run 的最后一个可定位检查点
const bannerCheckpoint = computed(() => {
  const run = chatStore.currentRecoverableRun;
  if (!run) return null;
  const list = chatStore.checkpoints.filter((c) => c.runId === run.runId && c.anchorMessageId);
  return list.length > 0 ? list[list.length - 1] : null;
});

function handleBannerRewind(): void {
  if (bannerCheckpoint.value) chatStore.requestRewind(bannerCheckpoint.value);
}

// 消息动作「从此分叉」:该消息的最后一个检查点(无检查点的消息不显示此动作)
function handleForkMessage(messageId: string): void {
  const list = anchorCheckpoints(messageId);
  if (list.length === 0) return;
  void chatStore.forkFromCheckpoint(list[list.length - 1]);
}

// 滚动簇(useChatScroll):虚拟滚动与智能跟随 —— 模板绑定(handleScroll/virtualRows/measureRow/virtualizer)
// 与 messagesContainer 模板 ref 口径不变;M4-K 等知识注释随代码迁入 composable。
const { virtualizer, virtualRows, measureRow, handleScroll, scrollToBottom } = useChatScroll({ container: messagesContainer });

const localSettings = reactive({
  temperature: 0.7,
  maxTokens: 4096,
  topP: 1.0,
  frequencyPenalty: 0.0,
  presencePenalty: 0.0
});

// 模型选择簇(useModelSelection):provider/model 联动选择、上下文预算同步、可用性重置与 provider 切换默认模型
const {
  enabledProviders,
  currentProviderId,
  currentModelId,
  currentModels,
  canSelectModel,
  getModelName,
  handleProviderChange,
} = useModelSelection();

/* 【inc-420】.chat-top 状态条数据: 模型 chip「供应商 · 模型」, 在线 chip 跟网关状态 ——
   状态语义从 composer 工具栏上移, 工具栏只留工具与发送 */
const chatTopModelLabel = computed(() => {
  const p = enabledProviders.value.find((x) => x.id === currentProviderId.value);
  const m = currentModelId.value ? getModelName(currentProviderId.value ?? undefined, currentModelId.value) : '';
  const parts = [p?.name, m].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : t('chatTop.modelFallback');
});
const gatewayOnlineLabel = computed(() => {
  const s = gatewayStore.status.state;
  if (s === 'running') return t('chatTop.gwOnline');
  if (s === 'starting') return t('chatTop.gwStarting');
  return t('chatTop.gwOffline');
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

  // 处理从首页跳转过来的示例指令
  if (route.query.prompt) {
    inputMessage.value = route.query.prompt as string;
  }

  // inc-408: 消费 ?c=<会话id> 深链(命令面板「继续对话」/ 会话搜索结果),并清理参数
  await consumeConversationDeepLink();

  // 从本地存储恢复聊天侧边栏宽度(解析与边界校验在 useChatSidebarResize 内)
  restoreSavedWidth();

  // 监听命令面板事件 (Cmd+K 联动)
  window.addEventListener('cmd:new-chat', handleNewChat)
  window.addEventListener('cmd:fill-chat', handleFillChat as EventListener)
  applyPendingScreenshot()

  // 初始加载完成后，滚动到底部（即时）
  nextTick(() => {
    scrollToBottom(true, true);
  });
});

// inc-408: 已在 Chat 页时,命令面板 push /chat?c= 属应用内导航(不重走 onMounted),
// watch 补上这条路径;handler 内部会 replace 清掉 c,watch 不会循环。
watch(() => route.query.c, async (val) => {
  if (typeof val !== 'string' || !val) return;
  await consumeConversationDeepLink();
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
  detachResizeListeners();
  window.removeEventListener('cmd:new-chat', handleNewChat);
  window.removeEventListener('cmd:fill-chat', handleFillChat as EventListener);
});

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

// 消息操作簇(useMessageActions):时间格式化/复制/重新生成(负面信号上报)/继续生成/放弃恢复
const {
  formatTime,
  handleCopy,
  handleRegenerate,
  handleContinue,
  handleAbandonRecovery,
} = useMessageActions();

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

// 会话管理动作簇(useConversationActions):新建/切换/置顶/重命名/归档/导出/删除与批量操作
const {
  handleNewChat,
  handleSelectConversation,
  handleConversationAction,
  handleBatchDelete,
  handleBatchArchive,
  handleUnarchive,
} = useConversationActions({ currentProviderId, currentModelId });

// 多模态输入处理簇(useChatAttachments):拖拽/粘贴/格式与大小校验/附件管理/截图接入
const {
  attachedFiles,
  handleDragOver,
  handleDrop,
  handlePaste,
  processFiles,
  removeAttachedFile,
  clearAllAttachedFiles,
  applyPendingScreenshot,
} = useChatAttachments();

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

function resolveModelRoute(content: string): { providerId: string; modelId: string } | null {
  if (!modelRouterStore.isAutoMode) {
    return {
      providerId: currentProviderId.value ?? '',
      modelId: currentModelId.value ?? '',
    };
  }

  const decision = modelRouterStore.routeMessage(content, attachedFiles.value);
  if (!decision.selected) {
    ElMessage.warning(decision.explanation);
    return null;
  }
  return {
    providerId: decision.selected.providerId,
    modelId: decision.selected.modelId,
  };
}

async function handleSend(): Promise<void> {
  const content = inputMessage.value.trim();
  if ((!content && attachedFiles.value.length === 0) || chatStore.sending) return;

  // NOVA #002: 发送 → Orb 进入 thinking (thinking 优先级 > idle, 允许升级)
  orbStore.setState('thinking', 'nova#002 user sent');

  console.log('[Chat.vue] ========== handleSend 被调用 ==========');
  console.log('[Chat.vue] 消息内容:', content);

  // 不再强制启动网关，本地执行不需要

  const imageAttachment = attachedFiles.value.find((file) => file.type === 'image')
  if (imageAttachment) {
    if (attachedFiles.value.length > 1) {
      ElMessage.warning(t('chat.imageSoloWarning'));
      return;
    }
    const imageDataUrl =
      imageAttachment.url
      || (imageAttachment.base64 ? `data:${imageAttachment.mimeType};base64,${imageAttachment.base64}` : '')
    if (!imageDataUrl) {
      ElMessage.error(t('chat.imageExpired'));
      return
    }
    if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(imageDataUrl)) {
      ElMessage.warning(t('chat.imageFormatWarning'));
      return
    }

    const route = resolveModelRoute(content || t('chat.describeImage'))
    if (!route) return
    const sent = await chatStore.sendScreenshotMessage(
      content,
      imageDataUrl,
      route.providerId || undefined,
      route.modelId || undefined,
    )
    if (sent) {
      inputMessage.value = ''
      clearAllAttachedFiles()
      scrollToBottom(true)
    }
    return
  }

  // 记忆注入：如果记忆功能启用，生成记忆内容并记录
  let injectedMemory = '';
  if (hermesMemoryStore.memoryEnabled) {
    injectedMemory = hermesMemoryStore.generateInjectedMemory();
    hermesMemoryStore.setCurrentConversationMemory(injectedMemory);
    console.log('[Chat] 记忆已注入:', injectedMemory ? injectedMemory.substring(0, 100) + '...' : '无记忆内容');
  }

  // 构建包含附件的消息
  let fullContent = content;

  // 处理文档附件 - 简单拼接内容（实际项目中需更复杂处理）
  for (const file of attachedFiles.value) {
    if (file.type === 'document' && file.content) {
      fullContent += `\n\n---\n${t('chat.attachmentMarker', { name: file.name })}\n${file.content}`;
    }
  }

  const route = resolveModelRoute(fullContent || t('chat.viewAttachment'))
  if (!route) return

  // 发送消息（附件透传：故障转移重路由时保持意图分类一致）
  const sent = await chatStore.sendMessage(
    fullContent || t('chat.viewAttachment'),
    route.providerId,
    route.modelId || undefined,
    { attachments: attachedFiles.value },
  );

  if (!sent) {
    return;
  }

  inputMessage.value = '';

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
  ElMessage.success(t('common.settingsSaved'));
}

// (handleCoreMemoryChange + memorySaveTimer 已抽出到 HermesMemoryDrawer.vue)
</script>

<style lang="scss" scoped src="./Chat.scss"></style>
