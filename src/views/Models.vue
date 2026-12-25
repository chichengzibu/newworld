<template>
  <div class="models-page">
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">{{ t('models.title') }}</h1>
        <span class="provider-count">{{ t('models.providerCount', { enabled: modelsStore.enabledCount, total: modelsStore.totalCount }) }}</span>
      </div>
      <div class="page-header-right">
        <!-- 【设计审计 #P1-5】面包屑已移除: 60px 图标栏已表达位置, 页头只留主操作 -->
        <el-button type="primary" @click="handleAddProvider">
          <el-icon><Plus /></el-icon>
          {{ t('models.addProvider') }}
        </el-button>
      </div>
    </div>

    <!-- inc-461: 降级环境横幅 —— Web 预览模型 IPC 缺失, 动作守卫显式提示, 不再静默无操作或假成功 -->
    <div v-if="!modelsStore.apiAvailable" class="models-degraded">
      {{ t('models.apiUnavailable') }}
    </div>

    <div class="models-content" v-loading="modelsStore.loading">
      <EmptyState
        v-if="modelsStore.providers.length === 0"
        :icon="Cpu"
        :title="t('models.noProviders')"
      >
        <template #action>
          <el-button type="primary" @click="handleAddProvider">{{ t('models.addProvider') }}</el-button>
        </template>
      </EmptyState>

      <div v-else class="provider-grid">
        <div
          v-for="provider in modelsStore.providers"
          :key="provider.id"
          class="provider-card"
          :class="['shape-' + getProviderShape(provider.type), { enabled: provider.enabled, disabled: !provider.enabled }]"
        >
          <div class="provider-header">
            <div class="provider-info">
              <span class="provider-icon">
                <el-icon :size="18"><component :is="getProviderIcon(provider.type, provider.name)" /></el-icon>
              </span>
              <div class="provider-title">
                <span class="provider-name">{{ provider.name }}</span>
                <span class="provider-type">{{ getProviderTypeName(provider.type, provider.name) }}</span>
              </div>
            </div>
            <el-switch
              :model-value="provider.enabled"
              @change="(val: boolean) => handleToggle(provider.id, val)"
              :loading="isToggling(provider.id)"
            />
          </div>

          <div class="provider-body">
            <div class="connection-status">
              <el-tag
                :type="provider.enabled ? 'success' : 'info'"
                size="small"
                effect="plain"
              >
                {{ provider.enabled ? t('models.enabled') : t('models.disabled') }}
              </el-tag>
              <span class="model-count">{{ t('models.modelsCount', { count: provider.models.length }) }}</span>
            </div>

            <div class="models-tag-cloud" v-if="provider.models && provider.models.length > 0">
              <el-tag
                v-for="model in provider.models.slice(0, 8)"
                :key="model.id"
                size="small"
                effect="plain"
                type="info"
              >
                {{ model.name }}
                <span class="model-cap-tag" v-if="model.capabilities.length > 0">
                  [{{ model.capabilities[0] }}]
                </span>
              </el-tag>
              <span class="more-models-tip" v-if="provider.models.length > 8">
                {{ t('models.moreModels', { count: provider.models.length - 8 }) }}
              </span>
            </div>
            <div v-else class="no-models">
              <span>{{ provider.type === 'volc_ark' ? t('models.noModelsVolc') : t('models.noModels') }}</span>
            </div>
          </div>

          <!-- 【inc-422】5 个等权文字按钮收敛为 4 个高频图标动作 + 更多菜单;
               删除等破坏性操作收入菜单, 每页唯一实心主按钮在右上。 -->
          <div class="provider-actions">
            <el-tooltip :content="t('models.testConnection')" placement="top">
              <button
                type="button"
                class="iconbtn"
                :disabled="modelsStore.isTesting(provider.id)"
                @click="handleTest(provider.id)"
              >
                <el-icon><Connection /></el-icon>
              </button>
            </el-tooltip>
            <el-tooltip :content="t('models.manageModels')" placement="top">
              <button type="button" class="iconbtn" @click="handleManageModels(provider)">
                <el-icon><SetUp /></el-icon>
              </button>
            </el-tooltip>
            <el-tooltip v-if="!isVolcEngineProvider(provider)" :content="t('models.fetchModels')" placement="top">
              <button type="button" class="iconbtn" @click="handleFetchModels(provider.id)">
                <el-icon><Download /></el-icon>
              </button>
            </el-tooltip>
            <el-tooltip :content="t('common.edit')" placement="top">
              <button type="button" class="iconbtn" @click="handleEdit(provider)">
                <el-icon><EditPen /></el-icon>
              </button>
            </el-tooltip>
            <span class="actions-spacer"></span>
            <el-dropdown
              trigger="click"
              @command="(cmd: string) => { if (cmd === 'delete') handleDelete(provider.id, provider.name); }"
            >
              <button type="button" class="iconbtn" aria-label="provider-more-actions">
                <el-icon><MoreFilled /></el-icon>
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="delete" class="provider-delete-item">
                    {{ t('common.delete') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
      </div>
      <!-- 【inc-474】模型进阶配置:视觉模型 + 入站语音转写 + 本地 CLI 转写(自设置页模型页签迁入,模型管理唯一入口) -->
      <div class="models-advanced">
      <!-- v4.14 视觉模型配置：screen / 浏览器截图理解用；走通用 config IPC -->
      <div class="vision-config">
        <div class="vision-config__head">{{ t('models.visionTitle') }}</div>
        <div class="vision-config__desc">{{ t('models.visionDesc') }}</div>
        <div class="vision-config__row">
          <el-select v-model="visionProvider" :placeholder="t('models.visionProvider')" style="width: 200px">
            <el-option :label="t('models.visionProviderNone')" value="" />
            <el-option v-for="p in visionProviderOptions" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
          <el-input v-model="visionModel" :placeholder="t('models.visionModelPlaceholder')" style="width: 260px" />
          <el-button @click="saveVisionSettings">{{ t('common.save') }}</el-button>
        </div>
      </div>

      <!-- inc-343 入站语音转写配置：OpenAI 兼容转写面；走通用 config IPC -->
      <div class="vision-config">
        <div class="vision-config__head">{{ t('models.audioTitle') }}</div>
        <div class="vision-config__desc">{{ t('models.audioDesc') }}</div>
        <div class="vision-config__row">
          <el-select v-model="audioProvider" :placeholder="t('models.audioProvider')" style="width: 200px">
            <el-option :label="t('models.audioProviderNone')" value="" />
            <el-option v-for="p in audioProviderOptions" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
          <el-input v-model="audioModel" :placeholder="t('models.audioModelPlaceholder')" style="width: 260px" />
        </div>
        <!-- inc-382 转写限制用户可配置面: 时长(秒) / 大小(MB) / 字数; 空或 0 = 默认上限 -->
        <div class="vision-config__row">
          <span class="vision-config__field">
            <span>{{ t('models.audioMaxDuration') }}</span>
            <el-input-number v-model="audioMaxDurationSeconds" :min="0" :step="60" :controls="false" style="width: 180px" />
          </span>
          <span class="vision-config__field">
            <span>{{ t('models.audioMaxBytes') }}</span>
            <el-input-number v-model="audioMaxBytesMb" :min="0" :step="5" :controls="false" style="width: 160px" />
          </span>
          <span class="vision-config__field">
            <span>{{ t('models.audioMaxChars') }}</span>
            <el-input-number v-model="audioMaxChars" :min="0" :step="100" :controls="false" style="width: 160px" />
          </span>
        </div>
        <!-- inc-383 provider 面预归一: 关闭 = 原样直传; wav/mp3 = ffmpeg 预归一后上传 -->
        <div class="vision-config__row">
          <span>{{ t('models.audioNormalizeFormat') }}</span>
          <el-select v-model="audioProviderNormalizeFormat" style="width: 220px">
            <el-option :label="t('models.audioNormalizeOff')" value="" />
            <el-option :label="t('models.audioNormalizeWav')" value="wav" />
            <el-option :label="t('models.audioNormalizeMp3')" value="mp3" />
          </el-select>
        </div>
        <!-- inc-386 长语音分块上传: 超限音频 ffmpeg 分段逐段转写(缺省启用; off = 旧拒绝行为) -->
        <div class="vision-config__row">
          <span>{{ t('models.audioChunkedUpload') }}</span>
          <el-select v-model="audioProviderChunkedUpload" style="width: 220px">
            <el-option :label="t('models.audioChunkedAuto')" value="auto" />
            <el-option :label="t('models.audioChunkedOff')" value="off" />
          </el-select>
        </div>
        <div class="vision-config__desc">{{ t('models.audioChunkedHint') }}</div>
        <!-- inc-387 VAD 静音感知分段: 分块段边界落静音中点(缺省启用, 失败回退固定切分) -->
        <div class="vision-config__row">
          <span>{{ t('models.audioSegmentMode') }}</span>
          <el-select v-model="audioProviderSegmentMode" style="width: 220px">
            <el-option :label="t('models.audioSegmentAuto')" value="auto" />
            <el-option :label="t('models.audioSegmentTime')" value="time" />
          </el-select>
        </div>
        <!-- inc-395 VAD 灵敏度参数可调面: 噪声容差(dB) / 最小静音时长(秒); 空 = 跟随默认(-35dB / 0.3s) -->
        <div class="vision-config__row">
          <span class="vision-config__field">
            <span>{{ t('models.audioVadNoiseDb') }}</span>
            <el-input-number v-model="audioVadNoiseDb" :min="-90" :max="-5" :step="5" :controls="false" style="width: 160px" />
          </span>
          <span class="vision-config__field">
            <span>{{ t('models.audioVadMinSilence') }}</span>
            <el-input-number v-model="audioVadMinSilenceSeconds" :min="0.1" :max="10" :step="0.1" :controls="false" style="width: 160px" />
          </span>
        </div>
        <!-- inc-396 VAD 灵敏度预设档: clean/noisy 一键具名档(WhisperJAV Sensitivity presets 同向); 显式旋钮优先于预设 -->
        <div class="vision-config__row">
          <span>{{ t('models.audioVadPreset') }}</span>
          <el-select v-model="audioVadPreset" style="width: 260px">
            <el-option :label="t('models.audioVadPresetDefault')" value="" />
            <el-option :label="t('models.audioVadPresetClean')" value="clean" />
            <el-option :label="t('models.audioVadPresetNoisy')" value="noisy" />
          </el-select>
        </div>
        <div class="vision-config__desc">{{ t('models.audioVadPresetHint') }}</div>
        <div class="vision-config__desc">{{ t('models.audioVadHint') }}</div>
        <div class="vision-config__desc">{{ t('models.audioSegmentHint') }}</div>
        <div class="vision-config__desc">{{ t('models.audioNormalizeHint') }}</div>
        <div class="vision-config__desc">{{ t('models.audioLimitsHint') }}</div>
        <!-- inc-400 字幕翻译产物面: CLI 字幕 sidecar 落盘后模型逐行翻译 → 译文 sidecar(时间码不动; 未设 = 关闭零回归) -->
        <div class="vision-config__row">
          <span>{{ t('models.audioSubtitleTranslate') }}</span>
          <el-input v-model="subtitleTranslateTarget" :placeholder="t('models.audioSubtitleTranslatePlaceholder')" style="width: 260px" />
        </div>
        <div class="vision-config__desc">{{ t('models.audioSubtitleTranslateHint') }}</div>
        <div class="vision-config__row">
          <el-button @click="saveAudioSettings">{{ t('common.save') }}</el-button>
        </div>
      </div>

      <!-- inc-344 入站语音本地 CLI 转写：openclaw whisper CLI 纪律融合；走通用 config IPC -->
      <div class="vision-config">
        <div class="vision-config__head">{{ t('models.cliTitle') }}</div>
        <div class="vision-config__desc">{{ t('models.cliDesc') }}</div>
        <div class="vision-config__desc">{{ t('models.cliWavRequiredDesc') }}</div>
        <div class="vision-config__row">
          <el-input v-model="cliCommand" :placeholder="t('models.cliCommandPlaceholder')" style="width: 220px" />
          <el-input v-model="cliArgs" :placeholder="t('models.cliArgsPlaceholder')" style="width: 420px" />
          <span style="display: inline-flex; align-items: center; gap: 6px"><el-switch v-model="cliWavRequired" /><span>{{ t('models.cliWavRequired') }}</span></span>
          <el-button @click="saveAudioCliSettings">{{ t('common.save') }}</el-button>
          <el-button :loading="cliDiagnosing" @click="runAudioCliDiagnostic">{{ t('models.cliDiagnose') }}</el-button>
        </div>
        <!-- inc-350 语言提示与初始提示词: whisper CLI --language / --prompt 配置面(主进程读取时归一) -->
        <div class="vision-config__row">
          <el-input v-model="cliLanguage" :placeholder="t('models.cliLanguagePlaceholder')" style="width: 220px" />
          <el-input v-model="cliPrompt" :placeholder="t('models.cliPromptPlaceholder')" style="width: 420px" />
        </div>
        <!-- inc-396 CLI 专用 VAD 旋钮: 与共享设置解耦(未设 = 跟随共享分段模式与灵敏度) -->
        <div class="vision-config__row">
          <span class="vision-config__field">
            <span>{{ t('models.cliVadSegmentMode') }}</span>
            <el-select v-model="cliVadSegmentMode" style="width: 200px">
              <el-option :label="t('models.cliVadSegmentFollow')" value="auto" />
              <el-option :label="t('models.audioSegmentAuto')" value="vad" />
              <el-option :label="t('models.audioSegmentTime')" value="time" />
            </el-select>
          </span>
          <span class="vision-config__field">
            <span>{{ t('models.cliVadNoiseDb') }}</span>
            <el-input-number v-model="cliVadNoiseDb" :min="-90" :max="-5" :step="5" :controls="false" style="width: 140px" />
          </span>
          <span class="vision-config__field">
            <span>{{ t('models.cliVadMinSilence') }}</span>
            <el-input-number v-model="cliVadMinSilenceSeconds" :min="0.1" :max="10" :step="0.1" :controls="false" style="width: 140px" />
          </span>
        </div>
        <div class="vision-config__desc">{{ t('models.cliVadHint') }}</div>
        <!-- inc-347 音频 CLI 诊断(doctor 等价): 内联结果区; inc-349 结构化 findings(openclaw health-contract 等价)如实呈现; inc-351 面板复用: 按需与启动诊断共用单一结果面(启动来源标签声明缓存新鲜度; 启动健康静默) -->
        <div v-if="cliActiveDiagnostic" style="margin-top: 8px; display: flex; flex-direction: column; gap: 4px; font-size: var(--font-size-callout); line-height: 1.5;">
          <div v-if="cliDiagnosticFromStartup" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagSourceStartup') }}<span v-if="cliStartupDiagnosticAt !== null"> · {{ formatHistoryTimestamp(cliStartupDiagnosticAt) }}</span></div>
          <div v-if="!cliActiveDiagnostic.configured" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagNotConfigured') }}</div>
          <div v-else-if="cliActiveDiagnostic.findings.length === 0" style="color: var(--el-color-success);">{{ t('models.cliDiagOk') }}</div>
          <!-- inc-359 finding 过滤面: severity 复选框(带分面计数) + checkId 下拉(全部/去重) + inc-363 category 下拉(全部/去重, 本地化显示名); 过滤空态诚实不伪报健康 -->
          <template v-else>
            <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap;">
              <span style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingFilterLabel') }}</span>
              <el-checkbox v-model="cliFindingSeverityShown.error">{{ t('models.cliFindingSeverityError') }} ({{ cliFindingSeverityCounts.error }})</el-checkbox>
              <el-checkbox v-model="cliFindingSeverityShown.warning">{{ t('models.cliFindingSeverityWarning') }} ({{ cliFindingSeverityCounts.warning }})</el-checkbox>
              <el-checkbox v-model="cliFindingSeverityShown.info">{{ t('models.cliFindingSeverityInfo') }} ({{ cliFindingSeverityCounts.info }})</el-checkbox>
              <el-select v-model="cliFindingCheckIdFilter" style="width: 240px">
                <el-option :label="t('models.cliFindingFilterAll')" value="" />
                <el-option v-for="cid in cliFindingCheckIdOptions" :key="cid" :label="cid" :value="cid" />
              </el-select>
              <el-select v-model="cliFindingCategoryFilter" style="width: 150px">
                <el-option :label="t('models.cliFindingCategoryFilterAll')" value="" />
                <el-option v-for="cat in cliFindingCategoryOptions" :key="cat" :label="formatFindingCategory(cat)" :value="cat" />
              </el-select>
            </div>
            <template v-for="(finding, findingIdx) in cliPanelFindings" :key="'cli-diag-finding-' + findingIdx">
              <div :style="{ color: findingSeverityColor(finding.severity) }"><span style="color: var(--el-text-color-secondary);">[{{ formatFindingCategory(finding.category) }}]</span> {{ formatFindingMessage(finding, cliActiveDiagnostic) }}</div>
              <div v-if="finding.path" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingPath') }}: {{ finding.path }}</div>
              <div style="color: var(--el-text-color-secondary);">{{ formatFindingFixHint(finding, cliActiveDiagnostic) }}</div>
              <div style="display: flex; justify-content: flex-end; align-items: center; gap: 8px;"><a v-if="finding.docsUrl" :href="finding.docsUrl" target="_blank" rel="noopener noreferrer" style="color: var(--el-color-primary); font-size: var(--font-size-caption-1);">{{ t('models.cliFindingDocs') }}</a><el-button size="small" text @click="acknowledgeCliFinding(finding.checkId)">{{ t('models.cliFindingAcknowledge') }}</el-button></div>
            </template>
            <div v-if="cliPanelFindings.length === 0" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingFilteredEmpty') }}</div>
            <!-- inc-366 finding 确认面: acknowledged 汇总行 + 常显管理面(休眠确认也可管理) + 逐条取消确认 + 全部清除 -->
            <div v-if="cliAcknowledgedCheckIds.length > 0" style="margin-top: 8px; border-top: 1px solid var(--el-border-color-lighter); padding-top: 8px;">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <span style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingAckSummary', { count: cliAcknowledgedCheckIds.length, hidden: cliAcknowledgedHiddenCount }) }}</span>
                <span style="display: inline-flex; gap: 4px;">
                  <el-button size="small" text :aria-expanded="cliAcknowledgedExpanded" @click="cliAcknowledgedExpanded = !cliAcknowledgedExpanded">{{ cliAcknowledgedExpanded ? t('models.cliFindingAckCollapse') : t('models.cliFindingAckManage') }}</el-button>
                  <el-button size="small" text @click="clearCliAcknowledgedFindings()">{{ t('models.cliFindingAckClearAll') }}</el-button>
                </span>
              </div>
              <div v-if="cliAcknowledgedExpanded" style="margin-top: 4px; display: flex; flex-direction: column; gap: 2px;">
                <div v-for="ackId in cliAcknowledgedCheckIds" :key="ackId" style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                  <span style="font-size: var(--font-size-caption-1); color: var(--el-text-color-secondary);">{{ ackId }}</span>
                  <el-button size="small" text @click="unacknowledgeCliFinding(ackId)">{{ t('models.cliFindingUnacknowledge') }}</el-button>
                </div>
              </div>
            </div>
          </template>
        </div>
        <!-- inc-355 诊断历史对比面: 启动诊断历史读取侧(inc-354 持久化面) +
             时间线最新在前 + 相邻条目比较(SonarQube 分析间语义: 新增/修复/一致) -->
        <div style="margin-top: 8px;">
          <el-button size="small" :loading="cliHistoryLoading" @click="loadAudioCliDiagnosticHistory">
            {{ t('models.cliHistoryLoad') }}
          </el-button>
          <el-button size="small" :loading="cliHistoryExporting" @click="exportAudioCliDiagnosticHistory">
            {{ t('models.cliHistoryExport') }}
          </el-button>
          <el-button size="small" :loading="cliHistoryImporting" @click="importAudioCliDiagnosticHistory">
            {{ t('models.cliHistoryImport') }}
          </el-button>
          <!-- inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(Tools3000 PathMemoryManager clearRecentPaths 先例; 与 inc-371 记忆面成对闭环) -->
          <el-button size="small" :loading="cliDialogMemoryClearing" @click="clearAudioCliDialogMemory">
            {{ t('models.cliHistoryMemoryClear') }}
          </el-button>
          <div v-if="cliDiagnosticHistory !== null && cliHistoryRows.length > 0" style="margin-top: 8px; display: flex; flex-direction: column; gap: 8px; font-size: var(--font-size-callout); line-height: 1.5;">
            <div v-for="(row, rowIdx) in cliHistoryRows" :key="'cli-hist-' + rowIdx" style="border-left: 2px solid var(--el-border-color); padding-left: 10px;">
              <div style="display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap;">
                <span style="color: var(--el-text-color-secondary);">{{ formatHistoryTimestamp(row.recordedAt) }}</span>
                <span style="color: var(--el-text-color-secondary);">{{ formatHistorySource(row.source) }}</span>
                <span v-if="!row.diagnostic.configured" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagNotConfigured') }}</span>
                <span v-else-if="row.diagnostic.findings.length === 0" style="color: var(--el-color-success);">{{ t('models.cliDiagOk') }}</span>
                <span v-else style="color: var(--el-color-danger);">{{ t('models.cliHistoryIssues', { count: row.diagnostic.findings.length }) }}</span>
                <el-button v-if="row.diagnostic.findings.length > 0" size="small" text :aria-expanded="cliHistoryExpandedRows.includes(rowIdx)" @click="toggleCliHistoryRow(rowIdx)">{{ cliHistoryExpandedRows.includes(rowIdx) ? t('models.cliHistoryExpand') : t('models.cliHistoryCollapse') }}</el-button>
              </div>
              <template v-if="row.delta">
                <div v-if="row.delta.added.length > 0" style="color: var(--el-color-warning);">{{ t('models.cliHistoryDeltaAdded', { items: formatHistoryFindings(row.delta.added, row.diagnostic) }) }}</div>
                <div v-if="row.delta.removed.length > 0" style="color: var(--el-color-success);">{{ t('models.cliHistoryDeltaFixed', { items: formatHistoryFindings(row.delta.removed, row.diagnostic) }) }}</div>
                <div v-if="row.delta.added.length === 0 && row.delta.removed.length === 0" style="color: var(--el-text-color-secondary);">{{ t('models.cliHistoryDeltaNone') }}</div>
              </template>
              <div v-if="cliHistoryExpandedRows.includes(rowIdx)" style="margin-top: 2px; display: flex; flex-direction: column; gap: 2px;">
                <template v-for="(finding, findingIdx) in row.diagnostic.findings" :key="'cli-hist-finding-' + rowIdx + '-' + findingIdx">
                  <div :style="{ color: findingSeverityColor(finding.severity) }"><span style="color: var(--el-text-color-secondary);">[{{ formatFindingCategory(finding.category) }}]</span> {{ formatFindingMessage(finding, row.diagnostic) }}</div>
                  <div v-if="finding.path" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingPath') }}: {{ finding.path }}</div>
                  <div style="color: var(--el-text-color-secondary);">{{ formatFindingFixHint(finding, row.diagnostic) }}</div>
                  <div v-if="finding.docsUrl" style="color: var(--el-text-color-secondary); font-size: var(--font-size-caption-1);"><a :href="finding.docsUrl" target="_blank" rel="noopener noreferrer" style="color: var(--el-color-primary);">{{ t('models.cliFindingDocs') }}</a></div>
                </template>
              </div>
            </div>
          </div>
          <div v-else-if="cliDiagnosticHistory !== null" style="margin-top: 8px; color: var(--el-text-color-secondary); font-size: var(--font-size-callout);">
            {{ t('models.cliHistoryEmpty') }}
          </div>
        </div>
      </div>
</div>
</div>

    <!-- 添加/编辑对话框 -->
    <el-dialog
      v-model="dialogVisible"
      :title="isEditing ? t('models.editProvider') : t('models.addProvider')"
      width="700px"
      :close-on-click-modal="false"
    >
      <el-form
        ref="formRef"
        :model="formData"
        :rules="formRules"
        label-width="120px"
      >
        <el-form-item :label="t('models.providerName')" prop="name">
          <el-input v-model="formData.name" :placeholder="t('models.providerNamePlaceholder')" />
        </el-form-item>

        <el-form-item v-if="!isEditing" :label="t('models.type')" prop="type">
          <el-select v-model="formData.type" :placeholder="t('models.selectType')" @change="handleTypeChange">
            <el-option
              v-for="template in allProviderOptions"
              :key="template.type"
              :value="template.type"
            >
              <span style="margin-right: var(--space-sm); display: inline-flex; align-items: center;">
                <el-icon :size="14"><component :is="getProviderIcon(template.type, template.name)" /></el-icon>
              </span>
              {{ template.name }}
            </el-option>
          </el-select>
        </el-form-item>

        <el-form-item :label="t('models.apiUrl')" prop="baseUrl">
          <el-input v-model="formData.baseUrl" :placeholder="t('models.apiUrlPlaceholder')" />
        </el-form-item>

        <el-form-item :label="t('models.apiKey')" prop="apiKey">
          <el-input
            v-model="formData.apiKey"
            type="password"
            show-password
            :placeholder="t('models.apiKeyPlaceholder')"
          />
          <div v-if="currentProviderType === 'volc_ark'" class="form-tip">
            {{ t('models.apiKeyVolcTip') }}
          </div>
          <div v-if="currentProviderType === 'anthropic'" class="form-tip">
            {{ t('models.apiKeyAnthropicTip') }}
          </div>
        </el-form-item>

        <template v-if="currentProviderType === 'azure'">
          <el-form-item :label="t('models.deploymentName')" prop="deploymentName">
            <el-input v-model="formData.deploymentName" :placeholder="t('models.deploymentPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('models.apiVersion')" prop="apiVersion">
            <el-input v-model="formData.apiVersion" :placeholder="t('models.apiVersionPlaceholder')" />
          </el-form-item>
        </template>

        <template v-if="currentProviderType === 'anthropic'">
          <el-form-item :label="t('models.organization')" prop="organization">
            <el-input v-model="formData.organization" :placeholder="t('models.organizationPlaceholder')" />
          </el-form-item>
        </template>

        <el-form-item :label="t('models.timeout')" prop="timeout">
          <el-input-number
            v-model="formData.timeout"
            :min="5000"
            :max="300000"
            :step="5000"
          />
          <span class="form-tip">{{ t('models.timeoutUnit') }}</span>
        </el-form-item>

        <el-form-item :label="t('models.modelId')" prop="modelId">
          <el-input v-model="formData.modelId" :placeholder="isVolcEngineForm() ? t('models.modelIdPlaceholder') : t('models.modelIdPlaceholderNormal')" />
          <div v-if="isVolcEngineForm()" class="form-tip">
            {{ t('models.volcCodingPlanHint') }}
          </div>
        </el-form-item>

        <el-form-item :label="t('models.enabled_')">
          <el-switch v-model="formData.enabled" />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="submitting" @click="handleSubmit">
          {{ isEditing ? t('common.save') : t('common.add') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 测试结果对话框 -->
    <el-dialog v-model="testDialogVisible" :title="t('models.testResultTitle')" width="400px">
      <div v-if="testResult">
        <el-result
          :icon="testResult.success ? 'success' : 'error'"
          :title="testResult.success ? t('models.connectionSuccess') : t('models.connectionFailed')"
        >
          <template #sub-title>
            <div v-if="testResult.success">
              <p>{{ t('models.latencyMs', { ms: testResult.latency }) }}</p>
            </div>
            <div v-else>
              <p>{{ testResult.error }}</p>
            </div>
          </template>
        </el-result>
      </div>
    </el-dialog>

    <!-- 管理模型对话框 -->
    <el-dialog v-model="manageModelsDialogVisible" :title="t('models.manageModelsTitle')" width="600px">
      <div v-if="currentProvider">
        <div class="model-list">
          <EmptyState v-if="editingModels.length === 0" :icon="Box" :title="t('models.noModels')" />
          <div v-else>
            <div v-for="(model, index) in editingModels" :key="model.id" class="model-item">
              <div class="model-item-main">
                <span class="model-name">{{ model.name }}</span>
                <el-checkbox-group
                  v-model="model.capabilities"
                  class="model-capabilities-editor"
                  size="small"
                  @change="ensureChatCapability(model)"
                >
                  <el-checkbox-button label="chat">{{ t('models.capText') }}</el-checkbox-button>
                  <el-checkbox-button label="vision">{{ t('models.capVision') }}</el-checkbox-button>
                  <el-checkbox-button label="function">{{ t('models.capTool') }}</el-checkbox-button>
                </el-checkbox-group>
              </div>
              <el-button size="small" type="danger" text @click="removeModel(index)">{{ t('common.delete') }}</el-button>
            </div>
          </div>
        </div>

        <el-divider />

        <div class="add-model">
          <el-input v-model="newModelId" :placeholder="t('models.inputNewModelId')" style="margin-right: var(--space-sm);" />
          <el-button type="primary" @click="addModel">{{ t('models.addModel') }}</el-button>
        </div>
      </div>

      <template #footer>
        <el-button @click="manageModelsDialogVisible = false">{{ t('common.close') }}</el-button>
        <el-button type="primary" @click="saveModels">{{ t('common.save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, computed } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index"
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { useI18n } from 'vue-i18n';
import {
  useModelsStore,
  PROVIDER_DEFAULTS,
  type ModelInfo,
  type ProviderConfig,
  type ProviderFormData,
} from '@/stores/models';
import { Plus, Cpu, Box, Connection, SetUp, Download, EditPen, MoreFilled } from '@element-plus/icons-vue';
import EmptyState from '@/components/common/EmptyState.vue';
import { useVisionSettings } from '@/composables/useVisionSettings';
import { useAudioSettings } from '@/composables/useAudioSettings';
import { useAudioCliSettings } from '@/composables/useAudioCliSettings';

const { t } = useI18n();

const modelsStore = useModelsStore();

// 视觉模型配置簇(useVisionSettings):screen/浏览器截图理解的 provider+model 选择
const {
  visionProviderOptions,
  visionProvider,
  visionModel,
  loadVisionSettings,
  saveVisionSettings,
} = useVisionSettings({ t });

// 入站语音转写配置簇(useAudioSettings, inc-343):OpenAI 兼容转写面 provider+model
const { audioProviderOptions, audioProvider, audioModel, audioMaxDurationSeconds, audioMaxBytesMb, audioMaxChars, audioProviderNormalizeFormat, audioProviderChunkedUpload, audioProviderSegmentMode, audioVadNoiseDb, audioVadMinSilenceSeconds, audioVadPreset, subtitleTranslateTarget, loadAudioSettings, saveAudioSettings } = useAudioSettings({ t });

// 本地 CLI 转写回退配置簇(useAudioCliSettings, inc-344):whisper 族 CLI 回退转写
const { cliCommand, cliArgs, cliWavRequired, cliLanguage, cliPrompt, cliVadSegmentMode, cliVadNoiseDb, cliVadMinSilenceSeconds, cliDiagnosing, cliActiveDiagnostic, cliDiagnosticFromStartup, cliStartupDiagnosticAt, loadAudioCliSettings, loadAudioCliStartupDiagnostic, saveAudioCliSettings, runAudioCliDiagnostic, cliDiagnosticHistory, cliHistoryLoading, loadAudioCliDiagnosticHistory, cliHistoryRows, formatHistoryTimestamp, formatHistoryFindings, formatFindingMessage, formatFindingFixHint, formatFindingCategory, formatHistorySource, cliHistoryExpandedRows, toggleCliHistoryRow, cliHistoryExporting, exportAudioCliDiagnosticHistory, cliHistoryImporting, importAudioCliDiagnosticHistory, cliDialogMemoryClearing, clearAudioCliDialogMemory, cliFindingSeverityShown, cliFindingCheckIdFilter, cliFindingSeverityCounts, cliFindingCheckIdOptions, cliFindingCategoryFilter, cliFindingCategoryOptions, loadAudioCliFilterSettings, cliPanelFindings, cliAcknowledgedCheckIds, cliAcknowledgedExpanded, cliAcknowledgedHiddenCount, acknowledgeCliFinding, unacknowledgeCliFinding, clearCliAcknowledgedFindings, loadAudioCliAcknowledgedSettings } = useAudioCliSettings({ t });

/** inc-365: finding severity 呈现色(error=danger / warning=warning / info 及其他=regular;
 * warning 级检查面呈现闭环 —— 两渲染环活动面板与历史行展开共用)。 */
function findingSeverityColor(severity: string): string {
  if (severity === 'error') return 'var(--el-color-danger)'
  if (severity === 'warning') return 'var(--el-color-warning)'
  return 'var(--el-text-color-regular)'
}

const dialogVisible = ref(false);
const testDialogVisible = ref(false);
const manageModelsDialogVisible = ref(false);
const submitting = ref(false);
const isEditing = ref(false);
const editingId = ref('');
const formRef = ref();
const testResult = ref<{ success: boolean; latency?: number; error?: string } | null>(null);
const togglingProviders = ref<Set<string>>(new Set());
const currentProvider = ref<ProviderConfig | null>(null);
const newModelId = ref('');
const editingModels = ref<ModelInfo[]>([]);

function isVolcEngineProvider(provider: ProviderConfig): boolean {
  return provider.type === 'volc_ark' || (!!provider.baseUrl && provider.baseUrl.includes('coding/v3'));
}

function isVolcEngineForm(): boolean {
  return formData.type === 'volc_ark' || (!!(formData as any).baseUrl && (formData as any).baseUrl.includes('coding/v3'));
}

const currentProviderType = computed(() => formData.type || 'openai');

const formData = reactive<ProviderFormData & { modelId: string }>({
  name: '',
  type: 'openai',
  enabled: true,
  baseUrl: '',
  apiKey: '',
  organization: '',
  deploymentName: '',
  apiVersion: '',
  timeout: 60000,
  maxRetries: 3,
  modelId: ''
});

const formRules = computed(() => ({
  name: [{ required: true, message: t('models.pleaseEnterName'), trigger: 'blur' }],
  type: [{ required: true, message: t('models.pleaseSelectType'), trigger: 'change' }],
  baseUrl: [{ required: true, message: t('models.pleaseEnterApiUrl'), trigger: 'blur' }]
}));

const allProviderOptions = computed(() => {
  const templates = [...modelsStore.providerTemplates];
  if (!templates.find(tmpl => tmpl.type === 'custom')) {
    templates.push({ name: t('models.customOption'), type: 'custom', defaultConfig: {} });
  }
  return templates;
});

onMounted(async () => {
  await Promise.all([
    modelsStore.fetchProviders(),
    modelsStore.fetchProviderTemplates()
  ]);
  void loadVisionSettings();
  void loadAudioSettings();
  void loadAudioCliSettings();
  void loadAudioCliFilterSettings();
  void loadAudioCliAcknowledgedSettings();
  void loadAudioCliStartupDiagnostic();
});

function handleTypeChange(type: string): void {
  const selectedTemplate = modelsStore.providerTemplates.find(tmpl => tmpl.type === type);
  if (selectedTemplate) {
    formData.name = selectedTemplate.defaultConfig.name || '';
    formData.baseUrl = selectedTemplate.defaultConfig.baseUrl || '';
    formData.timeout = selectedTemplate.defaultConfig.timeout || 60000;
    formData.maxRetries = selectedTemplate.defaultConfig.maxRetries || 3;
  } else if (type === 'custom') {
    formData.name = '';
    formData.baseUrl = '';
  } else {
    const defaults = PROVIDER_DEFAULTS[type as keyof typeof PROVIDER_DEFAULTS];
    if (defaults) {
      formData.baseUrl = defaults.baseUrl || '';
      formData.timeout = defaults.timeout || 60000;
      formData.maxRetries = defaults.maxRetries || 3;
      if (defaults.name) {
        formData.name = formData.name || defaults.name;
      }
    }
  }
}

function getProviderTypeName(type: string, name?: string): string {
  const names: Record<string, string> = {
    openai: t('models.typeOpenai'),
    anthropic: t('models.typeAnthropic'),
    deepseek: t('models.typeDeepseek'),
    azure: t('models.typeAzure'),
    ollama: t('models.typeOllama'),
    openrouter: t('models.typeOpenrouter'),
    volc_ark: t('models.typeVolcArk'),
    custom: t('models.typeCustom'),
    '智谱 AI': t('models.typeZhipu'),
    '月之暗面': t('models.typeKimi'),
    'MiniMax': t('models.typeMiniMax'),
    '零一万物': t('models.typeYi'),
    '百川智能': t('models.typeBaichuan'),
    '阿里百炼': t('models.typeAliyun'),
    '硅基流动': t('models.typeSilicon')
  };
  return names[type] || (name ? names[name] || type : type);
}

// v4.4: provider-card 4 档形状 (跟 mockup 一致)
function getProviderShape(type: string): 'rounded' | 'circle' | 'hex' | 'square' {
  const shapes: Record<string, 'rounded' | 'circle' | 'hex' | 'square'> = {
    ollama: 'circle',
    openai: 'rounded',
    anthropic: 'square',
    volc_ark: 'hex',
  };
  return shapes[type] || 'rounded';
}

function getProviderIcon(type: string, name?: string): string {
  if (type === 'custom' && name) {
    const customIcons: Record<string, string> = {
      '智谱 AI': 'MagicStick',
      '月之暗面': 'Moon',
      'MiniMax': 'Star',
      '零一万物': 'MagicStick',
      '百川智能': 'Connection',
      '火山引擎': 'Lightning',
      '阿里百炼': 'Promotion',
      '硅基流动': 'Search'
    };
    return customIcons[name] || 'Setting';
  }
  const icons: Record<string, string> = {
    openai: 'MagicStick',
    anthropic: 'Memo',
    deepseek: 'Connection',
    azure: 'Sunny',
    ollama: 'Box',
    openrouter: 'Connection',
    volc_ark: 'Lightning',
    custom: 'Setting'
  };
  return icons[type] || 'Box';
}

function handleManageModels(provider: ProviderConfig): void {
  currentProvider.value = provider;
  editingModels.value = JSON.parse(JSON.stringify(provider.models));
  newModelId.value = '';
  manageModelsDialogVisible.value = true;
}

function addModel(): void {
  if (!newModelId.value.trim()) return;

  editingModels.value.push({
    id: newModelId.value.trim(),
    name: newModelId.value.trim(),
    provider: currentProvider.value?.id ?? '',
    capabilities: ['chat']
  });

  newModelId.value = '';
}

function removeModel(index: number): void {
  editingModels.value.splice(index, 1);
}

function ensureChatCapability(model: ModelInfo): void {
  if (!model.capabilities.includes('chat')) {
    model.capabilities.unshift('chat');
  }
}

async function saveModels(): Promise<void> {
  if (!currentProvider.value) return;

  try {
    await modelsStore.updateProvider(currentProvider.value.id, {
      ...currentProvider.value,
      models: editingModels.value
    });
    ElMessage.success(t('models.providerSaved'));
    manageModelsDialogVisible.value = false;
  } catch (error) {
    ElMessage.error(t('error.saveFailed'));
  }
}

async function handleAddProvider(): Promise<void> {
  isEditing.value = false;
  editingId.value = '';

  if (modelsStore.providerTemplates.length === 0) {
    await modelsStore.fetchProviderTemplates();
  }

  Object.assign(formData, {
    name: '',
    type: 'openai',
    enabled: true,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    organization: '',
    deploymentName: '',
    apiVersion: '',
    timeout: 60000,
    maxRetries: 3,
    modelId: ''
  });
  dialogVisible.value = true;
}

function handleEdit(provider: ProviderConfig): void {
  isEditing.value = true;
  editingId.value = provider.id;

  Object.assign(formData, {
    name: provider.name,
    type: provider.type,
    enabled: provider.enabled,
    baseUrl: provider.baseUrl || '',
    apiKey: provider.apiKey || '',
    organization: provider.organization || '',
    deploymentName: provider.deploymentName || '',
    apiVersion: provider.apiVersion || '',
    timeout: provider.timeout || 60000,
    maxRetries: provider.maxRetries || 3,
    modelId: provider.models && provider.models.length > 0 ? provider.models[0].id : ''
  });

  dialogVisible.value = true;
}

async function handleSubmit(): Promise<void> {
  if (!formRef.value) return;

  await formRef.value.validate(async (valid: boolean) => {
    if (!valid) return;

    // inc-461: 降级环境显式提示并中止(旧实现 add/update 返回 null 时静默无操作, 弹窗不关也无 toast)
    if (!modelsStore.apiAvailable) {
      ElMessage.error(t('models.apiUnavailable'));
      return;
    }

    submitting.value = true;
    try {
      const models = formData.modelId ? [{
        id: formData.modelId,
        name: formData.modelId,
        provider: formData.type,
        capabilities: ['chat']
      }] : [];

      const submitData = {
        ...formData,
        models
      };

      const cloned = JSON.parse(JSON.stringify(submitData));

      if (isEditing.value) {
        const result = await modelsStore.updateProvider(editingId.value, cloned);
        if (result) {
          ElMessage.success(t('models.providerSaved'));
          dialogVisible.value = false;
        }
      } else {
        const result = await modelsStore.addProvider(cloned);
        if (result) {
          ElMessage.success(t('models.providerAdded'));
          dialogVisible.value = false;
        }
      }
    } finally {
      submitting.value = false;
    }
  });
}

async function handleToggle(id: string, enabled: boolean): Promise<void> {
  // inc-461: 降级环境拦截并提示 —— 旧实现 toggle 失败仍弹成功 toast(假成功)
  if (!modelsStore.apiAvailable) {
    ElMessage.error(t('models.apiUnavailable'));
    return;
  }
  togglingProviders.value.add(id);
  try {
    await modelsStore.toggleProvider(id, enabled);
    ElMessage.success(enabled ? t('models.enabled') : t('models.disabled'));
  } finally {
    togglingProviders.value.delete(id);
  }
}

function isToggling(id: string): boolean {
  return togglingProviders.value.has(id);
}

async function handleTest(id: string): Promise<void> {
  // inc-461: 降级环境不打开结果弹窗(旧实现 result undefined 仍开空弹窗误导)
  if (!modelsStore.apiAvailable) {
    ElMessage.error(t('models.apiUnavailable'));
    return;
  }
  const result = await modelsStore.testProvider(id);
  testResult.value = result;
  testDialogVisible.value = true;

  if (result?.success) {
    setTimeout(async () => {
      const fetchResult = await modelsStore.fetchModels(id);
      if (fetchResult.success) {
        ElMessage.success(t('models.modelsFound', { count: fetchResult.models.length }));
      } else if (fetchResult.error) {
        ElMessage.warning(fetchResult.error);
      }
    }, 500);
  }
}

async function handleFetchModels(id: string): Promise<void> {
  // inc-461: 降级环境显式提示(旧实现静默无操作)
  if (!modelsStore.apiAvailable) {
    ElMessage.error(t('models.apiUnavailable'));
    return;
  }
  const result = await modelsStore.fetchModels(id);
  if (result.success) {
    if (result.models.length > 0) {
      ElMessage.success(t('models.modelsFound', { count: result.models.length }));
    } else if (result.error) {
      ElMessage.warning(result.error);
    }
  } else if (result.error) {
    ElMessage.error(t('models.fetchFailed', { error: result.error }));
  }
}

async function handleDelete(id: string, name: string): Promise<void> {
  // inc-461: 降级环境不进确认框(旧实现确认后无反馈)
  if (!modelsStore.apiAvailable) {
    ElMessage.error(t('models.apiUnavailable'));
    return;
  }
  try {
    await ElMessageBox.confirm(
      t('models.deleteConfirmText', { name }),
      t('models.deleteConfirmTitle'),
      {
        confirmButtonText: t('dialog.deleteButton'),
        cancelButtonText: t('dialog.cancelButton'),
        type: t('dialog.warningType') as 'warning'
      }
    );

    const success = await modelsStore.deleteProvider(id);
    if (success) {
      ElMessage.success(t('models.providerDeleted'));
    }
  } catch (error) {
    void error;
  }
}
</script>

<style lang="scss" scoped>

/* inc-461: 降级环境横幅 —— 与设置面板族降级提示同视觉语言(发丝描边、 tertiary 文案) */
.models-degraded {
  margin: 0 0 12px;
  padding: 10px 14px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  color: var(--fg-tertiary);
  font-size: var(--font-size-caption-1);
}

.models-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
  background: var(--bg-secondary);
  box-sizing: border-box;
  overflow: hidden;
}




.provider-count {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}


.models-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* 【M4-M】同上:不锁 min-content 宽度,否则页面撑破窗口、页头按钮被裁 */
  min-width: 0;
}

.provider-grid {
  display: grid;
  /* 纸墨方向: 宽屏自动多列(auto-fill 340px 起), 窄屏自然落回单列 */
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: var(--space-sm);
}

.provider-card {
  transition: border-color var(--duration-base) var(--ease-standard), background-color var(--duration-base) var(--ease-standard), opacity var(--duration-base) var(--ease-standard);
  position: relative;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-base);
  background: var(--bg-elevated);
  /* 【inc-422】深色层级抬升: 底色 + 阴影双抬, 不再只靠 1px 边框 */
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 0;

  &.enabled {
    border-color: var(--accent-base);
    background: var(--accent-soft);
  }

  &.enabled::before {
    content: "";
    position: absolute;
    left: -1px; top: 6px; bottom: 6px;
    width: 3px;
    background: var(--accent-base);
    border-radius: 0 2px 2px 0;
  }

  &.disabled {
    opacity: 0.85;

    .provider-name {
      color: var(--fg-secondary);
    }
  }
}

.provider-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding: var(--space-sm) var(--space-3);
  border-bottom: 1px solid var(--border-subtle);
}

.provider-info {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex: 1;
  min-width: 0;
}

/* 4 档 provider icon 形状 (跟模型形状对齐) */
.provider-icon {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--accent-subtle);
  color: var(--accent-base);
  border-radius: var(--radius-md);
}

/* v4.4: provider-card 4 档形状 (跟 mockup 一致) */
.shape-circle .provider-icon { border-radius: 50%; background: var(--provider-tile-emerald-bg); color: var(--provider-tile-emerald-fg); }
.shape-square .provider-icon { border-radius: var(--radius-xs); background: var(--provider-tile-violet-bg); color: var(--provider-tile-violet-fg); }
.shape-hex .provider-icon { border-radius: var(--radius-sm); background: var(--provider-tile-amber-bg); color: var(--provider-tile-amber-fg); }
.shape-rounded .provider-icon { border-radius: var(--radius-md); }
[data-theme="dark"] .shape-rounded .provider-icon { background: var(--accent-subtle); }

.provider-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.provider-name {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  color: var(--fg-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-type {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

.provider-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  min-height: 0;
  padding: var(--space-3);
}

.connection-status {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.model-count {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

.models-tag-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  align-items: center;
  overflow-y: auto;
}

.model-cap-tag {
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  margin-left: 4px;
}

.more-models-tip {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

.no-models {
  font-size: var(--font-size-callout);
  color: var(--fg-tertiary);
  text-align: center;
  padding: var(--space-sm);
}

.provider-actions {
  display: flex;
  gap: var(--space-xs);
  align-items: center;
  width: 100%;
  padding: var(--space-sm) var(--space-3);
  border-top: 1px solid var(--border-subtle);
}

.actions-spacer {
  flex: 1;
}

/* 【inc-422】图标动作钮: 30px 命中区, hover 抬升, disabled 降权 */
.iconbtn {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--fg-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);
}

.iconbtn:hover:not(:disabled) {
  background: var(--bg-tertiary);
  color: var(--fg-secondary);
}

.iconbtn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.provider-delete-item {
  color: var(--el-color-danger);
}

.form-tip {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  margin-left: var(--space-sm);
}

.model-list {
  max-height: 300px;
  overflow-y: auto;
}

.model-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm);
  margin-bottom: var(--space-xs);
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.model-item-main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  flex-wrap: wrap;
}

.model-capabilities-editor {
  display: inline-flex;
  flex-wrap: wrap;
}

.model-name {
  font-size: var(--font-size-body);
}

.add-model {
  display: flex;
  align-items: center;
}

/* 【inc-474】模型进阶配置(自设置页迁入):视觉/语音/CLI 配置卡,沿用设置页 vision-config 视觉语言 */
.models-advanced {
  margin-top: var(--space-lg);
  padding-top: var(--space-lg);
  border-top: 1px solid var(--el-border-color-lighter);
}

.vision-config {
  border: 0.5px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: var(--space-md);
  margin-bottom: var(--space-lg);
  background: transparent;
}
.vision-config__head {
  font-size: var(--font-size-body);
  font-weight: 500;
  color: var(--fg-primary);
  margin-bottom: var(--space-xs);
}
.vision-config__desc {
  font-size: var(--font-size-caption-1);
  color: var(--fg-secondary);
  line-height: 1.6;
  margin-bottom: var(--space-sm);
}
.vision-config__row {
  display: flex;
  gap: var(--space-sm);
  align-items: center;
  flex-wrap: wrap;
}
.vision-config__field {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: nowrap;
}

</style>
