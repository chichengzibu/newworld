<template>
  <div class="im-management" :class="{ 'is-embedded': embedded }">
    <header v-if="!embedded" class="page-header">
      <h1>{{ t('imManagement.title') }}</h1>
      <p class="subtitle">{{ t('imManagement.subtitle') }}</p>
    </header>

    <el-tabs v-model="activeTab" class="im-tabs">
      <!-- Tab 1: 配置面板(P0-01) -->
      <el-tab-pane :label="t('imManagement.tabs.config')" name="config">
        <div class="config-header">
          <el-button type="primary" @click="openAddDialog">
            <el-icon><Plus /></el-icon>{{ t('imManagement.channels.add') }}
          </el-button>
          <span class="config-meta">{{ t('imManagement.channels.meta', { total: channels.length, enabled: enabledCount }) }}</span>
        </div>

        <div v-if="initialLoading" class="channel-grid">
          <Skeleton v-for="i in 6" :key="`skel-${i}`" type="card" />
        </div>

        <!-- 视觉打磨: 空态给可操作主按钮, 不必让用户回到页首找入口 -->
        <EmptyState
          v-else-if="channels.length === 0"
          :icon="ChatDotRound"
          :title="t('imManagement.channels.emptyTitle')"
          :description="t('imManagement.channels.emptyDesc')"
        >
          <template #action>
            <el-button type="primary" @click="openAddDialog">
              <el-icon><Plus /></el-icon>{{ t('imManagement.channels.add') }}
            </el-button>
          </template>
        </EmptyState>

        <div v-else class="channel-grid">
          <div
            v-for="ch in channels"
            :key="ch.kind"
            class="channel-card"
            :class="{ 'is-disabled': !ch.enabled, 'is-error': ch.testError }"
          >
            <div class="card-status" :class="ch.enabled ? 'on' : 'off'">
              {{ ch.enabled ? t('imManagement.channels.online') : t('imManagement.channels.offline') }}
            </div>
            <div class="card-icon">
              <el-icon :size="22"><component :is="channelIcon(ch.kind)" /></el-icon>
            </div>
            <div class="card-name">{{ ch.displayName }}</div>
            <div class="card-kind">{{ ch.kind }}</div>
            <div class="card-summary">
              <span :class="{ muted: !configSummary(ch) }">{{ configSummary(ch) || t('imManagement.channels.unset') }}</span>
            </div>
            <div v-if="ch.testError" class="card-error">
              <el-icon :size="14"><Warning /></el-icon> {{ ch.testError }}
            </div>
            <div class="card-actions">
              <el-button size="small" @click="openEditDialog(ch)">{{ t('imManagement.common.edit') }}</el-button>
              <el-button size="small" type="success" @click="handleTestChannel(ch)" :loading="testing === ch.kind">
                {{ t('imManagement.common.test') }}
              </el-button>
              <el-button size="small" type="danger" @click="handleDelete(ch)">{{ t('imManagement.common.delete') }}</el-button>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- Tab 2: 状态仪表板(P0-02) -->
      <el-tab-pane :label="t('imManagement.tabs.status')" name="status">
        <!-- 【v4.13】入站连通性 —— 这一块回答的是「消息真的能收进来吗」，
             而不是「配置填完了吗」。两者是不同的问题，之前的页面只回答了后者。 -->
        <div class="inbound-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.inboundTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.inboundHintPre') }}<strong>{{ t('imManagement.status.inboundHintStrong') }}</strong>{{ t('imManagement.status.inboundHintPost') }}
              </p>
            </div>
            <el-button size="small" :loading="inboundLoading" @click="refreshInbound">
              {{ t('imManagement.status.refreshInbound') }}
            </el-button>
          </div>
          <div class="inbound-grid">
            <div
              v-for="row in inboundRows"
              :key="row.kind"
              class="inbound-card"
              :class="row.stateClass"
            >
              <div class="inbound-card-main">
                <span class="inbound-dot" />
                <div class="inbound-title">
                  <strong>{{ row.label }}</strong>
                  <span class="inbound-mech">{{ row.mechanism }}</span>
                </div>
              </div>
              <div class="inbound-card-meta">
                <el-tag :type="row.tagType" size="small" disable-transitions>{{ row.stateText }}</el-tag>
                <span v-if="row.messages > 0" class="inbound-msgs">{{ t('imManagement.status.receivedCount', { n: row.messages }) }}</span>
              </div>
              <p class="inbound-detail">{{ row.detail }}</p>
            </div>
          </div>
          <div class="inbound-outbound">
            <span class="inbound-outbound-label">{{ t('imManagement.status.outboundOnly') }}</span>
            <span>{{ outboundOnlyLabels }}</span>
          </div>
          <p v-if="!hasAnyInboundConfigured" class="inbound-empty-tip">
            {{ t('imManagement.status.inboundEmptyTip') }}
          </p>
        </div>

        <!-- 【inc-240】失败冷却态可视化 —— openclaw channels-status-issues 退化可见纪律等价:
             冷却/连续失败数直接暴露, 不藏在「状态可能过期」后面; 倒计时本地 tick, 无轮询风暴。 -->
        <div class="cooldown-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.cooldownTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.cooldownHint') }}
              </p>
            </div>
            <el-button size="small" :loading="cooldownLoading" @click="refreshCooldown(true)">
              {{ t('imManagement.status.refreshCooldown') }}
            </el-button>
          </div>
          <div v-if="cooldownRows.length === 0" class="cooldown-empty">
            {{ t('imManagement.status.cooldownEmpty') }}
          </div>
          <div
            v-for="row in cooldownRows"
            :key="row.channelId"
            class="cooldown-row"
            :class="{ 'cooldown-row-armed': row.inCooldown }"
          >
            <div class="cooldown-row-main">
              <strong>{{ row.displayName }}</strong>
              <span class="cooldown-row-id">{{ row.channelId }}</span>
            </div>
            <el-tag
              v-if="row.noticeTraces && row.noticeTraces.length"
              type="danger"
              size="small"
              disable-transitions
              :title="receiptTraceTitle(row)"
            >
              {{ t('imManagement.status.noticeTraces', { n: row.noticeTraces.length }) }}
            </el-tag>
            <el-tag v-if="row.inCooldown" type="danger" size="small" disable-transitions>
              {{ t('imManagement.status.cooldownCountdown', { n: cooldownRemainingSec(row) }) }}
            </el-tag>
            <el-tag v-else type="warning" size="small" disable-transitions>
              {{ t('imManagement.status.consecutiveFailures', { n: row.consecutiveFailures }) }}
            </el-tag>
          </div>
        </div>

        <!-- 【inc-239】发送失败台账（dead letter）—— openclaw 死信可见性纪律等价：
             跨重启可见、部分投递块数可查、有载荷可重投；保留 24 小时自动裁剪。 -->
        <div class="deadletter-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.ledgerTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.ledgerHint') }}
              </p>
            </div>
            <el-button size="small" :loading="deadletterLoading" @click="refreshDeadLetters">
              {{ t('imManagement.status.refreshLedger') }}
            </el-button>
          </div>
          <el-table
            :data="deadLetters"
            stripe
            size="small"
            :empty-text="t('imManagement.status.ledgerEmpty')"
          >
            <el-table-column :label="t('imManagement.common.time')" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.ts) }}</template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.channel')" prop="channelId" width="130" />
            <el-table-column :label="t('imManagement.common.error')" min-width="220" show-overflow-tooltip>
              <template #default="{ row }">
                <!-- 【inc-293】永久错误标记: 平台明确拒绝(会话不存在/bot 被拉黑等), 自动重投已弃, 转人工裁决 -->
                <el-tag v-if="row.permanentError" type="danger" size="small" disable-transitions>{{ t('imManagement.status.permanentTag') }}</el-tag>
                {{ row.error }}
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.status.partialDelivery')" width="90">
              <template #default="{ row }">
                <!-- 【inc-291】部分失败证据: 携带已投递块 id 的条目悬停可见(id 全集为重投/对账依据, 不新增列避免噪声) -->
                <span
                  v-if="row.partial"
                  :title="Array.isArray(row.sentChunkIds) && row.sentChunkIds.length ? t('imManagement.status.deliveredChunkIds', { ids: row.sentChunkIds.join(', ') }) : undefined"
                >{{ t('imManagement.status.chunkRatio', { sent: row.sentChunks, total: row.totalChunks }) }}</span>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.attempts')" prop="attempts" width="60" />
        <el-table-column :label="t('imManagement.status.deliveryCertainty')" width="110">
          <template #default="{ row }">
            <el-tag v-if="row.certainty === 'definitely-not-delivered'" type="success" size="small" disable-transitions>{{ t('imManagement.status.certaintyNotDelivered') }}</el-tag>
            <el-tag v-else-if="row.certainty === 'possibly-delivered'" type="warning" size="small" disable-transitions>{{ t('imManagement.status.certaintyPossibly') }}</el-tag>
            <el-tag v-else type="info" size="small" disable-transitions>{{ t('imManagement.status.certaintyUnknown') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('imManagement.status.dispatchTerminal')" width="100">
          <template #default="{ row }">
            <el-tag v-if="describeDispatchTerminal(row.dispatch)" :type="describeDispatchTerminal(row.dispatch)!.type" size="small" disable-transitions>{{ describeDispatchTerminal(row.dispatch)!.label }}</el-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
            <el-table-column :label="t('imManagement.common.actions')" width="90">
              <template #default="{ row }">
                <el-button
                  v-if="row.payload"
                  size="small"
                  type="warning"
                  plain
                  :loading="resendingId === row.id"
                  @click="handleResend(row.id, row.certainty, row)"
                >
                  {{ t('imManagement.common.resend') }}
                </el-button>
                <span v-else class="deadletter-no-payload">{{ t('imManagement.status.noPayload') }}</span>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 【inc-327/inc-332】附件投递台账 —— 逐路径诚实结果可见(openclaw dead-letter 可见性纪律等价:
             有界台账 + 空态诚实 + 失败可见可解释); 持久化面, 跨重启可恢复;
             失败附件支持手动重投与 5 分钟窗自动重试(开关与调度快照在此)。 -->
        <div class="deadletter-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.attachLedgerTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.attachLedgerHint') }}
              </p>
            </div>
            <div class="attach-retry-controls">
              <span v-if="attachRetryStatus.length > 0" class="muted">
                {{ t('imManagement.status.attachRetrying', { n: attachRetryStatus.length }) }}{{ attachRetryNextHint }}
              </span>
              <span class="muted">{{ t('imManagement.status.autoRetry') }}</span>
              <el-switch :model-value="attachAutoRetryEnabled" @change="handleAttachAutoRetryToggle" />
              <span class="muted">{{ t('imManagement.status.retryWindowMinutes') }}</span>
              <el-input-number
                :model-value="attachRetryWindowMinutes"
                :min="1"
                :max="1440"
                size="small"
                controls-position="right"
                style="width: 110px"
                @change="handleAttachRetryWindowChange"
              />
              <span class="muted">{{ t('imManagement.status.retryInitialSeconds') }}</span>
              <el-input-number :model-value="attachRetryInitialSeconds" :min="1" :max="300" size="small" controls-position="right" style="width: 100px" @change="handleAttachRetryInitialChange" />
              <span class="muted">{{ t('imManagement.status.retryMaxAttempts') }}</span>
              <el-input-number :model-value="attachRetryMaxAttempts" :min="1" :max="50" size="small" controls-position="right" style="width: 100px" @change="handleAttachRetryAttemptsChange" />
              <el-button size="small" :loading="attachLedgerLoading" @click="refreshAttachLedger">
                {{ t('imManagement.status.refreshLedger') }}
              </el-button>
            </div>
          </div>
          <el-table
            :data="attachLedger"
            stripe
            size="small"
            :empty-text="t('imManagement.status.attachLedgerEmpty')"
          >
            <el-table-column :label="t('imManagement.common.time')" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.atMs) }}</template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.channel')" width="150">
              <template #default="{ row }">
                {{ row.channelId }}
                <!-- 【inc-328】重投尝试条目标记(sourceId 血缘可见) -->
                <el-tag v-if="row.sourceId" size="small" type="info" disable-transitions>{{ t('imManagement.status.resubmittedTag') }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.result')" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.outcomes.length > 0 && attachDeliveredCount(row) === row.outcomes.length" type="success" size="small" disable-transitions>{{ t('imManagement.status.allDelivered') }}</el-tag>
                <el-tag v-else-if="attachDeliveredCount(row) > 0" type="warning" size="small" disable-transitions>{{ t('imManagement.status.partialDeliveredTag') }}</el-tag>
                <el-tag v-else type="danger" size="small" disable-transitions>{{ t('imManagement.status.deliveryFailedTag') }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.status.attachPathResult')" min-width="300" show-overflow-tooltip>
              <template #default="{ row }">
                <div v-for="(o, i) in row.outcomes" :key="i">
                  <el-tag :type="o.ok ? 'success' : 'danger'" size="small" disable-transitions>{{ o.ok ? t('imManagement.status.deliveredTag') : t('imManagement.common.failed') }}</el-tag>
                  {{ o.path }}<span v-if="!o.ok && o.error"> —— {{ o.error }}</span>
                </div>
                <div v-if="row.requestedCount > row.outcomes.length" class="muted">
                  {{ t('imManagement.status.attachOverflow', { n: row.requestedCount - row.outcomes.length }) }}
                </div>
              </template>
            </el-table-column>
            <!-- 【inc-328】重投操作列 —— 有失败附件才显示(openclaw dead-letter resubmit 等价) -->
            <el-table-column :label="t('imManagement.common.actions')" width="90">
              <template #default="{ row }">
                <el-button
                  v-if="attachHasFailed(row)"
                  size="small"
                  type="warning"
                  plain
                  :loading="attachResubmittingId === row.id"
                  @click="handleResubmitAttach(row)"
                >
                  {{ t('imManagement.common.resend') }}
                </el-button>
                <span v-else class="deadletter-no-payload">—</span>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 【inc-338】EventBus 历史面 —— 进程内事件总线近期事件直接可见(活体取证 2026-12-14:
             openclaw event-bus 无历史面, 本面为观测扩展: 附件入账/重试调度等事件尽在于此;
             进程内有界保留 100 条; 载荷超限诚实截断标记, 不静默吞)。 -->
        <div class="deadletter-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.eventBusTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.eventBusHint') }}
              </p>
            </div>
            <div class="attach-retry-controls">
              <span class="muted">{{ t('imManagement.common.topic') }}</span>
              <el-select v-model="eventHistoryTopic" size="small" style="width: 260px">
                <el-option :label="t('imManagement.status.allTopics')" value="" />
                <el-option v-for="topic in eventHistoryTopics" :key="topic" :label="topic" :value="topic">{{ topic }}</el-option>
              </el-select>
              <span class="muted">{{ t('imManagement.status.eventCount', { n: eventHistoryVisible.length }) }}</span>
              <el-button size="small" :loading="eventHistoryLoading" @click="refreshEventHistory">
                {{ t('imManagement.status.refreshEvents') }}
              </el-button>
            </div>
          </div>
          <el-table
            :data="eventHistoryVisible"
            stripe
            size="small"
            :empty-text="t('imManagement.status.eventBusEmpty')"
          >
            <el-table-column :label="t('imManagement.common.time')" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.timestamp) }}</template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.topic')" width="250">
              <template #default="{ row }">
                <el-tag
                  size="small"
                  :type="row.topic === 'im:channel:attach:recorded' ? 'success' : 'info'"
                  disable-transitions
                >
                  {{ row.topic }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.source')" width="160">
              <template #default="{ row }">
                <span v-if="row.source">{{ row.source }}</span>
                <span v-else class="deadletter-no-payload">—</span>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.payload')" min-width="300" show-overflow-tooltip>
              <template #default="{ row }">
                {{ formatEventPayload(row) }}
                <el-tag v-if="row.truncated" size="small" type="warning" disable-transitions>{{ t('imManagement.status.truncatedTag') }}</el-tag>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 【inc-287】bot 线程所有权展示面 —— openclaw thread participation 可见性纪律等价:
             所有权记录是 bot 线程提及策略的事实依据, 可见可解释(openclaw 该状态保持内部, 展示面为超出扩展)。 -->
        <div class="ownership-panel">
          <div class="inbound-head">
            <div>
              <h3>{{ t('imManagement.status.ownershipTitle') }}</h3>
              <p class="inbound-hint">
                {{ t('imManagement.status.ownershipHint') }}
              </p>
            </div>
            <el-button size="small" :loading="ownershipLoading" @click="refreshThreadOwnership(true)">
              {{ t('imManagement.status.refreshOwnership') }}
            </el-button>
          </div>
          <p v-if="ownershipTotal > 0" class="ownership-count">
            {{ t('imManagement.status.ownershipTotal', { n: ownershipTotal }) }}<span v-if="ownershipEntries.length < ownershipTotal">{{ t('imManagement.status.ownershipRecent', { n: ownershipEntries.length }) }}</span>
          </p>
          <el-table
            :data="ownershipEntries"
            stripe
            size="small"
            :empty-text="t('imManagement.status.ownershipEmpty')"
          >
            <el-table-column :label="t('imManagement.status.recordedAt')" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.ownedAt) }}</template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.channel')" prop="channelId" width="130" />
            <el-table-column :label="t('imManagement.common.conversation')" prop="conversationId" min-width="180" show-overflow-tooltip />
            <el-table-column :label="t('imManagement.common.thread')" prop="threadId" min-width="180" show-overflow-tooltip />
          </el-table>
        </div>

        <div class="status-summary">
          <el-statistic :title="t('imManagement.status.statOnline')" :value="statusSummary.online" />
          <el-statistic :title="t('imManagement.status.statOffline')" :value="statusSummary.offline" />
          <el-statistic :title="t('imManagement.status.statDisabled')" :value="statusSummary.disabled" />
          <el-statistic :title="t('imManagement.status.statTodayMessages')" :value="statusSummary.todayMessages" />
        </div>
        <div class="status-list">
          <div class="status-list-head">
            <h3>{{ t('imManagement.status.channelStatusTitle') }}</h3>
            <el-button size="small" :loading="healthLoading" @click="refreshHealth">{{ t('imManagement.status.refreshHealth') }}</el-button>
          </div>
          <el-table :data="channels" stripe :empty-text="t('imManagement.common.noData')">
            <el-table-column :label="t('imManagement.common.channel')" prop="displayName" />
            <el-table-column :label="t('imManagement.common.status')" width="100">
              <template #default="scope">
                <el-tag :type="scope.row.enabled ? 'success' : 'info'" size="small">
                  {{ scope.row.enabled ? t('imManagement.status.enabledTag') : t('imManagement.status.disabledTag') }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.health')" width="140">
              <template #default="scope">
                <el-tag v-if="scope.row.healthy === true" type="success" size="small">{{ t('imManagement.status.healthyTag') }}</el-tag>
                <el-tag v-else-if="scope.row.healthy === false" type="danger" size="small">
                  {{ scope.row.healthError || t('imManagement.status.abnormal') }}
                </el-tag>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column :label="t('imManagement.common.lastTested')" prop="lastTested" />
            <el-table-column :label="t('imManagement.common.updatedAt')" prop="updatedAt" />
          </el-table>
        </div>
      </el-tab-pane>

      <!-- Tab 3: 消息查看器(P0-03) -->
      <el-tab-pane :label="t('imManagement.tabs.messages')" name="messages">
        <div class="message-filters">
          <el-select v-model="messageFilter.channel" :placeholder="t('imManagement.common.channel')" clearable>
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
          <el-input v-model="messageFilter.keyword" :placeholder="t('imManagement.messages.searchKeyword')" clearable />
          <el-button @click="reloadMessages">{{ t('imManagement.common.refresh') }}</el-button>
          <el-button @click="clearMessageSelection" :disabled="!selectedMessage">{{ t('imManagement.messages.clearSelection') }}</el-button>
        </div>
        <el-table
          :data="filteredMessages"
          stripe
          max-height="500"
          @row-click="selectMessageForReply"
          :row-class-name="messageRowClass"
        >
          <el-table-column :label="t('imManagement.common.time')" prop="timestamp" width="180" />
          <el-table-column :label="t('imManagement.common.channel')" prop="channel" width="120" />
          <el-table-column :label="t('imManagement.common.sender')" prop="sender" width="120" />
          <!-- inc-323: 内容列 —— 文本优先; 纯媒体消息显媒体摘要(事实驱动, 无文本无媒体 → 破折号诚实) -->
          <el-table-column :label="t('imManagement.common.content')" show-overflow-tooltip>
            <template #default="scope">
              <span v-if="scope.row.content">{{ scope.row.content }}</span>
              <span v-else-if="scope.row.mediaSummary" class="media-summary-cell">{{ scope.row.mediaSummary }}</span>
              <span v-else class="receipt-none">—</span>
            </template>
          </el-table-column>
          <el-table-column :label="t('imManagement.common.direction')" width="80">
            <template #default="scope">
              <el-tag :type="scope.row.direction === 'in' ? 'success' : 'primary'" size="small">
                {{ scope.row.direction === 'in' ? t('imManagement.messages.inbound') : t('imManagement.messages.outbound') }}
              </el-tag>
            </template>
          </el-table-column>
          <!-- inc-290: 出站回执列 —— 平台 id 即投递确认信号(消息状态 UX), 全集见选中后的回执详情 -->
          <el-table-column :label="t('imManagement.common.receipt')" width="150">
            <template #default="scope">
              <span v-if="scope.row.receipt" class="receipt-cell">
                <el-tag size="small" type="primary" class="receipt-tag" :title="scope.row.receipt.primaryId">{{ shortReceiptId(scope.row.receipt.primaryId) }}</el-tag>
                <el-tag v-if="scope.row.receipt.multiPart" size="small" type="info" class="receipt-count-tag">×{{ scope.row.receipt.chunkCount }}</el-tag>
              </span>
              <span v-else class="receipt-none">—</span>
            </template>
          </el-table-column>
        </el-table>
        <div class="message-pagination">
          <el-pagination
            v-model:current-page="messagePage"
            :page-size="50"
            :total="filteredMessages.length"
            layout="total, prev, pager, next"
          />
        </div>

        <!-- inc-290: 出站回执详情 —— 逐块平台 id 全集 + 复制(出站锚定可见面, 为引用/反应/编辑铺垫) -->
        <div class="receipt-detail-panel" v-if="selectedMessage && selectedMessage.receipt">
          <h3>{{ t('imManagement.messages.receiptTitle') }}</h3>
          <div class="receipt-detail-meta">
            <el-tag size="small" type="success">{{ selectedMessage.channel }}</el-tag>
            <span class="receipt-detail-summary">{{ t('imManagement.messages.receiptChunkCount', { n: selectedMessage.receipt.chunkCount }) }}<template v-if="selectedMessage.receipt.multiPart">{{ t('imManagement.messages.multiPartTag') }}</template></span>
          </div>
          <ul class="receipt-id-list">
            <li v-for="(cid, idx) in selectedMessage.receipt.chunkIds" :key="cid" class="receipt-id-item">
              <span class="receipt-id-index">#{{ Number(idx) + 1 }}</span>
              <code class="receipt-id-value">{{ cid }}</code>
              <el-button size="small" text @click="copyReceiptId(cid)">{{ t('imManagement.common.copy') }}</el-button>
            </li>
          </ul>
          <div class="receipt-detail-actions">
            <el-button size="small" @click="copyReceiptId(selectedMessage.receipt.primaryId)">{{ t('imManagement.messages.copyPrimaryId') }}</el-button>
          </div>
        </div>

        <!-- inc-323: 入站媒体面板 —— 媒体事实可见(种类/标签/下载态); 图片有本地文件可内联预览 -->
        <div class="inbound-media-panel" v-if="selectedMessage && selectedMessage.mediaFacts && selectedMessage.mediaFacts.length > 0">
          <h3>{{ t('imManagement.messages.inboundMediaTitle') }}</h3>
          <div class="inbound-media-chips">
            <span v-for="(fact, idx) in selectedMessage.mediaFacts" :key="idx" class="inbound-media-chip">
              <el-tag size="small" :type="fact.canPreview ? 'primary' : 'info'">{{ mediaKindLabel(fact.kind) }}</el-tag>
              <span class="inbound-media-label" :title="fact.label">{{ fact.label }}</span>
              <span class="inbound-media-state">{{ fact.state }}</span>
              <el-button v-if="fact.canPreview" size="small" text :loading="mediaPreviewLoading" @click="openMediaPreview(fact.path || '')">{{ t('imManagement.messages.preview') }}</el-button>
            </span>
          </div>
        </div>

        <!-- 【inc-294】消息反应操作面(openclaw message action react 等价消费面) ——
             平台消息 id + 通道反应原语能力双备才显示(诚实显隐); 锚定选中消息的 providerMessageId -->
        <div class="reaction-panel" v-if="selectedMessage && canReactMessage(selectedMessage)">
          <h3>{{ t('imManagement.messages.reactionsTitle') }}</h3>
          <div class="reaction-target">
            {{ t('imManagement.messages.targetPlatformMessage') }} <code class="receipt-id-value" :title="String(selectedMessage.message?.providerMessageId ?? '')">{{ shortReceiptId(String(selectedMessage.message?.providerMessageId ?? '')) }}</code>
          </div>
          <div class="reaction-presets">
            <el-button
              v-for="e in REACTION_PRESET_EMOJIS"
              :key="e"
              size="small"
              :loading="reactingKey === 'add:' + e"
              :disabled="isReactionDisallowed(e)"
              :title="isReactionDisallowed(e) ? t('imManagement.messages.reactionDisallowed') : undefined"
              @click="applyReaction(e, 'add')"
            >
{{ e }}
</el-button>
          </div>
          <!-- 【inc-296】会话允许的自定义表情(custom:<id> 标记, 契约 Channel.allowedReactions 注释同源) ——
               点击按原始 id 提交(Telegram reaction 纯数字判别为 custom_emoji_id) -->
          <div class="reaction-custom-allowed" v-if="allowedCustomReactions.length">
            <span class="reaction-custom-label">{{ t('imManagement.messages.customReactionsLabel') }}</span>
            <el-button
              v-for="item in allowedCustomReactions"
              :key="item"
              size="small"
              :loading="reactingKey === 'add:' + item"
              :title="'custom_emoji_id ' + item"
              @click="applyReaction(item, 'add')"
            >
              {{ item }}
            </el-button>
          </div>
          <div class="reaction-custom">
            <el-input
              v-model="customReactionEmoji"
              :placeholder="t('imManagement.messages.customEmojiPlaceholder')"
              size="small"
              style="width: 180px"
            />
            <el-button size="small" :loading="reactingKey === 'add:__custom'" @click="applyReaction(customReactionEmoji, 'add')">{{ t('imManagement.messages.addReaction') }}</el-button>
            <el-select v-model="removeReactionEmoji" :placeholder="t('imManagement.messages.removeWhich')" size="small" style="width: 110px">
              <el-option v-for="e in removeReactionOptions" :key="e" :label="e" :value="e" />
            </el-select>
            <el-button size="small" :loading="reactingKey === 'remove:' + removeReactionEmoji" @click="applyReaction(removeReactionEmoji, 'remove')">{{ t('imManagement.messages.removeReaction') }}</el-button>
          </div>
          <p class="reaction-note">
            {{ t('imManagement.messages.reactionNote') }}
          </p>
          <!-- 【inc-299】反应审计留痕面(openclaw fetchReactionsDiscord/listReactionsFeishu 读取原语消费面) ——
               显式按钮触发(审计读取低频, 不自动打平台); 无读取原语通道诚实 supported=false -->
          <div class="reaction-audit">
            <el-button size="small" :loading="reactionAuditLoading" @click="loadMessageReactions">{{ t('imManagement.messages.loadReactions') }}</el-button>
            <el-checkbox v-model="reactionAuditIncludeOperators" size="small">{{ t('imManagement.messages.includeOperators') }}</el-checkbox>
            <el-button size="small" :loading="reactionRemoveOwnLoading" @click="removeOwnReactions">{{ t('imManagement.messages.clearMyReactions') }}</el-button>
            <span v-if="reactionAuditNote" class="reaction-audit-note">{{ reactionAuditNote }}</span>
            <span v-for="(row, idx) in reactionAuditRows" :key="idx" class="reaction-audit-item" :title="reactionAuditTitle(row)">
              {{ row.emoji }} ×{{ row.count }}
            </span>
          </div>
        </div>

        <!-- 【inc-302】消息动作面(PROVIDER_WRITE 治理, openclaw edit/delete/pin 原语融合消费面) ——
             编辑 prompt 门禁 / 删除确认门禁(不可逆) / 置顶可逆直发 -->
        <div class="reaction-panel" v-if="selectedMessage && canMessageAction(selectedMessage)">
          <h3>{{ t('imManagement.messages.actionsTitle') }}</h3>
          <div class="reaction-presets">
            <el-button size="small" :loading="messageActionLoading === 'edit'" @click="editSelectedMessage">{{ t('imManagement.messages.editContent') }}</el-button>
            <el-button size="small" :loading="messageActionLoading === 'pin'" @click="togglePinnedMessage(true)">{{ t('imManagement.messages.pin') }}</el-button>
            <el-button size="small" :loading="messageActionLoading === 'unpin'" @click="togglePinnedMessage(false)">{{ t('imManagement.messages.unpin') }}</el-button>
            <el-button size="small" type="danger" :loading="messageActionLoading === 'delete'" @click="deleteSelectedMessage">{{ t('imManagement.messages.deleteMessage') }}</el-button>
          </div>
          <p class="reaction-note">{{ t('imManagement.messages.actionNote') }}</p>
          <!-- 【inc-306】置顶存量盘点面(openclaw listPins* 融合消费面) —— 显式按钮触发(盘点低频, 不自动打平台) -->
          <div class="reaction-audit">
            <el-button size="small" :loading="pinnedListLoading" @click="loadPinnedMessages">{{ t('imManagement.messages.loadPinnedList') }}</el-button>
            <span v-if="pinnedListNote" class="reaction-audit-note">{{ pinnedListNote }}</span>
            <span v-for="(row, idx) in pinnedListRows" :key="idx" class="reaction-audit-item" :title="pinnedListTitle(row)">
              {{ shortReceiptId(row.messageRef) }}
            </span>
          </div>
          <!-- 【inc-307】入站反应事件留痕(openclaw message_reaction 融合消费面) —— 显式触发; 进程内存台账 -->
          <div class="reaction-audit">
            <el-button size="small" :loading="reactionEventLoading" @click="loadReactionEvents">{{ t('imManagement.messages.loadReactionEvents') }}</el-button>
            <span v-if="reactionEventNote" class="reaction-audit-note">{{ reactionEventNote }}</span>
            <span v-for="(row, idx) in reactionEventRows" :key="idx" class="reaction-audit-item" :title="reactionEventTitle(row)">
              {{ reactionEventLabel(row) }}
            </span>
          </div>
          <!-- 【inc-316 → inc-317】入站置顶事件留痕(openclaw pin_added/pin_removed 融合消费面) —— 显式触发; 持久化快照台账 -->
          <div class="reaction-audit">
            <el-button size="small" :loading="pinEventLoading" @click="loadPinEvents">{{ t('imManagement.messages.loadPinEvents') }}</el-button>
            <span v-if="pinEventNote" class="reaction-audit-note">{{ pinEventNote }}</span>
            <span v-for="(row, idx) in pinEventRows" :key="idx" class="reaction-audit-item" :title="pinEventTitle(row)">
              {{ pinEventLabel(row) }}
            </span>
          </div>
        </div>

        <!-- 快速回复面板 (P2-01) -->
        <div class="quick-reply-panel" v-if="selectedMessage">
          <h3>{{ t('imManagement.messages.quickReplyTitle') }}</h3>
          <div class="reply-target">
            <el-tag size="small" type="info">{{ selectedMessage.channel }}</el-tag>
            <span class="reply-from">{{ t('imManagement.messages.replyFrom') }} <strong>{{ selectedMessage.sender }}</strong></span>
            <span class="reply-content">{{ t('imManagement.messages.replyContent', { text: selectedMessage.content }) }}</span>
          </div>
          <div class="reply-templates">
            <span class="reply-templates-label">{{ t('imManagement.messages.templatesLabel') }}</span>
            <el-tag
              v-for="tpl in QUICK_REPLY_TEMPLATES"
              :key="tpl"
              class="reply-template-tag"
              @click="applyTemplate(tpl)"
              :effect="replyText === tpl ? 'dark' : 'plain'"
            >
              {{ tpl }}
            </el-tag>
          </div>
          <div class="reply-input">
            <el-input
              v-model="replyText"
              type="textarea"
              :rows="3"
              :placeholder="t('imManagement.messages.replyPlaceholder')"
            />
            <div class="reply-actions">
              <el-button @click="clearMessageSelection">{{ t('imManagement.common.cancel') }}</el-button>
              <el-button type="primary" :loading="replySending" :disabled="!replyText.trim()" @click="sendQuickReply">
                {{ t('imManagement.messages.sendReply') }}
              </el-button>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- Tab 4: 路由规则(P0-04) -->
      <el-tab-pane :label="t('imManagement.tabs.rules')" name="rules">
        <div class="rules-header">
          <el-button type="primary" @click="openRuleDialog()">{{ t('imManagement.rules.newRule') }}</el-button>
          <span class="rules-meta">{{ t('imManagement.rules.ruleCount', { n: routingRules.length }) }}</span>
        </div>
        <el-table :data="routingRules" stripe :empty-text="t('imManagement.common.noData')">
          <el-table-column :label="t('imManagement.rules.priority')" prop="priority" width="80" sortable />
          <el-table-column :label="t('imManagement.rules.trigger')" prop="trigger" />
          <el-table-column :label="t('imManagement.rules.targetChannel')" prop="targetChannel" width="120" />
          <el-table-column :label="t('imManagement.rules.enabled')" width="80">
            <template #default="scope">
              <el-switch v-model="scope.row.enabled" @change="syncRule(scope.row)" />
            </template>
          </el-table-column>
          <el-table-column :label="t('imManagement.common.actions')" width="180">
            <template #default="scope">
              <el-button size="small" @click="openRuleDialog(scope.row)">{{ t('imManagement.common.edit') }}</el-button>
              <el-button size="small" type="danger" @click="deleteRule(scope.row)">{{ t('imManagement.common.delete') }}</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- Tab 5: 入站授权(P0-05) -->
      <el-tab-pane :label="t('imManagement.tabs.permissions')" name="permissions">
        <div class="permissions-header">
          <el-button type="primary" @click="openPermissionDialog()">{{ t('imManagement.permissions.authorizeSender') }}</el-button>
          <el-button @click="openExportDialog">{{ t('imManagement.permissions.export') }}</el-button>
          <el-button @click="openImportDialog">{{ t('imManagement.permissions.import') }}</el-button>
        </div>
        <div class="permissions-policy-tip">
          {{ t('imManagement.permissions.policyTip') }}
        </div>
        <el-table :data="permissions" stripe :empty-text="t('imManagement.permissions.empty')">
          <el-table-column :label="t('imManagement.permissions.senderId')" prop="subject" />
          <el-table-column :label="t('imManagement.common.channel')" prop="scope" />
          <el-table-column :label="t('imManagement.common.actions')" width="120">
            <template #default="scope">
              <el-button size="small" type="danger" @click="deletePermission(scope.row)">{{ t('imManagement.common.delete') }}</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- Tab 6: 公网回调中继 -->
      <el-tab-pane :label="t('imManagement.tabs.webhook')" name="webhook">
        <IMWebhookPanel :channels="channels" @changed="refreshInbound" />
      </el-tab-pane>
    </el-tabs>

    <!-- 添加 / 编辑通道 弹窗 -->
    <el-dialog v-model="dialogVisible" :title="editingChannel ? t('imManagement.dialog.editChannel') : t('imManagement.dialog.addChannel')" width="780px">
      <el-form :model="formData" label-width="120px">
        <el-form-item :label="t('imManagement.dialog.platformType')" required>
          <el-select v-model="formData.kind" :disabled="!!editingChannel" :placeholder="t('imManagement.dialog.selectPlatform')">
            <el-option v-for="opt in availableKinds" :key="opt.value" :label="opt.label" :value="opt.value" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('imManagement.dialog.displayNameLabel')" required>
          <el-input v-model="formData.displayName" :placeholder="t('imManagement.dialog.displayNamePlaceholder')" />
        </el-form-item>

        <!-- 飞书 / Lark 字段 -->
        <template v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'">
          <el-form-item label="App ID"><el-input v-model="formData.appId" placeholder="cli_xxx" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item v-if="formData.kind === 'im-lark'" label="API Base URL">
            <el-input v-model="formData.apiBaseUrl" :placeholder="t('imManagement.dialog.larkApiBaseUrlPlaceholder')" />
          </el-form-item>
          <!-- inc-251：飞书/Lark 回调字段 —— 回调端点按 channelKind 读各自配置（inc-29 时 Lark 入站未接线故不展示；本轮 Lark 入站接线后两族各自展示） -->
          <template v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'">
            <el-form-item label="Verification Token"><el-input v-model="formData.callbackToken" type="password" show-password :placeholder="t('imManagement.dialog.feishuTokenPlaceholder')" /></el-form-item>
            <el-form-item label="Encrypt Key"><el-input v-model="formData.callbackEncryptKey" type="password" show-password :placeholder="t('imManagement.dialog.feishuEncryptPlaceholder')" /></el-form-item>
            <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" :placeholder="t('imManagement.dialog.callbackPortPlaceholder')" /></el-form-item>
          </template>
        </template>

        <!-- 钉钉字段：appKey / appSecret 已被通道按平台原名字段读取 -->
        <template v-if="formData.kind === 'im-dingtalk'">
          <el-form-item label="App Key"><el-input v-model="formData.appKey" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Webhook URL">
            <el-input v-model="formData.webhookUrl" :placeholder="t('imManagement.dialog.webhookUrlPlaceholder')" />
          </el-form-item>
          <!-- inc-31：回调端点固定监听端口（0 或空 = 每次启动自动分配）；验签复用上方 App Secret -->
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" :placeholder="t('imManagement.dialog.callbackPortPlaceholder')" /></el-form-item>
        </template>

        <!-- 企微字段：corpId / corpSecret / agentId / callbackToken / callbackEncodingAesKey 分别落盘、分别被读取 -->
        <template v-if="formData.kind === 'im-wechat-work'">
          <el-form-item label="Corp ID"><el-input v-model="formData.corpId" placeholder="wwxxx" /></el-form-item>
          <el-form-item label="Corp Secret"><el-input v-model="formData.corpSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Agent ID"><el-input v-model="formData.agentId" placeholder="1000002" /></el-form-item>
          <el-form-item label="Callback Token"><el-input v-model="formData.callbackToken" type="password" show-password :placeholder="t('imManagement.dialog.vendorTokenPlaceholder')" /></el-form-item>
          <el-form-item label="EncodingAESKey"><el-input v-model="formData.callbackEncodingAesKey" type="password" show-password :placeholder="t('imManagement.dialog.aesKeyPlaceholder')" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" :placeholder="t('imManagement.dialog.callbackPortPlaceholder')" /></el-form-item>
        </template>

        <!-- inc-33：微信公众号字段 —— 安全模式回调复用 callbackToken + callbackEncodingAesKey（inc-32 端点，与企微同一 WXBizMsgCrypt 机制） -->
        <template v-if="formData.kind === 'im-wechat'">
          <el-form-item label="App ID"><el-input v-model="formData.appId" placeholder="wx..." /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Callback Token"><el-input v-model="formData.callbackToken" type="password" show-password :placeholder="t('imManagement.dialog.vendorTokenPlaceholder')" /></el-form-item>
          <el-form-item label="EncodingAESKey"><el-input v-model="formData.callbackEncodingAesKey" type="password" show-password :placeholder="t('imManagement.dialog.aesKeyPlaceholder')" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" :placeholder="t('imManagement.dialog.callbackPortPlaceholder')" /></el-form-item>
        </template>

        <!-- QQ 字段（通道读 appId + appSecret，不再是 botToken） -->
        <template v-if="formData.kind === 'im-qq'">
          <el-form-item label="App ID"><el-input v-model="formData.appId" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
        </template>

        <!-- Telegram：apiBaseUrl 可指向自托管 / 本机 mock server，入站长轮询同样生效 -->
        <template v-if="formData.kind === 'im-telegram'">
          <el-form-item label="Bot Token">
            <el-input v-model="formData.botToken" type="password" show-password placeholder="123456:ABC-DEF..." />
          </el-form-item>
          <el-form-item label="API Base URL">
            <el-input v-model="formData.apiBaseUrl" :placeholder="t('imManagement.dialog.telegramApiBaseUrlPlaceholder')" />
          </el-form-item>
        </template>

        <!-- Discord 字段 -->
        <template v-if="formData.kind === 'im-discord'">
          <el-form-item label="Bot Token">
            <el-input v-model="formData.botToken" type="password" show-password />
          </el-form-item>
        </template>

        <!-- Rocket.Chat：通道需要 apiBaseUrl + appId(X-User-Id) + botToken(X-Auth-Token) -->
        <template v-if="formData.kind === 'im-rocket'">
          <el-form-item label="Server URL"><el-input v-model="formData.apiBaseUrl" placeholder="https://chat.example.com" /></el-form-item>
          <el-form-item label="User ID"><el-input v-model="formData.appId" placeholder="X-User-Id" /></el-form-item>
          <el-form-item label="Auth Token"><el-input v-model="formData.botToken" type="password" show-password placeholder="X-Auth-Token" /></el-form-item>
        </template>

        <!-- Slack 字段 -->
        <template v-if="formData.kind === 'im-slack'">
          <el-form-item label="Bot Token">
            <el-input v-model="formData.botToken" type="password" show-password placeholder="xoxb-..." />
          </el-form-item>
          <el-form-item label="Signing Secret">
            <el-input v-model="formData.signingSecret" type="password" show-password />
          </el-form-item>
        </template>

        <!-- WhatsApp 字段:回调端点复用 callbackToken(Verify Token)+ appSecret(X-Hub-Signature-256 验签,inc-34 端点) -->
        <template v-if="formData.kind === 'im-whatsapp'">
          <el-form-item label="Phone Number ID"><el-input v-model="formData.phoneNumberId" /></el-form-item>
          <el-form-item label="Access Token">
            <el-input v-model="formData.botToken" type="password" show-password />
          </el-form-item>
          <el-form-item label="Verify Token"><el-input v-model="formData.callbackToken" type="password" show-password :placeholder="t('imManagement.dialog.whatsappVerifyPlaceholder')" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password :placeholder="t('imManagement.dialog.whatsappAppSecretPlaceholder')" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" :placeholder="t('imManagement.dialog.callbackPortPlaceholder')" /></el-form-item>
        </template>

        <!-- 【inc-248】群聊隐式提及(openclaw implicitMentions 等价) —— 仅在产出隐式提及证据的平台
             (Telegram/Discord/Slack)展示; reply_to_bot 三平台产出(inc-247), bot_thread_participant 仅 Slack 产出(inc-260 线程参与缓存),
             故暴露两开关(quotedBot 无证据平台不展示, 偏离如实声明)。开 = 允许(缺位亦允许, !== false
             语义), 关 = 禁用; 拨动才写显式布尔, 缺位不写 —— 与 openclaw「unset flags preserve defaults」一致。 -->
        <template v-if="formData.kind === 'im-telegram' || formData.kind === 'im-discord' || formData.kind === 'im-slack'">
          <el-form-item :label="t('imManagement.dialog.replyToBotLabel')">
            <el-switch
              :model-value="formData.implicitMentions?.replyToBot !== false"
              @update:model-value="setImplicitMention('replyToBot', $event)"
            />
            <span class="muted">{{ t('imManagement.dialog.replyToBotHint') }}</span>
          </el-form-item>
          <template v-if="formData.kind === 'im-slack'">
            <el-form-item :label="t('imManagement.dialog.threadParticipationLabel')">
              <el-switch
                :model-value="formData.implicitMentions?.threadParticipation !== false"
                @update:model-value="setImplicitMention('threadParticipation', $event)"
              />
              <span class="muted">{{ t('imManagement.dialog.threadParticipationHint') }}</span>
            </el-form-item>
          </template>
        </template>

        <!-- 【inc-259】群聊提及门控(openclaw channels.<channel>.requireMention 等价) —— 全平台展示:
             群消息提及本 bot 才分派回复(GroupReplyPolicy 等价); 直聊永不门控; 平台无法检测提及
             时不静默(事实缺位 → 保持可响应)。缺位 = false(逐条回复既有行为)。 -->
        <el-form-item :label="t('imManagement.dialog.requireMentionLabel')">
          <el-switch
            :model-value="formData.requireMention === true"
            @update:model-value="setRequireMention($event)"
          />
          <span class="muted">{{ t('imManagement.dialog.requireMentionHint') }}</span>
        </el-form-item>

        <!-- 【inc-274】bot 线程提及覆盖(openclaw requireMentionInBotThreads 三态等价) ——
             所有权事实 = 本地出站跟踪(本机在该线程发送过消息); 要求提及 = 仅显式提及有效
             (隐式提及失效); 免提及 = 无需提及即回复; 跟随 = 通道级提及门控。 -->
        <el-form-item :label="t('imManagement.dialog.botThreadMentionLabel')">
          <el-select
            :model-value="formData.requireMentionInBotThreads === true ? 'require' : formData.requireMentionInBotThreads === false ? 'off' : ''"
            @update:model-value="setRequireMentionInBotThreads($event)"
          >
            <el-option :label="t('imManagement.dialog.followChannelGate')" value="" />
            <el-option :label="t('imManagement.dialog.requireMentionImplicitOff')" value="require" />
            <el-option :label="t('imManagement.dialog.noMentionNeeded')" value="off" />
          </el-select>
          <span class="muted">{{ t('imManagement.dialog.botThreadMentionHint') }}</span>
        </el-form-item>
        <!-- 【inc-275】每群提及策略覆盖(openclaw groups.<chatId>.requireMention 等价) ——
             级联 = 每群覆盖 > 通道级门控; '*' = 通配作用于未单配的群。
             【inc-276】双维度行: 提及门控 + bot 线程三态(字段级不串扰)。 -->
        <el-form-item :label="t('imManagement.dialog.groupMentionPolicyLabel')">
          <div class="override-list">
            <div v-for="(row, idx) in groupMentionRows" :key="row.id" class="override-row">
              <el-input
                v-model="row.to"
                class="override-to"
                :placeholder="t('imManagement.dialog.groupIdPlaceholder')"
                maxlength="200"
                @update:model-value="syncGroupMentionRows"
              />
              <el-select v-model="row.policy" class="override-policy" @update:model-value="syncGroupMentionRows">
                <el-option :label="t('imManagement.dialog.followChannelGate')" value="" />
                <el-option :label="t('imManagement.dialog.requireMention')" value="require" />
                <el-option :label="t('imManagement.dialog.noMentionNeeded')" value="off" />
              </el-select>
              <!-- 【inc-276】bot 线程维度三态(openclaw requireMentionInBotThreads 群条目继承等价) -->
              <el-select v-model="row.botThread" class="override-policy" @update:model-value="syncGroupMentionRows">
                <el-option :label="t('imManagement.dialog.botThreadFollow')" value="" />
                <el-option :label="t('imManagement.dialog.botThreadRequire')" value="require" />
                <el-option :label="t('imManagement.dialog.botThreadOff')" value="off" />
              </el-select>
              <el-button class="override-del" :icon="Delete" circle size="small" :title="t('imManagement.dialog.deleteOverride')" @click="removeGroupMentionRow(idx)" />
            </div>
            <div class="override-actions">
              <el-button size="small" :icon="Plus" @click="addGroupMentionRow">{{ t('imManagement.dialog.addOverride') }}</el-button>
              <span class="muted">{{ t('imManagement.dialog.groupMentionHint') }}</span>
            </div>
          </div>
        </el-form-item>

        <!-- 【inc-259/inc-284】回复引用治理(openclaw replyToMode / replyToModeByChatType 等价) —— 仅消费
             回复元数据的平台展示(飞书/Lark 族 reply 端点 + 线程/话题纪律, Telegram/Slack/Discord
             inc-255 first-chunk 参照接线); 其余平台不消费回复元数据 —— 诚实不展示。
             off = 剥离回复元数据顶层发送(ack/typing 不受影响); 缺位 = all(既有行为);
             first/batched = 单次使用模式(openclaw 全集; 本项目每事件单回复, 等价正常携带);
             每会话类型覆盖优先于通道级(openclaw replyToModeByChatType 等价)。 -->
        <template v-if="REPLY_METADATA_KINDS.includes(formData.kind)">
          <el-form-item :label="t('imManagement.dialog.replyToLabel')">
            <el-select
              :model-value="formData.replyToMode ?? 'all'"
              @update:model-value="setReplyToMode($event)"
            >
              <el-option :label="t('imManagement.dialog.replyAll')" value="all" />
              <el-option :label="t('imManagement.dialog.replyFirst')" value="first" />
              <el-option :label="t('imManagement.dialog.replyBatched')" value="batched" />
              <el-option :label="t('imManagement.dialog.replyOff')" value="off" />
            </el-select>
            <span class="muted">{{ t('imManagement.dialog.replyToHint') }}</span>
          </el-form-item>
          <el-form-item :label="t('imManagement.dialog.replyDirectOverrideLabel')">
            <el-select
              :model-value="formData.replyToModeByChatType?.direct ?? ''"
              @update:model-value="setReplyToModeByChatType('direct', $event)"
            >
              <el-option :label="t('imManagement.dialog.followChannelLevel')" value="" />
              <el-option :label="t('imManagement.dialog.replyCarryNormal')" value="all" />
              <el-option :label="t('imManagement.dialog.replyFirst')" value="first" />
              <el-option :label="t('imManagement.dialog.replyBatched')" value="batched" />
              <el-option :label="t('imManagement.dialog.replySendTopLevel')" value="off" />
            </el-select>
            <span class="muted">{{ t('imManagement.dialog.replyDirectOverrideHint') }}</span>
          </el-form-item>
          <el-form-item :label="t('imManagement.dialog.replyGroupOverrideLabel')">
            <el-select
              :model-value="formData.replyToModeByChatType?.group ?? ''"
              @update:model-value="setReplyToModeByChatType('group', $event)"
            >
              <el-option :label="t('imManagement.dialog.followChannelLevel')" value="" />
              <el-option :label="t('imManagement.dialog.replyCarryNormal')" value="all" />
              <el-option :label="t('imManagement.dialog.replyFirst')" value="first" />
              <el-option :label="t('imManagement.dialog.replyBatched')" value="batched" />
              <el-option :label="t('imManagement.dialog.replySendTopLevel')" value="off" />
            </el-select>
            <span class="muted">{{ t('imManagement.dialog.replyGroupOverrideHint') }}</span>
          </el-form-item>
        </template>

        <!-- 【inc-261】发送失败治理(每通道可配) —— 全平台展示: 连续失败阈值与冷却时长入配置面,
             缺省 3 次 / 60 秒(ChannelSendGuard 缺省等价); 空 = 不写(跟随缺省, openclaw
             circuitBreakerCooldownMs 有界配置纪律等价)。冷却窗内发送 fail-fast 防风暴猛敲坏通道。 -->
        <el-form-item :label="t('imManagement.dialog.failureThresholdLabel')">
          <el-input-number
            :model-value="formData.sendGovernance?.failureThreshold"
            :min="1"
            :max="100"
            :controls="false"
            :placeholder="t('imManagement.dialog.defaultThree')"
            @update:model-value="setSendGovernance('failureThreshold', $event)"
          />
          <span class="muted">{{ t('imManagement.dialog.failureThresholdHint') }}</span>
        </el-form-item>
        <el-form-item :label="t('imManagement.dialog.cooldownSecondsLabel')">
          <el-input-number
            :model-value="formData.sendGovernance?.cooldownMs !== undefined ? formData.sendGovernance.cooldownMs / 1000 : undefined"
            :min="0"
            :max="3600"
            :controls="false"
            :placeholder="t('imManagement.dialog.defaultSixty')"
            @update:model-value="setSendGovernance('cooldownSeconds', $event)"
          />
          <span class="muted">{{ t('imManagement.dialog.cooldownSecondsHint') }}</span>
        </el-form-item>
        <!-- 【inc-263】失败通知治理(每通道可配) —— 生成/发送失败回执的去重 + 冷却 + 阈值
             (openclaw sent-thread-cache failure-notice 族 + telegram-error-policy 冷却族 +
             failure-alerts after 阈值族三族融合)。缺省 always / 3600 秒 / 1 次; 空 = 不写(跟随缺省)。
             silent 仅不发用户可见回执, reply:failed 事件照常发布(可观测性不丢)。 -->
        <el-form-item :label="t('imManagement.dialog.failureNoticePolicyLabel')">
          <el-select
            :model-value="formData.failureNoticeGovernance?.policy ?? ''"
            @update:model-value="setFailureNoticeGovernance('policy', $event)"
          >
            <el-option :label="t('imManagement.dialog.policyFollowDefault')" value="" />
            <el-option :label="t('imManagement.dialog.policyAlways')" value="always" />
            <el-option :label="t('imManagement.dialog.policyOnce')" value="once" />
            <el-option :label="t('imManagement.dialog.policySilent')" value="silent" />
          </el-select>
          <span class="muted">{{ t('imManagement.dialog.failureNoticePolicyHint') }}</span>
        </el-form-item>
        <el-form-item :label="t('imManagement.dialog.noticeCooldownLabel')">
          <el-input-number
            :model-value="formData.failureNoticeGovernance?.cooldownMs !== undefined ? formData.failureNoticeGovernance.cooldownMs / 1000 : undefined"
            :min="0"
            :max="604800"
            :controls="false"
            :placeholder="t('imManagement.dialog.default3600')"
            @update:model-value="setFailureNoticeGovernance('cooldownSeconds', $event)"
          />
          <span class="muted">{{ t('imManagement.dialog.noticeCooldownHint') }}</span>
        </el-form-item>
        <el-form-item :label="t('imManagement.dialog.noticeAfterLabel')">
          <el-input-number
            :model-value="formData.failureNoticeGovernance?.afterFailures"
            :min="1"
            :max="100"
            :controls="false"
            :placeholder="t('imManagement.dialog.defaultOne')"
            @update:model-value="setFailureNoticeGovernance('afterFailures', $event)"
          />
          <span class="muted">{{ t('imManagement.dialog.noticeAfterHint') }}</span>
        </el-form-item>

        <!-- 【inc-268】每会话失败通知覆盖(openclaw telegram groups 精确/"*" 层级纪律等价) ——
             级联 = 精确会话键 > "*" 通配 > 通道级 > 缺省; 空会话 ID = 不写(跟随上级级联)。
             【inc-273】话题行编辑: 话题 ID 非空的行写入该会话条目的 topics 子表
             (openclaw telegram topics 字段合并纪律等价, threadId 命中时话题字段优先)。 -->
        <el-form-item :label="t('imManagement.dialog.sessionOverrideLabel')">
          <div class="override-list">
            <div v-for="(row, idx) in overrideRows" :key="row.id" class="override-row">
              <el-input
                v-model="row.to"
                class="override-to"
                :placeholder="t('imManagement.dialog.sessionIdPlaceholder')"
                maxlength="200"
                @update:model-value="syncOverrideRows"
              />
              <el-input
                v-model="row.topic"
                class="override-topic"
                :placeholder="t('imManagement.dialog.topicIdPlaceholder')"
                maxlength="200"
                @update:model-value="syncOverrideRows"
              />
              <el-select v-model="row.policy" class="override-policy" @update:model-value="syncOverrideRows">
                <el-option :label="t('imManagement.dialog.policyFollow')" value="" />
                <el-option :label="t('imManagement.dialog.policyAlways')" value="always" />
                <el-option :label="t('imManagement.dialog.policyOnce')" value="once" />
                <el-option :label="t('imManagement.dialog.policySilent')" value="silent" />
              </el-select>
              <el-input-number
                v-model="row.cooldownSeconds"
                class="override-num"
                :min="0"
                :max="604800"
                :controls="false"
                :placeholder="t('imManagement.dialog.cooldown3600Placeholder')"
                @update:model-value="syncOverrideRows"
              />
              <el-input-number
                v-model="row.afterFailures"
                class="override-num"
                :min="1"
                :max="100"
                :controls="false"
                :placeholder="t('imManagement.dialog.threshold1Placeholder')"
                @update:model-value="syncOverrideRows"
              />
              <el-button class="override-del" :icon="Delete" circle size="small" :title="t('imManagement.dialog.deleteOverride')" @click="removeOverrideRow(idx)" />
            </div>
            <div class="override-actions">
              <el-button size="small" :icon="Plus" @click="addOverrideRow">{{ t('imManagement.dialog.addOverride') }}</el-button>
              <span class="muted">{{ t('imManagement.dialog.sessionOverrideHint') }}</span>
            </div>
          </div>
        </el-form-item>

        <!-- 【inc-327】附件投递允许根 —— 回复附件指令仅可投递允许根内文件(根守卫防注入外发);
             入站媒体根恒在列; 仅有上传面平台消费, 其余平台诚实跳过(UI 诚实显隐)。 -->
        <el-form-item v-if="ATTACH_UPLOAD_KINDS.includes(formData.kind)" :label="t('imManagement.dialog.attachRootsLabel')">
          <el-input
            :model-value="attachRootsText"
            type="textarea"
            :rows="3"
            :placeholder="t('imManagement.dialog.attachRootsPlaceholder')"
            @update:model-value="syncAttachRoots"
          />
          <span class="muted">{{ t('imManagement.dialog.attachRootsHint') }}</span>
        </el-form-item>

        <!-- 【inc-335】通道级附件自动重试三态 —— 缺位 = 跟随全局开关; 强制启用/强制停用显式覆盖。 -->
        <el-form-item v-if="ATTACH_UPLOAD_KINDS.includes(formData.kind)" :label="t('imManagement.dialog.attachAutoRetryLabel')">
          <el-select :model-value="attachAutoRetryMode" style="width: 220px" @update:model-value="syncAttachAutoRetryMode">
            <el-option :label="t('imManagement.dialog.attachFollowGlobal')" value="" />
            <el-option :label="t('imManagement.dialog.attachForceOn')" value="on" />
            <el-option :label="t('imManagement.dialog.attachForceOff')" value="off" />
          </el-select>
          <span class="muted">{{ t('imManagement.dialog.attachAutoRetryHint') }}</span>
        </el-form-item>

        <!-- 【inc-339】语音气泡(audioAsVoice, openclaw 等价): 非原生 Opus 音频经本地 ffmpeg 转语音气泡;
             失败/ffmpeg 缺位诚实降级文件发送。原生 ogg/opus 恒走语音气泡, 无需门控。 -->
        <el-form-item
          v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'"
          :label="t('imManagement.dialog.audioAsVoiceLabel')"
        >
          <el-switch v-model="formData.audioAsVoice" />
          <span class="muted">{{ t('imManagement.dialog.audioAsVoiceHint') }}</span>
        </el-form-item>

        <el-form-item :label="t('imManagement.dialog.enabledLabel')">
          <el-switch v-model="formData.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">{{ t('imManagement.common.cancel') }}</el-button>
        <el-button @click="handleTestInDialog" :loading="testing === formData.kind">{{ t('imManagement.dialog.testConnection') }}</el-button>
        <el-button type="primary" @click="handleSave" :loading="saving">{{ t('imManagement.common.save') }}</el-button>
      </template>
    </el-dialog>

    <!-- 路由规则 弹窗 -->
    <el-dialog v-model="ruleDialogVisible" :title="editingRule ? t('imManagement.dialog.editRule') : t('imManagement.dialog.newRuleTitle')" width="500px">
      <el-form :model="ruleForm" label-width="100px">
        <el-form-item :label="t('imManagement.rules.priority')"><el-input-number v-model="ruleForm.priority" :min="1" :max="100" /></el-form-item>
        <el-form-item :label="t('imManagement.rules.trigger')"><el-input v-model="ruleForm.trigger" :placeholder="t('imManagement.rules.triggerPlaceholder')" /></el-form-item>
        <el-form-item :label="t('imManagement.rules.targetChannel')">
          <el-select v-model="ruleForm.targetChannel">
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('imManagement.rules.targetReceiver')"><el-input v-model="ruleForm.targetUserId" placeholder="userId / chatId" /></el-form-item>
        <el-form-item :label="t('imManagement.dialog.enabledLabel')"><el-switch v-model="ruleForm.enabled" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="ruleDialogVisible = false">{{ t('imManagement.common.cancel') }}</el-button>
        <el-button type="primary" @click="handleSaveRule">{{ t('imManagement.common.save') }}</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权 弹窗 -->
    <el-dialog v-model="permissionDialogVisible" :title="t('imManagement.permissions.addTitle')" width="500px">
      <el-form :model="permissionForm" label-width="100px">
        <el-form-item :label="t('imManagement.permissions.senderId')">
          <el-input v-model="permissionForm.subject" :placeholder="t('imManagement.permissions.subjectPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('imManagement.permissions.scopeLabel')">
          <el-select v-model="permissionForm.scope" multiple>
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="permissionDialogVisible = false">{{ t('imManagement.common.cancel') }}</el-button>
        <el-button type="primary" @click="handleSavePermission">{{ t('imManagement.common.save') }}</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权导出 弹窗(inc-176 激活 permission:export):应用内预览 + 剪贴板复制。
         无文件写入 IPC,任意路径落盘属安全敏感面,不做落盘(与任务执行历史导出同口径)。 -->
    <el-dialog v-model="exportDialogVisible" :title="t('imManagement.permissions.exportTitle')" width="560px">
      <el-input v-model="exportJson" type="textarea" :rows="12" readonly />
      <div v-if="exportJson === '{}'" class="perm-dialog-tip">{{ t('imManagement.permissions.exportEmptyTip') }}</div>
      <template #footer>
        <el-button @click="exportDialogVisible = false">{{ t('imManagement.common.close') }}</el-button>
        <el-button type="primary" @click="copyExportJson">{{ t('imManagement.permissions.copyToClipboard') }}</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权导入 弹窗(inc-176 激活 permission:import):粘贴 JSON + 模式选择 + 确认门。
         导入即授权(白名单发送者获得入站许可),确认门先行;覆盖模式明示破坏性。 -->
    <el-dialog v-model="importDialogVisible" :title="t('imManagement.permissions.importTitle')" width="560px">
      <el-input v-model="importJson" type="textarea" :rows="10" :placeholder="t('imManagement.permissions.importPlaceholder')" />
      <div class="perm-dialog-tip">{{ t('imManagement.permissions.importFormatTip') }}</div>
      <el-select v-model="importMode" class="perm-import-mode">
        <el-option :label="t('imManagement.permissions.mergeMode')" value="merge" />
        <el-option :label="t('imManagement.permissions.replaceMode')" value="replace" />
      </el-select>
      <div class="perm-dialog-tip">{{ t('imManagement.permissions.importWarning') }}</div>
      <template #footer>
        <el-button @click="importDialogVisible = false">{{ t('imManagement.common.cancel') }}</el-button>
        <el-button type="primary" :loading="importing" @click="handleImportPermissions">{{ t('imManagement.permissions.importButton') }}</el-button>
      </template>
    </el-dialog>

    <!-- 【inc-323】入站媒体内联预览 —— dataUrl img(主进程根守卫读取; 5MB 内联上限) -->
    <el-dialog v-model="mediaPreviewVisible" :title="t('imManagement.messages.mediaPreviewTitle')" width="560px">
      <div class="media-preview-body">
        <img v-if="mediaPreviewUrl" :src="mediaPreviewUrl" :alt="t('imManagement.messages.mediaPreviewTitle')" class="media-preview-image" />
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index"
import { Plus, Warning, ChatDotRound, Delete } from '@element-plus/icons-vue'
import Skeleton from '@/components/common/Skeleton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import IMWebhookPanel from '@/components/channel/IMWebhookPanel.vue'
import { describeDispatchTerminal } from '@/utils/dispatchTerminalDisplay'
import { describeOutboundReceipt } from '@/utils/outboundReceiptDisplay'
import { describeInboundMediaFacts, summarizeInboundMedia, mediaKindLabel } from '@/utils/inboundMediaDisplay'
import { useI18n } from 'vue-i18n'
import { formatDateTime, formatClockTime } from '@/utils/localeFormat'

const { t } = useI18n()

/**
 * v4.9：内嵌进「设置 → 配置中心」右侧面板时传 embedded=true，
 * 隐藏自带页头（避免与设置页标题重复），并让外层滚动接管。
 */
defineProps<{ embedded?: boolean }>()

interface ChannelInfo {
  kind: string
  displayName: string
  enabled: boolean
  config?: Record<string, any>
  testError?: string
  healthy?: boolean
  healthError?: string
  lastTested?: string
  updatedAt?: string
  /** 【inc-294】通道实例 id(channel:list 合并; 消息行 channelId 同源, 反应操作锚定用) */
  instanceId?: string
  /** 【inc-294】消息反应原语能力(channel:list 合并; UI 反应面板诚实显隐依据) */
  canReact?: boolean
}

const activeTab = ref('config')
const initialLoading = ref(true) // P5-UX: 初次加载时显示 Skeleton

// 11 个支持的平台 + 元信息(label 走 i18n 键; ALL_KINDS computed 解析, 语言切换即刷新)
const ALL_KINDS_META: Array<{ value: string; labelKey: string; icon: string }> = [
  { value: 'im-feishu', labelKey: 'imManagement.kinds.feishu', icon: 'ChatDotRound' },
  { value: 'im-dingtalk', labelKey: 'imManagement.kinds.dingtalk', icon: 'Promotion' },
  { value: 'im-wechat-work', labelKey: 'imManagement.kinds.wechatWork', icon: 'OfficeBuilding' },
  { value: 'im-wechat', labelKey: 'imManagement.kinds.wechat', icon: 'ChatDotRound' },
  { value: 'im-qq', labelKey: 'imManagement.kinds.qq', icon: 'ChatDotRound' },
  { value: 'im-telegram', labelKey: 'imManagement.kinds.telegram', icon: 'Promotion' },
  { value: 'im-slack', labelKey: 'imManagement.kinds.slack', icon: 'ChatDotRound' },
  { value: 'im-discord', labelKey: 'imManagement.kinds.discord', icon: 'ChatDotRound' },
  { value: 'im-whatsapp', labelKey: 'imManagement.kinds.whatsapp', icon: 'ChatDotRound' },
  { value: 'im-lark', labelKey: 'imManagement.kinds.lark', icon: 'Connection' },
  { value: 'im-rocket', labelKey: 'imManagement.kinds.rocket', icon: 'Promotion' },
]
const ALL_KINDS = computed(() => ALL_KINDS_META.map((k) => ({ ...k, label: t(k.labelKey) })))

const availableKinds = computed(() => {
  const used = new Set(channels.value.map((c) => c.kind))
  return ALL_KINDS.value.filter((k) => !used.has(k.value) || (editingChannel.value && k.value === editingChannel.value.kind))
})

const channels = ref<ChannelInfo[]>([])
const enabledCount = computed(() => channels.value.filter((c) => c.enabled).length)

const statusSummary = computed(() => {
  const enabled = channels.value.filter((c) => c.enabled)
  return {
    online: enabled.filter((c) => !c.testError).length,
    offline: enabled.filter((c) => !!c.testError).length,
    disabled: channels.value.filter((c) => !c.enabled).length,
    todayMessages: messageStats.total,
  }
})

const testing = ref<string | null>(null)
const saving = ref(false)
const dialogVisible = ref(false)
const editingChannel = ref<ChannelInfo | null>(null)
const formData = reactive<Record<string, any>>({})

// P0-04 路由规则
const routingRules = ref<any[]>([])
const ruleDialogVisible = ref(false)
const editingRule = ref<any | null>(null)
const ruleForm = reactive({ priority: 50, trigger: '', targetChannel: '', targetUserId: '', enabled: true })

// P0-05 权限
const permissions = ref<any[]>([])
const permissionDialogVisible = ref(false)
const permissionForm = reactive({ subject: '', scope: [] as string[] })

// P2-01 快速回复
const QUICK_REPLY_TEMPLATE_KEYS = [
  'imManagement.quickReply.okWait',
  'imManagement.quickReply.done',
  'imManagement.quickReply.needMoreInfo',
  'imManagement.quickReply.receivedThanks',
  'imManagement.quickReply.transferred',
  'imManagement.quickReply.cannotHelp',
]
const QUICK_REPLY_TEMPLATES = computed(() => QUICK_REPLY_TEMPLATE_KEYS.map((k) => t(k)))
const selectedMessage = ref<any | null>(null)
const replyText = ref('')
const replySending = ref(false)

function selectMessageForReply(row: any): void {
  selectedMessage.value = row
  replyText.value = ''
  // 【inc-295】选中即预取会话允许反应(反应面板显隐依赖平台 id, 预取独立于面板显隐 —— 失败静默退化)
  void prefetchAllowedReactions(row)
  // 【inc-299】选中切换清审计态(防残留读数错位)
  clearReactionAudit()
}

function clearMessageSelection(): void {
  selectedMessage.value = null
  replyText.value = ''
  allowedReactionEmoji.value = null
  clearReactionAudit()
}

/** inc-290: 回执 id 截断展示(完整 id 见回执详情; 原生 title 提供全值) */
function shortReceiptId(id: string): string {
  return id.length > 14 ? id.slice(0, 14) + '…' : id
}

/** inc-290: 复制平台消息 id(出站锚定动作第一步, 为引用/反应/编辑铺垫) */
async function copyReceiptId(id: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(id)
    ElMessage.success(t('imManagement.toast.copyReceiptOk'))
  } catch {
    ElMessage.error(t('imManagement.toast.copyReceiptFailed'))
  }
}

// 【inc-294】消息反应操作面 —— 预设 emoji + 自定义附加 + 逐 emoji 移除(平台原语语义差异如实标注)
const REACTION_PRESET_EMOJIS = ['👍', '✅', '🎉', '👀', '❤️']
const customReactionEmoji = ref('')
const removeReactionEmoji = ref('')
const reactingKey = ref('')

/** 反应面板显隐: 消息带平台 id 且所在通道实现 reaction 原语(canReact 能力面, inc-294) —— 双备才显示 */
function canReactMessage(row: any): boolean {
  const platformId = row?.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) return false
  const ch = channels.value.find((c) => c.instanceId === row.channelId)
  return ch?.canReact === true
}

// 【inc-295】会话允许反应预取 —— 反应操作前知悉会话允许集(openclaw resolveTelegramAllowedReactions 消费面);
// null = 未知/通道无预取原语/预取失败 → 不过滤(诚实退化, 平台仍会在反应时拒绝非法字形并如实透传)。
const allowedReactionEmoji = ref<string[] | null>(null)

function isReactionDisallowed(emoji: string): boolean {
  return allowedReactionEmoji.value !== null && !allowedReactionEmoji.value.includes(emoji)
}

/** 移除下拉只列本会话允许的预设(不允许的移除无意义) */
const removeReactionOptions = computed(() => REACTION_PRESET_EMOJIS.filter((e) => !isReactionDisallowed(e)))

/**
 * 【inc-296】会话允许的自定义表情 —— 允许集内 custom:<id> 标记项(与契约 Channel.allowedReactions
 * 注释及 TELEGRAM_CUSTOM_REACTION_PREFIX 同源); 点击按原始 id 提交(Telegram reaction 纯数字
 * 判别为 custom_emoji_id, 通道侧落 custom payload)。
 */
const CUSTOM_REACTION_PREFIX = 'custom:'
const allowedCustomReactions = computed(() =>
  (allowedReactionEmoji.value ?? [])
    .filter((e) => e.startsWith(CUSTOM_REACTION_PREFIX))
    .map((e) => e.slice(CUSTOM_REACTION_PREFIX.length))
    .filter(Boolean),
)

async function prefetchAllowedReactions(row: any): Promise<void> {
  allowedReactionEmoji.value = null
  if (!row) return
  try {
    const res = await window.electronAPI.channel.allowedReactions({
      channelId: row.channelId,
      // 会话参照与快速回复/反应操作同源纪律(to = 原会话 chat_id, 非发送者)
      chatRef: String(row.message?.to || row.to || row.sender || ''),
    })
    if (res?.success && res.data?.supported && Array.isArray(res.data.allowed)) {
      allowedReactionEmoji.value = res.data.allowed
    }
  } catch {
    // 预取失败退化为不过滤(诚实退化)
  }
}

// 【inc-299】反应审计留痕面 —— 显式读取(openclaw 读取原语消费面);
// 无读取原语通道诚实 supported=false(Telegram/Slack 平台事实); 选中切换清态(防残留读数错位)。
type ReactionAuditRow = { emoji: string; count: number; operators?: Array<{ id: string; kind: string; name?: string }> }
const reactionAuditLoading = ref(false)
// 【inc-300】操作者明细 opt-in(openclaw listMessageReactionUsers 融合等价, Discord 用户列表 N+1 封顶消费)
const reactionAuditIncludeOperators = ref(false)
// 【inc-301】移除本 bot 全部反应(组合原语, openclaw removeOwnReactionsDiscord 融合等价) —— 破坏性动作, 确认对话框门禁
const reactionRemoveOwnLoading = ref(false)
// 【inc-302】消息动作面(edit/delete/pin/unpin, PROVIDER_WRITE 治理) —— 动作 loading 单值态
const messageActionLoading = ref('')
// 【inc-306】置顶存量盘点 —— 显式触发低频(与反应审计同纪律)
type PinnedListRow = { messageRef: string; pinnedBy?: string; pinnedAtMs?: number }
const pinnedListLoading = ref(false)
const pinnedListNote = ref('')
const pinnedListRows = ref<PinnedListRow[]>([])

function pinnedListTitle(row: PinnedListRow): string {
  const parts = [row.messageRef]
  if (row.pinnedBy) parts.push(t('imManagement.notes.pinnedBy') + ' ' + row.pinnedBy)
  if (row.pinnedAtMs !== undefined) parts.push(formatDateTime(row.pinnedAtMs))
  return parts.join(' | ')
}

function clearPinnedList(): void {
  pinnedListLoading.value = false
  pinnedListNote.value = ''
  pinnedListRows.value = []
}

// 【inc-307 → inc-311】入站反应事件留痕 —— 显式触发低频(与置顶盘点同纪律); 台账为持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)
type ReactionEventRow = { chatRef: string; messageRef: string; operatorId?: string; added: string[]; removed: string[]; atMs?: number }
const reactionEventLoading = ref(false)
const reactionEventNote = ref('')
const reactionEventRows = ref<ReactionEventRow[]>([])

function reactionEventTitle(row: ReactionEventRow): string {
  const parts = [row.messageRef]
  if (row.operatorId) parts.push(t('imManagement.notes.operator') + ' ' + row.operatorId)
  if (row.atMs !== undefined) parts.push(formatDateTime(row.atMs))
  if (row.added.length) parts.push(t('imManagement.notes.added') + ' ' + row.added.join(' '))
  if (row.removed.length) parts.push(t('imManagement.notes.removed') + ' ' + row.removed.join(' '))
  return parts.join(' | ')
}

function reactionEventLabel(row: ReactionEventRow): string {
  const marks = [...row.added.map((k) => '+' + k), ...row.removed.map((k) => '-' + k)]
  return marks.length ? shortReceiptId(row.messageRef) + ' ' + marks.join(' ') : shortReceiptId(row.messageRef)
}

function clearReactionEventList(): void {
  reactionEventLoading.value = false
  reactionEventNote.value = ''
  reactionEventRows.value = []
}

async function loadReactionEvents(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  reactionEventLoading.value = true
  reactionEventNote.value = ''
  reactionEventRows.value = []
  try {
    const res = await window.electronAPI.channel.reactionEvents({ channelId: row.channelId, limit: 50 })
    if (res?.success && res.data?.supported) {
      // 会话对齐过滤(与反应/审计同源纪律: 只看选中消息所在会话的事件; 会话参照缺位不过滤, 诚实呈现全量)
      const chatRef = String(row.message?.to || row.to || row.sender || '')
      const all = res.data.events ?? []
      reactionEventRows.value = chatRef ? all.filter((x) => x.chatRef === chatRef) : all
      reactionEventNote.value = reactionEventRows.value.length ? '' : t('imManagement.notes.reactionEventEmpty')
    } else if (res?.success) {
      reactionEventNote.value = t('imManagement.notes.reactionEventUnsupported')
    } else {
      reactionEventNote.value = t('imManagement.toast.readFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError'))
    }
  } catch (err) {
    reactionEventNote.value = t('imManagement.toast.readFailed') + ' ' + String(err)
  } finally {
    reactionEventLoading.value = false
  }
}

// 【inc-316 → inc-317】入站置顶事件留痕 —— 显式触发低频(与反应事件同纪律); 台账为持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)
type PinEventRow = { chatRef: string; messageRef: string; operatorId?: string; action: 'pinned' | 'unpinned'; itemType?: string; atMs?: number }
const pinEventLoading = ref(false)
const pinEventNote = ref('')
const pinEventRows = ref<PinEventRow[]>([])

function pinEventTitle(row: PinEventRow): string {
  const parts = [row.messageRef, row.action === 'pinned' ? t('imManagement.notes.actionPin') : t('imManagement.notes.actionUnpin')]
  if (row.operatorId) parts.push(t('imManagement.notes.operator') + ' ' + row.operatorId)
  if (row.itemType) parts.push(t('imManagement.notes.itemType') + ' ' + row.itemType)
  if (row.atMs !== undefined) parts.push(formatDateTime(row.atMs))
  return parts.join(' | ')
}

function pinEventLabel(row: PinEventRow): string {
  const mark = row.action === 'pinned' ? t('imManagement.notes.pinMarkOn') : t('imManagement.notes.pinMarkOff')
  return shortReceiptId(row.messageRef) + ' ' + mark
}

function clearPinEventList(): void {
  pinEventLoading.value = false
  pinEventNote.value = ''
  pinEventRows.value = []
}

async function loadPinEvents(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  pinEventLoading.value = true
  pinEventNote.value = ''
  pinEventRows.value = []
  try {
    const res = await window.electronAPI.channel.pinEvents({ channelId: row.channelId, limit: 50 })
    if (res?.success && res.data?.supported) {
      // 会话对齐过滤(与反应/审计同源纪律: 只看选中消息所在会话的事件; 会话参照缺位不过滤, 诚实呈现全量)
      const chatRef = String(row.message?.to || row.to || row.sender || '')
      const all = res.data.events ?? []
      pinEventRows.value = chatRef ? all.filter((x) => x.chatRef === chatRef) : all
      pinEventNote.value = pinEventRows.value.length ? '' : t('imManagement.notes.pinEventEmpty')
    } else if (res?.success) {
      pinEventNote.value = t('imManagement.notes.pinEventUnsupported')
    } else {
      pinEventNote.value = t('imManagement.toast.readFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError'))
    }
  } catch (err) {
    pinEventNote.value = t('imManagement.toast.readFailed') + ' ' + String(err)
  } finally {
    pinEventLoading.value = false
  }
}

async function loadPinnedMessages(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  pinnedListLoading.value = true
  pinnedListNote.value = ''
  pinnedListRows.value = []
  try {
    const res = await window.electronAPI.channel.pinnedMessages({
      channelId: row.channelId,
      // 会话参照与反应/审计同源纪律(to = 原会话 chat_id, 非发送者)
      chatRef: String(row.message?.to || row.to || row.sender || ''),
    })
    if (res?.success && res.data?.supported) {
      pinnedListRows.value = res.data.pinned ?? []
      pinnedListNote.value = pinnedListRows.value.length ? '' : t('imManagement.notes.pinnedListEmpty')
    } else if (res?.success) {
      pinnedListNote.value = t('imManagement.notes.pinnedListUnsupported')
    } else {
      pinnedListNote.value = t('imManagement.toast.readFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError'))
    }
  } catch (err) {
    pinnedListNote.value = t('imManagement.toast.readFailed') + ' ' + String(err)
  } finally {
    pinnedListLoading.value = false
  }
}
const reactionAuditNote = ref('')
const reactionAuditRows = ref<ReactionAuditRow[]>([])

/** 审计项 title: 操作者可回报时展示明细(飞书 operator), 否则反馈存量概述 */
function reactionAuditTitle(row: ReactionAuditRow): string {
  if (!row.operators || row.operators.length === 0) return row.emoji + ' ×' + String(row.count)
  return row.operators.map((o) => o.kind + ':' + (o.name || o.id || t('imManagement.notes.unknown'))).join(', ')
}

function clearReactionAudit(): void {
  reactionAuditLoading.value = false
  reactionAuditNote.value = ''
  reactionAuditRows.value = []
  clearPinnedList() // inc-306: 选中切换/清除时置顶盘点态同清(防残留读数错位)
  clearReactionEventList() // inc-307: 选中切换/清除时反应事件留痕态同清(防残留读数错位)
  clearPinEventList() // inc-317: 选中切换/清除时置顶事件留痕态同清(防残留读数错位)
}

async function loadMessageReactions(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  const platformId = row.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) {
    ElMessage.warning(t('imManagement.toast.noPlatformIdReactions'))
    return
  }
  reactionAuditLoading.value = true
  reactionAuditNote.value = ''
  reactionAuditRows.value = []
  try {
    const res = await window.electronAPI.channel.messageReactions({
      channelId: row.channelId,
      // 会话参照与快速回复/反应操作同源纪律(to = 原会话 chat_id, 非发送者)
      chatRef: String(row.message?.to || row.to || row.sender || ''),
      messageRef: platformId,
      includeOperators: reactionAuditIncludeOperators.value,
    })
    if (res?.success && res.data?.supported) {
      reactionAuditRows.value = res.data.reactions ?? []
      reactionAuditNote.value = reactionAuditRows.value.length ? '' : t('imManagement.notes.reactionAuditEmpty')
    } else if (res?.success) {
      reactionAuditNote.value = t('imManagement.notes.reactionAuditUnsupported')
    } else {
      reactionAuditNote.value = t('imManagement.toast.readFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError'))
    }
  } catch (err) {
    reactionAuditNote.value = t('imManagement.toast.readFailed') + ' ' + String(err)
  } finally {
    reactionAuditLoading.value = false
  }
}

// 【inc-302】消息动作面 —— 门控(有平台消息 id 即可动作) + 统一动作管线 + 各动作门禁(编辑 prompt/删除确认/置顶直发)
function canMessageAction(row: any): boolean {
  const platformId = row?.message?.providerMessageId
  return typeof platformId === 'string' && !!platformId
}

async function runMessageAction(action: 'edit' | 'delete' | 'pin' | 'unpin', text?: string): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  const platformId = row.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) {
    ElMessage.warning(t('imManagement.toast.noPlatformIdAction'))
    return
  }
  messageActionLoading.value = action
  try {
    const res = await window.electronAPI.channel.messageAction({
      channelId: row.channelId,
      // 会话参照与反应/审计同源纪律(to = 原会话 chat_id, 非发送者)
      chatRef: String(row.message?.to || row.to || row.sender || ''),
      messageRef: platformId,
      action,
      ...(text !== undefined ? { text } : {}),
    })
    if (res?.success && res.data?.supported) {
      ElMessage.success(action === 'delete' ? t('imManagement.toast.actionDeleted') : action === 'edit' ? t('imManagement.toast.actionEdited') : action === 'pin' ? t('imManagement.toast.actionPinned') : t('imManagement.toast.actionUnpinned'))
      if (action === 'delete') clearMessageSelection()
    } else if (res?.success) {
      ElMessage.info(t('imManagement.toast.actionUnsupported'))
    } else {
      ElMessage.error(t('imManagement.toast.actionFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError')))
    }
  } catch (err) {
    ElMessage.error(t('imManagement.toast.actionFailed') + ' ' + String(err))
  } finally {
    messageActionLoading.value = ''
  }
}

async function editSelectedMessage(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  let text = ''
  try {
    const r = await ElMessageBox.prompt(t('imManagement.toast.editPromptMessage'), t('imManagement.toast.editPromptTitle'), {
      inputType: 'textarea',
      inputValue: String(row.message?.text ?? row.content ?? ''),
      inputValidator: (v: string) => (v && v.trim() ? true : t('imManagement.toast.editEmptyContent')),
    })
    text = r.value
  } catch {
    return
  }
  await runMessageAction('edit', text)
}

async function deleteSelectedMessage(): Promise<void> {
  try {
    await ElMessageBox.confirm(t('imManagement.toast.deleteConfirmMessage'), t('imManagement.common.confirm'), { type: 'warning' })
  } catch {
    return
  }
  await runMessageAction('delete')
}

async function togglePinnedMessage(pinned: boolean): Promise<void> {
  await runMessageAction(pinned ? 'pin' : 'unpin')
}

// 【inc-301】清除本 bot 在该消息上的全部反应 —— 确认门禁 + 无原语诚实提示(破坏性动作, 显式触发)
async function removeOwnReactions(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  const platformId = row.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) {
    ElMessage.warning(t('imManagement.toast.noPlatformIdClearReactions'))
    return
  }
  try {
    await ElMessageBox.confirm(t('imManagement.toast.clearOwnConfirmMessage'), t('imManagement.common.confirm'), { type: 'warning' })
  } catch {
    return
  }
  reactionRemoveOwnLoading.value = true
  try {
    const res = await window.electronAPI.channel.reactionRemoveOwn({
      channelId: row.channelId,
      chatRef: String(row.message?.to || row.to || row.sender || ''),
      messageRef: platformId,
    })
    if (res?.success && res.data?.supported) {
      const removed = res.data.removed ?? []
      ElMessage.success(removed.length ? t('imManagement.toast.clearOwnDone', { n: String(removed.length) }) : t('imManagement.toast.clearOwnEmpty'))
      clearReactionAudit()
    } else if (res?.success) {
      ElMessage.info(t('imManagement.toast.clearOwnUnsupported'))
    } else {
      ElMessage.error(t('imManagement.toast.clearFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError')))
    }
  } catch (err) {
    ElMessage.error(t('imManagement.toast.clearFailed') + ' ' + String(err))
  } finally {
    reactionRemoveOwnLoading.value = false
  }
}

async function applyReaction(emoji: string, action: 'add' | 'remove'): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  const platformId = row.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) {
    ElMessage.warning(t('imManagement.toast.noPlatformIdReact'))
    return
  }
  const e = (emoji || '').trim()
  if (!e || Array.from(e).length > 64) {
    ElMessage.warning(t('imManagement.toast.emojiInvalid'))
    return
  }
  const key = (action === 'remove' ? 'remove:' : 'add:') + (e === customReactionEmoji.value.trim() && customReactionEmoji.value.trim() !== '' && action === 'add' ? '__custom' : e)
  reactingKey.value = key
  try {
    const res = await window.electronAPI.channel.messageReact({
      channelId: row.channelId,
      // 会话参照与快速回复同源纪律(to = 原会话 chat_id, 非发送者; 缺位回落 sender 兜底)
      chatRef: String(row.message?.to || row.to || row.sender || ''),
      messageRef: platformId,
      emoji: e,
      action,
    })
    if (res?.success) {
      ElMessage.success(action === 'remove' ? t('imManagement.toast.reactionRemoved', { e }) : t('imManagement.toast.reactionAdded', { e }))
    } else {
      ElMessage.error(t('imManagement.toast.reactionFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError')))
    }
  } catch (err) {
    ElMessage.error(t('imManagement.toast.reactionFailed') + ' ' + String(err))
  } finally {
    reactingKey.value = ''
  }
}

function applyTemplate(tpl: string): void {
  replyText.value = tpl
}

function messageRowClass(scope: { row?: any }): string {
  // B2-Bugfix: el-table 空状态可能传 undefined scope, 防御性处理
  if (!scope || !scope.row) return ''
  return selectedMessage.value && selectedMessage.value.id === scope.row.id ? 'message-row-selected' : ''
}

async function sendQuickReply(): Promise<void> {
  if (!selectedMessage.value || !replyText.value.trim()) return
  replySending.value = true
  try {
    const m = selectedMessage.value
    // 【inc-284】回复参照 = 入站平台消息 id(providerMessageId) —— 此前误用本地存储内部
    // UUID(m.id), 平台不可解析(各通道归一诚实丢弃)。出站消息无平台 id(send 不回报),
    // providerMessageId 缺位 → 不携带参照(顶层发送, 如实); 主动发送受 replyToMode 治理
    // (off 剥离, 主进程侧 IPC 消费)。
    const r = await (window as any).electronAPI.channel.send({
      channelId: m.channelId || m.channel,
      // 回复目标是原会话 chat_id(to)，不是发送者 —— 此前误用 sender 导致回复发错人
      to: m.to || m.sender,
      text: replyText.value.trim(),
      replyToId: m.message?.providerMessageId || undefined,
    })
    if (r?.success) {
      ElMessage.success(t('imManagement.toast.replySent'))
      clearMessageSelection()
    } else {
      ElMessage.error(t('imManagement.toast.sendFailed') + ' ' + (r?.error || t('imManagement.common.unknownError')))
    }
  } catch (e) {
    ElMessage.error(t('imManagement.toast.sendFailed') + ' ' + String(e))
  } finally {
    replySending.value = false
  }
}

async function loadRoutingRules(): Promise<void> {
  try {
    const result = await (window as any).electronAPI.channel.routingList()
    if (result?.success) routingRules.value = result.data || []
  } catch (e) {
    console.warn('loadRoutingRules failed', e)
  }
}

async function loadPermissions(): Promise<void> {
  try {
    const result = await (window as any).electronAPI.channel.permissionList()
    if (result?.success) permissions.value = result.data || []
  } catch (e) {
    console.warn('loadPermissions failed', e)
  }
}

// IM 真连通：状态页「健康」列取 channel:list 的真实健康检查结果，不再恒绿
const healthLoading = ref(false)

/**
 * 【v4.13】入站连通性面板
 *
 * 「配置填了」和「消息真能收进来」是两个不同的问题。
 * 这张面板只回答后者 —— 数据来自主进程 channel:inbound-status，
 * 反映的是轮询/长连接循环**此刻是否真的在跑**，而不是配置文件写了什么。
 *
 * 只有 5 个通道可能为真：Telegram / Discord / Slack / Rocket.Chat / QQ 机器人。
 * 其余 6 个官方只支持「平台反向回调你的服务器」，需要公网 IP + 域名 + 证书，
 * 桌面应用物理上做不到 —— 这里如实标为「仅出站」，不假装已连通。
 */
const INBOUND_CAPABLE: Array<{ kind: string; labelKey: string; mechanismKey: string }> = [
  { kind: 'im-telegram', labelKey: 'imManagement.kinds.telegram', mechanismKey: 'imManagement.mechanisms.getUpdatesLongPolling' },
  { kind: 'im-discord', labelKey: 'imManagement.kinds.discord', mechanismKey: 'imManagement.mechanisms.gatewayWebSocket' },
  { kind: 'im-slack', labelKey: 'imManagement.kinds.slack', mechanismKey: 'imManagement.mechanisms.socketMode' },
  { kind: 'im-rocket', labelKey: 'imManagement.kinds.rocket', mechanismKey: 'imManagement.mechanisms.restPolling' },
  { kind: 'im-qq', labelKey: 'imManagement.kinds.qq', mechanismKey: 'imManagement.mechanisms.gatewayWebSocket' },
]

const OUTBOUND_ONLY_KINDS = [
  'im-feishu',
  'im-lark',
  'im-dingtalk',
  'im-wechat-work',
  'im-wechat',
  'im-whatsapp',
]

const inboundLoading = ref(false)
/** 企业微信回调端点状态（inc-25，与主进程 WechatWorkCallbackServerStatus 同构） */
type InboundCallbackStatus = {
  running: boolean
  host: string
  port: number
  /** inc-26：configured = 固定端口，ephemeral = 每次启动自动分配 */
  portSource?: 'configured' | 'ephemeral'
  path: string
  accepted: number
  rejected: number
  lastError?: string
  lastAcceptedAt?: number
}
/** 主进程返回的原始状态：{ 'im-telegram': { running, messages } }；企业微信/飞书/Lark/钉钉/微信公众号/WhatsApp 回调配置齐备时另含 callback */
type InboundStatusEntry = {
  running: boolean
  messages: number
  callback?: InboundCallbackStatus
}
const inboundRaw = ref<Record<string, InboundStatusEntry>>({})
/** 已启用的通道 kind 集合（判断「没在跑」是因为没启用还是因为出错） */
const enabledKindSet = computed(
  () => new Set(channels.value.filter((c) => c.enabled).map((c) => c.kind)),
)

/** inc-25：企业微信回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const wecomCallbackActive = computed(() => Boolean(inboundRaw.value['im-wechat-work']))

/** inc-29：飞书回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const feishuCallbackActive = computed(() => Boolean(inboundRaw.value['im-feishu']))

/** inc-251：Lark 回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const larkCallbackActive = computed(() => Boolean(inboundRaw.value['im-lark']))

/** inc-31：钉钉回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const dingtalkCallbackActive = computed(() => Boolean(inboundRaw.value['im-dingtalk']))

/** inc-33：微信公众号回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const wechatMpCallbackActive = computed(() => Boolean(inboundRaw.value['im-wechat']))

/** inc-35：WhatsApp 回调配置齐备后不再是「仅出站」—— 主进程仅在配置齐备且启用时报告该条目 */
const whatsappCallbackActive = computed(() => Boolean(inboundRaw.value['im-whatsapp']))

const outboundOnlyLabels = computed(() => {
  const present = new Set(channels.value.map((c) => c.kind))
  const labels = OUTBOUND_ONLY_KINDS.filter(
    (k) =>
      present.has(k) &&
      !(k === 'im-wechat-work' && wecomCallbackActive.value) &&
      !(k === 'im-feishu' && feishuCallbackActive.value) &&
      !(k === 'im-lark' && larkCallbackActive.value) &&
      !(k === 'im-dingtalk' && dingtalkCallbackActive.value) &&
      !(k === 'im-wechat' && wechatMpCallbackActive.value) &&
      !(k === 'im-whatsapp' && whatsappCallbackActive.value),
  ).map(
    (k) => ALL_KINDS.value.find((x) => x.value === k)?.label || k,
  )
  return labels.length > 0
    ? labels.join(t('imManagement.status.listSeparator'))
    : t('imManagement.status.noOtherChannels')
})

/** 4 个可入站通道里是否已配置任意一个（企业微信 / 飞书 / Lark / 钉钉 / 微信公众号 / WhatsApp 回调配置齐备也算）—— 都没配时给引导提示 */
const hasAnyInboundConfigured = computed(
  () =>
    INBOUND_CAPABLE.some((cap) => enabledKindSet.value.has(cap.kind)) ||
    wecomCallbackActive.value ||
    feishuCallbackActive.value ||
    larkCallbackActive.value ||
    dingtalkCallbackActive.value ||
    wechatMpCallbackActive.value ||
    whatsappCallbackActive.value,
)

/** 构造单个通道的入站卡片行：运行中 / 未启用 / 已启用但未运行 三态 */
function buildInboundRow(
  cap: { kind: string; labelKey: string; mechanismKey: string },
  st: InboundStatusEntry | undefined,
  enabled: boolean,
) {
  const running = st?.running === true
  const messages = st?.messages ?? 0
  // inc-25/inc-26：回调端点在监听时如实展示回调地址；端口来源（固定 / 每次启动分配）如实标注
  const cb = st?.callback
  const urlHint =
    cb?.running === true
      ? ' ' +
        t('imManagement.status.inbound.callbackHint', {
          host: cb.host,
          port: cb.port,
          path: cb.path,
          portSource:
            cb.portSource === 'configured'
              ? t('imManagement.status.inbound.fixedPort')
              : t('imManagement.status.inbound.ephemeralPort'),
          accepted: cb.accepted,
          rejected: cb.rejected,
        })
      : ''
  if (running) {
    return {
      kind: cap.kind,
      label: t(cap.labelKey),
      mechanism: t(cap.mechanismKey),
      stateClass: 'is-running',
      tagType: 'success' as const,
      stateText: t('imManagement.status.inbound.stateRunning'),
      messages,
      detail:
        (messages > 0
          ? t('imManagement.status.inbound.detailReceived', { n: messages })
          : t('imManagement.status.inbound.detailLoopRunning')) + urlHint,
    }
  }
  if (!enabled) {
    return {
      kind: cap.kind,
      label: t(cap.labelKey),
      mechanism: t(cap.mechanismKey),
      stateClass: 'is-off',
      tagType: 'info' as const,
      stateText: t('imManagement.status.inbound.stateOff'),
      messages: 0,
      detail: t('imManagement.status.inbound.detailChannelClosed'),
    }
  }
  return {
    kind: cap.kind,
    label: t(cap.labelKey),
    mechanism: t(cap.mechanismKey),
    stateClass: 'is-warn',
    tagType: 'warning' as const,
    stateText: t('imManagement.status.inbound.stateEnabledNotRunning'),
    messages: 0,
    detail: t('imManagement.status.inbound.detailEnabledNotRunning'),
  }
}

const inboundRows = computed(() => {
  // 【v4.13】4 个可入站通道**恒定展示**。
  //
  // 曾按「已启用或正在跑」过滤，结果新用户一个通道都没配时，
  // 整块面板是空的 —— 用户看不到「有这么 4 个通道可以真入站」这件事，
  // 也就不知道自己有什么选项。面板的首要作用是**告知能力**，不只是报状态。
  const rows = INBOUND_CAPABLE.map((cap) =>
    buildInboundRow(cap, inboundRaw.value[cap.kind], enabledKindSet.value.has(cap.kind)),
  )
  // 【inc-25】企业微信回调：主进程仅在回调配置齐备且启用时报告该条目，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const wecomSt = inboundRaw.value['im-wechat-work']
  if (wecomSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-wechat-work', labelKey: 'imManagement.kinds.wechatWork', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        wecomSt,
        true,
      ),
    )
  }
  // 【inc-29】飞书回调：与企微同一条件卡片语义 —— 主进程仅在配置齐备且启用时报告，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const feishuSt = inboundRaw.value['im-feishu']
  if (feishuSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-feishu', labelKey: 'imManagement.kinds.feishuShort', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        feishuSt,
        true,
      ),
    )
  }
  // 【inc-251】Lark 回调：与飞书同一条件卡片语义（族端点, im-lark 配置源）—— 主进程仅在配置齐备且启用时报告，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const larkSt = inboundRaw.value['im-lark']
  if (larkSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-lark', labelKey: 'imManagement.kinds.larkShort', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        larkSt,
        true,
      ),
    )
  }
  // 【inc-31】钉钉回调：与企微/飞书同一条件卡片语义 —— 主进程仅在配置齐备且启用时报告，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const dingtalkSt = inboundRaw.value['im-dingtalk']
  if (dingtalkSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-dingtalk', labelKey: 'imManagement.kinds.dingtalk', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        dingtalkSt,
        true,
      ),
    )
  }
  // 【inc-33】微信公众号回调：与企微/飞书/钉钉同一条件卡片语义 —— 主进程仅在配置齐备且启用时报告，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const wechatMpSt = inboundRaw.value['im-wechat']
  if (wechatMpSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-wechat', labelKey: 'imManagement.kinds.wechat', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        wechatMpSt,
        true,
      ),
    )
  }
  // 【inc-35】WhatsApp 回调：与其余四家同一条件卡片语义 —— 主进程仅在配置齐备且启用时报告，
  // 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
  const whatsappSt = inboundRaw.value['im-whatsapp']
  if (whatsappSt) {
    rows.push(
      buildInboundRow(
        { kind: 'im-whatsapp', labelKey: 'imManagement.kinds.whatsapp', mechanismKey: 'imManagement.mechanisms.vendorCallback' },
        whatsappSt,
        true,
      ),
    )
  }
  return rows
})

async function refreshInbound(): Promise<void> {
  inboundLoading.value = true
  try {
    const res = await window.electronAPI.channel.inboundStatus()
    inboundRaw.value = res?.success && res.data ? res.data : {}
  } catch (e) {
    ElMessage.error(t('imManagement.toast.loadInboundFailed') + String(e))
    inboundRaw.value = {}
  } finally {
    inboundLoading.value = false
  }
}

// ---------- 【inc-327】附件投递台账 ----------
const attachLedger = ref<any[]>([])
const attachLedgerLoading = ref(false)

/** 【inc-327】有出站附件上传面的平台 —— 附件允许根字段诚实显隐依据
 * (与 AttachDelivery 上传面映射同构; 渲染端不引入主进程模块, 两侧常量同步维护)。 */
const ATTACH_UPLOAD_KINDS = ['im-feishu', 'im-lark', 'im-telegram', 'im-discord', 'im-dingtalk', 'im-wechat-work', 'im-slack']

const attachRootsText = ref('')

/** 附件允许根文本水合(每行一个); 配置缺位 = 空文本 */
function hydrateAttachRoots(config: Record<string, any> | undefined): void {
  const roots = Array.isArray(config?.attachAllowedRoots) ? (config.attachAllowedRoots as unknown[]) : []
  attachRootsText.value = roots.filter((r): r is string => typeof r === 'string').join('\n')
}

/** 文本域 → formData.attachAllowedRoots(空 = 删除键跟随缺省仅入站媒体根; 与 groupMentions 同纪律) */
function syncAttachRoots(value: string): void {
  attachRootsText.value = value
  const roots = value.split('\n').map((line) => line.trim()).filter(Boolean)
  if (roots.length === 0) delete formData.attachAllowedRoots
  else formData.attachAllowedRoots = roots
}

/** 【inc-335】通道级自动重试三态 UI 值('' = 跟随全局 / on = 强制启用 / off = 强制停用) */
const attachAutoRetryMode = ref('')

/** 【inc-335】三态水合: 配置缺位 = 跟随全局; true/false = 显式覆盖 */
function hydrateAttachAutoRetryMode(config: Record<string, any> | undefined): void {
  const val = config?.attachAutoRetryEnabled
  attachAutoRetryMode.value = val === true ? 'on' : val === false ? 'off' : ''
}

/** 【inc-335】三态 → formData.attachAutoRetryEnabled(跟随 = 删除键, 与 attachAllowedRoots 同纪律) */
function syncAttachAutoRetryMode(value: unknown): void {
  const mode = value === 'on' || value === 'off' ? value : ''
  attachAutoRetryMode.value = mode
  if (mode === '') delete formData.attachAutoRetryEnabled
  else formData.attachAutoRetryEnabled = mode === 'on'
}

async function refreshAttachLedger(): Promise<void> {
  attachLedgerLoading.value = true
  try {
    const res = await window.electronAPI.channel.attachDeliveryLedger()
    attachLedger.value = res?.success && res.data ? res.data : []
  } catch (e) {
    ElMessage.error(t('imManagement.toast.loadAttachLedgerFailed') + String(e))
    attachLedger.value = []
  } finally {
    attachLedgerLoading.value = false
  }
  // 【inc-332】台账刷新联动读取开关与调度快照(同频不加独立定时器)
  void loadAttachRetryState()
  // 【inc-338】台账刷新联动读取 EventBus 历史面(同频纪律; 活桥事件驱动自动刷新)
  void refreshEventHistory()
}

// ---------- 【inc-338】EventBus 历史面 ----------
/** 事件历史全集(服务端按时间序返回; 有界环 ≤100 条, 仅进程内) */
const eventHistoryAll = ref<any[]>([])
const eventHistoryLoading = ref(false)
/** 主题过滤(空 = 全部; 选项来自已加载事件的观察集, 不编造未观察主题) */
const eventHistoryTopic = ref('')

async function refreshEventHistory(): Promise<void> {
  eventHistoryLoading.value = true
  try {
    const res = await window.electronAPI.channel.eventHistory({ limit: 100 })
    eventHistoryAll.value = res?.success && Array.isArray(res.data) ? res.data : []
  } catch (e) {
    ElMessage.error(t('imManagement.toast.loadEventHistoryFailed') + ' ' + String(e))
    eventHistoryAll.value = []
  } finally {
    eventHistoryLoading.value = false
  }
}

/** 【inc-338】主题过滤选项: 附件入账主题固定 + 已加载事件出现主题去重集(排序) */
const eventHistoryTopics = computed<string[]>(() => {
  const set = new Set<string>(['im:channel:attach:recorded'])
  for (const e of eventHistoryAll.value) {
    if (e && typeof e.topic === 'string' && e.topic) set.add(e.topic)
  }
  return [...set].sort()
})

/** 【inc-338】可见事件(主题过滤 + 最新在前) */
const eventHistoryVisible = computed<any[]>(() => {
  const filtered = eventHistoryTopic.value
    ? eventHistoryAll.value.filter((e) => e.topic === eventHistoryTopic.value)
    : eventHistoryAll.value
  return [...filtered].reverse()
})

/** 【inc-338】载荷显示: 截断预览/不可序列化标记诚实呈现, 其余 JSON 序列化 */
function formatEventPayload(row: any): string {
  const p = row?.payload
  if (p && typeof p === 'object') {
    const preview = (p as { preview?: unknown }).preview
    if (typeof preview === 'string') {
      const cut = (p as { truncatedChars?: unknown }).truncatedChars
      return preview + ' ' + t('imManagement.toast.payloadTruncated', { n: String(typeof cut === 'number' ? cut : 0) })
    }
    if ((p as { note?: unknown }).note === 'unserializable') return t('imManagement.toast.payloadUnserializable')
  }
  try {
    return JSON.stringify(p) ?? '—'
  } catch {
    return '—'
  }
}

/** 台账行成功投递条数(结果标签判定依据) */
function attachDeliveredCount(row: any): number {
  return Array.isArray(row?.outcomes) ? row.outcomes.filter((o: any) => o.ok).length : 0
}

const attachResubmittingId = ref('')

/** 【inc-328】台账行是否有失败附件(重投按钮显隐依据) */
function attachHasFailed(row: any): boolean {
  return Array.isArray(row?.outcomes) && row.outcomes.some((o: any) => !o.ok)
}

/** 【inc-328】重投 —— 失败附件重新投递(重复上传风险诚实确认; kind 状态机诚实回报) */
async function handleResubmitAttach(row: any): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('imManagement.toast.resubmitConfirmMessage'),
      t('imManagement.toast.resubmitConfirmTitle'),
      { confirmButtonText: t('imManagement.toast.resubmitConfirmOk'), cancelButtonText: t('imManagement.common.cancel'), type: 'warning' },
    )
  } catch {
    return
  }
  attachResubmittingId.value = row.id
  try {
    const res = await window.electronAPI.channel.attachDeliveryResubmit(row.id)
    const data = res?.data as { kind?: string; outcomes?: Array<{ ok: boolean; error?: string }> } | undefined
    if (res?.success && data) {
      const okCount = Array.isArray(data.outcomes) ? data.outcomes.filter((o) => o.ok).length : 0
      if (data.kind === 'resubmitted') ElMessage.success(t('imManagement.toast.resubmittedAll', { n: okCount }))
      else if (data.kind === 'upload-partial') ElMessage.warning(t('imManagement.toast.resubmitPartial', { ok: okCount, total: data.outcomes?.length ?? 0 }))
      else if (data.kind === 'upload-failed') ElMessage.error(t('imManagement.toast.resubmitFailed') + ' ' + (data.outcomes?.[0]?.error ?? t('imManagement.common.unknownError')))
      else if (data.kind === 'not-found') ElMessage.warning(t('imManagement.toast.resubmitNotFound'))
      else if (data.kind === 'nothing-to-resubmit') ElMessage.info(t('imManagement.toast.resubmitNothing'))
      else if (data.kind === 'no-upload-surface') ElMessage.warning(t('imManagement.toast.resubmitNoSurface'))
      else ElMessage.error(t('imManagement.toast.resubmitFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError')))
    } else {
      ElMessage.error(t('imManagement.toast.resubmitFailed') + ' ' + (res?.error ?? t('imManagement.common.unknownError')))
    }
    await refreshAttachLedger()
  } catch (e) {
    ElMessage.error(t('imManagement.toast.resubmitFailed') + ' ' + String(e))
  } finally {
    attachResubmittingId.value = ''
  }
}

// ---------- 【inc-332】附件自动重试开关与调度观测 ----------
const attachAutoRetryEnabled = ref(true)
const attachRetryStatus = ref<any[]>([])
// 【inc-333】重试窗长(分钟; 缺位/越界归一 5, 与主进程 normalizeAttachRetryWindowMinutes 同语义)
const attachRetryWindowMinutes = ref(5)
// 【inc-334】初始延迟(秒)与尝试上限(次; 缺位/越界归一 2/5, 与主进程 normalize 同语义)
const attachRetryInitialSeconds = ref(2)
const attachRetryMaxAttempts = ref(5)

/** 【inc-332】下次自动重试时刻提示(最快一项; 快照随台账刷新同步, 不加独立定时器) */
const attachRetryNextHint = computed(() => {
  const times = attachRetryStatus.value
    .map((s: any) => s?.nextRetryAt)
    .filter((v: unknown): v is number => typeof v === 'number')
  if (times.length === 0) return ''
  return t('imManagement.toast.nextRetryHint', { time: formatClockTime(Math.min(...times)) })
})

/** 【inc-332】读取开关与调度快照(随台账刷新同 fetch; 配置面缺位保持默认启用同主进程语义) */
async function loadAttachRetryState(): Promise<void> {
  try {
    const cfg = await window.electronAPI.config.get('attachAutoRetryEnabled')
    if (cfg?.success) attachAutoRetryEnabled.value = cfg.data !== false
    const win = await window.electronAPI.config.get('attachRetryWindowMinutes')
    if (win?.success) {
      attachRetryWindowMinutes.value =
        typeof win.data === 'number' && Number.isInteger(win.data) && win.data >= 1 && win.data <= 1440 ? win.data : 5
    }
    const ini = await window.electronAPI.config.get('attachRetryInitialSeconds')
    if (ini?.success) {
      attachRetryInitialSeconds.value =
        typeof ini.data === 'number' && Number.isInteger(ini.data) && ini.data >= 1 && ini.data <= 300 ? ini.data : 2
    }
    const cap = await window.electronAPI.config.get('attachRetryMaxAttempts')
    if (cap?.success) {
      attachRetryMaxAttempts.value =
        typeof cap.data === 'number' && Number.isInteger(cap.data) && cap.data >= 1 && cap.data <= 50 ? cap.data : 5
    }
  } catch {
    // 配置面缺位: 保持默认启用(与主进程缺位=启用同语义, 诚实退化)
  }
  try {
    const res = await window.electronAPI.channel.attachRetryStatus()
    attachRetryStatus.value = res?.success && res.data ? res.data : []
  } catch {
    attachRetryStatus.value = []
  }
}

/** 【inc-334】参数族持久化 —— ConfigStore 通用键(越界归一与主进程 normalize 同语义; 下次排期即生效) */
async function persistAttachRetryConfig(key: string, next: number, label: string): Promise<void> {
  try {
    await window.electronAPI.config.set(key, next)
    ElMessage.success(t('imManagement.toast.attachRetrySaved', { label, n: next }))
  } catch (e) {
    ElMessage.error(t('imManagement.toast.attachRetrySaveFailed', { label }) + String(e))
  }
}

/** 【inc-334】初始延迟变更(1..300 整数秒, 越界归一 2) */
async function handleAttachRetryInitialChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300 ? value : 2
  attachRetryInitialSeconds.value = next
  await persistAttachRetryConfig('attachRetryInitialSeconds', next, t('imManagement.toast.attachRetryInitialLabel'))
}

/** 【inc-334】尝试上限变更(1..50 整数次, 越界归一 5) */
async function handleAttachRetryAttemptsChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 50 ? value : 5
  attachRetryMaxAttempts.value = next
  await persistAttachRetryConfig('attachRetryMaxAttempts', next, t('imManagement.toast.attachRetryMaxLabel'))
}

/** 【inc-333】窗长变更 —— 持久化到 ConfigStore(越界归一 5, 与主进程同语义; 下次排期即生效) */
async function handleAttachRetryWindowChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440 ? value : 5
  attachRetryWindowMinutes.value = next
  try {
    await window.electronAPI.config.set('attachRetryWindowMinutes', next)
    ElMessage.success(t('imManagement.toast.attachRetryWindowSaved', { n: next }))
  } catch (e) {
    ElMessage.error(t('imManagement.toast.attachRetryWindowSaveFailed') + String(e))
  }
}

/** 【inc-332】开关切换 —— 持久化到 ConfigStore(主进程缺位/非 false = 启用) */
async function handleAttachAutoRetryToggle(value: unknown): Promise<void> {
  const next = value === true
  attachAutoRetryEnabled.value = next
  try {
    await window.electronAPI.config.set('attachAutoRetryEnabled', next)
    ElMessage.success(next ? t('imManagement.toast.attachRetryEnabledMsg') : t('imManagement.toast.attachRetryDisabledMsg'))
  } catch (e) {
    ElMessage.error(t('imManagement.toast.attachRetryToggleSaveFailed') + String(e))
  }
}

// ---------- 【inc-239】发送失败台账（dead letter）----------
const deadLetters = ref<any[]>([])
const deadletterLoading = ref(false)
const resendingId = ref('')

function formatLedgerTs(ts: number): string {
  try {
    const d = new Date(ts)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  } catch {
    return String(ts)
  }
}

async function refreshDeadLetters(): Promise<void> {
  deadletterLoading.value = true
  try {
    const res = await window.electronAPI.channel.sendFailureLedger()
    deadLetters.value = res?.success && res.data ? res.data : []
  } catch (e) {
    ElMessage.error(t('imManagement.toast.loadDeadLettersFailed') + String(e))
    deadLetters.value = []
  } finally {
    deadletterLoading.value = false
  }
}

async function handleResend(id: string, certainty?: string, ledgerRow?: { partial?: boolean; sentChunks?: number; permanentError?: boolean }): Promise<void> {
  // 【inc-292】逐块断点续投提示 —— 部分投递证据条目: 重投跳过已投递前缀块(不重复投递), 确认框如实说明。
  const resumeNote = ledgerRow?.partial && typeof ledgerRow.sentChunks === 'number' && ledgerRow.sentChunks > 0
    ? t('imManagement.toast.resumeNote', { n: ledgerRow.sentChunks })
    : ''
  // 【inc-293】永久失败警示 —— 平台明确拒绝的条目即使确定未投递也先确认(重投大概率再次失败, 人工裁决)。
  const permanentNote = ledgerRow?.permanentError === true
    ? t('imManagement.toast.permanentNote')
    : ''
  // inc-241: 重投重复风险分级确认 —— 确定未投递直接重投; 可能已投递/不确定先确认(防重复消息)。
  // 旧版快照记录无确定性判定(缺位)按不确定对待 —— 风险未知时保守。
  // 【inc-293】永久失败条目一律先确认(平台明确拒绝, 人工裁决优先)。
  if (certainty !== 'definitely-not-delivered' || ledgerRow?.permanentError === true) {
    try {
      await ElMessageBox.confirm(
        (certainty === 'possibly-delivered'
          ? t('imManagement.toast.resendConfirmPossibly')
          : t('imManagement.toast.resendConfirmUnknown')) +
          permanentNote +
          resumeNote +
          t('imManagement.toast.resendConfirmTail'),
        t('imManagement.toast.resubmitConfirmTitle'),
        { confirmButtonText: t('imManagement.toast.resubmitConfirmOk'), cancelButtonText: t('imManagement.common.cancel'), type: 'warning' },
      )
    } catch {
      return
    }
  }
  resendingId.value = id
  try {
    const res = await window.electronAPI.channel.sendFailureResend(id)
    const data = res?.data as { kind?: string; duplicated?: boolean; resumedChunks?: number } | undefined
    if (res?.success) {
      // inc-282: 跨尝试对账证明原消息已投递 → 条目已终结移除, 与实际重投区分提示
      if (data?.kind === 'reconciled') {
        // inc-283: 同身份重复投递如实声明(多次尝试各自发帖, 请人工核对)
        ElMessage.success(data?.duplicated
          ? t('imManagement.toast.reconciledDuplicated')
          : t('imManagement.toast.reconciled'))
      } else if (typeof data?.resumedChunks === 'number' && data.resumedChunks > 0) {
        // 【inc-292】断点续投成功: 如实回报跳过块数(前 N 块已投递未重复)
        ElMessage.success(t('imManagement.toast.resumedFromChunk', { n: data.resumedChunks }))
      } else {
        ElMessage.success(t('imManagement.toast.resendPlain'))
      }
    } else if (data?.kind === 'not-found') {
      ElMessage.warning(t('imManagement.toast.resendNotFound'))
    } else if (data?.kind === 'unrecoverable') {
      ElMessage.warning(t('imManagement.toast.resendUnrecoverable'))
    } else {
      ElMessage.error(t('imManagement.toast.resendFailed') + (res?.error ?? t('imManagement.common.unknownError')))
    }
    await refreshDeadLetters()
  } catch (e) {
    ElMessage.error(t('imManagement.toast.resendFailed') + String(e))
  } finally {
    resendingId.value = ''
  }
}

// ---------- 【inc-287】bot 线程所有权展示面 ----------
const ownershipEntries = ref<any[]>([])
const ownershipTotal = ref(0)
const ownershipLoading = ref(false)

async function refreshThreadOwnership(manual = false): Promise<void> {
  ownershipLoading.value = true
  try {
    const res = await window.electronAPI.channel.threadOwnershipList()
    if (res?.success && res.data) {
      ownershipEntries.value = res.data.entries ?? []
      ownershipTotal.value = res.data.total ?? 0
    } else {
      ownershipEntries.value = []
      ownershipTotal.value = 0
      if (manual) ElMessage.error(t('imManagement.toast.loadOwnershipFailed') + (res?.error ?? t('imManagement.common.unknownError')))
    }
  } catch (e) {
    ownershipEntries.value = []
    ownershipTotal.value = 0
    if (manual) ElMessage.error(t('imManagement.toast.loadOwnershipFailed') + String(e))
  } finally {
    ownershipLoading.value = false
  }
}

// ---------- 【inc-240】失败冷却态可视化 ----------
const guardStates = ref<any[]>([])
const cooldownLoading = ref(false)
const cooldownNow = ref(Date.now())
let cooldownTimer: number | null = null

// 仅展示有失败历史的通道(consecutiveFailures > 0) —— 健康通道不列, 退化不隐藏
const cooldownRows = computed(() => guardStates.value.filter((r) => (r.consecutiveFailures ?? 0) > 0 || (Array.isArray(r.noticeTraces) && r.noticeTraces.length > 0)))

function cooldownRemainingSec(row: any): number {
  if (!row.cooldownUntil) return 0
  return Math.max(0, Math.ceil((row.cooldownUntil - cooldownNow.value) / 1000))
}

/** inc-267: 未送达回执追踪 title(错误 + 距今分钟, 至多 3 条)。 */
function receiptTraceTitle(row: any): string {
  const traces = Array.isArray(row?.noticeTraces) ? row.noticeTraces : []
  return traces
    .slice(0, 3)
    .map((trace: any) =>
      trace.error +
        '(' +
          t('imManagement.toast.receiptTraceMinutes', {
            n: Math.max(1, Math.round((Date.now() - trace.atMs) / 60000)),
          }) +
        ')',
    )
    .join('; ')
}

async function refreshCooldown(manual = false): Promise<void> {
  cooldownLoading.value = true
  try {
    const res = await window.electronAPI.channel.sendGuardState()
    guardStates.value = res?.success && Array.isArray(res.data) ? res.data : []
  } catch (e) {
    if (manual) ElMessage.error(t('imManagement.toast.loadCooldownFailed') + String(e))
    guardStates.value = []
  } finally {
    cooldownLoading.value = false
  }
  syncCooldownTimer()
}

// 倒计时本地 tick(1s): 有通道冷却中才起定时器; 归零后自动向 IPC 刷新一次
// (探测结果 —— 成功清零/失败重臂 —— 以主进程为真源, 不本地编造)
function syncCooldownTimer(): void {
  const armed = guardStates.value.some((r) => r.inCooldown && r.cooldownUntil && r.cooldownUntil > Date.now())
  if (!armed) {
    stopCooldownTimer()
    return
  }
  if (cooldownTimer !== null) return
  cooldownTimer = window.setInterval(() => {
    cooldownNow.value = Date.now()
    const stillArmed = guardStates.value.some((r) => r.inCooldown && r.cooldownUntil && r.cooldownUntil > Date.now())
    if (!stillArmed) {
      stopCooldownTimer()
      void refreshCooldown()
    }
  }, 1000)
}

function stopCooldownTimer(): void {
  if (cooldownTimer !== null) {
    window.clearInterval(cooldownTimer)
    cooldownTimer = null
  }
}

onUnmounted(stopCooldownTimer)

async function refreshHealth(): Promise<void> {
  healthLoading.value = true
  try {
    const result = await (window as any).electronAPI.channel.list()
    const rows: any[] = result?.success && Array.isArray(result.data) ? result.data : []
    const byKind = new Map(rows.map((r) => [r.kind, r]))
    channels.value = channels.value.map((ch) => {
      const h: any = byKind.get(ch.kind)
      if (!h) return { ...ch, healthy: undefined, healthError: undefined, instanceId: undefined, canReact: false }
      return {
        ...ch,
        healthy: h.healthy,
        healthError: h.healthError,
        testError: h.healthy ? undefined : (h.healthError || 'unhealthy'),
        lastTested: formatDateTime(Date.now()),
        // 【inc-294】实例 id 与反应原语能力随健康检查合并(消息反应面板显隐与锚定依据)
        instanceId: h.id,
        canReact: h.canReact === true,
      }
    })
  } catch (e) {
    ElMessage.error(t('imManagement.toast.healthCheckFailed') + String(e))
  } finally {
    healthLoading.value = false
  }
  // 健康检查与入站状态是一回事的两个侧面，一起刷新才不会出现「健康但没在收消息」
  await refreshInbound()
}

/** 路由规则启用开关 → 真同步到 IMMessageRouter（addRule 现在是 upsert） */
function syncRule(rule: any): void {
  ;(window as any).electronAPI.channel.routingAdd({ ...rule }).catch((e: any) => {
    console.warn('routingAdd(sync) failed', e)
  })
}

// P0-03 消息
const messageFilter = reactive({ channel: '', keyword: '' })
const allMessages = ref<any[]>([])
const messageStats = reactive({ total: 0, byChannel: {} as Record<string, { in: number; out: number; total: number }>, sinceMs: 0 })
const messagePage = ref(1)
const filteredMessages = computed(() => {
  let list = allMessages.value
  if (messageFilter.channel) list = list.filter((m) => m.channelId === messageFilter.channel)
  if (messageFilter.keyword) {
    const kw = messageFilter.keyword.toLowerCase()
    list = list.filter((m) => {
      const text = (m.message?.text || m.content || '').toLowerCase()
      return text.includes(kw)
    })
  }
  return list
})

function channelIcon(kind: string): string {
  return ALL_KINDS.value.find((k) => k.value === kind)?.icon ?? 'Connection'
}

/** 各平台字段名不同，按优先级挑一个可展示的凭据摘要（只显示前缀，不暴露密钥） */
function configSummary(ch: ChannelInfo): string {
  const c = ch.config || {}
  const id = c.appId || c.appKey || c.corpId || c.phoneNumberId
  if (id) return `ID: ${String(id).slice(0, 8)}…`
  if (c.botToken) return `Token: ${String(c.botToken).slice(0, 6)}…`
  if (c.apiBaseUrl) return `Server: ${String(c.apiBaseUrl).slice(0, 24)}…`
  return ''
}

async function loadChannels(): Promise<void> {
  try {
    const result = await (window as any).electronAPI.channelConfig.get()
    const configs: any[] = result && result.success && Array.isArray(result.data) ? result.data : []
    channels.value = configs.map((c) => ({
      kind: c.channelKind || c.kind,
      displayName: ALL_KINDS.value.find((k) => k.value === (c.channelKind || c.kind))?.label || c.channelKind,
      enabled: c.enabled ?? false,
      config: c,
      updatedAt: c.updatedAt ? formatDateTime(c.updatedAt) : '—',
      lastTested: '—',
    }))
  } catch (e) {
    console.warn('loadChannels failed', e)
  }
}

function openAddDialog(): void {
  editingChannel.value = null
  Object.keys(formData).forEach((k) => delete formData[k])
  initOverrideRows()
  initGroupMentionRows()
  hydrateAttachRoots(undefined)
  hydrateAttachAutoRetryMode(undefined)
  dialogVisible.value = true
}

function openEditDialog(ch: ChannelInfo): void {
  editingChannel.value = ch
  Object.keys(formData).forEach((k) => delete formData[k])
  Object.assign(formData, ch.config || {}, { kind: ch.kind, displayName: ch.displayName, enabled: ch.enabled })
  initOverrideRows()
  initGroupMentionRows()
  hydrateAttachRoots(ch.config)
  hydrateAttachAutoRetryMode(ch.config)
  dialogVisible.value = true
}

/** 【inc-248】隐式提及开关写入 —— 拨动才写显式布尔(缺位 = 允许语义保留, 与 openclaw unset flags preserve defaults 一致) */
function setImplicitMention(kind: 'replyToBot' | 'quotedBot' | 'threadParticipation', value: boolean): void {
  formData.implicitMentions = { ...(formData.implicitMentions || {}), [kind]: value }
}

/** 【inc-259】消费回复元数据的平台(replyToMode 治理面): 飞书/Lark 族(reply 端点 + 线程/话题纪律) +
 * Telegram/Slack/Discord(inc-255 first-chunk 参照接线)。其余平台不消费回复元数据 —— UI 诚实不展示。 */
const REPLY_METADATA_KINDS = ['im-feishu', 'im-lark', 'im-telegram', 'im-slack', 'im-discord']

/** 【inc-259】群聊提及门控开关 —— 写显式布尔(缺位 = false, 逐条回复既有行为保留) */
function setRequireMention(value: boolean): void {
  formData.requireMention = value
}

/** 【inc-274】bot 线程提及覆盖三态(openclaw requireMentionInBotThreads 等价):
 * '' = 跟随通道(删除键, 不覆盖); require = true(仅显式提及有效); off = false(免提及)。 */
function setRequireMentionInBotThreads(value: string): void {
  if (value === 'require') formData.requireMentionInBotThreads = true
  else if (value === 'off') formData.requireMentionInBotThreads = false
  else delete formData.requireMentionInBotThreads
}

/** 【inc-259/inc-284】回复引用治理(通道级) —— 归一收显式全集 off/first/all/batched
 * (openclaw 文档全集等价; 非法值诚实回落 all, resolveReplyToMode 同构) */
function setReplyToMode(value: string): void {
  formData.replyToMode =
    value === 'off' || value === 'first' || value === 'all' || value === 'batched' ? value : 'all'
}

/** 【inc-259/inc-284】每会话类型覆盖 —— 跟随(空值) = 删除键(缺位保留通道级语义, 与 openclaw unset 语义一致) */
function setReplyToModeByChatType(kind: 'direct' | 'group', value: string): void {
  const next = { ...(formData.replyToModeByChatType || {}) }
  if (value === 'off' || value === 'first' || value === 'all' || value === 'batched') next[kind] = value
  else delete next[kind]
  formData.replyToModeByChatType = next
}

/** 【inc-261】发送失败治理参数写入 —— 空值 = 删除键(缺省 = ChannelSendGuard 缺省 3 次 / 60s 语义);
 * 冷却以秒展示写回 ms(整数); 两键皆空 = 删除整个 sendGovernance(与 unset 语义一致)。 */
function setSendGovernance(key: 'failureThreshold' | 'cooldownSeconds', value: number | null | undefined): void {
  const next = { ...(formData.sendGovernance || {}) }
  if (value === null || value === undefined) {
    delete next[key === 'cooldownSeconds' ? 'cooldownMs' : key]
  } else if (key === 'failureThreshold') {
    next.failureThreshold = Math.round(value)
  } else {
    next.cooldownMs = Math.round(value) * 1000
  }
  if (next.failureThreshold === undefined && next.cooldownMs === undefined) delete formData.sendGovernance
  else formData.sendGovernance = next
}

/** 【inc-263】失败通知治理参数写入 —— 空值 = 删除键(缺省 = always / 3600s / 1 次语义);
 * 冷却以秒展示写回 ms(整数); 三键皆空 = 删除整个 failureNoticeGovernance(与 unset 语义一致)。 */
function setFailureNoticeGovernance(key: 'policy' | 'cooldownSeconds' | 'afterFailures', value: string | number | null | undefined): void {
  const next = { ...(formData.failureNoticeGovernance || {}) }
  if (key === 'policy') {
    if (value === 'always' || value === 'once' || value === 'silent') next.policy = value
    else delete next.policy
  } else if (value === null || value === undefined) {
    delete next[key === 'cooldownSeconds' ? 'cooldownMs' : key]
  } else if (key === 'cooldownSeconds') {
    next.cooldownMs = Math.round(Number(value)) * 1000
  } else {
    next.afterFailures = Math.round(Number(value))
  }
  if (next.policy === undefined && next.cooldownMs === undefined && next.afterFailures === undefined && next.overrides === undefined) delete formData.failureNoticeGovernance
  else formData.failureNoticeGovernance = next
}

/** 【inc-268】每会话覆盖行(openclaw telegram groups 精确/'*' 层级纪律等价) —— UI 行 → overrides 记录写回;
 * 空会话 ID / 全空字段条目不写(跟随上级级联, 与 unset 语义一致)。
 * 【inc-273】话题行: topic 非空的行写入该会话条目的 topics 子表(扁平 UI 行 ↔ 嵌套配置映射)。 */
interface OverrideRow {
  id: number
  to: string
  /** 【inc-273】话题 ID(线程 ID 或 '*'); 空 = 会话级行(写入条目直接字段) */
  topic: string
  policy: string
  cooldownSeconds: number | null
  afterFailures: number | null
}

const overrideRows = ref<OverrideRow[]>([])
let overrideRowSeq = 1

function initOverrideRows(): void {
  const overrides = (formData.failureNoticeGovernance?.overrides ?? {}) as Record<string, any>
  const rows: OverrideRow[] = []
  for (const [to, entry] of Object.entries(overrides)) {
    // 【inc-273】会话级行: 条目携带任一直接治理字段时展开
    if (
      typeof entry?.policy === 'string' ||
      typeof entry?.cooldownMs === 'number' ||
      typeof entry?.afterFailures === 'number'
    ) {
      rows.push({
        id: overrideRowSeq++,
        to,
        topic: '',
        policy: typeof entry?.policy === 'string' ? entry.policy : '',
        cooldownSeconds: typeof entry?.cooldownMs === 'number' ? entry.cooldownMs / 1000 : null,
        afterFailures: typeof entry?.afterFailures === 'number' ? entry.afterFailures : null,
      })
    }
    // 【inc-273】话题行: topics 子表逐键展开(仅携带 topics 的条目也展开为话题行)
    const topics = entry?.topics
    if (topics !== null && typeof topics === 'object' && !Array.isArray(topics)) {
      for (const [topic, tEntry] of Object.entries(topics as Record<string, any>)) {
        rows.push({
          id: overrideRowSeq++,
          to,
          topic,
          policy: typeof tEntry?.policy === 'string' ? tEntry.policy : '',
          cooldownSeconds: typeof tEntry?.cooldownMs === 'number' ? tEntry.cooldownMs / 1000 : null,
          afterFailures: typeof tEntry?.afterFailures === 'number' ? tEntry.afterFailures : null,
        })
      }
    }
  }
  overrideRows.value = rows
}

/** UI 行 → formData 写回: 空会话 ID / 全空字段条目不写; 全空 = 删除 overrides 键。
 * 【inc-273】话题行写入同会话条目的 topics 子表(openclaw topics 字段合并纪律的编辑面):
 * 同会话多行合并为一条目(会话级行写直接字段, 话题行写 topics[话题键]); 同话题键重复行后者覆盖前者(Map 语义);
 * 话题行必须挂在非空会话 ID 下(会话 ID 为空的行不写 —— 嵌套结构无对应面)。 */
function syncOverrideRows(): void {
  type GovEntry = { policy?: 'always' | 'once' | 'silent'; cooldownMs?: number; afterFailures?: number }
  const byConv = new Map<string, { direct?: GovEntry; topics: Record<string, GovEntry> }>()
  for (const row of overrideRows.value) {
    const key = row.to.trim()
    if (!key) continue
    const entry: GovEntry = {}
    if (row.policy === 'always' || row.policy === 'once' || row.policy === 'silent') entry.policy = row.policy
    if (row.cooldownSeconds !== null && row.cooldownSeconds !== undefined) entry.cooldownMs = Math.round(Number(row.cooldownSeconds)) * 1000
    if (row.afterFailures !== null && row.afterFailures !== undefined) entry.afterFailures = Math.round(Number(row.afterFailures))
    if (entry.policy === undefined && entry.cooldownMs === undefined && entry.afterFailures === undefined) continue
    const conv = byConv.get(key) ?? { topics: {} }
    byConv.set(key, conv)
    const topicKey = row.topic.trim()
    if (topicKey) conv.topics[topicKey] = entry
    else conv.direct = entry
  }
  const overrides: Record<string, GovEntry & { topics?: Record<string, GovEntry> }> = {}
  for (const [key, conv] of byConv) {
    const entry: GovEntry & { topics?: Record<string, GovEntry> } = { ...conv.direct }
    if (Object.keys(conv.topics).length > 0) entry.topics = conv.topics
    overrides[key] = entry
  }
  const next = { ...(formData.failureNoticeGovernance || {}) }
  if (Object.keys(overrides).length === 0) delete next.overrides
  else next.overrides = overrides
  if (next.policy === undefined && next.cooldownMs === undefined && next.afterFailures === undefined && next.overrides === undefined) delete formData.failureNoticeGovernance
  else formData.failureNoticeGovernance = next
}

function addOverrideRow(): void {
  overrideRows.value.push({ id: overrideRowSeq++, to: '', topic: '', policy: '', cooldownSeconds: null, afterFailures: null })
  syncOverrideRows()
}

function removeOverrideRow(idx: number): void {
  overrideRows.value.splice(idx, 1)
  syncOverrideRows()
}
/** 【inc-275】每群提及策略行(openclaw groups.<chatId> 等价) —— UI 行 → groupMentions 记录写回;
 * 空会话 ID / 跟随行不写(跟随通道级, 与 unset 语义一致); 同键后行覆盖前行(Map 语义, inc-273 同纪律)。 */
interface GroupMentionRow {
  id: number
  to: string
  /** '' = 跟随通道门控 / 'require' = 要求提及 / 'off' = 免提及 */
  policy: string
  /** 【inc-276】bot 线程维度三态: '' = 跟随通道 / 'require' = 要求提及(隐式失效) / 'off' = 免提及 */
  botThread: string
}

const groupMentionRows = ref<GroupMentionRow[]>([])
let groupMentionRowSeq = 1

function initGroupMentionRows(): void {
  const mentions = (formData.groupMentions ?? {}) as Record<string, any>
  const rows: GroupMentionRow[] = []
  for (const [to, entry] of Object.entries(mentions)) {
    // 【inc-276】携带任一显式字段的条目展开(双维度独立水合; 无显式字段的条目不展开)
    const hasMention = entry?.requireMention === true || entry?.requireMention === false
    const hasBotThread = entry?.requireMentionInBotThreads === true || entry?.requireMentionInBotThreads === false
    if (hasMention || hasBotThread) {
      rows.push({
        id: groupMentionRowSeq++,
        to,
        policy: hasMention ? (entry.requireMention ? 'require' : 'off') : '',
        botThread: hasBotThread ? (entry.requireMentionInBotThreads ? 'require' : 'off') : '',
      })
    }
  }
  groupMentionRows.value = rows
}

function syncGroupMentionRows(): void {
  const mentions: Record<string, { requireMention?: boolean; requireMentionInBotThreads?: boolean }> = {}
  for (const row of groupMentionRows.value) {
    const key = row.to.trim()
    if (!key) continue
    const entry: { requireMention?: boolean; requireMentionInBotThreads?: boolean } = {}
    if (row.policy === 'require') entry.requireMention = true
    else if (row.policy === 'off') entry.requireMention = false
    // 【inc-276】bot 线程维度独立写入(字段级不串扰, 与解析器同一纪律)
    if (row.botThread === 'require') entry.requireMentionInBotThreads = true
    else if (row.botThread === 'off') entry.requireMentionInBotThreads = false
    if (entry.requireMention === undefined && entry.requireMentionInBotThreads === undefined) continue
    mentions[key] = entry
  }
  if (Object.keys(mentions).length === 0) delete formData.groupMentions
  else formData.groupMentions = mentions
}

function addGroupMentionRow(): void {
  groupMentionRows.value.push({ id: groupMentionRowSeq++, to: '', policy: '', botThread: '' })
  syncGroupMentionRows()
}

function removeGroupMentionRow(idx: number): void {
  groupMentionRows.value.splice(idx, 1)
  syncGroupMentionRows()
}

async function handleSave(): Promise<void> {
  if (!formData.kind || !formData.displayName) {
    ElMessage.warning(t('imManagement.toast.fillKindAndName'))
    return
  }
  saving.value = true
  try {
    const cfg = { ...formData }
    delete cfg.kind
    delete cfg.displayName
    const result = await (window as any).electronAPI.channelConfig.save({
      platform: formData.kind,
      config: cfg,
    })
    if (result?.success) {
      ElMessage.success(t('imManagement.toast.saveSuccess'))
      dialogVisible.value = false
      await loadChannels()
    } else {
      ElMessage.error(result?.error || t('imManagement.toast.saveFailedPlain'))
    }
  } catch (e) {
    ElMessage.error(t('imManagement.toast.saveFailed') + String(e))
  } finally {
    saving.value = false
  }
}

async function handleTestInDialog(): Promise<void> {
  if (!formData.kind) {
    ElMessage.warning(t('imManagement.toast.selectPlatformFirst'))
    return
  }
  testing.value = formData.kind
  try {
    const cfg = { ...formData }
    delete cfg.kind
    delete cfg.displayName
    const result = await (window as any).electronAPI.channelConfig.test({ platform: formData.kind, config: cfg })
    // handler 返回顶层 { success, message }，此前只读 result.data?.message → 永远空
    if (result?.success) {
      ElMessage.success(t('imManagement.toast.connectSuccess') + (result.message || result.data?.message || ''))
    } else {
      ElMessage.error(t('imManagement.toast.connectFailed') + (result.message || result.error || result.data?.message || ''))
    }
  } catch (e) {
    ElMessage.error(t('imManagement.toast.connectFailed') + String(e))
  } finally {
    testing.value = null
  }
}

async function handleTestChannel(ch: ChannelInfo): Promise<void> {
  testing.value = ch.kind
  try {
    const result = await (window as any).electronAPI.channelConfig.test({ platform: ch.kind, config: ch.config || {} })
    ch.testError = result?.success ? undefined : (result?.message || result?.error || 'unknown')
    ch.lastTested = formatDateTime(Date.now())
  } catch (e) {
    ch.testError = String(e)
  } finally {
    testing.value = null
  }
}

async function handleDelete(ch: ChannelInfo): Promise<void> {
  try {
    await ElMessageBox.confirm(t('imManagement.toast.deleteChannelConfirm', { name: ch.displayName }), t('imManagement.common.confirm'), { type: 'warning' })
  } catch {
    return
  }
  // 真删除：IMConfigStore.remove + 热重载，不再是把 enabled 置 false 的假操作
  const result = await (window as any).electronAPI.channelConfig.delete({ platform: ch.kind })
  if (result?.success) {
    ElMessage.success(t('imManagement.toast.deleteSuccess'))
  } else {
    ElMessage.error(t('imManagement.toast.deleteFailed') + (result?.error || t('imManagement.common.unknownError')))
  }
  await loadChannels()
}

// P0-04 路由规则
function openRuleDialog(rule?: any): void {
  editingRule.value = rule || null
  Object.assign(ruleForm, { priority: 50, trigger: '', targetChannel: '', targetUserId: '', enabled: true })
  if (rule) Object.assign(ruleForm, rule)
  ruleDialogVisible.value = true
}

function handleSaveRule(): void {
  if (!ruleForm.trigger || !ruleForm.targetChannel) {
    ElMessage.warning(t('imManagement.toast.ruleRequired'))
    return
  }
  const rule = {
    id: editingRule.value?.id ?? `rule-${Date.now()}`,
    ...ruleForm,
  }
  if (editingRule.value) {
    Object.assign(editingRule.value, rule)
  } else {
    routingRules.value.push(rule)
  }
  // 真接 IMMessageRouter
  ;(window as any).electronAPI.channel.routingAdd(rule).catch((e: any) => {
    console.warn('routingAdd failed', e)
  })
  ruleDialogVisible.value = false
  ElMessage.success(t('imManagement.toast.ruleSaved'))
}

async function deleteRule(rule: any): Promise<void> {
  routingRules.value = routingRules.value.filter((r) => r.id !== rule.id)
  try {
    await (window as any).electronAPI.channel.routingRemove(rule.id)
  } catch (e) {
    console.warn('routingRemove failed', e)
  }
}

// P0-05 权限
function openPermissionDialog(): void {
  Object.assign(permissionForm, { subject: '', scope: [] })
  permissionDialogVisible.value = true
}

async function handleSavePermission(): Promise<void> {
  const subject = permissionForm.subject.trim()
  if (!subject) {
    ElMessage.warning(t('imManagement.toast.subjectRequired'))
    return
  }
  const scopes: string[] = permissionForm.scope || []
  if (scopes.length === 0) {
    ElMessage.warning(t('imManagement.toast.pickOneChannel'))
    return
  }
  try {
    // 真授权：直接写 IMPermissionManager 白名单，入站判定立即生效
    for (const channelKind of scopes) {
      const result = await (window as any).electronAPI.channel.permissionGrant({
        channelKind,
        userId: subject,
      })
      if (result && result.success === false) {
        throw new Error(result.error || t('imManagement.toast.grantFailed'))
      }
    }
    await loadPermissions()
    permissionDialogVisible.value = false
    ElMessage.success(t('imManagement.toast.permissionAdded'))
  } catch (e) {
    ElMessage.error(t('imManagement.toast.permissionAddFailed') + String(e))
  }
}

async function deletePermission(p: any): Promise<void> {
  const channelKind = Array.isArray(p.scope) ? p.scope[0] : p.scope
  if (!channelKind) {
    permissions.value = permissions.value.filter((x) => x.id !== p.id)
    return
  }
  try {
    await (window as any).electronAPI.channel.permissionRevoke({ channelKind, userId: p.subject })
    await loadPermissions()
  } catch (e) {
    ElMessage.error(t('imManagement.toast.permissionDeleteFailed') + String(e))
  }
}

// P2-04 权限导入导出(inc-176 激活 permission:export/import 零消费者通道)
// 导出:应用内预览 + 剪贴板复制(无文件写入 IPC,不做落盘);导入:粘贴 JSON + 模式 + 确认门。
// 调用点一律 (window as any).electronAPI.channel.* 直链,与 permissionList/Grant/Revoke 同口径。
const exportDialogVisible = ref(false)
const exportJson = ref('')
const importDialogVisible = ref(false)
const importJson = ref('')
const importMode = ref<'merge' | 'replace'>('merge')
const importing = ref(false)

async function openExportDialog(): Promise<void> {
  if (typeof (window as any).electronAPI?.channel?.permissionExport !== 'function') {
    ElMessage.warning(t('imManagement.toast.exportUnsupported'))
    return
  }
  try {
    const result = await (window as any).electronAPI.channel.permissionExport()
    if (result?.success) {
      exportJson.value = result.data || '{}'
      exportDialogVisible.value = true
    } else {
      ElMessage.error(t('imManagement.toast.exportFailed') + ' ' + (result?.error || t('imManagement.common.unknownError')))
    }
  } catch (e) {
    ElMessage.error(t('imManagement.toast.exportFailed') + String(e))
  }
}

async function copyExportJson(): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    ElMessage.error(t('imManagement.toast.copyUnsupported'))
    return
  }
  try {
    await navigator.clipboard.writeText(exportJson.value)
    ElMessage.success(t('imManagement.toast.copiedToClipboard'))
  } catch (e) {
    ElMessage.error(t('imManagement.toast.copyFailedColon') + String(e))
  }
}

function openImportDialog(): void {
  if (typeof (window as any).electronAPI?.channel?.permissionImport !== 'function') {
    ElMessage.warning(t('imManagement.toast.importUnsupported'))
    return
  }
  importJson.value = ''
  importMode.value = 'merge'
  importDialogVisible.value = true
}

async function handleImportPermissions(): Promise<void> {
  const json = importJson.value.trim()
  if (!json) {
    ElMessage.warning(t('imManagement.toast.pasteJsonFirst'))
    return
  }
  const mode = importMode.value
  const modeLabel = mode === 'replace'
    ? t('imManagement.toast.importModeReplace')
    : t('imManagement.toast.importModeMerge')
  try {
    await ElMessageBox.confirm(t('imManagement.toast.importConfirmMessage', { mode: modeLabel }), t('imManagement.toast.importConfirmTitle'), {
      confirmButtonText: t('imManagement.toast.importConfirmOk'),
      cancelButtonText: t('imManagement.common.cancel'),
      type: 'warning',
    })
  } catch {
    return
  }
  importing.value = true
  try {
    const result = await (window as any).electronAPI.channel.permissionImport({ json, mode })
    if (result?.success) {
      const imported = result.data?.imported ?? 0
      const skipped = result.data?.skipped ?? 0
      ElMessage.success(t('imManagement.toast.importDone', { n: imported, m: skipped }))
      importDialogVisible.value = false
      await loadPermissions()
    } else {
      ElMessage.error(t('imManagement.toast.importFailed') + ' ' + (result?.error || t('imManagement.common.unknownError')))
    }
  } catch (e) {
    ElMessage.error(t('imManagement.toast.importFailed') + String(e))
  } finally {
    importing.value = false
  }
}

// P0-03 消息
async function reloadMessages(): Promise<void> {
  try {
    const opts: { channelId?: string; limit?: number } = { limit: 200 }
    if (messageFilter.channel) opts.channelId = messageFilter.channel
    const result = await (window as any).electronAPI.channel.messageHistory(opts)
    const rows: any[] = result?.success && Array.isArray(result.data) ? result.data : []
    // StoredMessage → UI 行：此前表格列用 timestamp/channel/sender/content，
    // 而后端返回 { ts, channelId, message:{to,from,text} } —— 四列全空。
    allMessages.value = rows.map((m) => {
      const body = m.message || {}
      // inc-323: 入站媒体事实视图(纯函数; 无媒体 → 空数组, 诚实不编造)
      const mediaFacts = describeInboundMediaFacts(body.media)
      return {
        ...m,
        timestamp: formatDateTime(m.ts || Date.now()),
        channel: m.channelId,
        sender: body.from || body.to || '—',
        content: body.text || body.subject || '',
        mediaFacts,
        mediaSummary: summarizeInboundMedia(mediaFacts),
        to: body.to,
        from: body.from,
        direction: m.direction || 'in',
        // inc-290: 出站回执展示面 —— 仅出站行计算回执描述符(入站 providerMessageId 为消息自身身份, 非回执)
        receipt: m.direction === 'out' ? describeOutboundReceipt(body) : undefined,
      }
    })
  } catch (e) {
    console.warn('reloadMessages failed', e)
  }
}

// 【inc-323】消息查看器活桥 —— 入站新消息/媒体落盘事件 → 300ms trailing 节流整表刷新
// (openclaw UI 消息流活更新等价; 逐行增量需单消息 IPC 通道, 本轮整表刷新如实声明)
const mediaPreviewVisible = ref(false)
const mediaPreviewUrl = ref('')
const mediaPreviewLoading = ref(false)
let messageLiveReloadTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribeMessageRecorded: (() => void) | null = null
let unsubscribeMessageMediaUpdated: (() => void) | null = null

function scheduleMessageLiveReload(): void {
  if (messageLiveReloadTimer) clearTimeout(messageLiveReloadTimer)
  messageLiveReloadTimer = setTimeout(() => {
    messageLiveReloadTimer = null
    void reloadMessages()
  }, 300)
}

// 【inc-329】附件投递活桥 —— 台账入账事件(投递/重投同源) → 300ms trailing 节流台账刷新
let attachLiveReloadTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribeAttachRecorded: (() => void) | null = null

function scheduleAttachLedgerReload(): void {
  if (attachLiveReloadTimer) clearTimeout(attachLiveReloadTimer)
  attachLiveReloadTimer = setTimeout(() => {
    attachLiveReloadTimer = null
    void refreshAttachLedger()
  }, 300)
}

async function openMediaPreview(path: string): Promise<void> {
  if (!path || mediaPreviewLoading.value) return
  mediaPreviewLoading.value = true
  try {
    const result = await (window as any).electronAPI.channel.readInboundMedia({ path })
    if (result?.success && result.data?.dataUrl) {
      mediaPreviewUrl.value = String(result.data.dataUrl)
      mediaPreviewVisible.value = true
    } else {
      ElMessage.warning(t('imManagement.toast.previewFailed') + ' ' + String(result?.error || t('imManagement.toast.mediaUnavailable')))
    }
  } catch (e) {
    ElMessage.warning(t('imManagement.toast.previewFailed') + ' ' + String(e))
  } finally {
    mediaPreviewLoading.value = false
  }
}

async function loadMessageStats(): Promise<void> {
  try {
    const result = await (window as any).electronAPI.channel.messageStats()
    if (result?.success && result.data) {
      Object.assign(messageStats, result.data)
    }
  } catch (e) {
    console.warn('loadMessageStats failed', e)
  }
}

onMounted(async () => {
  // 非 Electron 环境(纯浏览器预览)无 preload 桥:跳过全部 IPC 加载,避免挂载期连弹错误 toast;下方活桥订阅已有 typeof 守卫
  if (!(window as any).electronAPI?.channel) {
    initialLoading.value = false
    return
  }
  await Promise.all([
    loadChannels(),
    loadMessageStats(),
    loadRoutingRules(),
    loadPermissions(),
    reloadMessages(),
  ])
  // 入站状态依赖 channels（要先知道哪些通道被启用），所以放在其后
  await refreshInbound()
  await refreshDeadLetters()
  await refreshAttachLedger()
  await refreshCooldown()
  await refreshThreadOwnership()
  // 【inc-323】活桥订阅 —— 入站新消息/媒体落盘 → 节流刷新(退订函数留待 onUnmounted)
  const channelApi = (window as any).electronAPI?.channel
  if (typeof channelApi?.onMessageRecorded === 'function') {
    unsubscribeMessageRecorded = channelApi.onMessageRecorded(() => scheduleMessageLiveReload())
  }
  if (typeof channelApi?.onMessageMediaUpdated === 'function') {
    unsubscribeMessageMediaUpdated = channelApi.onMessageMediaUpdated(() => scheduleMessageLiveReload())
  }
  // 【inc-329】附件投递活桥订阅 —— 台账入账(投递/重投) → 节流台账刷新(退订函数留待 onUnmounted)
  if (typeof channelApi?.onAttachRecorded === 'function') {
    unsubscribeAttachRecorded = channelApi.onAttachRecorded(() => scheduleAttachLedgerReload())
  }
  initialLoading.value = false
})

onUnmounted(() => {
  if (messageLiveReloadTimer) {
    clearTimeout(messageLiveReloadTimer)
    messageLiveReloadTimer = null
  }
  if (unsubscribeMessageRecorded) {
    unsubscribeMessageRecorded()
    unsubscribeMessageRecorded = null
  }
  if (unsubscribeMessageMediaUpdated) {
    unsubscribeMessageMediaUpdated()
    unsubscribeMessageMediaUpdated = null
  }
  if (attachLiveReloadTimer) {
    clearTimeout(attachLiveReloadTimer)
    attachLiveReloadTimer = null
  }
  if (unsubscribeAttachRecorded) {
    unsubscribeAttachRecorded()
    unsubscribeAttachRecorded = null
  }
})
</script>

<style lang="scss" scoped>
.im-management {
  padding: var(--content-padding);
  max-width: 1200px;
  margin: 0 auto;
}
/* v4.9 内嵌态：设置页已提供留白与滚动容器，这里去掉外层内边距与宽度限制 */
.im-management.is-embedded {
  padding: 0;
  max-width: none;
  margin: 0;
}
.page-header {
  margin-bottom: 16px;
}
/* 【inc-268】每会话覆盖编辑器(行级固定宽度, 输入不引起布局移位);
   【inc-273】话题列新增 + 对话框加宽 780px + 行允许换行(小窗兜底, 输入不引起布局移位纪律不变)。 */
.override-list {
  width: 100%;
}
.override-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.override-to {
  width: 150px;
  flex: none;
}
.override-topic {
  width: 120px;
  flex: none;
}
.override-policy {
  width: 96px;
  flex: none;
}
.override-num {
  width: 90px;
  flex: none;
}
.override-del {
  flex: none;
}
.override-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.config-header,
.status-summary,
.rules-header,
.permissions-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}
.config-meta,
.rules-meta {
  color: var(--fg-secondary);
  font-size: var(--font-size-callout);
}
.permissions-policy-tip {
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
}
.perm-dialog-tip {
  margin-top: 10px;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
}
.perm-import-mode {
  width: 100%;
  margin-top: 10px;
}
.channel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}
.channel-card {
  position: relative;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: 16px;
  transition: box-shadow var(--duration-base) var(--ease-standard);
  &:hover {
    box-shadow: var(--shadow-md);
  }
  &.is-disabled {
    opacity: 0.6;
  }
  &.is-error {
    border-color: var(--danger);
  }
  .card-status {
    position: absolute;
    top: 8px;
    right: 8px;
    font-size: var(--font-size-caption-2);
    &.on { color: var(--success); }
    &.off { color: var(--fg-tertiary); }
  }
  .card-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-lg);
    background: var(--accent-soft);
    color: var(--accent-base);
    margin-bottom: 8px;
  }
  .card-name {
    font-weight: 600;
    font-size: var(--font-size-body);
  }
  .card-kind {
    font-size: var(--font-size-caption-2);
    color: var(--fg-secondary);
    margin-bottom: 8px;
  }
  .card-summary {
    font-size: var(--font-size-caption-1);
    color: var(--fg-secondary);
    margin-bottom: 8px;
    .muted { color: var(--fg-quaternary); font-style: italic; }
  }
  .card-error {
    font-size: var(--font-size-caption-2);
    color: var(--danger);
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 8px;
  }
  .card-actions {
    display: flex;
    gap: 4px;
  }
}
.status-summary {
  :deep(.el-statistic) {
    background: var(--bg-elevated);
    padding: 12px 16px;
    border-radius: var(--radius-md);
    flex: 1;
  }
}

/* ===== 【v4.13】入站连通性面板 ===== */
.inbound-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
}
/* inc-239: 发送失败台账面板 —— 与入站连通性同族形态(监控/健康面) */
.attach-retry-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.deadletter-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
}
.deadletter-no-payload {
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
}
/* inc-240: 失败冷却态面板 —— 与入站连通性/死信面板同族形态(监控/健康面) */
.cooldown-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
}
/* inc-287: bot 线程所有权展示面面板 —— 与死信/冷却面板同族形态(监控/健康面) */
.ownership-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
}
.ownership-count {
  margin: 0 0 8px;
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
}
.cooldown-empty {
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}
.cooldown-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-base);
}
.cooldown-row-armed {
  /* EP 运行时变量 light 变体; 字面量为死 fallback, 按 inc-448 先例保留 (inc-453 复核) */
  border-color: var(--el-color-danger-light-5, #fcd3d3);
}
.cooldown-row-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cooldown-row-id {
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
}
.inbound-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 14px;

  h3 {
    margin: 0 0 4px;
    font-size: var(--font-size-body);
    font-weight: 600;
  }
}
.inbound-hint {
  margin: 0;
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
  color: var(--fg-secondary);
  max-width: 640px;
}
.inbound-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
}
.inbound-card {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);

  &.is-running {
    border-color: var(--success);
  }
  &.is-warn {
    border-color: var(--warning);
  }
  &.is-off {
    opacity: 0.6;
  }
}
.inbound-card-main {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.inbound-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--fg-secondary);
  flex-shrink: 0;

  .is-running & {
    background: var(--success);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 20%, transparent);
  }
  .is-warn & {
    background: var(--warning);
  }
}
.inbound-title {
  display: flex;
  flex-direction: column;
  min-width: 0;

  strong {
    font-size: var(--font-size-callout);
    font-weight: 600;
    color: var(--fg-primary);
  }
}
.inbound-mech {
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}
.inbound-card-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.inbound-msgs {
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}
.inbound-detail {
  margin: 0;
  font-size: var(--font-size-caption-2);
  line-height: 1.55;
  color: var(--fg-secondary);
}
.inbound-outbound {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-base);
  font-size: var(--font-size-caption-2);
  color: var(--fg-secondary);
}
.inbound-outbound-label {
  font-weight: 600;
}
.inbound-empty-tip {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  font-size: var(--font-size-caption-1);
  line-height: 1.6;
  color: var(--fg-secondary);
}
.status-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  h3 { margin: 0; font-size: var(--font-size-body); font-weight: 600; }
}
.message-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}
.message-pagination {
  margin-top: 16px;
  text-align: right;
}

/* P2-01 快速回复 */
.quick-reply-panel {
  margin-top: 20px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}
.quick-reply-panel h3 {
  margin: 0 0 12px;
  font-size: var(--font-size-body);
  font-weight: 600;
}
/* 【inc-294】消息反应操作面(与回执详情/快速回复面板同族形态) */
.reaction-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--radius-sm);

  h3 {
    margin: 0 0 8px;
    font-size: var(--font-size-body);
  }

  .reaction-target {
    margin-bottom: 8px;
    font-size: var(--font-size-callout);
    color: var(--el-text-color-secondary);
  }

  .reaction-presets {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }

  .reaction-custom-allowed {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }

  .reaction-custom-label {
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
  }

  .reaction-custom {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }

  .reaction-note {
    margin: 8px 0 0;
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
  }

  .reaction-audit {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }

  .reaction-audit-note {
    font-size: var(--font-size-caption-1);
    color: var(--el-text-color-secondary);
  }

  .reaction-audit-item {
    font-size: var(--font-size-callout);
    padding: 2px 8px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--radius-xs);
    cursor: default;
  }
}

/* inc-290: 出站回执展示面(回执列 + 回执详情, 与快速回复面板同族形态) */
.receipt-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.receipt-tag {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-family-mono);
}
.receipt-count-tag {
  flex-shrink: 0;
}
.receipt-none {
  color: var(--fg-secondary);
}
.receipt-detail-panel {
  margin-top: 20px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}
.receipt-detail-panel h3 {
  margin: 0 0 12px;
  font-size: var(--font-size-body);
  font-weight: 600;
}
.receipt-detail-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}
.receipt-id-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
}
.receipt-id-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--border-base);
}
.receipt-id-item:last-child {
  border-bottom: none;
}
.receipt-id-index {
  flex-shrink: 0;
  width: 28px;
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
}
.receipt-id-value {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-1);
  color: var(--fg-primary);
}
.receipt-detail-actions {
  display: flex;
  gap: 8px;
}
/* inc-323: 入站媒体展示面(内容列摘要 + chip 面板 + 预览图, 与回执面板同族形态) */
.media-summary-cell {
  color: var(--fg-secondary);
}
.inbound-media-panel {
  margin-top: 20px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}
.inbound-media-panel h3 {
  margin: 0 0 12px;
  font-size: var(--font-size-body);
  font-weight: 600;
}
.inbound-media-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.inbound-media-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  font-size: var(--font-size-callout);
}
.inbound-media-label {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inbound-media-state {
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
}
.media-preview-body {
  display: flex;
  justify-content: center;
}
.media-preview-image {
  max-width: 100%;
  max-height: 60vh;
  border-radius: var(--radius-sm);
}
.reply-target {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}
.reply-content {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.reply-templates {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
  align-items: center;
}
.reply-templates-label {
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  margin-right: 4px;
}
.reply-template-tag {
  cursor: pointer;
  user-select: none;
}
.reply-input {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.reply-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
/* inc-446D: :deep 覆盖 EP 选中行底色, !important 为必需 */
:deep(.message-row-selected) {
  background-color: var(--el-color-primary-light-9) !important;
}

</style>
