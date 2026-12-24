<script setup lang="ts">
/**
 * P1-9 观测看板（设置 → 观测看板）
 *
 * 数据源全部是本地只读出口：AgentRunMetrics 账本聚合（趋势）、
 * 异常下钻（anomalies）与指标导出（export）。页面只呈现、不二次加工：
 * 成功率按终态样本口径，p50/p95 只统计成功 run，样本不足与无对比基线
 * 都如实标注，不把只读聚合冒充完整可观测平台。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Download, Refresh } from '@element-plus/icons-vue'
import type {
  AgentRunAnomaliesResult,
  AgentRunMetricsReport,
  AgentRunRecordView,
  BudgetForecastResultView,
  FailureAttributionResult,
  RunBreakdownResultView,
  RunTrendsResult,
  RoutingEvidenceResultView,
  TrendAlertThresholdsView,
  TrendAlertsView,
  UserProfileStatsView,
  UserProfileView,
} from '@/types/electron-api'
import { useI18n } from 'vue-i18n'
import { formatDateTime, listSeparator } from '@/utils/localeFormat'

const { t } = useI18n()

const ANOMALY_FILTERS = [
  { key: 'failed' },
  { key: 'cancelled' },
  { key: 'incomplete' },
  { key: 'unpriced' },
  { key: 'all' },
] as const

/** 【P1-9 多维下钻】维度选项(与 RunBreakdown 的 RunBreakdownDimension 对齐) */
const BREAKDOWN_DIMENSIONS = [
  { key: 'model' },
  { key: 'source' },
  { key: 'skill' },
  { key: 'toolCategory' },
  { key: 'hour' },
] as const

const STATUS_KEYS: string[] = ['success', 'failed', 'cancelled', 'unknown']

const CATEGORY_KEYS: Record<string, string> = {
  checkpoint: 'checkpoint',
  'fail-closed': 'failClosed',
  approval: 'approval',
  tool: 'tool',
  exception: 'exception',
  'run-error': 'runError',
  unknown: 'unknown',
}

/** 【P1-9 阈值 v2】阈值编辑草稿的扁平形状(p95 以秒显示,保存时换回毫秒) */
interface ThresholdForm {
  consecutiveFailuresCount: number
  successRateMinSamples: number
  successRateThresholdPercent: number
  p95MinSamples: number
  p95ThresholdSeconds: number
  spikeMinSamplesPerWindow: number
  spikePercentPoints: number
  costMinKnownRuns: number
  costThresholdUsd: number
  forecastMinSamples: number
  forecastThresholdUsd: number
}

/** inc-177 定价表条目视图(与主进程 CostTracker.listPricing 返回结构对齐;custom 标记用户自定义) */
interface PricingEntryView {
  model: string
  inputPer1kUsd: number
  outputPer1kUsd: number
  custom?: boolean
}

/** 视图阈值 → 编辑草稿(p95 毫秒换秒) */
function toThresholdForm(t: TrendAlertThresholdsView): ThresholdForm {
  return {
    consecutiveFailuresCount: t.consecutiveFailures.count,
    successRateMinSamples: t.successRate.minSamples,
    successRateThresholdPercent: t.successRate.thresholdPercent,
    p95MinSamples: t.p95.minSamples,
    p95ThresholdSeconds: Math.round(t.p95.thresholdMs / 1000),
    spikeMinSamplesPerWindow: t.spike.minSamplesPerWindow,
    spikePercentPoints: t.spike.spikePercentPoints,
    costMinKnownRuns: t.cost.minKnownRuns,
    costThresholdUsd: t.cost.thresholdUsd,
    forecastMinSamples: t.forecast.minSamples,
    forecastThresholdUsd: t.forecast.thresholdUsd,
  }
}

const trends = ref<RunTrendsResult | null>(null)
const anomalies = ref<AgentRunAnomaliesResult | null>(null)
const anomalyFilter = ref<string>('failed')
const expandedRunId = ref('')
const loadingTrends = ref(true)
const loadingAnomalies = ref(true)
const trendsFailed = ref(false)
const anomaliesFailed = ref(false)
const attribution = ref<FailureAttributionResult | null>(null)
const loadingAttribution = ref(true)
const attributionFailed = ref(false)
const exporting = ref(false)
const alerts = ref<TrendAlertsView | null>(null)
const loadingAlerts = ref(true)
const alertsFailed = ref(false)
/** 【P1-9 阈值 v2】阈值编辑草稿;null = 视图未加载或旧后端未提供阈值 */
const thresholdForm = ref<ThresholdForm | null>(null)

/** 【P1-9 多维下钻】当前维度的分桶结果;失败/缺 API 时如实标注 */
const breakdown = ref<RunBreakdownResultView | null>(null)
const loadingBreakdown = ref(true)
const breakdownFailed = ref(false)
const breakdownDimension = ref<string>('model')

/** 【P1-6 预算预测】按模型的成本/token 样本聚合;失败/样本不足时如实标注 */
const forecast = ref<BudgetForecastResultView | null>(null)
const loadingForecast = ref(true)
const forecastFailed = ref(false)

/** 【inc-88 路由证据】按 provider 配置 id 的终态 run 证据聚合;失败/样本不足时如实标注 */
const evidence = ref<RoutingEvidenceResultView | null>(null)
const loadingEvidence = ref(true)
const evidenceFailed = ref(false)

// 视图变化(加载/配置保存/开关切换)时同步编辑草稿
watch(alerts, (view) => {
  thresholdForm.value = view?.thresholds ? toThresholdForm(view.thresholds) : null
})
const profile = ref<UserProfileView | null>(null)
const loadingProfile = ref(true)
const profileFailed = ref(false)

// inc-177 成本覆盖与模型定价(insight:agent-runs + insight:setPricing 转活)
const coverage = ref<AgentRunMetricsReport | null>(null)
const loadingCoverage = ref(true)
const coverageFailed = ref(false)
const pricingList = ref<PricingEntryView[]>([])
const loadingPricing = ref(true)
const pricingFailed = ref(false)
const pricingForm = reactive({ model: '', inputPer1kUsd: 0, outputPer1kUsd: 0 })
const pricingSaving = ref(false)

const comparison = computed(() => trends.value?.comparison ?? null)

const maxBucketTotal = computed(() => {
  let max = 0
  for (const bucket of trends.value?.buckets ?? []) {
    max = Math.max(max, bucket.total)
  }
  return max
})

const maxAttributionCount = computed(() => {
  let max = 0
  for (const bucket of attribution.value?.buckets ?? []) {
    max = Math.max(max, bucket.count)
  }
  return max
})

function categoryLabel(category: string): string {
  const key = CATEGORY_KEYS[category]
  return key ? t(`settingsPanels.insights.categories.${key}`) : category
}

/** 【P1-6 预算预测】置信度分档文案(门槛:low<10 / medium<30 / high>=30) */
const CONFIDENCE_KEYS: string[] = ['low', 'medium', 'high']

function confidenceLabel(level: string): string {
  return CONFIDENCE_KEYS.includes(level) ? t(`settingsPanels.insights.confidence.${level}`) : level
}

function attributionBarWidth(count: number): string {
  if (maxAttributionCount.value <= 0 || count <= 0) return '0%'
  return `${Math.max(2, Math.round((count / maxAttributionCount.value) * 100))}%`
}

function fmtPct(value: number | undefined): string {
  return typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : '—'
}

function fmtMs(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value < 1000) return `${Math.round(value)}ms`
  return `${(value / 1000).toFixed(1)}s`
}

function fmtMoney(value: number): string {
  return `$${value.toFixed(4)}`
}

function fmtTime(ts: number | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '—'
  try {
    return formatDateTime(ts)
  } catch {
    return String(ts)
  }
}

/** 周期对比文案：比率用百分点（pp），其余用相对百分比；无基线时如实说明。 */
function deltaText(
  current: number | undefined,
  previous: number | undefined,
  kind: 'rate' | 'relative',
): string {
  if (typeof current !== 'number' || typeof previous !== 'number') return t('settingsPanels.insights.noBaseline')
  if (kind === 'rate') {
    const pp = (current - previous) * 100
    return `${pp >= 0 ? '+' : ''}${pp.toFixed(1)}pp`
  }
  if (previous === 0) return current === 0 ? t('settingsPanels.insights.flat') : t('settingsPanels.insights.added')
  const pct = ((current - previous) / previous) * 100
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%`
}

function statusLabel(status: string): string {
  return STATUS_KEYS.includes(status) ? t(`settingsPanels.insights.status.${status}`) : status
}

function costText(run: AgentRunRecordView): string {
  if (run.costStatus === 'unpriced') return t('settingsPanels.insights.unpriced')
  if (run.costStatus === 'no-usage' || run.costStatus === 'unavailable') return '—'
  return fmtMoney(run.costUsd)
}

function barWidth(total: number): string {
  if (maxBucketTotal.value <= 0 || total <= 0) return '0%'
  return `${Math.max(2, Math.round((total / maxBucketTotal.value) * 100))}%`
}

function profilePeriod(stats: UserProfileStatsView): string {
  if (stats.periodStart === null || stats.periodEnd === null) return ''
  const fmt = (ts: number) => {
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  return `${fmt(stats.periodStart)} ~ ${fmt(stats.periodEnd)}`
}

function profileModels(stats: UserProfileStatsView): string {
  return stats.topModels.map((m) => t('settingsPanels.insights.profileModelRow', { provider: m.provider, model: m.model, uses: m.uses })).join(listSeparator())
}

function profileSkills(stats: UserProfileStatsView): string {
  return stats.topSkills.map((s) => t('settingsPanels.insights.profileSkillRow', { name: s.name, uses: s.uses })).join(listSeparator())
}

function profileHours(stats: UserProfileStatsView): string {
  return stats.topHours.map((h) => t('settingsPanels.insights.profileHour', { hour: h.hour })).join(' / ')
}

function profileTools(stats: UserProfileStatsView): string {
  return stats.topTools
    .map((tool) => (tool.failures > 0 ? t('settingsPanels.insights.profileToolRowFail', { name: tool.name, calls: tool.calls, fail: tool.failures }) : t('settingsPanels.insights.profileToolRow', { name: tool.name, calls: tool.calls })))
    .join(listSeparator())
}

function profileErrorCodes(stats: UserProfileStatsView): string {
  return stats.topErrorCodes.map((e) => t('settingsPanels.insights.errorCodeRow', { code: e.errorCode, runs: e.runs })).join(listSeparator())
}

async function refreshTrends(): Promise<void> {
  loadingTrends.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsTrends?.(14)
    if (result?.success) {
      trends.value = result.data ?? null
      trendsFailed.value = false
    } else {
      trends.value = null
      trendsFailed.value = true
      if (result) console.warn('[Insights] 趋势加载失败:', result.error)
    }
  } catch (error) {
    trends.value = null
    trendsFailed.value = true
    console.warn('[Insights] 趋势加载异常:', error)
  } finally {
    loadingTrends.value = false
  }
}

async function refreshAnomalies(): Promise<void> {
  loadingAnomalies.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsAnomalies?.({
      filter: anomalyFilter.value,
      limit: 50,
    })
    if (result?.success) {
      anomalies.value = result.data ?? null
      anomaliesFailed.value = false
    } else {
      anomalies.value = null
      anomaliesFailed.value = true
      if (result) console.warn('[Insights] 异常列表加载失败:', result.error)
    }
  } catch (error) {
    anomalies.value = null
    anomaliesFailed.value = true
    console.warn('[Insights] 异常列表加载异常:', error)
  } finally {
    loadingAnomalies.value = false
  }
}

/** 【P1-9 多维下钻】按当前维度拉取分桶;窗口与趋势一致(14 天) */
async function refreshBreakdown(): Promise<void> {
  loadingBreakdown.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsBreakdown?.({
      dimension: breakdownDimension.value,
      days: 14,
    })
    if (result?.success) {
      breakdown.value = result.data ?? null
      breakdownFailed.value = false
    } else {
      breakdown.value = null
      breakdownFailed.value = true
      if (result) console.warn('[Insights] 多维下钻加载失败:', result.error)
    }
  } catch (error) {
    breakdown.value = null
    breakdownFailed.value = true
    console.warn('[Insights] 多维下钻加载异常:', error)
  } finally {
    loadingBreakdown.value = false
  }
}

function selectBreakdownDimension(key: string): void {
  if (breakdownDimension.value === key) return
  breakdownDimension.value = key
  void refreshBreakdown()
}

/** 【P1-6 预算预测】拉取按模型的成本样本;窗口与趋势一致(14 天) */
async function refreshForecast(): Promise<void> {
  loadingForecast.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsBudgetForecast?.({ days: 14 })
    if (result?.success) {
      forecast.value = result.data ?? null
      forecastFailed.value = false
    } else {
      forecast.value = null
      forecastFailed.value = true
      if (result) console.warn('[Insights] 预算预测加载失败:', result.error)
    }
  } catch (error) {
    forecast.value = null
    forecastFailed.value = true
    console.warn('[Insights] 预算预测加载异常:', error)
  } finally {
    loadingForecast.value = false
  }
}

/** 【inc-88 路由证据】拉取按 provider 的终态 run 证据;窗口与趋势一致(14 天) */
async function refreshEvidence(): Promise<void> {
  loadingEvidence.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsRoutingEvidence?.({ days: 14 })
    if (result?.success) {
      evidence.value = result.data ?? null
      evidenceFailed.value = false
    } else {
      evidence.value = null
      evidenceFailed.value = true
      if (result) console.warn('[Insights] 路由证据加载失败:', result.error)
    }
  } catch (error) {
    evidence.value = null
    evidenceFailed.value = true
    console.warn('[Insights] 路由证据加载异常:', error)
  } finally {
    loadingEvidence.value = false
  }
}

async function refreshAttribution(): Promise<void> {
  loadingAttribution.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRunsAttribution?.()
    if (result?.success) {
      attribution.value = result.data ?? null
      attributionFailed.value = false
    } else {
      attribution.value = null
      attributionFailed.value = true
      if (result) console.warn('[Insights] 失败归因加载失败:', result.error)
    }
  } catch (error) {
    attribution.value = null
    attributionFailed.value = true
    console.warn('[Insights] 失败归因加载异常:', error)
  } finally {
    loadingAttribution.value = false
  }
}

async function refreshAlerts(): Promise<void> {
  loadingAlerts.value = true
  try {
    const result = await window.electronAPI?.insight?.alertsView?.()
    if (result?.success) {
      alerts.value = result.data ?? null
      alertsFailed.value = false
    } else {
      alerts.value = null
      alertsFailed.value = true
      if (result) console.warn('[Insights] 趋势告警加载失败:', result.error)
    }
  } catch (error) {
    alerts.value = null
    alertsFailed.value = true
    console.warn('[Insights] 趋势告警加载异常:', error)
  } finally {
    loadingAlerts.value = false
  }
}

async function refreshUserProfile(): Promise<void> {
  loadingProfile.value = true
  try {
    const result = await window.electronAPI?.insight?.userProfile?.()
    if (result?.success) {
      profile.value = result.data ?? null
      profileFailed.value = false
    } else {
      profile.value = null
      profileFailed.value = true
      if (result) console.warn('[Insights] 用户画像加载失败:', result.error)
    }
  } catch (error) {
    profile.value = null
    profileFailed.value = true
    console.warn('[Insights] 用户画像加载异常:', error)
  } finally {
    loadingProfile.value = false
  }
}

/** inc-177 成本覆盖:账本全量口径的定价覆盖与未定价运行数(agent-runs 基报告 summary)。 */
async function refreshCoverage(): Promise<void> {
  loadingCoverage.value = true
  try {
    const result = await window.electronAPI?.insight?.agentRuns?.()
    if (result?.success) {
      coverage.value = result.data ?? null
      coverageFailed.value = false
    } else {
      coverage.value = null
      coverageFailed.value = true
      if (result) console.warn('[Insights] 成本覆盖加载失败:', result.error)
    }
  } catch (error) {
    coverage.value = null
    coverageFailed.value = true
    console.warn('[Insights] 成本覆盖加载异常:', error)
  } finally {
    loadingCoverage.value = false
  }
}

/** inc-177 定价表:默认表 + 用户自定义(getPricing);条目防御性归一,坏行如实过滤。 */
async function refreshPricing(): Promise<void> {
  loadingPricing.value = true
  try {
    const result = await window.electronAPI?.insight?.getPricing?.()
    if (result?.success && Array.isArray(result.data)) {
      pricingList.value = (result.data as Array<Record<string, unknown>>)
        .filter((row) => typeof row.model === 'string' && row.model.length > 0)
        .map((row) => ({
          model: row.model as string,
          inputPer1kUsd: Number(row.inputPer1kUsd),
          outputPer1kUsd: Number(row.outputPer1kUsd),
          custom: row.custom === true,
        }))
      pricingFailed.value = false
    } else {
      pricingList.value = []
      pricingFailed.value = true
      if (result) console.warn('[Insights] 定价表加载失败:', result.error)
    }
  } catch (error) {
    pricingList.value = []
    pricingFailed.value = true
    console.warn('[Insights] 定价表加载异常:', error)
  } finally {
    loadingPricing.value = false
  }
}

/** inc-177 保存定价:模型名必填、单价非负(与主进程 setPricing 校验同口径);同名覆盖;成功后回读定价表并刷新覆盖率。 */
async function savePricing(): Promise<void> {
  if (pricingSaving.value) return
  const model = pricingForm.model.trim()
  const inputPer1kUsd = Number(pricingForm.inputPer1kUsd)
  const outputPer1kUsd = Number(pricingForm.outputPer1kUsd)
  if (!model) {
    ElMessage.warning(t('settingsPanels.insights.modelNameEmpty'))
    return
  }
  if (!Number.isFinite(inputPer1kUsd) || !Number.isFinite(outputPer1kUsd) || inputPer1kUsd < 0 || outputPer1kUsd < 0) {
    ElMessage.warning(t('settingsPanels.insights.priceInvalid'))
    return
  }
  pricingSaving.value = true
  try {
    const result = await window.electronAPI?.insight?.setPricing?.({ model, inputPer1kUsd, outputPer1kUsd })
    if (result?.success) {
      ElMessage.success(t('settingsPanels.insights.savedPricing', { model }))
      Object.assign(pricingForm, { model: '', inputPer1kUsd: 0, outputPer1kUsd: 0 })
      await refreshPricing()
      void refreshCoverage()
    } else {
      ElMessage.error(result?.error ?? t('settingsPanels.insights.pricingSaveFailed'))
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    pricingSaving.value = false
  }
}

/** 开关变更走 IPC 持久化;成功后用返回视图替换本地状态,失败回读恢复真值。 */
async function applyAlertConfig(
  payload: {
    ruleId?: string
    enabled?: boolean
    notificationsEnabled?: boolean
    thresholds?: TrendAlertThresholdsView
  },
): Promise<void> {
  try {
    const result = await window.electronAPI?.insight?.alertsConfig?.(payload)
    if (result?.success && result.data) {
      alerts.value = result.data
      alertsFailed.value = false
    } else {
      if (result) console.warn('[Insights] 趋势告警配置失败:', result.error)
      ElMessage.error(result?.error ?? t('settingsPanels.insights.alertConfigFailed'))
      void refreshAlerts()
    }
  } catch (error) {
    console.warn('[Insights] 趋势告警配置异常:', error)
    void refreshAlerts()
  }
}

function toggleAlertRule(ruleId: string, enabled: boolean): void {
  void applyAlertConfig({ ruleId, enabled })
}

function toggleNotifications(enabled: boolean): void {
  void applyAlertConfig({ notificationsEnabled: enabled })
}

/** 保存阈值草稿:换回存储单位(p95 秒→毫秒)后走同一配置 IPC */
function saveThresholds(): void {
  const f = thresholdForm.value
  if (!f) return
  void applyAlertConfig({
    thresholds: {
      consecutiveFailures: { count: f.consecutiveFailuresCount },
      successRate: {
        minSamples: f.successRateMinSamples,
        thresholdPercent: f.successRateThresholdPercent,
      },
      p95: { minSamples: f.p95MinSamples, thresholdMs: f.p95ThresholdSeconds * 1000 },
      spike: {
        minSamplesPerWindow: f.spikeMinSamplesPerWindow,
        spikePercentPoints: f.spikePercentPoints,
      },
      cost: { minKnownRuns: f.costMinKnownRuns, thresholdUsd: f.costThresholdUsd },
      forecast: { minSamples: f.forecastMinSamples, thresholdUsd: f.forecastThresholdUsd },
    },
  })
}

function ruleTitle(ruleId: string): string {
  return alerts.value?.rules.find((rule) => rule.id === ruleId)?.title ?? ruleId
}

function selectFilter(key: string): void {
  if (anomalyFilter.value === key) return
  anomalyFilter.value = key
  void refreshAnomalies()
}

function toggleRun(id: string): void {
  expandedRunId.value = expandedRunId.value === id ? '' : id
}

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

async function handleExport(format: 'json' | 'csv'): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const result = await window.electronAPI?.insight?.exportMetrics?.({ format, days: 30 })
    const payload = result?.data
    if (!result?.success || !payload) throw new Error(result?.error || t('settingsPanels.insights.exportFailed'))
    downloadText(
      payload.filename,
      payload.content,
      format === 'csv' ? 'text/csv' : 'application/json',
    )
    ElMessage.success(t('settingsPanels.insights.exported', { filename: payload.filename }))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    exporting.value = false
  }
}

function refreshAll(): void {
  void refreshTrends()
  void refreshBreakdown()
  void refreshForecast()
  void refreshEvidence()
  void refreshAnomalies()
  void refreshAttribution()
  void refreshAlerts()
  void refreshUserProfile()
  void refreshCoverage()
  void refreshPricing()
}

// inc-454: Web 预览 insight 连接器缺失 —— 挂载不发请求, 整板降级提示
const apiAvailable = computed(() => typeof window.electronAPI?.insight?.agentRunsTrends === 'function')

onMounted(() => {
  if (apiAvailable.value) void refreshAll()
})
</script>

<template>
  <div class="insights-dashboard" :class="{ 'is-degraded': !apiAvailable }">
    <!-- inc-454: 降级环境提示(替代各区块「加载失败请点击重试」误导文案) -->
    <div v-if="!apiAvailable" class="insights-degraded insights-empty">
      {{ t('settingsPanels.insights.apiUnavailable') }}
    </div>
    <div class="insights-toolbar">
      <span class="insights-title">{{ t('settingsPanels.insights.title', { days: trends?.days ?? 14 }) }}</span>
      <div class="insights-actions">
        <el-button :loading="exporting" @click="handleExport('json')">
          <el-icon><Download /></el-icon>
          {{ t('settingsPanels.insights.exportJson') }}
        </el-button>
        <el-button :loading="exporting" @click="handleExport('csv')">
          <el-icon><Download /></el-icon>
          {{ t('settingsPanels.insights.exportCsv') }}
        </el-button>
        <el-button @click="refreshAll">
          <el-icon><Refresh /></el-icon>
          {{ t('settingsPanels.insights.refresh') }}
        </el-button>
      </div>
    </div>

    <p v-if="trends && !trends.sampleSufficient" class="insights-note">
      {{ t('settingsPanels.insights.sampleGateWarn', { n: trends.sampleGate }) }}
    </p>

    <div class="insights-stats">
      <div class="insights-stat">
        <span class="insights-stat__label">{{ t('settingsPanels.insights.statRuns') }}</span>
        <span class="insights-stat__value">{{ comparison?.current.sampleSize ?? '—' }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.sampleSize, comparison?.previous.sampleSize, 'relative') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">{{ t('settingsPanels.insights.rate') }}</span>
        <span class="insights-stat__value">{{ fmtPct(comparison?.current.successRate) }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.successRate, comparison?.previous.successRate, 'rate') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">{{ t('settingsPanels.insights.statP95') }}</span>
        <span class="insights-stat__value">{{ fmtMs(comparison?.current.p95Ms) }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.p95Ms, comparison?.previous.p95Ms, 'relative') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">{{ t('settingsPanels.insights.statCost') }}</span>
        <span class="insights-stat__value">{{ comparison ? fmtMoney(comparison.current.costUsd) : '—' }}</span>
        <span class="insights-stat__delta">{{ comparison ? deltaText(comparison.current.costUsd, comparison.previous.costUsd, 'relative') : t('settingsPanels.insights.noBaseline') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">{{ t('settingsPanels.insights.statToolFail') }}</span>
        <span class="insights-stat__value">{{ comparison?.current.toolFailures ?? '—' }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.toolFailures, comparison?.previous.toolFailures, 'relative') }}</span>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header"><span>{{ t('settingsPanels.insights.profile.title') }}</span></div>
      <div v-if="loadingProfile" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="profileFailed || !profile" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="profile.stats.totalRuns === 0" class="insights-empty">
        {{ t('settingsPanels.insights.profile.emptyLedger') }}
      </div>
      <div v-else-if="profile.stats.totalRuns < profile.minRuns" class="insights-empty">
        {{ t('settingsPanels.insights.profile.belowMin', { cur: profile.stats.totalRuns, min: profile.minRuns }) }}
      </div>
      <div v-else class="insights-profile">
        <p class="insights-note">
          {{ t('settingsPanels.insights.profile.desc') }}
        </p>
        <div class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.sample') }}</span>
          <span class="insights-profile__value">
            {{ t('settingsPanels.insights.profile.runs', { n: profile.stats.totalRuns }) }}<template v-if="profilePeriod(profile.stats)">{{ t('settingsPanels.insights.profile.periodParen', { period: profilePeriod(profile.stats) }) }}</template>
          </span>
        </div>
        <div class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.rate') }}</span>
          <span class="insights-profile__value">
            <template v-if="profile.stats.successRate !== null">
              {{ fmtPct(profile.stats.successRate ?? undefined) }}{{ t('settingsPanels.insights.profile.decidedParen', { ok: profile.stats.successRuns, decided: profile.stats.decidedRuns }) }}
            </template>
            <template v-else>{{ t('settingsPanels.insights.profile.noDecided') }}</template>
          </span>
        </div>
        <div class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.avgDuration') }}</span>
          <span class="insights-profile__value">
            {{ profile.stats.avgDurationMs !== null ? fmtMs(profile.stats.avgDurationMs ?? undefined) : t('settingsPanels.insights.profile.noDuration') }}
          </span>
        </div>
        <div v-if="profile.stats.topModels.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.topModels') }}</span>
          <span class="insights-profile__value">{{ profileModels(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.topSkills.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.topSkills') }}</span>
          <span class="insights-profile__value">{{ profileSkills(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.topHours.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.peakHours') }}</span>
          <span class="insights-profile__value">{{ profileHours(profile.stats) }}{{ t('settingsPanels.insights.profile.localTz') }}</span>
        </div>
        <div v-if="profile.stats.topTools.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.topTools') }}</span>
          <span class="insights-profile__value">{{ profileTools(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.approvalStats" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.approvalBehavior') }}</span>
          <span class="insights-profile__value">
            {{ t('settingsPanels.insights.profile.approvalStats', { req: profile.stats.approvalStats.requested, ok: profile.stats.approvalStats.approved, denied: profile.stats.approvalStats.denied, timedOut: profile.stats.approvalStats.timedOut }) }}
          </span>
        </div>
        <div v-if="profile.stats.topErrorCodes.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.failTypes') }}</span>
          <span class="insights-profile__value">{{ profileErrorCodes(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.avgIterations !== null" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.profile.avgIterations') }}</span>
          <span class="insights-profile__value">{{ t('settingsPanels.insights.profile.iterationsUnit', { n: profile.stats.avgIterations }) }}</span>
        </div>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">{{ t('settingsPanels.insights.trends.title') }}</div>
      <div v-if="loadingTrends" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="trendsFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!trends || trends.buckets.every(b => b.total === 0)" class="insights-empty">
        {{ t('settingsPanels.insights.trends.empty', { days: trends?.days ?? 14 }) }}
      </div>
      <div v-else class="insights-trends">
        <div
          v-for="bucket in trends.buckets"
          :key="bucket.dateKey"
          :class="['insights-trend-row', { 'is-empty': bucket.total === 0 }]"
        >
          <span class="insights-trend-row__date">{{ bucket.dateKey }}</span>
          <div class="insights-trend-row__track">
            <div class="insights-trend-row__bar" :style="{ width: barWidth(bucket.total) }"></div>
          </div>
          <span class="insights-trend-row__count">{{ bucket.total }}</span>
          <span class="insights-trend-row__meta">{{ t('settingsPanels.insights.trends.rowMeta', { ok: bucket.success, failed: bucket.failed, cancelled: bucket.cancelled }) }}</span>
          <span class="insights-trend-row__meta">{{ t('settingsPanels.insights.trends.rowRate', { rate: fmtPct(bucket.successRate) }) }}</span>
          <span class="insights-trend-row__meta">p95 {{ fmtMs(bucket.p95Ms) }}</span>
          <span class="insights-trend-row__meta">{{ fmtMoney(bucket.costUsd) }}</span>
        </div>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header"><span>{{ t('settingsPanels.insights.coverage.title') }}</span></div>
      <div v-if="loadingCoverage || loadingPricing" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="coverageFailed && pricingFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else class="insights-pricing">
        <div v-if="coverage" class="insights-profile__row">
          <span class="insights-profile__label">{{ t('settingsPanels.insights.coverage.rateLabel') }}</span>
          <span class="insights-profile__value">
            <template v-if="typeof coverage.summary.cost.coverageRate === 'number'">
              {{ fmtPct(coverage.summary.cost.coverageRate) }}{{ t('settingsPanels.insights.coverage.rateValue', { known: coverage.summary.cost.knownCostRuns, unpriced: coverage.summary.cost.unpricedRuns }) }}
            </template>
            <template v-else>{{ t('settingsPanels.insights.coverage.noCostSample') }}</template>
          </span>
        </div>
        <p v-if="coverage && coverage.summary.cost.unpricedRuns > 0" class="insights-note">
          {{ t('settingsPanels.insights.coverage.unpricedNote') }}
        </p>
        <div v-if="pricingFailed" class="insights-empty">{{ t('settingsPanels.insights.coverage.pricingFailed') }}</div>
        <div v-else-if="pricingList.length > 0" class="insights-pricing__table">
          <div v-for="entry in pricingList" :key="entry.model" class="insights-profile__row">
            <span class="insights-profile__label">{{ entry.model }}<span v-if="entry.custom" class="insights-pricing__custom">{{ t('settingsPanels.insights.coverage.custom') }}</span></span>
            <span class="insights-profile__value">{{ t('settingsPanels.insights.coverage.priceValue', { input: entry.inputPer1kUsd, output: entry.outputPer1kUsd }) }}</span>
          </div>
        </div>
        <div class="insights-pricing__form">
          <div class="insights-pricing__form-header">
            <span class="insights-pricing__form-title">{{ t('settingsPanels.insights.coverage.formTitle') }}</span>
            <el-button :loading="pricingSaving" @click="savePricing">{{ t('settingsPanels.insights.coverage.save') }}</el-button>
          </div>
          <div class="insights-pricing__grid">
            <label class="insights-pricing__field insights-pricing__field-wide">
              <span>{{ t('settingsPanels.insights.coverage.modelLabel') }}</span>
              <el-input v-model="pricingForm.model" :placeholder="t('settingsPanels.insights.coverage.modelPlaceholder')" />
            </label>
            <label class="insights-pricing__field">
              <span>{{ t('settingsPanels.insights.coverage.inputLabel') }}</span>
              <el-input-number v-model="pricingForm.inputPer1kUsd" :min="0" :step="0.001" controls-position="right" />
            </label>
            <label class="insights-pricing__field">
              <span>{{ t('settingsPanels.insights.coverage.outputLabel') }}</span>
              <el-input-number v-model="pricingForm.outputPer1kUsd" :min="0" :step="0.001" controls-position="right" />
            </label>
          </div>
        </div>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>{{ t('settingsPanels.insights.breakdown.title') }}</span>
        <div class="insights-filters">
          <button
            v-for="item in BREAKDOWN_DIMENSIONS"
            :key="item.key"
            type="button"
            :class="['insights-filter', { 'is-active': breakdownDimension === item.key }]"
            @click="selectBreakdownDimension(item.key)"
          >
            {{ t(`settingsPanels.insights.dims.${item.key}`) }}
          </button>
        </div>
      </div>
      <div v-if="loadingBreakdown" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="breakdownFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!breakdown || breakdown.buckets.length === 0" class="insights-empty">
        {{ t('settingsPanels.insights.breakdown.empty', { days: breakdown?.days ?? 14 }) }}
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head">
            <span class="insights-breakdown__key">{{ t('settingsPanels.insights.breakdown.dimValue') }}</span>
            <span>{{ t('settingsPanels.insights.profile.sample') }}</span>
            <span>{{ t('settingsPanels.insights.breakdown.finalState') }}</span>
            <span>{{ t('settingsPanels.insights.rate') }}</span>
            <span>p95</span>
            <span>{{ t('settingsPanels.insights.statCost') }}</span>
            <span>{{ t('settingsPanels.insights.statToolFail') }}</span>
          </div>
          <div v-for="bucket in breakdown.buckets" :key="bucket.key" class="insights-breakdown__row">
            <span class="insights-breakdown__key" :title="bucket.key">{{ bucket.key }}</span>
            <span>{{ bucket.sampleSize }}</span>
            <span>{{ bucket.terminal }}</span>
            <span>{{ fmtPct(bucket.successRate) }}</span>
            <span>{{ fmtMs(bucket.p95Ms) }}</span>
            <span>{{ fmtMoney(bucket.costUsd) }}</span>
            <span>{{ bucket.toolFailures }}</span>
          </div>
        </div>
        <p v-if="breakdown.truncated" class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.breakdown.footer', { distinct: breakdown.distinctCount, shown: breakdown.buckets.length }) }}
        </p>
        <p v-if="!breakdown.sampleSufficient" class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.breakdown.gateWarn', { gate: breakdown.sampleGate }) }}
        </p>
        <p v-for="note in breakdown.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>{{ t('settingsPanels.insights.forecast.title') }}</span>
      </div>
      <div v-if="loadingForecast" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="forecastFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!forecast || forecast.entries.length === 0" class="insights-empty">
        {{ t('settingsPanels.insights.forecast.empty', { days: forecast?.days ?? 14 }) }}
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--forecast">
            <span class="insights-breakdown__key">{{ t('settingsPanels.insights.forecast.model') }}</span>
            <span>{{ t('settingsPanels.insights.profile.sample') }}</span>
            <span>{{ t('settingsPanels.insights.forecast.avgCost') }}</span>
            <span>{{ t('settingsPanels.insights.forecast.p95Cost') }}</span>
            <span>{{ t('settingsPanels.insights.forecast.avgToken') }}</span>
            <span>{{ t('settingsPanels.insights.forecast.confidence') }}</span>
          </div>
          <div v-for="entry in forecast.entries" :key="entry.key" class="insights-breakdown__row insights-breakdown__row--forecast">
            <span class="insights-breakdown__key" :title="entry.key">{{ entry.key }}</span>
            <span>{{ entry.samples }}</span>
            <span>{{ fmtMoney(entry.avgCostUsd) }}</span>
            <span>{{ fmtMoney(entry.p95CostUsd) }}</span>
            <span>{{ entry.avgTotalTokens }}</span>
            <span>{{ confidenceLabel(entry.confidence) }}</span>
          </div>
        </div>
        <p v-if="forecast.excludedRuns > 0" class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.forecast.excluded', { n: forecast.excludedRuns, min: forecast.minSamples }) }}
        </p>
        <p class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.forecast.scope', { priced: forecast.pricedRuns, unpriced: forecast.unpricedRuns, unattributed: forecast.unattributedRuns }) }}
        </p>
        <p v-for="note in forecast.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>{{ t('settingsPanels.insights.evidence.title') }}</span>
      </div>
      <div v-if="loadingEvidence" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="evidenceFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!evidence || evidence.entries.length === 0" class="insights-empty">
        {{ t('settingsPanels.insights.evidence.empty', { days: evidence?.days ?? 14 }) }}
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--evidence">
            <span class="insights-breakdown__key">Provider</span>
            <span>{{ t('settingsPanels.insights.profile.sample') }}</span>
            <span>{{ t('settingsPanels.insights.evidence.successFail') }}</span>
            <span>{{ t('settingsPanels.insights.rate') }}</span>
            <span>{{ t('settingsPanels.insights.profile.avgDuration') }}</span>
            <span>{{ t('settingsPanels.insights.evidence.avgCost') }}</span>
            <span>{{ t('settingsPanels.insights.forecast.confidence') }}</span>
          </div>
          <div v-for="entry in evidence.entries" :key="entry.providerId" class="insights-breakdown__row insights-breakdown__row--evidence">
            <span class="insights-breakdown__key" :title="entry.providerId">{{ entry.providerId }}</span>
            <span>{{ entry.samples }}</span>
            <span>{{ entry.successes }}/{{ entry.failures }}</span>
            <span>{{ fmtPct(entry.successRate) }}</span>
            <span>{{ entry.avgDurationMs === null ? '—' : fmtMs(entry.avgDurationMs) }}</span>
            <span>{{ entry.avgCostUsd === null ? '—' : fmtMoney(entry.avgCostUsd) }}</span>
            <span>{{ confidenceLabel(entry.confidence) }}</span>
          </div>
        </div>
        <p v-if="evidence.excludedRuns > 0" class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.evidence.excluded', { n: evidence.excludedRuns, min: evidence.minSamples }) }}
        </p>
        <p class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.evidence.scope', { attributed: evidence.attributedRuns, unattributed: evidence.unattributedRuns }) }}
        </p>
        <p v-for="note in evidence.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
        <template v-if="evidence.models && evidence.models.entries.length > 0">
          <div class="insights-model-drilldown">
            <div class="insights-model-drilldown__title">{{ t('settingsPanels.insights.modelDrill.title') }}</div>
            <div class="insights-breakdown">
              <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--model-evidence">
                <span class="insights-breakdown__key">Provider</span>
                <span>Model</span>
                <span>{{ t('settingsPanels.insights.profile.sample') }}</span>
                <span>{{ t('settingsPanels.insights.evidence.successFail') }}</span>
                <span>{{ t('settingsPanels.insights.rate') }}</span>
                <span>{{ t('settingsPanels.insights.profile.avgDuration') }}</span>
                <span>{{ t('settingsPanels.insights.modelDrill.avgCost') }}</span>
                <span>{{ t('settingsPanels.insights.forecast.confidence') }}</span>
              </div>
              <div
                v-for="entry in evidence.models.entries"
                :key="`${entry.providerId}|${entry.model}`"
                class="insights-breakdown__row insights-breakdown__row--model-evidence"
              >
                <span class="insights-breakdown__key" :title="entry.providerId">{{ entry.providerId }}</span>
                <span class="insights-breakdown__key" :title="entry.model">{{ entry.model }}</span>
                <span>{{ entry.samples }}</span>
                <span>{{ entry.successes }}/{{ entry.failures }}</span>
                <span>{{ fmtPct(entry.successRate) }}</span>
                <span>{{ entry.avgDurationMs === null ? '—' : fmtMs(entry.avgDurationMs) }}</span>
                <span>{{ entry.avgCostUsd === null ? '—' : fmtMoney(entry.avgCostUsd) }}</span>
                <span>{{ confidenceLabel(entry.confidence) }}</span>
              </div>
            </div>
            <p v-if="evidence.models.excludedRuns > 0" class="insights-note insights-note--dim">
              {{ t('settingsPanels.insights.modelDrill.excluded', { n: evidence.models.excludedRuns, min: evidence.models.minSamples }) }}
            </p>
            <p class="insights-note insights-note--dim">
              {{ t('settingsPanels.insights.modelDrill.scope', { attributed: evidence.models.attributedRuns, unattributed: evidence.models.unattributedModelRuns, unattributedModel: evidence.models.unattributedRuns }) }}
            </p>
            <p v-for="note in evidence.models.limitations" :key="note" class="insights-note insights-note--dim">
              {{ note }}
            </p>
          </div>
        </template>
        <p v-else-if="evidence.models" class="insights-note insights-note--dim">
          {{ t('settingsPanels.insights.modelDrill.empty', { days: evidence.models.days }) }}
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>{{ t('settingsPanels.insights.anomalies.title') }}</span>
        <div class="insights-filters">
          <button
            v-for="item in ANOMALY_FILTERS"
            :key="item.key"
            type="button"
            :class="['insights-filter', { 'is-active': anomalyFilter === item.key }]"
            @click="selectFilter(item.key)"
          >
            {{ t(`settingsPanels.insights.filters.${item.key}`) }}
          </button>
        </div>
      </div>
      <div v-if="loadingAnomalies" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="anomaliesFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!anomalies || anomalies.runs.length === 0" class="insights-empty">
        {{ t('settingsPanels.insights.anomalies.empty') }}
      </div>
      <div v-else class="insights-runs">
        <div v-for="run in anomalies.runs" :key="run.id" class="insights-run">
          <button type="button" class="insights-run__row" @click="toggleRun(run.id)">
            <span class="insights-run__cell insights-run__cell--time">{{ fmtTime(run.startedAt) }}</span>
            <span class="insights-run__cell">{{ run.source }}</span>
            <span :class="['insights-run__cell', 'insights-run__status', `is-${run.status}`]">{{ statusLabel(run.status) }}</span>
            <span class="insights-run__cell insights-run__cell--model">{{ run.model || '—' }}</span>
            <span class="insights-run__cell">{{ fmtMs(run.durationMs) }}</span>
            <span class="insights-run__cell">{{ costText(run) }}</span>
            <span v-if="run.errorCode" class="insights-run__cell insights-run__cell--error">{{ run.errorCode }}</span>
          </button>
          <div v-if="expandedRunId === run.id" class="insights-run__detail">
            <div class="insights-detail-grid">
              <span class="insights-detail-grid__label">runId</span>
              <span class="insights-detail-grid__value">{{ run.runId }}</span>
              <span class="insights-detail-grid__label">{{ t('settingsPanels.insights.anomalies.session') }}</span>
              <span class="insights-detail-grid__value">{{ run.conversationId }}</span>
              <span class="insights-detail-grid__label">{{ t('settingsPanels.insights.anomalies.providerModel') }}</span>
              <span class="insights-detail-grid__value">{{ run.provider || '—' }} / {{ run.model || '—' }}</span>
              <span class="insights-detail-grid__label">{{ t('settingsPanels.insights.anomalies.iterTools') }}</span>
              <span class="insights-detail-grid__value">{{ t('settingsPanels.insights.anomalies.iterToolsVal', { iter: run.iterations, tools: run.toolCallCount, fail: run.toolFailureCount }) }}</span>
              <span class="insights-detail-grid__label">{{ t('settingsPanels.insights.anomalies.approval') }}</span>
              <span class="insights-detail-grid__value">{{ t('settingsPanels.insights.anomalies.approvalVal', { req: run.approvalRequested, ok: run.approvalApproved, denied: run.approvalDenied, timedOut: run.approvalTimedOut }) }}</span>
              <span class="insights-detail-grid__label">Token</span>
              <span class="insights-detail-grid__value">{{ t('settingsPanels.insights.anomalies.tokensVal', { prompt: run.promptTokens, completion: run.completionTokens, total: run.totalTokens }) }}</span>
              <span class="insights-detail-grid__label">{{ t('settingsPanels.insights.statCost') }}</span>
              <span class="insights-detail-grid__value">{{ fmtMoney(run.costUsd) }}（{{ run.costStatus }}）</span>
              <span v-if="run.appliedSkills.length" class="insights-detail-grid__label">{{ t('settingsPanels.insights.anomalies.skills') }}</span>
              <span v-if="run.appliedSkills.length" class="insights-detail-grid__value">{{ run.appliedSkills.join(listSeparator()) }}</span>
            </div>
            <div v-if="run.tools.length" class="insights-detail-tools">
              <span class="insights-detail-tools__label">{{ t('settingsPanels.insights.anomalies.toolsDetail') }}</span>
              <ul class="insights-detail-tools__list">
                <li v-for="tool in run.tools.slice(0, 8)" :key="tool.name">
                  {{ t('settingsPanels.insights.anomalies.toolRow', { name: tool.name, calls: tool.calls, fail: tool.failures }) }}
                </li>
              </ul>
            </div>
          </div>
        </div>
        <p v-if="anomalies && anomalies.total > anomalies.runs.length" class="insights-note">
          {{ t('settingsPanels.insights.anomalies.footer', { total: anomalies.total, shown: anomalies.runs.length }) }}
        </p>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header"><span>{{ t('settingsPanels.insights.attribution.title') }}</span></div>
      <div v-if="loadingAttribution" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="attributionFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="!attribution || attribution.totalFailures === 0" class="insights-empty">
        {{ t('settingsPanels.insights.attribution.empty') }}
      </div>
      <div v-else class="insights-attribution">
        <div
          v-for="bucket in attribution.buckets"
          :key="bucket.category"
          class="insights-attribution-row"
        >
          <span class="insights-attribution-row__label">{{ categoryLabel(bucket.category) }}</span>
          <div class="insights-attribution-row__track">
            <div
              class="insights-attribution-row__bar"
              :style="{ width: attributionBarWidth(bucket.count) }"
            ></div>
          </div>
          <span class="insights-attribution-row__count">{{ bucket.count }}</span>
          <span class="insights-attribution-row__meta">{{ fmtPct(bucket.rate) }}</span>
        </div>
        <p class="insights-note">
          {{ t('settingsPanels.insights.attribution.footer', { total: attribution.totalFailures, attributed: attribution.attributed }) }}
        </p>
        <p class="insights-note insights-note--dim">{{ attribution.limitations[0] }}</p>
        <p class="insights-note insights-note--dim">{{ attribution.limitations[1] }}</p>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>{{ t('settingsPanels.insights.alerts.title') }}</span>
        <el-switch
          :model-value="alerts?.notificationsEnabled ?? false"
          size="small"
          @change="(v: unknown) => toggleNotifications(Boolean(v))"
        />
      </div>
      <div v-if="loadingAlerts" class="insights-empty">{{ t('settingsPanels.insights.loading') }}</div>
      <div v-else-if="alertsFailed" class="insights-empty">{{ t('settingsPanels.insights.loadFailed') }}</div>
      <div v-else-if="alerts" class="insights-alerts">
        <template v-if="alerts.recentAlerts.length > 0">
          <div
            v-for="alert in alerts.recentAlerts"
            :key="alert.id"
            class="insights-alert"
          >
            <span
              class="insights-alert__badge"
              :class="{ 'insights-alert__badge--critical': alert.severity === 'critical' }"
            >
              {{ alert.severity === 'critical' ? t('settingsPanels.insights.alerts.critical') : t('settingsPanels.insights.alerts.warning') }}
            </span>
            <div class="insights-alert__body">
              <span class="insights-alert__title">{{ alert.title }}</span>
              <span class="insights-alert__message">{{ alert.message }}</span>
            </div>
            <span class="insights-alert__time">{{ fmtTime(alert.firedAt) }}</span>
          </div>
        </template>
        <div v-else class="insights-empty">{{ t('settingsPanels.insights.alerts.none') }}</div>
        <div class="insights-alerts__rules">
          <div v-for="rule in alerts.rules" :key="rule.id" class="insights-alerts__rule">
            <div class="insights-alerts__rule-info">
              <span class="insights-alerts__rule-title">{{ rule.title }}</span>
              <span class="insights-alerts__rule-desc">{{ rule.description }}</span>
            </div>
            <span v-if="rule.lastFiredAt" class="insights-alerts__rule-fired">
              {{ t('settingsPanels.insights.alerts.lastFired', { time: fmtTime(rule.lastFiredAt) }) }}
            </span>
            <el-switch
              :model-value="rule.enabled"
              size="small"
              @change="(v: unknown) => toggleAlertRule(rule.id, Boolean(v))"
            />
          </div>
        </div>
        <div v-if="thresholdForm" class="insights-alerts__thresholds">
          <div class="insights-alerts__thresholds-header">
            <span class="insights-alerts__thresholds-title">{{ t('settingsPanels.insights.alerts.thresholdsTitle') }}</span>
            <el-button size="small" @click="saveThresholds">{{ t('settingsPanels.insights.alerts.saveThresholds') }}</el-button>
          </div>
          <div class="insights-alerts__threshold-grid">
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.consecutiveFail') }}</span>
              <el-input-number v-model="thresholdForm.consecutiveFailuresCount" :min="2" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.rateMinSample') }}</span>
              <el-input-number v-model="thresholdForm.successRateMinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.rateThreshold') }}</span>
              <el-input-number v-model="thresholdForm.successRateThresholdPercent" :min="1" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.p95MinSample') }}</span>
              <el-input-number v-model="thresholdForm.p95MinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.p95Threshold') }}</span>
              <el-input-number v-model="thresholdForm.p95ThresholdSeconds" :min="1" :max="86400" :step="10" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.spikeMinSample') }}</span>
              <el-input-number v-model="thresholdForm.spikeMinSamplesPerWindow" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.spikeThreshold') }}</span>
              <el-input-number v-model="thresholdForm.spikePercentPoints" :min="1" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.costMinRuns') }}</span>
              <el-input-number v-model="thresholdForm.costMinKnownRuns" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.costThreshold') }}</span>
              <el-input-number v-model="thresholdForm.costThresholdUsd" :min="0.01" :max="100000" :step="1" :precision="2" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.unitCostMinSample') }}</span>
              <el-input-number v-model="thresholdForm.forecastMinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>{{ t('settingsPanels.insights.alerts.unitCostThreshold') }}</span>
              <el-input-number v-model="thresholdForm.forecastThresholdUsd" :min="0.01" :max="100000" :step="0.1" :precision="2" size="small" controls-position="right" />
            </label>
          </div>
          <p class="insights-note insights-note--dim">{{ t('settingsPanels.insights.alerts.windowNote') }}</p>
        </div>
        <div v-if="alerts.suppressed.length > 0" class="insights-alerts__suppressed">
          <p
            v-for="item in alerts.suppressed"
            :key="item.ruleId"
            class="insights-note insights-note--dim"
          >
            {{ ruleTitle(item.ruleId) }}：{{ item.reason }}
          </p>
        </div>
        <p v-for="note in alerts.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
      </div>
    </div>

    <p v-if="trends" class="insights-retention">
      {{ t('settingsPanels.insights.retentionNote', { max: trends.retention.maxRuns, stored: trends.retention.stored }) }}
    </p>
  </div>
</template>

<style scoped src="./InsightsDashboard.css"></style>
