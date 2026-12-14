<template>
  <div class="im-management" :class="{ 'is-embedded': embedded }">
    <header v-if="!embedded" class="page-header">
      <h1>IM 管理</h1>
      <p class="subtitle">配置 / 监控 / 消息 / 规则 — 一站式管理所有 IM 通道</p>
    </header>

    <el-tabs v-model="activeTab" class="im-tabs">
      <!-- Tab 1: 配置面板(P0-01) -->
      <el-tab-pane label="通道配置" name="config">
        <div class="config-header">
          <el-button type="primary" @click="openAddDialog">
            <el-icon><Plus /></el-icon>添加通道
          </el-button>
          <span class="config-meta">共 {{ channels.length }} 个通道 · 已启用 {{ enabledCount }}</span>
        </div>

        <div v-if="initialLoading" class="channel-grid">
          <Skeleton v-for="i in 6" :key="`skel-${i}`" type="card" />
        </div>

        <!-- 视觉打磨: 空态给可操作主按钮, 不必让用户回到页首找入口 -->
        <EmptyState
          v-else-if="channels.length === 0"
          :icon="ChatDotRound"
          title="还没有配置任何 IM 通道"
          description="接入后即可在应用内收发消息"
        >
          <template #action>
            <el-button type="primary" @click="openAddDialog">
              <el-icon><Plus /></el-icon>添加通道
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
              {{ ch.enabled ? '● 在线' : '○ 离线' }}
            </div>
            <div class="card-icon">
              <el-icon :size="22"><component :is="channelIcon(ch.kind)" /></el-icon>
            </div>
            <div class="card-name">{{ ch.displayName }}</div>
            <div class="card-kind">{{ ch.kind }}</div>
            <div class="card-summary">
              <span :class="{ muted: !configSummary(ch) }">{{ configSummary(ch) || '未配置' }}</span>
            </div>
            <div v-if="ch.testError" class="card-error">
              <el-icon :size="14"><Warning /></el-icon> {{ ch.testError }}
            </div>
            <div class="card-actions">
              <el-button size="small" @click="openEditDialog(ch)">编辑</el-button>
              <el-button size="small" type="success" @click="handleTestChannel(ch)" :loading="testing === ch.kind">
                测试
              </el-button>
              <el-button size="small" type="danger" @click="handleDelete(ch)">删除</el-button>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- Tab 2: 状态仪表板(P0-02) -->
      <el-tab-pane label="状态仪表板" name="status">
        <!-- 【v4.13】入站连通性 —— 这一块回答的是「消息真的能收进来吗」，
             而不是「配置填完了吗」。两者是不同的问题，之前的页面只回答了后者。 -->
        <div class="inbound-panel">
          <div class="inbound-head">
            <div>
              <h3>入站连通性</h3>
              <p class="inbound-hint">
                只有这 4 个通道能在<strong>本机、无公网 IP、无域名、无证书</strong>的条件下真正收到消息。
                其余通道仅支持出站发送（官方要求公网 HTTP 回调，桌面环境物理上无法满足）。
              </p>
            </div>
            <el-button size="small" :loading="inboundLoading" @click="refreshInbound">
              刷新入站状态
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
                <span v-if="row.messages > 0" class="inbound-msgs">已收 {{ row.messages }} 条</span>
              </div>
              <p class="inbound-detail">{{ row.detail }}</p>
            </div>
          </div>
          <div class="inbound-outbound">
            <span class="inbound-outbound-label">仅出站：</span>
            <span>{{ outboundOnlyLabels }}</span>
          </div>
          <p v-if="!hasAnyInboundConfigured" class="inbound-empty-tip">
            还没有配置任何可入站通道。到「通道配置」页添加上述任一个即可在本机直接收消息，
            无需公网 IP、域名或证书。
          </p>
        </div>

        <!-- 【inc-240】失败冷却态可视化 —— openclaw channels-status-issues 退化可见纪律等价:
             冷却/连续失败数直接暴露, 不藏在「状态可能过期」后面; 倒计时本地 tick, 无轮询风暴。 -->
        <div class="cooldown-panel">
          <div class="inbound-head">
            <div>
              <h3>失败冷却</h3>
              <p class="inbound-hint">
                同一通道连续 3 次发送失败即臂冷却 60 秒（窗内 fail-fast 0 请求，防自动回复风暴猛敲坏通道）；
                期满放行一次探测发送 —— 成功清零，失败重臂冷却。未送达的失败回执会入追踪并跨重启可见。
              </p>
            </div>
            <el-button size="small" :loading="cooldownLoading" @click="refreshCooldown(true)">
              刷新冷却状态
            </el-button>
          </div>
          <div v-if="cooldownRows.length === 0" class="cooldown-empty">
            当前没有通道处于失败冷却，出站通道健康。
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
              回执未送达 · {{ row.noticeTraces.length }}
            </el-tag>
            <el-tag v-if="row.inCooldown" type="danger" size="small" disable-transitions>
              冷却中 · {{ cooldownRemainingSec(row) }}s 后探测
            </el-tag>
            <el-tag v-else type="warning" size="small" disable-transitions>
              连续失败 {{ row.consecutiveFailures }} 次
            </el-tag>
          </div>
        </div>

        <!-- 【inc-239】发送失败台账（dead letter）—— openclaw 死信可见性纪律等价：
             跨重启可见、部分投递块数可查、有载荷可重投；保留 24 小时自动裁剪。 -->
        <div class="deadletter-panel">
          <div class="inbound-head">
            <div>
              <h3>发送失败台账</h3>
              <p class="inbound-hint">
                最终发送失败与冷却拒绝的记录，保留 24 小时（openclaw 死信保留纪律等价）。
                带载荷的条目可按原目标原文本重投；无载荷（如冷却拒绝）不可重投。
                投递确定性为传输层判定：4xx 拒绝/连接未建立 = 确定未投递（可安全重投）；
                5xx/部分块已投递 = 可能已投递；平台业务错误 = 不确定（重投前会先请你确认，防重复）。
                调度终端标注消息停在调度链路的哪一段（inc-270 核算）：本端抑制/通道缺位/未派发 = 请求未到达平台；
                派发失败 = 平台侧确定失败；投递不明 = 可能已被平台处理（重投有重复风险）。旧记录无核算显示 —。
                确定未投递的条目会在 3 次以内自动重投（每分钟一轮，有界）；其余条目需手动重投。
              </p>
            </div>
            <el-button size="small" :loading="deadletterLoading" @click="refreshDeadLetters">
              刷新台账
            </el-button>
          </div>
          <el-table
            :data="deadLetters"
            stripe
            size="small"
            empty-text="暂无失败记录 —— 出站链路健康"
          >
            <el-table-column label="时间" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.ts) }}</template>
            </el-table-column>
            <el-table-column label="通道" prop="channelId" width="130" />
            <el-table-column label="错误" min-width="220" show-overflow-tooltip>
              <template #default="{ row }">
                <!-- 【inc-293】永久错误标记: 平台明确拒绝(会话不存在/bot 被拉黑等), 自动重投已弃, 转人工裁决 -->
                <el-tag v-if="row.permanentError" type="danger" size="small" disable-transitions>永久</el-tag>
                {{ row.error }}
              </template>
            </el-table-column>
            <el-table-column label="部分投递" width="90">
              <template #default="{ row }">
                <!-- 【inc-291】部分失败证据: 携带已投递块 id 的条目悬停可见(id 全集为重投/对账依据, 不新增列避免噪声) -->
                <span
                  v-if="row.partial"
                  :title="Array.isArray(row.sentChunkIds) && row.sentChunkIds.length ? '已投递块平台 id: ' + row.sentChunkIds.join(', ') : undefined"
                >{{ row.sentChunks }}/{{ row.totalChunks }} 块</span>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column label="尝试" prop="attempts" width="60" />
        <el-table-column label="投递确定性" width="110">
          <template #default="{ row }">
            <el-tag v-if="row.certainty === 'definitely-not-delivered'" type="success" size="small" disable-transitions>确定未投递</el-tag>
            <el-tag v-else-if="row.certainty === 'possibly-delivered'" type="warning" size="small" disable-transitions>可能已投递</el-tag>
            <el-tag v-else type="info" size="small" disable-transitions>不确定</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="调度终端" width="100">
          <template #default="{ row }">
            <el-tag v-if="describeDispatchTerminal(row.dispatch)" :type="describeDispatchTerminal(row.dispatch)!.type" size="small" disable-transitions>{{ describeDispatchTerminal(row.dispatch)!.label }}</el-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button
                  v-if="row.payload"
                  size="small"
                  type="warning"
                  plain
                  :loading="resendingId === row.id"
                  @click="handleResend(row.id, row.certainty, row)"
                >
                  重投
                </el-button>
                <span v-else class="deadletter-no-payload">无载荷</span>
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
              <h3>附件投递台账</h3>
              <p class="inbound-hint">
                回复附件指令([[attach:]] 标签)的投递结果记录, 有界保留最近 100 条(持久化, 跨重启可恢复)。
                根守卫丢弃 / 无上传面平台 / 上传失败均如实入账 —— 失败可见可解释, 不静默吞。
                失败附件可手动重投或窗内自动重试(默认 5 分钟, 可调); 重投需文件仍存在, 缺位诚实失败回报。
              </p>
            </div>
            <div class="attach-retry-controls">
              <span v-if="attachRetryStatus.length > 0" class="muted">
                自动重试中 {{ attachRetryStatus.length }} 项{{ attachRetryNextHint }}
              </span>
              <span class="muted">自动重试</span>
              <el-switch :model-value="attachAutoRetryEnabled" @change="handleAttachAutoRetryToggle" />
              <span class="muted">窗(分)</span>
              <el-input-number
                :model-value="attachRetryWindowMinutes"
                :min="1"
                :max="1440"
                size="small"
                controls-position="right"
                style="width: 110px"
                @change="handleAttachRetryWindowChange"
              />
              <span class="muted">初始(秒)</span>
              <el-input-number :model-value="attachRetryInitialSeconds" :min="1" :max="300" size="small" controls-position="right" style="width: 100px" @change="handleAttachRetryInitialChange" />
              <span class="muted">次数</span>
              <el-input-number :model-value="attachRetryMaxAttempts" :min="1" :max="50" size="small" controls-position="right" style="width: 100px" @change="handleAttachRetryAttemptsChange" />
              <el-button size="small" :loading="attachLedgerLoading" @click="refreshAttachLedger">
                刷新台账
              </el-button>
            </div>
          </div>
          <el-table
            :data="attachLedger"
            stripe
            size="small"
            empty-text="暂无附件投递记录 —— 模型回复尚未携带附件指令"
          >
            <el-table-column label="时间" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.atMs) }}</template>
            </el-table-column>
            <el-table-column label="通道" width="150">
              <template #default="{ row }">
                {{ row.channelId }}
                <!-- 【inc-328】重投尝试条目标记(sourceId 血缘可见) -->
                <el-tag v-if="row.sourceId" size="small" type="info" disable-transitions>重投</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="结果" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.outcomes.length > 0 && attachDeliveredCount(row) === row.outcomes.length" type="success" size="small" disable-transitions>全部投递</el-tag>
                <el-tag v-else-if="attachDeliveredCount(row) > 0" type="warning" size="small" disable-transitions>部分投递</el-tag>
                <el-tag v-else type="danger" size="small" disable-transitions>投递失败</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="附件路径与结果" min-width="300" show-overflow-tooltip>
              <template #default="{ row }">
                <div v-for="(o, i) in row.outcomes" :key="i">
                  <el-tag :type="o.ok ? 'success' : 'danger'" size="small" disable-transitions>{{ o.ok ? '已投递' : '失败' }}</el-tag>
                  {{ o.path }}<span v-if="!o.ok && o.error"> —— {{ o.error }}</span>
                </div>
                <div v-if="row.requestedCount > row.outcomes.length" class="muted">
                  另有 {{ row.requestedCount - row.outcomes.length }} 张超出单消息封顶未尝试
                </div>
              </template>
            </el-table-column>
            <!-- 【inc-328】重投操作列 —— 有失败附件才显示(openclaw dead-letter resubmit 等价) -->
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button
                  v-if="attachHasFailed(row)"
                  size="small"
                  type="warning"
                  plain
                  :loading="attachResubmittingId === row.id"
                  @click="handleResubmitAttach(row)"
                >
                  重投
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
              <h3>事件总线历史</h3>
              <p class="inbound-hint">
                进程内事件总线的近期事件(有界保留 100 条, 仅内存, 不跨重启持久)。附件投递入账、自动重试调度等事件均在此直接可见。
                载荷超限诚实截断并标记 —— 可见可解释, 不静默吞。
              </p>
            </div>
            <div class="attach-retry-controls">
              <span class="muted">主题</span>
              <el-select v-model="eventHistoryTopic" size="small" style="width: 260px">
                <el-option label="全部主题" value="" />
                <el-option v-for="t in eventHistoryTopics" :key="t" :label="t" :value="t">{{ t }}</el-option>
              </el-select>
              <span class="muted">{{ eventHistoryVisible.length }} 条</span>
              <el-button size="small" :loading="eventHistoryLoading" @click="refreshEventHistory">
                刷新事件
              </el-button>
            </div>
          </div>
          <el-table
            :data="eventHistoryVisible"
            stripe
            size="small"
            empty-text="暂无事件历史 —— 本次会话事件总线尚无发布"
          >
            <el-table-column label="时间" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.timestamp) }}</template>
            </el-table-column>
            <el-table-column label="主题" width="250">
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
            <el-table-column label="来源" width="160">
              <template #default="{ row }">
                <span v-if="row.source">{{ row.source }}</span>
                <span v-else class="deadletter-no-payload">—</span>
              </template>
            </el-table-column>
            <el-table-column label="载荷" min-width="300" show-overflow-tooltip>
              <template #default="{ row }">
                {{ formatEventPayload(row) }}
                <el-tag v-if="row.truncated" size="small" type="warning" disable-transitions>已截断</el-tag>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 【inc-287】bot 线程所有权展示面 —— openclaw thread participation 可见性纪律等价:
             所有权记录是 bot 线程提及策略的事实依据, 可见可解释(openclaw 该状态保持内部, 展示面为超出扩展)。 -->
        <div class="ownership-panel">
          <div class="inbound-head">
            <div>
              <h3>bot 线程所有权</h3>
              <p class="inbound-hint">
                bot 发送过消息的线程被记录为已拥有（跨重启持久, LRU 有界）。
                所有权态是 bot 线程提及策略的事实依据：通道开启 requireMentionInBotThreads 时，
                已拥有线程仅原生 @ 提及才响应。本面只读 —— 记录仅产生于真实出站发送。
              </p>
            </div>
            <el-button size="small" :loading="ownershipLoading" @click="refreshThreadOwnership(true)">
              刷新所有权记录
            </el-button>
          </div>
          <p v-if="ownershipTotal > 0" class="ownership-count">
            共 {{ ownershipTotal }} 条记录<span v-if="ownershipEntries.length < ownershipTotal">，显示最近 {{ ownershipEntries.length }} 条</span>
          </p>
          <el-table
            :data="ownershipEntries"
            stripe
            size="small"
            empty-text="暂无所有权记录 —— bot 尚未回复过线程消息"
          >
            <el-table-column label="记录时间" width="170">
              <template #default="{ row }">{{ formatLedgerTs(row.ownedAt) }}</template>
            </el-table-column>
            <el-table-column label="通道" prop="channelId" width="130" />
            <el-table-column label="会话" prop="conversationId" min-width="180" show-overflow-tooltip />
            <el-table-column label="线程" prop="threadId" min-width="180" show-overflow-tooltip />
          </el-table>
        </div>

        <div class="status-summary">
          <el-statistic title="在线" :value="statusSummary.online" />
          <el-statistic title="离线" :value="statusSummary.offline" />
          <el-statistic title="未启用" :value="statusSummary.disabled" />
          <el-statistic title="今日消息" :value="statusSummary.todayMessages" />
        </div>
        <div class="status-list">
          <div class="status-list-head">
            <h3>通道状态</h3>
            <el-button size="small" :loading="healthLoading" @click="refreshHealth">刷新健康检查</el-button>
          </div>
          <el-table :data="channels" stripe empty-text="暂无数据">
            <el-table-column label="通道" prop="displayName" />
            <el-table-column label="状态" width="100">
              <template #default="scope">
                <el-tag :type="scope.row.enabled ? 'success' : 'info'" size="small">
                  {{ scope.row.enabled ? '已启用' : '未启用' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="健康" width="140">
              <template #default="scope">
                <el-tag v-if="scope.row.healthy === true" type="success" size="small">健康</el-tag>
                <el-tag v-else-if="scope.row.healthy === false" type="danger" size="small">
                  {{ scope.row.healthError || '异常' }}
                </el-tag>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column label="最后测试" prop="lastTested" />
            <el-table-column label="更新于" prop="updatedAt" />
          </el-table>
        </div>
      </el-tab-pane>

      <!-- Tab 3: 消息查看器(P0-03) -->
      <el-tab-pane label="消息查看器" name="messages">
        <div class="message-filters">
          <el-select v-model="messageFilter.channel" placeholder="通道" clearable>
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
          <el-input v-model="messageFilter.keyword" placeholder="搜索关键词" clearable />
          <el-button @click="reloadMessages">刷新</el-button>
          <el-button @click="clearMessageSelection" :disabled="!selectedMessage">取消选择</el-button>
        </div>
        <el-table
          :data="filteredMessages"
          stripe
          max-height="500"
          @row-click="selectMessageForReply"
          :row-class-name="messageRowClass"
        >
          <el-table-column label="时间" prop="timestamp" width="180" />
          <el-table-column label="通道" prop="channel" width="120" />
          <el-table-column label="发送方" prop="sender" width="120" />
          <!-- inc-323: 内容列 —— 文本优先; 纯媒体消息显媒体摘要(事实驱动, 无文本无媒体 → 破折号诚实) -->
          <el-table-column label="内容" show-overflow-tooltip>
            <template #default="scope">
              <span v-if="scope.row.content">{{ scope.row.content }}</span>
              <span v-else-if="scope.row.mediaSummary" class="media-summary-cell">{{ scope.row.mediaSummary }}</span>
              <span v-else class="receipt-none">—</span>
            </template>
          </el-table-column>
          <el-table-column label="方向" width="80">
            <template #default="scope">
              <el-tag :type="scope.row.direction === 'in' ? 'success' : 'primary'" size="small">
                {{ scope.row.direction === 'in' ? '入站' : '出站' }}
              </el-tag>
            </template>
          </el-table-column>
          <!-- inc-290: 出站回执列 —— 平台 id 即投递确认信号(消息状态 UX), 全集见选中后的回执详情 -->
          <el-table-column label="回执" width="150">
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
          <h3>出站回执</h3>
          <div class="receipt-detail-meta">
            <el-tag size="small" type="success">{{ selectedMessage.channel }}</el-tag>
            <span class="receipt-detail-summary">共 {{ selectedMessage.receipt.chunkCount }} 块<template v-if="selectedMessage.receipt.multiPart">(多块投递)</template></span>
          </div>
          <ul class="receipt-id-list">
            <li v-for="(cid, idx) in selectedMessage.receipt.chunkIds" :key="cid" class="receipt-id-item">
              <span class="receipt-id-index">#{{ Number(idx) + 1 }}</span>
              <code class="receipt-id-value">{{ cid }}</code>
              <el-button size="small" text @click="copyReceiptId(cid)">复制</el-button>
            </li>
          </ul>
          <div class="receipt-detail-actions">
            <el-button size="small" @click="copyReceiptId(selectedMessage.receipt.primaryId)">复制主 id</el-button>
          </div>
        </div>

        <!-- inc-323: 入站媒体面板 —— 媒体事实可见(种类/标签/下载态); 图片有本地文件可内联预览 -->
        <div class="inbound-media-panel" v-if="selectedMessage && selectedMessage.mediaFacts && selectedMessage.mediaFacts.length > 0">
          <h3>入站媒体</h3>
          <div class="inbound-media-chips">
            <span v-for="(fact, idx) in selectedMessage.mediaFacts" :key="idx" class="inbound-media-chip">
              <el-tag size="small" :type="fact.canPreview ? 'primary' : 'info'">{{ mediaKindLabel(fact.kind) }}</el-tag>
              <span class="inbound-media-label" :title="fact.label">{{ fact.label }}</span>
              <span class="inbound-media-state">{{ fact.state }}</span>
              <el-button v-if="fact.canPreview" size="small" text :loading="mediaPreviewLoading" @click="openMediaPreview(fact.path || '')">预览</el-button>
            </span>
          </div>
        </div>

        <!-- 【inc-294】消息反应操作面(openclaw message action react 等价消费面) ——
             平台消息 id + 通道反应原语能力双备才显示(诚实显隐); 锚定选中消息的 providerMessageId -->
        <div class="reaction-panel" v-if="selectedMessage && canReactMessage(selectedMessage)">
          <h3>消息反应</h3>
          <div class="reaction-target">
            目标平台消息 <code class="receipt-id-value" :title="String(selectedMessage.message?.providerMessageId ?? '')">{{ shortReceiptId(String(selectedMessage.message?.providerMessageId ?? '')) }}</code>
          </div>
          <div class="reaction-presets">
            <el-button
              v-for="e in REACTION_PRESET_EMOJIS"
              :key="e"
              size="small"
              :loading="reactingKey === 'add:' + e"
              :disabled="isReactionDisallowed(e)"
              :title="isReactionDisallowed(e) ? '该会话不允许此反应' : undefined"
              @click="applyReaction(e, 'add')"
            >
{{ e }}
</el-button>
          </div>
          <!-- 【inc-296】会话允许的自定义表情(custom:<id> 标记, 契约 Channel.allowedReactions 注释同源) ——
               点击按原始 id 提交(Telegram reaction 纯数字判别为 custom_emoji_id) -->
          <div class="reaction-custom-allowed" v-if="allowedCustomReactions.length">
            <span class="reaction-custom-label">本会话自定义表情</span>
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
              placeholder="自定义 emoji 或 custom_emoji_id"
              size="small"
              style="width: 180px"
            />
            <el-button size="small" :loading="reactingKey === 'add:__custom'" @click="applyReaction(customReactionEmoji, 'add')">附加</el-button>
            <el-select v-model="removeReactionEmoji" placeholder="移除哪个" size="small" style="width: 110px">
              <el-option v-for="e in removeReactionOptions" :key="e" :label="e" :value="e" />
            </el-select>
            <el-button size="small" :loading="reactingKey === 'remove:' + removeReactionEmoji" @click="applyReaction(removeReactionEmoji, 'remove')">移除</el-button>
          </div>
          <p class="reaction-note">
            移除语义随平台原语: Discord 移除该 emoji 本 bot 的反应; Telegram 原语为整体清除本 bot 反应(平台差异如实)。
            纯数字输入按自定义表情 id 提交(Telegram 判别为 custom_emoji_id, inc-296)。
          </p>
          <!-- 【inc-299】反应审计留痕面(openclaw fetchReactionsDiscord/listReactionsFeishu 读取原语消费面) ——
               显式按钮触发(审计读取低频, 不自动打平台); 无读取原语通道诚实 supported=false -->
          <div class="reaction-audit">
            <el-button size="small" :loading="reactionAuditLoading" @click="loadMessageReactions">读取反应</el-button>
            <el-checkbox v-model="reactionAuditIncludeOperators" size="small">含操作者明细</el-checkbox>
            <el-button size="small" :loading="reactionRemoveOwnLoading" @click="removeOwnReactions">清除我的反应</el-button>
            <span v-if="reactionAuditNote" class="reaction-audit-note">{{ reactionAuditNote }}</span>
            <span v-for="(row, idx) in reactionAuditRows" :key="idx" class="reaction-audit-item" :title="reactionAuditTitle(row)">
              {{ row.emoji }} ×{{ row.count }}
            </span>
          </div>
        </div>

        <!-- 【inc-302】消息动作面(PROVIDER_WRITE 治理, openclaw edit/delete/pin 原语融合消费面) ——
             编辑 prompt 门禁 / 删除确认门禁(不可逆) / 置顶可逆直发 -->
        <div class="reaction-panel" v-if="selectedMessage && canMessageAction(selectedMessage)">
          <h3>消息动作</h3>
          <div class="reaction-presets">
            <el-button size="small" :loading="messageActionLoading === 'edit'" @click="editSelectedMessage">编辑内容</el-button>
            <el-button size="small" :loading="messageActionLoading === 'pin'" @click="togglePinnedMessage(true)">置顶</el-button>
            <el-button size="small" :loading="messageActionLoading === 'unpin'" @click="togglePinnedMessage(false)">取消置顶</el-button>
            <el-button size="small" type="danger" :loading="messageActionLoading === 'delete'" @click="deleteSelectedMessage">删除消息</el-button>
          </div>
          <p class="reaction-note">动作作用于平台侧已发消息; 删除不可逆需确认, 编辑经输入确认, 置顶可逆。</p>
          <!-- 【inc-306】置顶存量盘点面(openclaw listPins* 融合消费面) —— 显式按钮触发(盘点低频, 不自动打平台) -->
          <div class="reaction-audit">
            <el-button size="small" :loading="pinnedListLoading" @click="loadPinnedMessages">读取置顶清单</el-button>
            <span v-if="pinnedListNote" class="reaction-audit-note">{{ pinnedListNote }}</span>
            <span v-for="(row, idx) in pinnedListRows" :key="idx" class="reaction-audit-item" :title="pinnedListTitle(row)">
              {{ shortReceiptId(row.messageRef) }}
            </span>
          </div>
          <!-- 【inc-307】入站反应事件留痕(openclaw message_reaction 融合消费面) —— 显式触发; 进程内存台账 -->
          <div class="reaction-audit">
            <el-button size="small" :loading="reactionEventLoading" @click="loadReactionEvents">读取反应事件</el-button>
            <span v-if="reactionEventNote" class="reaction-audit-note">{{ reactionEventNote }}</span>
            <span v-for="(row, idx) in reactionEventRows" :key="idx" class="reaction-audit-item" :title="reactionEventTitle(row)">
              {{ reactionEventLabel(row) }}
            </span>
          </div>
          <!-- 【inc-316 → inc-317】入站置顶事件留痕(openclaw pin_added/pin_removed 融合消费面) —— 显式触发; 持久化快照台账 -->
          <div class="reaction-audit">
            <el-button size="small" :loading="pinEventLoading" @click="loadPinEvents">读取置顶事件</el-button>
            <span v-if="pinEventNote" class="reaction-audit-note">{{ pinEventNote }}</span>
            <span v-for="(row, idx) in pinEventRows" :key="idx" class="reaction-audit-item" :title="pinEventTitle(row)">
              {{ pinEventLabel(row) }}
            </span>
          </div>
        </div>

        <!-- 快速回复面板 (P2-01) -->
        <div class="quick-reply-panel" v-if="selectedMessage">
          <h3>快速回复</h3>
          <div class="reply-target">
            <el-tag size="small" type="info">{{ selectedMessage.channel }}</el-tag>
            <span class="reply-from">来自: <strong>{{ selectedMessage.sender }}</strong></span>
            <span class="reply-content">内容: {{ selectedMessage.content }}</span>
          </div>
          <div class="reply-templates">
            <span class="reply-templates-label">模板:</span>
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
              placeholder="输入回复内容,或点击上方模板"
            />
            <div class="reply-actions">
              <el-button @click="clearMessageSelection">取消</el-button>
              <el-button type="primary" :loading="replySending" :disabled="!replyText.trim()" @click="sendQuickReply">
                发送回复
              </el-button>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- Tab 4: 路由规则(P0-04) -->
      <el-tab-pane label="路由规则" name="rules">
        <div class="rules-header">
          <el-button type="primary" @click="openRuleDialog()">+ 新建规则</el-button>
          <span class="rules-meta">共 {{ routingRules.length }} 条规则</span>
        </div>
        <el-table :data="routingRules" stripe empty-text="暂无数据">
          <el-table-column label="优先级" prop="priority" width="80" sortable />
          <el-table-column label="触发词" prop="trigger" />
          <el-table-column label="目标通道" prop="targetChannel" width="120" />
          <el-table-column label="启用" width="80">
            <template #default="scope">
              <el-switch v-model="scope.row.enabled" @change="syncRule(scope.row)" />
            </template>
          </el-table-column>
          <el-table-column label="操作" width="180">
            <template #default="scope">
              <el-button size="small" @click="openRuleDialog(scope.row)">编辑</el-button>
              <el-button size="small" type="danger" @click="deleteRule(scope.row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- Tab 5: 入站授权(P0-05) -->
      <el-tab-pane label="入站授权" name="permissions">
        <div class="permissions-header">
          <el-button type="primary" @click="openPermissionDialog()">+ 授权发送者</el-button>
          <el-button @click="openExportDialog">导出权限</el-button>
          <el-button @click="openImportDialog">导入权限</el-button>
        </div>
        <div class="permissions-policy-tip">
          未授权的发送者会被拒绝。群聊按成员的真实用户 ID 判定，不按群 ID 放行。
        </div>
        <el-table :data="permissions" stripe empty-text="尚未授权任何发送者；未授权消息会被拒绝">
          <el-table-column label="发送者 ID" prop="subject" />
          <el-table-column label="通道" prop="scope" />
          <el-table-column label="操作" width="120">
            <template #default="scope">
              <el-button size="small" type="danger" @click="deletePermission(scope.row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- Tab 6: 公网回调中继 -->
      <el-tab-pane label="公网回调" name="webhook">
        <IMWebhookPanel :channels="channels" @changed="refreshInbound" />
      </el-tab-pane>
    </el-tabs>

    <!-- 添加 / 编辑通道 弹窗 -->
    <el-dialog v-model="dialogVisible" :title="editingChannel ? '编辑通道' : '添加通道'" width="780px">
      <el-form :model="formData" label-width="120px">
        <el-form-item label="平台类型" required>
          <el-select v-model="formData.kind" :disabled="!!editingChannel" placeholder="选择 IM 平台">
            <el-option v-for="opt in availableKinds" :key="opt.value" :label="opt.label" :value="opt.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="显示名称" required>
          <el-input v-model="formData.displayName" placeholder="例:产品群飞书 Bot" />
        </el-form-item>

        <!-- 飞书 / Lark 字段 -->
        <template v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'">
          <el-form-item label="App ID"><el-input v-model="formData.appId" placeholder="cli_xxx" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item v-if="formData.kind === 'im-lark'" label="API Base URL">
            <el-input v-model="formData.apiBaseUrl" placeholder="https://open.larksuite.com（可选）" />
          </el-form-item>
          <!-- inc-251：飞书/Lark 回调字段 —— 回调端点按 channelKind 读各自配置（inc-29 时 Lark 入站未接线故不展示；本轮 Lark 入站接线后两族各自展示） -->
          <template v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'">
            <el-form-item label="Verification Token"><el-input v-model="formData.callbackToken" type="password" show-password placeholder="与飞书/Lark 开放平台「事件与回调」的 Verification Token 一致" /></el-form-item>
            <el-form-item label="Encrypt Key"><el-input v-model="formData.callbackEncryptKey" type="password" show-password placeholder="明文模式可留空;加密模式与飞书/Lark 后台 Encrypt Key 一致" /></el-form-item>
            <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" placeholder="0 或空 = 每次启动自动分配" /></el-form-item>
          </template>
        </template>

        <!-- 钉钉字段：appKey / appSecret 已被通道按平台原名字段读取 -->
        <template v-if="formData.kind === 'im-dingtalk'">
          <el-form-item label="App Key"><el-input v-model="formData.appKey" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Webhook URL">
            <el-input v-model="formData.webhookUrl" placeholder="https://oapi.dingtalk.com/robot/send?access_token=xxx（可选）" />
          </el-form-item>
          <!-- inc-31：回调端点固定监听端口（0 或空 = 每次启动自动分配）；验签复用上方 App Secret -->
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" placeholder="0 或空 = 每次启动自动分配" /></el-form-item>
        </template>

        <!-- 企微字段：corpId / corpSecret / agentId / callbackToken / callbackEncodingAesKey 分别落盘、分别被读取 -->
        <template v-if="formData.kind === 'im-wechat-work'">
          <el-form-item label="Corp ID"><el-input v-model="formData.corpId" placeholder="wwxxx" /></el-form-item>
          <el-form-item label="Corp Secret"><el-input v-model="formData.corpSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Agent ID"><el-input v-model="formData.agentId" placeholder="1000002" /></el-form-item>
          <el-form-item label="Callback Token"><el-input v-model="formData.callbackToken" type="password" show-password placeholder="与厂商后台「接收消息服务器」配置一致" /></el-form-item>
          <el-form-item label="EncodingAESKey"><el-input v-model="formData.callbackEncodingAesKey" type="password" show-password placeholder="43 位" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" placeholder="0 或空 = 每次启动自动分配" /></el-form-item>
        </template>

        <!-- inc-33：微信公众号字段 —— 安全模式回调复用 callbackToken + callbackEncodingAesKey（inc-32 端点，与企微同一 WXBizMsgCrypt 机制） -->
        <template v-if="formData.kind === 'im-wechat'">
          <el-form-item label="App ID"><el-input v-model="formData.appId" placeholder="wx..." /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password /></el-form-item>
          <el-form-item label="Callback Token"><el-input v-model="formData.callbackToken" type="password" show-password placeholder="与厂商后台「接收消息服务器」配置一致" /></el-form-item>
          <el-form-item label="EncodingAESKey"><el-input v-model="formData.callbackEncodingAesKey" type="password" show-password placeholder="43 位" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" placeholder="0 或空 = 每次启动自动分配" /></el-form-item>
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
            <el-input v-model="formData.apiBaseUrl" placeholder="https://api.telegram.org（自托管 / 本机 mock 可填）" />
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
          <el-form-item label="Verify Token"><el-input v-model="formData.callbackToken" type="password" show-password placeholder="与 Meta 后台 Webhook 的 Verify Token 一致" /></el-form-item>
          <el-form-item label="App Secret"><el-input v-model="formData.appSecret" type="password" show-password placeholder="Meta App Secret(X-Hub-Signature-256 验签)" /></el-form-item>
          <el-form-item label="Callback Port"><el-input-number v-model="formData.callbackPort" :min="0" :max="65535" :controls="false" placeholder="0 或空 = 每次启动自动分配" /></el-form-item>
        </template>

        <!-- 【inc-248】群聊隐式提及(openclaw implicitMentions 等价) —— 仅在产出隐式提及证据的平台
             (Telegram/Discord/Slack)展示; reply_to_bot 三平台产出(inc-247), bot_thread_participant 仅 Slack 产出(inc-260 线程参与缓存),
             故暴露两开关(quotedBot 无证据平台不展示, 偏离如实声明)。开 = 允许(缺位亦允许, !== false
             语义), 关 = 禁用; 拨动才写显式布尔, 缺位不写 —— 与 openclaw「unset flags preserve defaults」一致。 -->
        <template v-if="formData.kind === 'im-telegram' || formData.kind === 'im-discord' || formData.kind === 'im-slack'">
          <el-form-item label="回复 bot 即确认">
            <el-switch
              :model-value="formData.implicitMentions?.replyToBot !== false"
              @update:model-value="setImplicitMention('replyToBot', $event)"
            />
            <span class="muted">群聊中用户回复 bot 发送的消息时, 视为隐式提及并 ack 消息(openclaw replyToBot 等价)</span>
          </el-form-item>
          <template v-if="formData.kind === 'im-slack'">
            <el-form-item label="线程参与即确认">
              <el-switch
                :model-value="formData.implicitMentions?.threadParticipation !== false"
                @update:model-value="setImplicitMention('threadParticipation', $event)"
              />
              <span class="muted">bot 参与过的 Slack 线程, 后续消息免 @提及即自动响应(openclaw bot_thread_participant 等价)</span>
            </el-form-item>
          </template>
        </template>

        <!-- 【inc-259】群聊提及门控(openclaw channels.<channel>.requireMention 等价) —— 全平台展示:
             群消息提及本 bot 才分派回复(GroupReplyPolicy 等价); 直聊永不门控; 平台无法检测提及
             时不静默(事实缺位 → 保持可响应)。缺位 = false(逐条回复既有行为)。 -->
        <el-form-item label="群聊提及门控">
          <el-switch
            :model-value="formData.requireMention === true"
            @update:model-value="setRequireMention($event)"
          />
          <span class="muted">开启后群消息仅在本 bot 被提及时才回复(直聊不受影响); 平台无法检测提及时保持逐条回复(inc-254 GroupReplyPolicy 等价)</span>
        </el-form-item>

        <!-- 【inc-274】bot 线程提及覆盖(openclaw requireMentionInBotThreads 三态等价) ——
             所有权事实 = 本地出站跟踪(本机在该线程发送过消息); 要求提及 = 仅显式提及有效
             (隐式提及失效); 免提及 = 无需提及即回复; 跟随 = 通道级提及门控。 -->
        <el-form-item label="bot 线程提及">
          <el-select
            :model-value="formData.requireMentionInBotThreads === true ? 'require' : formData.requireMentionInBotThreads === false ? 'off' : ''"
            @update:model-value="setRequireMentionInBotThreads($event)"
          >
            <el-option label="跟随通道门控" value="" />
            <el-option label="要求提及(隐式失效)" value="require" />
            <el-option label="免提及" value="off" />
          </el-select>
          <span class="muted">本机发送过消息的线程: 要求提及 = 仅显式提及时回复; 免提及 = 无需提及即回复; 跟随 = 通道级提及门控(openclaw requireMentionInBotThreads 等价)</span>
        </el-form-item>
        <!-- 【inc-275】每群提及策略覆盖(openclaw groups.<chatId>.requireMention 等价) ——
             级联 = 每群覆盖 > 通道级门控; '*' = 通配作用于未单配的群。
             【inc-276】双维度行: 提及门控 + bot 线程三态(字段级不串扰)。 -->
        <el-form-item label="每群提及策略">
          <div class="override-list">
            <div v-for="(row, idx) in groupMentionRows" :key="row.id" class="override-row">
              <el-input
                v-model="row.to"
                class="override-to"
                placeholder="会话 ID, * = 全部群"
                maxlength="200"
                @update:model-value="syncGroupMentionRows"
              />
              <el-select v-model="row.policy" class="override-policy" @update:model-value="syncGroupMentionRows">
                <el-option label="跟随通道门控" value="" />
                <el-option label="要求提及" value="require" />
                <el-option label="免提及" value="off" />
              </el-select>
              <!-- 【inc-276】bot 线程维度三态(openclaw requireMentionInBotThreads 群条目继承等价) -->
              <el-select v-model="row.botThread" class="override-policy" @update:model-value="syncGroupMentionRows">
                <el-option label="bot 线程: 跟随" value="" />
                <el-option label="bot 线程: 要求提及" value="require" />
                <el-option label="bot 线程: 免提及" value="off" />
              </el-select>
              <el-button class="override-del" :icon="Delete" circle size="small" title="删除此覆盖" @click="removeGroupMentionRow(idx)" />
            </div>
            <div class="override-actions">
              <el-button size="small" :icon="Plus" @click="addGroupMentionRow">添加覆盖</el-button>
              <span class="muted">每群覆盖优先于通道级门控; '*' = 通配; 群键匹配大小写不敏感(精确 > 大小写不敏感 > 通配); 要求提及 = 通道门控关闭时该群仍启用门控; bot 线程维度 = 每群三态覆盖(openclaw groups 每群覆盖等价)</span>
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
          <el-form-item label="回复引用">
            <el-select
              :model-value="formData.replyToMode ?? 'all'"
              @update:model-value="setReplyToMode($event)"
            >
              <el-option label="正常携带(回复参照/线程)" value="all" />
              <el-option label="仅首个回复线程化(first)" value="first" />
              <el-option label="批量线程化(batched)" value="batched" />
              <el-option label="顶层发送(剥离回复参照)" value="off" />
            </el-select>
            <span class="muted">回复是否携带平台原生参照/线程(openclaw replyToMode 等价; off 不影响 ack/typing; first/batched = 单次语义, 每事件单回复等价正常携带)</span>
          </el-form-item>
          <el-form-item label="私聊引用覆盖">
            <el-select
              :model-value="formData.replyToModeByChatType?.direct ?? ''"
              @update:model-value="setReplyToModeByChatType('direct', $event)"
            >
              <el-option label="跟随通道级(缺位)" value="" />
              <el-option label="正常携带" value="all" />
              <el-option label="仅首个回复线程化(first)" value="first" />
              <el-option label="批量线程化(batched)" value="batched" />
              <el-option label="顶层发送" value="off" />
            </el-select>
            <span class="muted">覆盖优先于通道级(openclaw replyToModeByChatType 等价; 跟随 = 缺位不写)</span>
          </el-form-item>
          <el-form-item label="群聊引用覆盖">
            <el-select
              :model-value="formData.replyToModeByChatType?.group ?? ''"
              @update:model-value="setReplyToModeByChatType('group', $event)"
            >
              <el-option label="跟随通道级(缺位)" value="" />
              <el-option label="正常携带" value="all" />
              <el-option label="仅首个回复线程化(first)" value="first" />
              <el-option label="批量线程化(batched)" value="batched" />
              <el-option label="顶层发送" value="off" />
            </el-select>
            <span class="muted">群聊回复引用策略独立覆盖(如: 群聊顶层发送, 私聊正常携带)</span>
          </el-form-item>
        </template>

        <!-- 【inc-261】发送失败治理(每通道可配) —— 全平台展示: 连续失败阈值与冷却时长入配置面,
             缺省 3 次 / 60 秒(ChannelSendGuard 缺省等价); 空 = 不写(跟随缺省, openclaw
             circuitBreakerCooldownMs 有界配置纪律等价)。冷却窗内发送 fail-fast 防风暴猛敲坏通道。 -->
        <el-form-item label="失败冷却阈值">
          <el-input-number
            :model-value="formData.sendGovernance?.failureThreshold"
            :min="1"
            :max="100"
            :controls="false"
            placeholder="默认 3"
            @update:model-value="setSendGovernance('failureThreshold', $event)"
          />
          <span class="muted">连续发送失败达此次数后进入冷却(fail-fast 防风暴; 缺省 3 次)</span>
        </el-form-item>
        <el-form-item label="冷却时长(秒)">
          <el-input-number
            :model-value="formData.sendGovernance?.cooldownMs !== undefined ? formData.sendGovernance.cooldownMs / 1000 : undefined"
            :min="0"
            :max="3600"
            :controls="false"
            placeholder="默认 60"
            @update:model-value="setSendGovernance('cooldownSeconds', $event)"
          />
          <span class="muted">冷却窗内直接拒绝发送(0 = 不冷却; 缺省 60 秒)</span>
        </el-form-item>
        <!-- 【inc-263】失败通知治理(每通道可配) —— 生成/发送失败回执的去重 + 冷却 + 阈值
             (openclaw sent-thread-cache failure-notice 族 + telegram-error-policy 冷却族 +
             failure-alerts after 阈值族三族融合)。缺省 always / 3600 秒 / 1 次; 空 = 不写(跟随缺省)。
             silent 仅不发用户可见回执, reply:failed 事件照常发布(可观测性不丢)。 -->
        <el-form-item label="失败通知策略">
          <el-select
            :model-value="formData.failureNoticeGovernance?.policy ?? ''"
            @update:model-value="setFailureNoticeGovernance('policy', $event)"
          >
            <el-option label="跟随缺省(照常通知)" value="" />
            <el-option label="去重通知(always)" value="always" />
            <el-option label="窗内一次(once)" value="once" />
            <el-option label="静默(silent)" value="silent" />
          </el-select>
          <span class="muted">同一失败窗内只通知一次; silent 仍发布事件仅不发回执</span>
        </el-form-item>
        <el-form-item label="通知冷却(秒)">
          <el-input-number
            :model-value="formData.failureNoticeGovernance?.cooldownMs !== undefined ? formData.failureNoticeGovernance.cooldownMs / 1000 : undefined"
            :min="0"
            :max="604800"
            :controls="false"
            placeholder="默认 3600"
            @update:model-value="setFailureNoticeGovernance('cooldownSeconds', $event)"
          />
          <span class="muted">同一失败静默窗 = max(24 小时, 本值) —— 至多每 24 小时提醒一次(openclaw 等价, 0 = 仅地板); 缺省 3600 秒, 上限 604800</span>
        </el-form-item>
        <el-form-item label="失败阈值">
          <el-input-number
            :model-value="formData.failureNoticeGovernance?.afterFailures"
            :min="1"
            :max="100"
            :controls="false"
            placeholder="默认 1"
            @update:model-value="setFailureNoticeGovernance('afterFailures', $event)"
          />
          <span class="muted">连续失败达此次数才通知(openclaw after 等价; 缺省 1 = 即通知)</span>
        </el-form-item>

        <!-- 【inc-268】每会话失败通知覆盖(openclaw telegram groups 精确/"*" 层级纪律等价) ——
             级联 = 精确会话键 > "*" 通配 > 通道级 > 缺省; 空会话 ID = 不写(跟随上级级联)。
             【inc-273】话题行编辑: 话题 ID 非空的行写入该会话条目的 topics 子表
             (openclaw telegram topics 字段合并纪律等价, threadId 命中时话题字段优先)。 -->
        <el-form-item label="每会话覆盖">
          <div class="override-list">
            <div v-for="(row, idx) in overrideRows" :key="row.id" class="override-row">
              <el-input
                v-model="row.to"
                class="override-to"
                placeholder="会话 ID,* = 全部"
                maxlength="200"
                @update:model-value="syncOverrideRows"
              />
              <el-input
                v-model="row.topic"
                class="override-topic"
                placeholder="话题 ID, 空 = 会话级"
                maxlength="200"
                @update:model-value="syncOverrideRows"
              />
              <el-select v-model="row.policy" class="override-policy" @update:model-value="syncOverrideRows">
                <el-option label="跟随" value="" />
                <el-option label="always" value="always" />
                <el-option label="once" value="once" />
                <el-option label="silent" value="silent" />
              </el-select>
              <el-input-number
                v-model="row.cooldownSeconds"
                class="override-num"
                :min="0"
                :max="604800"
                :controls="false"
                placeholder="冷却 3600"
                @update:model-value="syncOverrideRows"
              />
              <el-input-number
                v-model="row.afterFailures"
                class="override-num"
                :min="1"
                :max="100"
                :controls="false"
                placeholder="阈值 1"
                @update:model-value="syncOverrideRows"
              />
              <el-button class="override-del" :icon="Delete" circle size="small" title="删除此覆盖" @click="removeOverrideRow(idx)" />
            </div>
            <div class="override-actions">
              <el-button size="small" :icon="Plus" @click="addOverrideRow">添加覆盖</el-button>
              <span class="muted">会话/话题覆盖优先于通道级策略; '*' = 通配回落; 话题 ID 非空 = 话题级行(openclaw topics 字段合并等价, 线程消息优先命中话题字段)</span>
            </div>
          </div>
        </el-form-item>

        <!-- 【inc-327】附件投递允许根 —— 回复附件指令仅可投递允许根内文件(根守卫防注入外发);
             入站媒体根恒在列; 仅有上传面平台消费, 其余平台诚实跳过(UI 诚实显隐)。 -->
        <el-form-item v-if="ATTACH_UPLOAD_KINDS.includes(formData.kind)" label="附件允许根">
          <el-input
            :model-value="attachRootsText"
            type="textarea"
            :rows="3"
            placeholder="每行一个绝对路径(可选; 入站媒体根恒在列, 无需重复填写)"
            @update:model-value="syncAttachRoots"
          />
          <span class="muted">仅飞书/Lark/Telegram/Discord/钉钉/企业微信/Slack 有附件上传面; 空 = 仅入站媒体根</span>
        </el-form-item>

        <!-- 【inc-335】通道级附件自动重试三态 —— 缺位 = 跟随全局开关; 强制启用/强制停用显式覆盖。 -->
        <el-form-item v-if="ATTACH_UPLOAD_KINDS.includes(formData.kind)" label="附件自动重试">
          <el-select :model-value="attachAutoRetryMode" style="width: 220px" @update:model-value="syncAttachAutoRetryMode">
            <el-option label="跟随全局开关" value="" />
            <el-option label="强制启用" value="on" />
            <el-option label="强制停用" value="off" />
          </el-select>
          <span class="muted">本通道覆盖台账面板的全局开关; 跟随全局 = 不写显式值</span>
        </el-form-item>

        <!-- 【inc-339】语音气泡(audioAsVoice, openclaw 等价): 非原生 Opus 音频经本地 ffmpeg 转语音气泡;
             失败/ffmpeg 缺位诚实降级文件发送。原生 ogg/opus 恒走语音气泡, 无需门控。 -->
        <el-form-item
          v-if="formData.kind === 'im-feishu' || formData.kind === 'im-lark'"
          label="语音气泡"
        >
          <el-switch v-model="formData.audioAsVoice" />
          <span class="muted">开启后非 Opus 音频(mp3/wav/m4a 等)经本地 ffmpeg 转语音气泡; 失败降级文件发送; 原生 ogg/opus 恒走语音气泡</span>
        </el-form-item>

        <el-form-item label="启用">
          <el-switch v-model="formData.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button @click="handleTestInDialog" :loading="testing === formData.kind">测试连接</el-button>
        <el-button type="primary" @click="handleSave" :loading="saving">保存</el-button>
      </template>
    </el-dialog>

    <!-- 路由规则 弹窗 -->
    <el-dialog v-model="ruleDialogVisible" :title="editingRule ? '编辑规则' : '新建规则'" width="500px">
      <el-form :model="ruleForm" label-width="100px">
        <el-form-item label="优先级"><el-input-number v-model="ruleForm.priority" :min="1" :max="100" /></el-form-item>
        <el-form-item label="触发词"><el-input v-model="ruleForm.trigger" placeholder="如:日程|schedule" /></el-form-item>
        <el-form-item label="目标通道">
          <el-select v-model="ruleForm.targetChannel">
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
        </el-form-item>
        <el-form-item label="目标接收者"><el-input v-model="ruleForm.targetUserId" placeholder="userId / chatId" /></el-form-item>
        <el-form-item label="启用"><el-switch v-model="ruleForm.enabled" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="ruleDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="handleSaveRule">保存</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权 弹窗 -->
    <el-dialog v-model="permissionDialogVisible" title="添加入站授权" width="500px">
      <el-form :model="permissionForm" label-width="100px">
        <el-form-item label="发送者 ID">
          <el-input v-model="permissionForm.subject" placeholder="平台真实用户 ID，不是昵称" />
        </el-form-item>
        <el-form-item label="适用通道">
          <el-select v-model="permissionForm.scope" multiple>
            <el-option v-for="ch in channels" :key="ch.kind" :label="ch.displayName" :value="ch.kind" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="permissionDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="handleSavePermission">保存</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权导出 弹窗(inc-176 激活 permission:export):应用内预览 + 剪贴板复制。
         无文件写入 IPC,任意路径落盘属安全敏感面,不做落盘(与任务执行历史导出同口径)。 -->
    <el-dialog v-model="exportDialogVisible" title="导出入站授权" width="560px">
      <el-input v-model="exportJson" type="textarea" :rows="12" readonly />
      <div v-if="exportJson === '{}'" class="perm-dialog-tip">当前没有任何授权记录，导出内容为空对象 {}。</div>
      <template #footer>
        <el-button @click="exportDialogVisible = false">关闭</el-button>
        <el-button type="primary" @click="copyExportJson">复制到剪贴板</el-button>
      </template>
    </el-dialog>

    <!-- 入站授权导入 弹窗(inc-176 激活 permission:import):粘贴 JSON + 模式选择 + 确认门。
         导入即授权(白名单发送者获得入站许可),确认门先行;覆盖模式明示破坏性。 -->
    <el-dialog v-model="importDialogVisible" title="导入入站授权" width="560px">
      <el-input v-model="importJson" type="textarea" :rows="10" placeholder="粘贴权限 JSON 内容" />
      <div class="perm-dialog-tip">格式示例：{ "im-feishu": ["user1", "user2"] } —— 键为通道类型，值为发送者真实用户 ID 数组。</div>
      <el-select v-model="importMode" class="perm-import-mode">
        <el-option label="合并导入(追加到现有白名单)" value="merge" />
        <el-option label="覆盖导入(清空现有白名单后导入)" value="replace" />
      </el-select>
      <div class="perm-dialog-tip">导入即授权:白名单中的发送者将获得向智能体发消息的权限，请确认 JSON 来源可信。</div>
      <template #footer>
        <el-button @click="importDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="handleImportPermissions">导入</el-button>
      </template>
    </el-dialog>

    <!-- 【inc-323】入站媒体内联预览 —— dataUrl img(主进程根守卫读取; 5MB 内联上限) -->
    <el-dialog v-model="mediaPreviewVisible" title="入站媒体预览" width="560px">
      <div class="media-preview-body">
        <img v-if="mediaPreviewUrl" :src="mediaPreviewUrl" alt="入站媒体预览" class="media-preview-image" />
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

// 11 个支持的平台 + 元信息
const ALL_KINDS: Array<{ value: string; label: string; icon: string }> = [
  { value: 'im-feishu', label: '飞书 / Lark', icon: 'ChatDotRound' },
  { value: 'im-dingtalk', label: '钉钉', icon: 'Promotion' },
  { value: 'im-wechat-work', label: '企业微信', icon: 'OfficeBuilding' },
  { value: 'im-wechat', label: '微信公众号', icon: 'ChatDotRound' },
  { value: 'im-qq', label: 'QQ 机器人', icon: 'ChatDotRound' },
  { value: 'im-telegram', label: 'Telegram', icon: 'Promotion' },
  { value: 'im-slack', label: 'Slack', icon: 'ChatDotRound' },
  { value: 'im-discord', label: 'Discord', icon: 'ChatDotRound' },
  { value: 'im-whatsapp', label: 'WhatsApp', icon: 'ChatDotRound' },
  { value: 'im-lark', label: 'Lark(海外飞书)', icon: 'Connection' },
  { value: 'im-rocket', label: 'Rocket.Chat', icon: 'Promotion' },
]

const availableKinds = computed(() => {
  const used = new Set(channels.value.map((c) => c.kind))
  return ALL_KINDS.filter((k) => !used.has(k.value) || (editingChannel.value && k.value === editingChannel.value.kind))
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
const QUICK_REPLY_TEMPLATES = [
  '好的,稍等',
  '已完成',
  '需要更多信息,请补充',
  '已收到,谢谢',
  '已转交相关同事处理',
  '抱歉,这个问题我帮不了',
]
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
    ElMessage.success('已复制平台消息 id')
  } catch {
    ElMessage.error('复制失败')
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
  if (row.pinnedBy) parts.push('置顶者 ' + row.pinnedBy)
  if (row.pinnedAtMs !== undefined) parts.push(new Date(row.pinnedAtMs).toLocaleString())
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
  if (row.operatorId) parts.push('操作者 ' + row.operatorId)
  if (row.atMs !== undefined) parts.push(new Date(row.atMs).toLocaleString())
  if (row.added.length) parts.push('新增 ' + row.added.join(' '))
  if (row.removed.length) parts.push('移除 ' + row.removed.join(' '))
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
      reactionEventNote.value = reactionEventRows.value.length ? '' : '该会话暂无反应事件(诚实空集)'
    } else if (res?.success) {
      reactionEventNote.value = '该通道无入站反应事件流'
    } else {
      reactionEventNote.value = '读取失败: ' + (res?.error ?? '未知错误')
    }
  } catch (err) {
    reactionEventNote.value = '读取失败: ' + String(err)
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
  const parts = [row.messageRef, row.action === 'pinned' ? '置顶' : '取消置顶']
  if (row.operatorId) parts.push('操作者 ' + row.operatorId)
  if (row.itemType) parts.push('类型 ' + row.itemType)
  if (row.atMs !== undefined) parts.push(new Date(row.atMs).toLocaleString())
  return parts.join(' | ')
}

function pinEventLabel(row: PinEventRow): string {
  const mark = row.action === 'pinned' ? '+置顶' : '-取消置顶'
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
      pinEventNote.value = pinEventRows.value.length ? '' : '该会话暂无置顶事件(诚实空集)'
    } else if (res?.success) {
      pinEventNote.value = '该通道无入站置顶事件流'
    } else {
      pinEventNote.value = '读取失败: ' + (res?.error ?? '未知错误')
    }
  } catch (err) {
    pinEventNote.value = '读取失败: ' + String(err)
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
      pinnedListNote.value = pinnedListRows.value.length ? '' : '平台侧无置顶(诚实空集)'
    } else if (res?.success) {
      pinnedListNote.value = '该通道无置顶枚举原语'
    } else {
      pinnedListNote.value = '读取失败: ' + (res?.error ?? '未知错误')
    }
  } catch (err) {
    pinnedListNote.value = '读取失败: ' + String(err)
  } finally {
    pinnedListLoading.value = false
  }
}
const reactionAuditNote = ref('')
const reactionAuditRows = ref<ReactionAuditRow[]>([])

/** 审计项 title: 操作者可回报时展示明细(飞书 operator), 否则反馈存量概述 */
function reactionAuditTitle(row: ReactionAuditRow): string {
  if (!row.operators || row.operators.length === 0) return row.emoji + ' ×' + String(row.count)
  return row.operators.map((o) => o.kind + ':' + (o.name || o.id || '未知')).join(', ')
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
    ElMessage.warning('该消息无平台 id, 无法读取反应')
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
      reactionAuditNote.value = reactionAuditRows.value.length ? '' : '平台侧无反应(诚实空集)'
    } else if (res?.success) {
      reactionAuditNote.value = '该通道无反应读取原语'
    } else {
      reactionAuditNote.value = '读取失败: ' + (res?.error ?? '未知错误')
    }
  } catch (err) {
    reactionAuditNote.value = '读取失败: ' + String(err)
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
    ElMessage.warning('该消息无平台 id, 无法执行动作')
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
      ElMessage.success(action === 'delete' ? '消息已删除' : action === 'edit' ? '内容已编辑' : action === 'pin' ? '已置顶' : '已取消置顶')
      if (action === 'delete') clearMessageSelection()
    } else if (res?.success) {
      ElMessage.info('该通道无此消息动作原语')
    } else {
      ElMessage.error('动作失败: ' + (res?.error ?? '未知错误'))
    }
  } catch (err) {
    ElMessage.error('动作失败: ' + String(err))
  } finally {
    messageActionLoading.value = ''
  }
}

async function editSelectedMessage(): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  let text = ''
  try {
    const r = await ElMessageBox.prompt('输入替换内容(平台侧编辑消息文本)', '编辑消息', {
      inputType: 'textarea',
      inputValue: String(row.message?.text ?? row.content ?? ''),
      inputValidator: (v: string) => (v && v.trim() ? true : '内容不能为空'),
    })
    text = r.value
  } catch {
    return
  }
  await runMessageAction('edit', text)
}

async function deleteSelectedMessage(): Promise<void> {
  try {
    await ElMessageBox.confirm('删除该平台侧消息? 此操作不可撤销。', '确认', { type: 'warning' })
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
    ElMessage.warning('该消息无平台 id, 无法清除反应')
    return
  }
  try {
    await ElMessageBox.confirm('清除本 bot 在该消息上的全部反应? 此操作不可撤销。', '确认', { type: 'warning' })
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
      ElMessage.success(removed.length ? '已清除 ' + String(removed.length) + ' 个反应' : '本 bot 无反应(诚实空集)')
      clearReactionAudit()
    } else if (res?.success) {
      ElMessage.info('该通道无移除全部反应原语(Telegram 平台原语为整体清除, 请用移除按钮)')
    } else {
      ElMessage.error('清除失败: ' + (res?.error ?? '未知错误'))
    }
  } catch (err) {
    ElMessage.error('清除失败: ' + String(err))
  } finally {
    reactionRemoveOwnLoading.value = false
  }
}

async function applyReaction(emoji: string, action: 'add' | 'remove'): Promise<void> {
  const row = selectedMessage.value
  if (!row) return
  const platformId = row.message?.providerMessageId
  if (typeof platformId !== 'string' || !platformId) {
    ElMessage.warning('该消息无平台 id, 无法反应')
    return
  }
  const e = (emoji || '').trim()
  if (!e || Array.from(e).length > 64) {
    ElMessage.warning('emoji 无效(1-64 码点)')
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
      ElMessage.success(action === 'remove' ? '已移除反应 ' + e : '已附加反应 ' + e)
    } else {
      ElMessage.error('反应失败: ' + (res?.error ?? '未知错误'))
    }
  } catch (err) {
    ElMessage.error('反应失败: ' + String(err))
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
      ElMessage.success('已发送回复')
      clearMessageSelection()
    } else {
      ElMessage.error('发送失败: ' + (r?.error || '未知错误'))
    }
  } catch (e) {
    ElMessage.error('发送失败: ' + String(e))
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
const INBOUND_CAPABLE: Array<{ kind: string; label: string; mechanism: string }> = [
  { kind: 'im-telegram', label: 'Telegram', mechanism: 'getUpdates 长轮询' },
  { kind: 'im-discord', label: 'Discord', mechanism: 'Gateway WebSocket' },
  { kind: 'im-slack', label: 'Slack', mechanism: 'Socket Mode' },
  { kind: 'im-rocket', label: 'Rocket.Chat', mechanism: 'REST 轮询' },
  { kind: 'im-qq', label: 'QQ 机器人', mechanism: 'Gateway WebSocket' },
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
    (k) => ALL_KINDS.find((x) => x.value === k)?.label || k,
  )
  return labels.length > 0 ? labels.join('、') : '（未配置其它通道）'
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
  cap: { kind: string; label: string; mechanism: string },
  st: InboundStatusEntry | undefined,
  enabled: boolean,
) {
  const running = st?.running === true
  const messages = st?.messages ?? 0
  // inc-25/inc-26：回调端点在监听时如实展示回调地址；端口来源（固定 / 每次启动分配）如实标注
  const cb = st?.callback
  const urlHint =
    cb?.running === true
      ? ` 回调地址：http://${cb.host}:${cb.port}${cb.path}（${cb.portSource === 'configured' ? '固定端口' : '端口每次启动分配'}；已收 ${cb.accepted} / 拒 ${cb.rejected}）。`
      : ''
  if (running) {
    return {
      ...cap,
      stateClass: 'is-running',
      tagType: 'success' as const,
      stateText: '入站运行中',
      messages,
      detail:
        (messages > 0 ? `已收到 ${messages} 条消息，链路可用。` : '循环正在运行，尚未收到消息。') + urlHint,
    }
  }
  if (!enabled) {
    return {
      ...cap,
      stateClass: 'is-off',
      tagType: 'info' as const,
      stateText: '未启用',
      messages: 0,
      detail: '通道已关闭，入站循环未启动。',
    }
  }
  return {
    ...cap,
    stateClass: 'is-warn',
    tagType: 'warning' as const,
    stateText: '已启用但未运行',
    messages: 0,
    detail:
      '配置为启用但入站循环没有在跑 —— 通常意味着缺少凭据、凭据无效，或启动时连接失败。请查看日志。',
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
        { kind: 'im-wechat-work', label: '企业微信', mechanism: '厂商回调（需公网暴露）' },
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
        { kind: 'im-feishu', label: '飞书', mechanism: '厂商回调（需公网暴露）' },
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
        { kind: 'im-lark', label: 'Lark', mechanism: '厂商回调（需公网暴露）' },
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
        { kind: 'im-dingtalk', label: '钉钉', mechanism: '厂商回调（需公网暴露）' },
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
        { kind: 'im-wechat', label: '微信公众号', mechanism: '厂商回调（需公网暴露）' },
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
        { kind: 'im-whatsapp', label: 'WhatsApp', mechanism: '厂商回调（需公网暴露）' },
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
    ElMessage.error('读取入站状态失败：' + String(e))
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
    ElMessage.error('读取附件投递台账失败：' + String(e))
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
    ElMessage.error('读取事件历史失败: ' + String(e))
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
      return preview + ' …(截断 ' + String(typeof cut === 'number' ? cut : 0) + ' 字符)'
    }
    if ((p as { note?: unknown }).note === 'unserializable') return '[不可序列化载荷]'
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
      '重投将重新上传失败附件的本地文件(根守卫重新校验; 文件已删除将如实失败回报)。重投尝试会入台账(血缘可查)。确定继续?',
      '重投确认',
      { confirmButtonText: '继续重投', cancelButtonText: '取消', type: 'warning' },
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
      if (data.kind === 'resubmitted') ElMessage.success('附件已重投(' + okCount + ' 张已投递)')
      else if (data.kind === 'upload-partial') ElMessage.warning('重投部分成功(' + okCount + '/' + (data.outcomes?.length ?? 0) + ' 张已投递)')
      else if (data.kind === 'upload-failed') ElMessage.error('重投失败: ' + (data.outcomes?.[0]?.error ?? '未知错误'))
      else if (data.kind === 'not-found') ElMessage.warning('条目已不存在(可能已被有界台账裁剪), 已刷新台账')
      else if (data.kind === 'nothing-to-resubmit') ElMessage.info('该条目无失败附件, 无需重投')
      else if (data.kind === 'no-upload-surface') ElMessage.warning('该通道无附件上传面, 无法重投')
      else ElMessage.error('重投失败: ' + (res?.error ?? '未知错误'))
    } else {
      ElMessage.error('重投失败: ' + (res?.error ?? '未知错误'))
    }
    await refreshAttachLedger()
  } catch (e) {
    ElMessage.error('重投失败: ' + String(e))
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
    .filter((t: unknown): t is number => typeof t === 'number')
  if (times.length === 0) return ''
  return '，下次 ' + new Date(Math.min(...times)).toLocaleTimeString()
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
    ElMessage.success('附件自动重试' + label + '已保存(' + next + ')')
  } catch (e) {
    ElMessage.error('保存' + label + '失败：' + String(e))
  }
}

/** 【inc-334】初始延迟变更(1..300 整数秒, 越界归一 2) */
async function handleAttachRetryInitialChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300 ? value : 2
  attachRetryInitialSeconds.value = next
  await persistAttachRetryConfig('attachRetryInitialSeconds', next, '初始延迟')
}

/** 【inc-334】尝试上限变更(1..50 整数次, 越界归一 5) */
async function handleAttachRetryAttemptsChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 50 ? value : 5
  attachRetryMaxAttempts.value = next
  await persistAttachRetryConfig('attachRetryMaxAttempts', next, '尝试上限')
}

/** 【inc-333】窗长变更 —— 持久化到 ConfigStore(越界归一 5, 与主进程同语义; 下次排期即生效) */
async function handleAttachRetryWindowChange(value: unknown): Promise<void> {
  const next = typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440 ? value : 5
  attachRetryWindowMinutes.value = next
  try {
    await window.electronAPI.config.set('attachRetryWindowMinutes', next)
    ElMessage.success('附件自动重试窗已保存(' + next + ' 分钟)')
  } catch (e) {
    ElMessage.error('保存重试窗失败：' + String(e))
  }
}

/** 【inc-332】开关切换 —— 持久化到 ConfigStore(主进程缺位/非 false = 启用) */
async function handleAttachAutoRetryToggle(value: unknown): Promise<void> {
  const next = value === true
  attachAutoRetryEnabled.value = next
  try {
    await window.electronAPI.config.set('attachAutoRetryEnabled', next)
    ElMessage.success(next ? '已启用附件自动重试(失败附件 5 分钟窗内自动重投)' : '已停用附件自动重试(失败附件仅可手动重投)')
  } catch (e) {
    ElMessage.error('保存自动重试开关失败：' + String(e))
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
    ElMessage.error('读取发送失败台账失败：' + String(e))
    deadLetters.value = []
  } finally {
    deadletterLoading.value = false
  }
}

async function handleResend(id: string, certainty?: string, ledgerRow?: { partial?: boolean; sentChunks?: number; permanentError?: boolean }): Promise<void> {
  // 【inc-292】逐块断点续投提示 —— 部分投递证据条目: 重投跳过已投递前缀块(不重复投递), 确认框如实说明。
  const resumeNote = ledgerRow?.partial && typeof ledgerRow.sentChunks === 'number' && ledgerRow.sentChunks > 0
    ? `上次已投递前 ${ledgerRow.sentChunks} 块, 重投将跳过它们只发送剩余块。`
    : ''
  // 【inc-293】永久失败警示 —— 平台明确拒绝的条目即使确定未投递也先确认(重投大概率再次失败, 人工裁决)。
  const permanentNote = ledgerRow?.permanentError === true
    ? '平台已明确拒绝本次发送（永久失败：会话不存在/bot 被拉黑等），重投大概率再次失败。'
    : ''
  // inc-241: 重投重复风险分级确认 —— 确定未投递直接重投; 可能已投递/不确定先确认(防重复消息)。
  // 旧版快照记录无确定性判定(缺位)按不确定对待 —— 风险未知时保守。
  // 【inc-293】永久失败条目一律先确认(平台明确拒绝, 人工裁决优先)。
  if (certainty !== 'definitely-not-delivered' || ledgerRow?.permanentError === true) {
    try {
      await ElMessageBox.confirm(
        certainty === 'possibly-delivered'
          ? '上次失败可能已部分或全部投递，重投可能造成重复消息。' + permanentNote + resumeNote + '确定继续重投？'
          : '上次失败无法确定是否已投递（平台业务错误暂无码级证据），重投可能造成重复消息。' + permanentNote + resumeNote + '确定继续重投？',
        '重投确认',
        { confirmButtonText: '继续重投', cancelButtonText: '取消', type: 'warning' },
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
          ? '对账证明原消息已投递（平台存在同身份重复投递，请人工核对），已从台账移除，无需重投'
          : '对账证明原消息已投递，已从台账移除，无需重投')
      } else if (typeof data?.resumedChunks === 'number' && data.resumedChunks > 0) {
        // 【inc-292】断点续投成功: 如实回报跳过块数(前 N 块已投递未重复)
        ElMessage.success(`已从第 ${data.resumedChunks} 块断点续投（前 ${data.resumedChunks} 块已投递未重复），条目已移出台账`)
      } else {
        ElMessage.success('已按原目标原文本重投')
      }
    } else if (data?.kind === 'not-found') {
      ElMessage.warning('条目已不存在（可能已被保留龄裁剪），已刷新台账')
    } else if (data?.kind === 'unrecoverable') {
      ElMessage.warning('该条目无保留载荷，无法重投')
    } else {
      ElMessage.error('重投失败：' + (res?.error ?? '未知错误'))
    }
    await refreshDeadLetters()
  } catch (e) {
    ElMessage.error('重投失败：' + String(e))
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
      if (manual) ElMessage.error('读取线程所有权记录失败：' + (res?.error ?? '未知错误'))
    }
  } catch (e) {
    ownershipEntries.value = []
    ownershipTotal.value = 0
    if (manual) ElMessage.error('读取线程所有权记录失败：' + String(e))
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
    .map((t: any) => t.error + '(' + Math.max(1, Math.round((Date.now() - t.atMs) / 60000)) + '分钟前)')
    .join('; ')
}

async function refreshCooldown(manual = false): Promise<void> {
  cooldownLoading.value = true
  try {
    const res = await window.electronAPI.channel.sendGuardState()
    guardStates.value = res?.success && Array.isArray(res.data) ? res.data : []
  } catch (e) {
    if (manual) ElMessage.error('读取失败冷却状态失败：' + String(e))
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
        lastTested: new Date().toLocaleString(),
        // 【inc-294】实例 id 与反应原语能力随健康检查合并(消息反应面板显隐与锚定依据)
        instanceId: h.id,
        canReact: h.canReact === true,
      }
    })
  } catch (e) {
    ElMessage.error('健康检查失败:' + String(e))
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
  return ALL_KINDS.find((k) => k.value === kind)?.icon ?? 'Connection'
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
      displayName: ALL_KINDS.find((k) => k.value === (c.channelKind || c.kind))?.label || c.channelKind,
      enabled: c.enabled ?? false,
      config: c,
      updatedAt: c.updatedAt ? new Date(c.updatedAt).toLocaleString() : '—',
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
    ElMessage.warning('请填写平台类型和显示名称')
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
      ElMessage.success('保存成功')
      dialogVisible.value = false
      await loadChannels()
    } else {
      ElMessage.error(result?.error || '保存失败')
    }
  } catch (e) {
    ElMessage.error('保存失败:' + String(e))
  } finally {
    saving.value = false
  }
}

async function handleTestInDialog(): Promise<void> {
  if (!formData.kind) {
    ElMessage.warning('请先选择平台')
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
      ElMessage.success('连接成功:' + (result.message || result.data?.message || ''))
    } else {
      ElMessage.error('连接失败:' + (result.message || result.error || result.data?.message || ''))
    }
  } catch (e) {
    ElMessage.error('连接失败:' + String(e))
  } finally {
    testing.value = null
  }
}

async function handleTestChannel(ch: ChannelInfo): Promise<void> {
  testing.value = ch.kind
  try {
    const result = await (window as any).electronAPI.channelConfig.test({ platform: ch.kind, config: ch.config || {} })
    ch.testError = result?.success ? undefined : (result?.message || result?.error || 'unknown')
    ch.lastTested = new Date().toLocaleString()
  } catch (e) {
    ch.testError = String(e)
  } finally {
    testing.value = null
  }
}

async function handleDelete(ch: ChannelInfo): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除通道"${ch.displayName}"?`, '确认', { type: 'warning' })
  } catch {
    return
  }
  // 真删除：IMConfigStore.remove + 热重载，不再是把 enabled 置 false 的假操作
  const result = await (window as any).electronAPI.channelConfig.delete({ platform: ch.kind })
  if (result?.success) {
    ElMessage.success('已删除')
  } else {
    ElMessage.error('删除失败:' + (result?.error || '未知错误'))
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
    ElMessage.warning('触发词和目标通道必填')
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
  ElMessage.success('规则已保存')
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
    ElMessage.warning('发送者 ID 必填')
    return
  }
  const scopes: string[] = permissionForm.scope || []
  if (scopes.length === 0) {
    ElMessage.warning('请至少选择一个适用通道')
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
        throw new Error(result.error || '授权失败')
      }
    }
    await loadPermissions()
    permissionDialogVisible.value = false
    ElMessage.success('入站授权已添加')
  } catch (e) {
    ElMessage.error('权限添加失败:' + String(e))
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
    ElMessage.error('权限删除失败:' + String(e))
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
    ElMessage.warning('当前环境不支持权限导出')
    return
  }
  try {
    const result = await (window as any).electronAPI.channel.permissionExport()
    if (result?.success) {
      exportJson.value = result.data || '{}'
      exportDialogVisible.value = true
    } else {
      ElMessage.error('导出失败: ' + (result?.error || '未知错误'))
    }
  } catch (e) {
    ElMessage.error('导出失败:' + String(e))
  }
}

async function copyExportJson(): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    ElMessage.error('复制失败:当前环境不支持剪贴板,请手动全选复制')
    return
  }
  try {
    await navigator.clipboard.writeText(exportJson.value)
    ElMessage.success('已复制到剪贴板')
  } catch (e) {
    ElMessage.error('复制失败:' + String(e))
  }
}

function openImportDialog(): void {
  if (typeof (window as any).electronAPI?.channel?.permissionImport !== 'function') {
    ElMessage.warning('当前环境不支持权限导入')
    return
  }
  importJson.value = ''
  importMode.value = 'merge'
  importDialogVisible.value = true
}

async function handleImportPermissions(): Promise<void> {
  const json = importJson.value.trim()
  if (!json) {
    ElMessage.warning('请粘贴权限 JSON 内容')
    return
  }
  const mode = importMode.value
  const modeLabel = mode === 'replace'
    ? '覆盖导入会先清空现有全部授权，再写入导入内容'
    : '合并导入会把导入内容追加到现有白名单'
  try {
    await ElMessageBox.confirm(`${modeLabel}。导入即授权，请确认 JSON 来源可信。`, '确认导入入站授权', {
      confirmButtonText: '确认导入',
      cancelButtonText: '取消',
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
      ElMessage.success(`导入完成:新增 ${imported} 条,跳过 ${skipped} 条`)
      importDialogVisible.value = false
      await loadPermissions()
    } else {
      ElMessage.error('导入失败: ' + (result?.error || '未知错误'))
    }
  } catch (e) {
    ElMessage.error('导入失败:' + String(e))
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
        timestamp: new Date(m.ts || Date.now()).toLocaleString(),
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
      ElMessage.warning('无法预览: ' + String(result?.error || '媒体不可用'))
    }
  } catch (e) {
    ElMessage.warning('无法预览: ' + String(e))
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
  padding: var(--content-padding, 16px);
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
  color: var(--text-secondary, #999);
  font-size: 13px;
}
.permissions-policy-tip {
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning-base, #e6a23c) 35%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning-base, #e6a23c) 8%, transparent);
  color: var(--text-secondary, #666);
  font-size: 12px;
  line-height: 1.6;
}
.perm-dialog-tip {
  margin-top: 10px;
  color: var(--text-secondary, #666);
  font-size: 12px;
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
  background: var(--card-bg, #fff);
  border: 1px solid var(--border-color, #e4e7ed);
  border-radius: 8px;
  padding: 16px;
  transition: box-shadow 0.2s;
  &:hover {
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.1);
  }
  &.is-disabled {
    opacity: 0.6;
  }
  &.is-error {
    border-color: #f56c6c;
  }
  .card-status {
    position: absolute;
    top: 8px;
    right: 8px;
    font-size: 11px;
    &.on { color: #67c23a; }
    &.off { color: #909399; }
  }
  .card-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent-base);
    margin-bottom: 8px;
  }
  .card-name {
    font-weight: 600;
    font-size: 15px;
  }
  .card-kind {
    font-size: 11px;
    color: var(--text-secondary, #999);
    margin-bottom: 8px;
  }
  .card-summary {
    font-size: 12px;
    color: var(--text-secondary, #666);
    margin-bottom: 8px;
    .muted { color: #c0c4cc; font-style: italic; }
  }
  .card-error {
    font-size: 11px;
    color: #f56c6c;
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
    background: var(--card-bg, #f8f9fa);
    padding: 12px 16px;
    border-radius: 8px;
    flex: 1;
  }
}

/* ===== 【v4.13】入站连通性面板 ===== */
.inbound-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: 10px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--border-color, #e4e7ed);
}
/* inc-239: 发送失败台账面板 —— 与入站连通性同族形态(监控/健康面) */
.attach-retry-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.deadletter-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: 10px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--border-color, #e4e7ed);
}
.deadletter-no-payload {
  font-size: 12px;
  color: var(--text-secondary, #999);
}
/* inc-240: 失败冷却态面板 —— 与入站连通性/死信面板同族形态(监控/健康面) */
.cooldown-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: 10px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--border-color, #e4e7ed);
}
/* inc-287: bot 线程所有权展示面面板 —— 与死信/冷却面板同族形态(监控/健康面) */
.ownership-panel {
  margin-bottom: 20px;
  padding: 16px;
  border-radius: 10px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--border-color, #e4e7ed);
}
.ownership-count {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--text-secondary, #999);
}
.cooldown-empty {
  font-size: 13px;
  color: var(--text-secondary, #999);
}
.cooldown-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color, #e4e7ed);
}
.cooldown-row-armed {
  border-color: var(--el-color-danger-light-5, #fcd3d3);
}
.cooldown-row-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cooldown-row-id {
  font-size: 12px;
  color: var(--text-secondary, #999);
}
.inbound-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;

  h3 {
    margin: 0 0 4px;
    font-size: 15px;
    font-weight: 600;
  }
}
.inbound-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary, #999);
  max-width: 640px;
}
.inbound-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
}
.inbound-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color, #e4e7ed);
  background: var(--bg-secondary, #fafafa);

  &.is-running {
    border-color: var(--success-base, #67c23a);
  }
  &.is-warn {
    border-color: var(--warning-base, #e6a23c);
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
  background: var(--text-secondary, #bbb);
  flex-shrink: 0;

  .is-running & {
    background: var(--success-base, #67c23a);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--success-base, #67c23a) 20%, transparent);
  }
  .is-warn & {
    background: var(--warning-base, #e6a23c);
  }
}
.inbound-title {
  display: flex;
  flex-direction: column;
  min-width: 0;

  strong {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary, #303133);
  }
}
.inbound-mech {
  font-size: 11px;
  color: var(--text-secondary, #999);
}
.inbound-card-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.inbound-msgs {
  font-size: 11px;
  color: var(--text-secondary, #999);
}
.inbound-detail {
  margin: 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-secondary, #999);
}
.inbound-outbound {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-color, #e4e7ed);
  font-size: 11px;
  color: var(--text-secondary, #999);
}
.inbound-outbound-label {
  font-weight: 600;
}
.inbound-empty-tip {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--accent-soft, rgba(64, 158, 255, 0.08));
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary, #666);
}
.status-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  h3 { margin: 0; font-size: 15px; font-weight: 600; }
}
.message-filters {
  display: flex;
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
  background: var(--card-bg, #f8f9fa);
  border: 1px solid var(--border-color, #ebeef5);
  border-radius: 8px;
}
.quick-reply-panel h3 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 600;
}
/* 【inc-294】消息反应操作面(与回执详情/快速回复面板同族形态) */
.reaction-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--el-border-color-light, #ebeef5);
  border-radius: 6px;

  h3 {
    margin: 0 0 8px;
    font-size: 14px;
  }

  .reaction-target {
    margin-bottom: 8px;
    font-size: 13px;
    color: var(--el-text-color-secondary, #909399);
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
    font-size: 12px;
    color: var(--el-text-color-secondary, #909399);
  }

  .reaction-custom {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }

  .reaction-note {
    margin: 8px 0 0;
    font-size: 12px;
    color: var(--el-text-color-secondary, #909399);
  }

  .reaction-audit {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }

  .reaction-audit-note {
    font-size: 12px;
    color: var(--el-text-color-secondary, #909399);
  }

  .reaction-audit-item {
    font-size: 13px;
    padding: 2px 8px;
    border: 1px solid var(--el-border-color-light, #ebeef5);
    border-radius: 4px;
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
  font-family: var(--font-mono, ui-monospace, monospace);
}
.receipt-count-tag {
  flex-shrink: 0;
}
.receipt-none {
  color: var(--text-secondary, #c0c4cc);
}
.receipt-detail-panel {
  margin-top: 20px;
  padding: 16px;
  background: var(--card-bg, #f8f9fa);
  border: 1px solid var(--border-color, #ebeef5);
  border-radius: 8px;
}
.receipt-detail-panel h3 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 600;
}
.receipt-detail-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--text-secondary, #666);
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
  border-bottom: 1px dashed var(--border-color, #ebeef5);
}
.receipt-id-item:last-child {
  border-bottom: none;
}
.receipt-id-index {
  flex-shrink: 0;
  width: 28px;
  font-size: 12px;
  color: var(--text-secondary, #999);
}
.receipt-id-value {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 12px;
  color: var(--text-primary, #303133);
}
.receipt-detail-actions {
  display: flex;
  gap: 8px;
}
/* inc-323: 入站媒体展示面(内容列摘要 + chip 面板 + 预览图, 与回执面板同族形态) */
.media-summary-cell {
  color: var(--text-secondary, #909399);
}
.inbound-media-panel {
  margin-top: 20px;
  padding: 16px;
  background: var(--card-bg, #f8f9fa);
  border: 1px solid var(--border-color, #ebeef5);
  border-radius: 8px;
}
.inbound-media-panel h3 {
  margin: 0 0 12px;
  font-size: 15px;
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
  border: 1px solid var(--border-color, #ebeef5);
  border-radius: 6px;
  background: var(--bg-color, #fff);
  font-size: 13px;
}
.inbound-media-label {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inbound-media-state {
  font-size: 12px;
  color: var(--text-secondary, #999);
}
.media-preview-body {
  display: flex;
  justify-content: center;
}
.media-preview-image {
  max-width: 100%;
  max-height: 60vh;
  border-radius: 6px;
}
.reply-target {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--text-secondary, #666);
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
  font-size: 12px;
  color: var(--text-secondary, #999);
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
:deep(.message-row-selected) {
  background-color: var(--el-color-primary-light-9, rgba(124, 141, 181, 0.18)) !important;
}

</style>
