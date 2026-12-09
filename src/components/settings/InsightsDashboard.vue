<script setup lang="ts">
/**
 * P1-9 观测看板（设置 → 观测看板）
 *
 * 数据源全部是本地只读出口：AgentRunMetrics 账本聚合（趋势）、
 * 异常下钻（anomalies）与指标导出（export）。页面只呈现、不二次加工：
 * 成功率按终态样本口径，p50/p95 只统计成功 run，样本不足与无对比基线
 * 都如实标注，不把只读聚合冒充完整可观测平台。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Download, Refresh } from '@element-plus/icons-vue'
import type {
  AgentRunAnomaliesResult,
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

const ANOMALY_FILTERS = [
  { key: 'failed', label: '失败' },
  { key: 'cancelled', label: '已取消' },
  { key: 'incomplete', label: '未完成' },
  { key: 'unpriced', label: '未定价' },
  { key: 'all', label: '全部' },
] as const

/** 【P1-9 多维下钻】维度选项(与 RunBreakdown 的 RunBreakdownDimension 对齐) */
const BREAKDOWN_DIMENSIONS = [
  { key: 'model', label: '模型' },
  { key: 'source', label: '来源' },
  { key: 'skill', label: '技能' },
  { key: 'toolCategory', label: '工具类别' },
  { key: 'hour', label: '时段' },
] as const

const STATUS_LABELS: Record<string, string> = {
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
  unknown: '未完成',
}

const CATEGORY_LABELS: Record<string, string> = {
  checkpoint: '检查点守卫',
  'fail-closed': '失败关闭',
  approval: '审批受阻',
  tool: '工具失败',
  exception: '未处理异常',
  'run-error': '运行错误',
  unknown: '证据不足',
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
  return CATEGORY_LABELS[category] ?? category
}

/** 【P1-6 预算预测】置信度分档文案(门槛:low<10 / medium<30 / high>=30) */
const CONFIDENCE_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
}

function confidenceLabel(level: string): string {
  return CONFIDENCE_LABELS[level] ?? level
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
    return new Date(ts).toLocaleString()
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
  if (typeof current !== 'number' || typeof previous !== 'number') return '无对比基线'
  if (kind === 'rate') {
    const pp = (current - previous) * 100
    return `${pp >= 0 ? '+' : ''}${pp.toFixed(1)}pp`
  }
  if (previous === 0) return current === 0 ? '持平' : '新增'
  const pct = ((current - previous) / previous) * 100
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%`
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

function costText(run: AgentRunRecordView): string {
  if (run.costStatus === 'unpriced') return '未定价'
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
  return stats.topModels.map((m) => `${m.provider}/${m.model}(${m.uses} 次)`).join('、')
}

function profileSkills(stats: UserProfileStatsView): string {
  return stats.topSkills.map((s) => `${s.name}(${s.uses} 次)`).join('、')
}

function profileHours(stats: UserProfileStatsView): string {
  return stats.topHours.map((h) => `${h.hour} 时`).join(' / ')
}

function profileTools(stats: UserProfileStatsView): string {
  return stats.topTools
    .map((t) => (t.failures > 0 ? `${t.name}(${t.calls} 次, ${t.failures} 失败)` : `${t.name}(${t.calls} 次)`))
    .join('、')
}

function profileErrorCodes(stats: UserProfileStatsView): string {
  return stats.topErrorCodes.map((e) => `${e.errorCode}(${e.runs} 次)`).join('、')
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
      ElMessage.error(result?.error ?? '告警配置失败')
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
    if (!result?.success || !payload) throw new Error(result?.error || '导出失败')
    downloadText(
      payload.filename,
      payload.content,
      format === 'csv' ? 'text/csv' : 'application/json',
    )
    ElMessage.success(`已导出 ${payload.filename}`)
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
}

onMounted(refreshAll)
</script>

<template>
  <div class="insights-dashboard">
    <div class="insights-toolbar">
      <span class="insights-title">Agent 运行观测（最近 {{ trends?.days ?? 14 }} 天）</span>
      <div class="insights-actions">
        <el-button size="small" :loading="exporting" @click="handleExport('json')">
          <el-icon><Download /></el-icon>
          导出 JSON
        </el-button>
        <el-button size="small" :loading="exporting" @click="handleExport('csv')">
          <el-icon><Download /></el-icon>
          导出 CSV
        </el-button>
        <el-button size="small" @click="refreshAll">
          <el-icon><Refresh /></el-icon>
          刷新
        </el-button>
      </div>
    </div>

    <p v-if="trends && !trends.sampleSufficient" class="insights-note">
      当前窗口终态样本不足 {{ trends.sampleGate }} 个，指标仅供参考，不能作为发布证据。
    </p>

    <div class="insights-stats">
      <div class="insights-stat">
        <span class="insights-stat__label">运行数</span>
        <span class="insights-stat__value">{{ comparison?.current.sampleSize ?? '—' }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.sampleSize, comparison?.previous.sampleSize, 'relative') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">成功率</span>
        <span class="insights-stat__value">{{ fmtPct(comparison?.current.successRate) }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.successRate, comparison?.previous.successRate, 'rate') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">p95 时长</span>
        <span class="insights-stat__value">{{ fmtMs(comparison?.current.p95Ms) }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.p95Ms, comparison?.previous.p95Ms, 'relative') }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">成本</span>
        <span class="insights-stat__value">{{ comparison ? fmtMoney(comparison.current.costUsd) : '—' }}</span>
        <span class="insights-stat__delta">{{ comparison ? deltaText(comparison.current.costUsd, comparison.previous.costUsd, 'relative') : '无对比基线' }}</span>
      </div>
      <div class="insights-stat">
        <span class="insights-stat__label">工具失败</span>
        <span class="insights-stat__value">{{ comparison?.current.toolFailures ?? '—' }}</span>
        <span class="insights-stat__delta">{{ deltaText(comparison?.current.toolFailures, comparison?.previous.toolFailures, 'relative') }}</span>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header"><span>用户画像</span></div>
      <div v-if="loadingProfile" class="insights-empty">加载中…</div>
      <div v-else-if="profileFailed || !profile" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="profile.stats.totalRuns === 0" class="insights-empty">
        运行账本为空，尚未归纳用户画像
      </div>
      <div v-else-if="profile.stats.totalRuns < profile.minRuns" class="insights-empty">
        样本不足（{{ profile.stats.totalRuns }}/{{ profile.minRuns }} 次运行），达到门槛后自动归纳
      </div>
      <div v-else class="insights-profile">
        <p class="insights-note">
          系统从运行账本自动归纳的统计偏好，非用户明示偏好；随 agent 上下文注入，账本即唯一真源、按需派生。
        </p>
        <div class="insights-profile__row">
          <span class="insights-profile__label">样本</span>
          <span class="insights-profile__value">
            {{ profile.stats.totalRuns }} 次运行<template v-if="profilePeriod(profile.stats)">（{{ profilePeriod(profile.stats) }}）</template>
          </span>
        </div>
        <div class="insights-profile__row">
          <span class="insights-profile__label">成功率</span>
          <span class="insights-profile__value">
            <template v-if="profile.stats.successRate !== null">
              {{ fmtPct(profile.stats.successRate ?? undefined) }}（{{ profile.stats.successRuns }}/{{ profile.stats.decidedRuns }} 次已判定）
            </template>
            <template v-else>无已判定样本</template>
          </span>
        </div>
        <div class="insights-profile__row">
          <span class="insights-profile__label">平均耗时</span>
          <span class="insights-profile__value">
            {{ profile.stats.avgDurationMs !== null ? fmtMs(profile.stats.avgDurationMs ?? undefined) : '无有效耗时记录' }}
          </span>
        </div>
        <div v-if="profile.stats.topModels.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">常用模型</span>
          <span class="insights-profile__value">{{ profileModels(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.topSkills.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">常用技能</span>
          <span class="insights-profile__value">{{ profileSkills(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.topHours.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">活跃高峰</span>
          <span class="insights-profile__value">{{ profileHours(profile.stats) }}（本地时区）</span>
        </div>
        <div v-if="profile.stats.topTools.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">常用工具</span>
          <span class="insights-profile__value">{{ profileTools(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.approvalStats" class="insights-profile__row">
          <span class="insights-profile__label">审批行为</span>
          <span class="insights-profile__value">
            需审批 {{ profile.stats.approvalStats.requested }} 次 · 批准 {{ profile.stats.approvalStats.approved }} / 拒绝 {{ profile.stats.approvalStats.denied }} / 超时 {{ profile.stats.approvalStats.timedOut }}
          </span>
        </div>
        <div v-if="profile.stats.topErrorCodes.length > 0" class="insights-profile__row">
          <span class="insights-profile__label">常见失败类型</span>
          <span class="insights-profile__value">{{ profileErrorCodes(profile.stats) }}</span>
        </div>
        <div v-if="profile.stats.avgIterations !== null" class="insights-profile__row">
          <span class="insights-profile__label">平均迭代</span>
          <span class="insights-profile__value">{{ profile.stats.avgIterations }} 轮/次</span>
        </div>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">每日趋势</div>
      <div v-if="loadingTrends" class="insights-empty">加载中…</div>
      <div v-else-if="trendsFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!trends || trends.buckets.every(b => b.total === 0)" class="insights-empty">
        最近 {{ trends?.days ?? 14 }} 天暂无运行记录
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
          <span class="insights-trend-row__meta">成功 {{ bucket.success }} / 失败 {{ bucket.failed }} / 取消 {{ bucket.cancelled }}</span>
          <span class="insights-trend-row__meta">成功率 {{ fmtPct(bucket.successRate) }}</span>
          <span class="insights-trend-row__meta">p95 {{ fmtMs(bucket.p95Ms) }}</span>
          <span class="insights-trend-row__meta">{{ fmtMoney(bucket.costUsd) }}</span>
        </div>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>多维下钻</span>
        <div class="insights-filters">
          <button
            v-for="item in BREAKDOWN_DIMENSIONS"
            :key="item.key"
            type="button"
            :class="['insights-filter', { 'is-active': breakdownDimension === item.key }]"
            @click="selectBreakdownDimension(item.key)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <div v-if="loadingBreakdown" class="insights-empty">加载中…</div>
      <div v-else-if="breakdownFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!breakdown || breakdown.buckets.length === 0" class="insights-empty">
        最近 {{ breakdown?.days ?? 14 }} 天暂无可分桶的运行
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head">
            <span class="insights-breakdown__key">维度值</span>
            <span>样本</span>
            <span>终态</span>
            <span>成功率</span>
            <span>p95</span>
            <span>成本</span>
            <span>工具失败</span>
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
          共 {{ breakdown.distinctCount }} 个维度值，按样本量显示前 {{ breakdown.buckets.length }} 个。
        </p>
        <p v-if="!breakdown.sampleSufficient" class="insights-note insights-note--dim">
          当前窗口终态样本不足（门槛 {{ breakdown.sampleGate }}），分桶比率仅供参考。
        </p>
        <p v-for="note in breakdown.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>预算预测</span>
      </div>
      <div v-if="loadingForecast" class="insights-empty">加载中…</div>
      <div v-else-if="forecastFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!forecast || forecast.entries.length === 0" class="insights-empty">
        最近 {{ forecast?.days ?? 14 }} 天暂无定价已知的完成 run，无法给出预测
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--forecast">
            <span class="insights-breakdown__key">模型</span>
            <span>样本</span>
            <span>平均成本</span>
            <span>p95 成本</span>
            <span>平均 token</span>
            <span>置信度</span>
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
          有 {{ forecast.excludedRuns }} 个样本的模型运行不足 {{ forecast.minSamples }} 次，未产出预测条目。
        </p>
        <p class="insights-note insights-note--dim">
          样本口径：定价已知 {{ forecast.pricedRuns }} 次（另有未定价 {{ forecast.unpricedRuns }} 次、无模型归属 {{ forecast.unattributedRuns }} 次）。
        </p>
        <p v-for="note in forecast.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>路由证据</span>
      </div>
      <div v-if="loadingEvidence" class="insights-empty">加载中…</div>
      <div v-else-if="evidenceFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!evidence || evidence.entries.length === 0" class="insights-empty">
        最近 {{ evidence?.days ?? 14 }} 天暂无带 provider 归属的终态 run，无法给出证据（旧账本 run 未记录 provider 配置 id）
      </div>
      <template v-else>
        <div class="insights-breakdown">
          <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--evidence">
            <span class="insights-breakdown__key">Provider</span>
            <span>样本</span>
            <span>成功/失败</span>
            <span>成功率</span>
            <span>平均耗时</span>
            <span>平均成本</span>
            <span>置信度</span>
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
          有 {{ evidence.excludedRuns }} 次来自样本不足（低于 {{ evidence.minSamples }} 次）的 provider 运行，未产出证据条目。
        </p>
        <p class="insights-note insights-note--dim">
          样本口径：终态带 provider 归属 {{ evidence.attributedRuns }} 次（另有 {{ evidence.unattributedRuns }} 次无 provider 归属，多为旧账本 run）。
        </p>
        <p v-for="note in evidence.limitations" :key="note" class="insights-note insights-note--dim">
          {{ note }}
        </p>
        <template v-if="evidence.models && evidence.models.entries.length > 0">
          <div class="insights-model-drilldown">
            <div class="insights-model-drilldown__title">模型级下钻（Provider × 模型）</div>
            <div class="insights-breakdown">
              <div class="insights-breakdown__row insights-breakdown__row--head insights-breakdown__row--model-evidence">
                <span class="insights-breakdown__key">Provider</span>
                <span>Model</span>
                <span>样本</span>
                <span>成功/失败</span>
                <span>成功率</span>
                <span>平均耗时</span>
                <span>平均成本</span>
                <span>置信度</span>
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
              有 {{ evidence.models.excludedRuns }} 次来自样本不足（低于 {{ evidence.models.minSamples }} 次）的 provider+模型 组合运行，未产出模型级证据条目。
            </p>
            <p class="insights-note insights-note--dim">
              模型级样本口径：终态带 provider 归属 {{ evidence.models.attributedRuns }} 次（另有 {{ evidence.models.unattributedModelRuns }} 次缺 model 字段、{{ evidence.models.unattributedRuns }} 次无 provider 归属）。
            </p>
            <p v-for="note in evidence.models.limitations" :key="note" class="insights-note insights-note--dim">
              {{ note }}
            </p>
          </div>
        </template>
        <p v-else-if="evidence.models" class="insights-note insights-note--dim">
          最近 {{ evidence.models.days }} 天暂无达到样本门槛的 provider+模型 组合，未产出模型级证据。
        </p>
      </template>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>异常下钻</span>
        <div class="insights-filters">
          <button
            v-for="item in ANOMALY_FILTERS"
            :key="item.key"
            type="button"
            :class="['insights-filter', { 'is-active': anomalyFilter === item.key }]"
            @click="selectFilter(item.key)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <div v-if="loadingAnomalies" class="insights-empty">加载中…</div>
      <div v-else-if="anomaliesFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!anomalies || anomalies.runs.length === 0" class="insights-empty">
        该口径下暂无记录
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
              <span class="insights-detail-grid__label">会话</span>
              <span class="insights-detail-grid__value">{{ run.conversationId }}</span>
              <span class="insights-detail-grid__label">Provider / 模型</span>
              <span class="insights-detail-grid__value">{{ run.provider || '—' }} / {{ run.model || '—' }}</span>
              <span class="insights-detail-grid__label">迭代 / 工具调用</span>
              <span class="insights-detail-grid__value">{{ run.iterations }} / {{ run.toolCallCount }}（失败 {{ run.toolFailureCount }}）</span>
              <span class="insights-detail-grid__label">审批</span>
              <span class="insights-detail-grid__value">请求 {{ run.approvalRequested }} / 批准 {{ run.approvalApproved }} / 拒绝 {{ run.approvalDenied }} / 超时 {{ run.approvalTimedOut }}</span>
              <span class="insights-detail-grid__label">Token</span>
              <span class="insights-detail-grid__value">提示 {{ run.promptTokens }} / 输出 {{ run.completionTokens }} / 合计 {{ run.totalTokens }}</span>
              <span class="insights-detail-grid__label">成本</span>
              <span class="insights-detail-grid__value">{{ fmtMoney(run.costUsd) }}（{{ run.costStatus }}）</span>
              <span v-if="run.appliedSkills.length" class="insights-detail-grid__label">技能</span>
              <span v-if="run.appliedSkills.length" class="insights-detail-grid__value">{{ run.appliedSkills.join('、') }}</span>
            </div>
            <div v-if="run.tools.length" class="insights-detail-tools">
              <span class="insights-detail-tools__label">工具明细</span>
              <ul class="insights-detail-tools__list">
                <li v-for="tool in run.tools.slice(0, 8)" :key="tool.name">
                  {{ tool.name }}：{{ tool.calls }} 次（失败 {{ tool.failures }}）
                </li>
              </ul>
            </div>
          </div>
        </div>
        <p v-if="anomalies && anomalies.total > anomalies.runs.length" class="insights-note">
          共命中 {{ anomalies.total }} 条，仅显示最近 {{ anomalies.runs.length }} 条。
        </p>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header"><span>失败归因</span></div>
      <div v-if="loadingAttribution" class="insights-empty">加载中…</div>
      <div v-else-if="attributionFailed" class="insights-empty">加载失败，请点击刷新重试</div>
      <div v-else-if="!attribution || attribution.totalFailures === 0" class="insights-empty">
        暂无失败运行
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
          共 {{ attribution.totalFailures }} 个失败 run，{{ attribution.attributed }} 个命中信号；样本 runId 可在上方异常下钻对照。
        </p>
        <p class="insights-note insights-note--dim">{{ attribution.limitations[0] }}</p>
        <p class="insights-note insights-note--dim">{{ attribution.limitations[1] }}</p>
      </div>
    </div>

    <div class="insights-section">
      <div class="insights-section__header">
        <span>趋势告警</span>
        <el-switch
          :model-value="alerts?.notificationsEnabled ?? false"
          size="small"
          @change="(v: unknown) => toggleNotifications(Boolean(v))"
        />
      </div>
      <div v-if="loadingAlerts" class="insights-empty">加载中…</div>
      <div v-else-if="alertsFailed" class="insights-empty">加载失败，请点击刷新重试</div>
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
              {{ alert.severity === 'critical' ? '严重' : '警告' }}
            </span>
            <div class="insights-alert__body">
              <span class="insights-alert__title">{{ alert.title }}</span>
              <span class="insights-alert__message">{{ alert.message }}</span>
            </div>
            <span class="insights-alert__time">{{ fmtTime(alert.firedAt) }}</span>
          </div>
        </template>
        <div v-else class="insights-empty">最近没有触发告警</div>
        <div class="insights-alerts__rules">
          <div v-for="rule in alerts.rules" :key="rule.id" class="insights-alerts__rule">
            <div class="insights-alerts__rule-info">
              <span class="insights-alerts__rule-title">{{ rule.title }}</span>
              <span class="insights-alerts__rule-desc">{{ rule.description }}</span>
            </div>
            <span v-if="rule.lastFiredAt" class="insights-alerts__rule-fired">
              上次触发 {{ fmtTime(rule.lastFiredAt) }}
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
            <span class="insights-alerts__thresholds-title">告警阈值</span>
            <el-button size="small" @click="saveThresholds">保存阈值</el-button>
          </div>
          <div class="insights-alerts__threshold-grid">
            <label class="insights-alerts__threshold-field">
              <span>连续失败数</span>
              <el-input-number v-model="thresholdForm.consecutiveFailuresCount" :min="2" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>成功率 · 最小样本</span>
              <el-input-number v-model="thresholdForm.successRateMinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>成功率阈值（%）</span>
              <el-input-number v-model="thresholdForm.successRateThresholdPercent" :min="1" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>p95 · 最小样本</span>
              <el-input-number v-model="thresholdForm.p95MinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>p95 阈值（秒）</span>
              <el-input-number v-model="thresholdForm.p95ThresholdSeconds" :min="1" :max="86400" :step="10" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>突增 · 每窗最小样本</span>
              <el-input-number v-model="thresholdForm.spikeMinSamplesPerWindow" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>突增阈值（pp）</span>
              <el-input-number v-model="thresholdForm.spikePercentPoints" :min="1" :max="100" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>成本 · 最小已知 run</span>
              <el-input-number v-model="thresholdForm.costMinKnownRuns" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>成本阈值（$）</span>
              <el-input-number v-model="thresholdForm.costThresholdUsd" :min="0.01" :max="100000" :step="1" :precision="2" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>单次成本 · 最小样本</span>
              <el-input-number v-model="thresholdForm.forecastMinSamples" :min="1" :max="1000" :step="1" size="small" controls-position="right" />
            </label>
            <label class="insights-alerts__threshold-field">
              <span>单次成本阈值（$）</span>
              <el-input-number v-model="thresholdForm.forecastThresholdUsd" :min="0.01" :max="100000" :step="0.1" :precision="2" size="small" controls-position="right" />
            </label>
          </div>
          <p class="insights-note insights-note--dim">评估窗口固定（24h，突增规则双 12h 窗，单次成本规则 14 天预测窗）；阈值越界会被夹回安全区间。</p>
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
      账本本地保留，上限 {{ trends.retention.maxRuns }} 条（当前存储 {{ trends.retention.stored }} 条）；导出口是完整快照的唯一出口。账本不保存提示词、截图与工具参数。
    </p>
  </div>
</template>

<style scoped>
.insights-dashboard {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.insights-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.insights-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.insights-actions {
  display: flex;
  gap: 8px;
}

.insights-note {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.insights-retention {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.insights-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}

.insights-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.insights-stat__label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.insights-stat__value {
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.insights-stat__delta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.insights-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.insights-section__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.insights-filters {
  display: flex;
  gap: 6px;
}

.insights-filter {
  padding: 3px 10px;
  font-size: 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  cursor: pointer;
}

.insights-filter.is-active {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.insights-empty {
  padding: 16px 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  text-align: center;
}

.insights-profile {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.insights-profile__row {
  display: flex;
  gap: 12px;
  font-size: 13px;
  line-height: 1.5;
}

.insights-profile__label {
  flex: 0 0 72px;
  color: var(--el-text-color-secondary);
}

.insights-profile__value {
  flex: 1;
  min-width: 0;
  color: var(--el-text-color-regular);
  word-break: break-all;
}

.insights-trends {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.insights-trend-row {
  display: grid;
  grid-template-columns: 88px minmax(120px, 1fr) 40px auto;
  align-items: center;
  gap: 10px;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 4px;
}

.insights-trend-row.is-empty {
  opacity: 0.55;
}

.insights-trend-row__date {
  color: var(--el-text-color-regular);
  font-variant-numeric: tabular-nums;
}

.insights-trend-row__track {
  height: 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  overflow: hidden;
}

.insights-trend-row__bar {
  height: 100%;
  border-radius: 4px;
  background: var(--el-color-primary);
}

.insights-trend-row__count {
  text-align: right;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
}

.insights-trend-row__meta {
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@media (min-width: 900px) {
  .insights-trend-row {
    grid-template-columns: 88px minmax(160px, 1fr) 40px repeat(4, auto);
  }
}

.insights-runs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.insights-run {
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  overflow: hidden;
}

.insights-run__row {
  display: grid;
  grid-template-columns: minmax(140px, auto) 80px 64px minmax(100px, 1fr) 72px 80px auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px 10px;
  font-size: 12px;
  border: none;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-regular);
  cursor: pointer;
  text-align: left;
}

.insights-run__cell {
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insights-run__cell--time {
  color: var(--el-text-color-secondary);
}

.insights-run__cell--model {
  color: var(--el-text-color-primary);
}

.insights-run__cell--error {
  color: var(--el-color-danger);
}

.insights-run__status.is-success {
  color: var(--el-color-success);
}

.insights-run__status.is-failed {
  color: var(--el-color-danger);
}

.insights-run__status.is-cancelled {
  color: var(--el-text-color-secondary);
}

.insights-run__status.is-unknown {
  color: var(--el-color-warning);
}

.insights-run__detail {
  padding: 10px;
  border-top: 1px solid var(--el-border-color-light);
  background: var(--el-fill-color-lighter);
}

.insights-detail-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  font-size: 12px;
}

.insights-detail-grid__label {
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.insights-detail-grid__value {
  color: var(--el-text-color-primary);
  word-break: break-all;
}

.insights-detail-tools {
  margin-top: 8px;
  font-size: 12px;
}

.insights-detail-tools__label {
  color: var(--el-text-color-secondary);
}

.insights-detail-tools__list {
  margin: 4px 0 0;
  padding-left: 18px;
  color: var(--el-text-color-regular);
}

.insights-attribution {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.insights-attribution-row {
  display: grid;
  grid-template-columns: 96px minmax(120px, 1fr) 40px 56px;
  align-items: center;
  gap: 10px;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 4px;
}

.insights-attribution-row__label {
  color: var(--el-text-color-regular);
  white-space: nowrap;
}

.insights-attribution-row__track {
  height: 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  overflow: hidden;
}

.insights-attribution-row__bar {
  height: 100%;
  border-radius: 4px;
  background: var(--el-color-danger);
}

.insights-attribution-row__count {
  text-align: right;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
}

.insights-attribution-row__meta {
  text-align: right;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.insights-alerts {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.insights-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.insights-alert__badge {
  flex-shrink: 0;
  padding: 1px 8px;
  font-size: 11px;
  border-radius: 4px;
  color: var(--el-color-white);
  background: var(--el-color-warning);
}

.insights-alert__badge--critical {
  background: var(--el-color-danger);
}

.insights-alert__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.insights-alert__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.insights-alert__message {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  word-break: break-word;
}

.insights-alert__time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.insights-alerts__rules {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}

.insights-alerts__rule {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px;
}

.insights-alerts__rule-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.insights-alerts__rule-title {
  font-size: 12px;
  color: var(--el-text-color-primary);
}

.insights-alerts__rule-desc {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.insights-alerts__rule-fired {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.insights-breakdown {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.insights-breakdown__row {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) repeat(6, minmax(0, 1fr));
  gap: 8px;
  align-items: baseline;
  padding: 3px 0;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.insights-breakdown__row--head {
  color: var(--el-text-color-secondary);
  font-size: 11px;
  border-bottom: 1px solid var(--el-border-color-light);
}

/* 【P1-6 预算预测】6 列网格:模型/样本/平均成本/p95 成本/平均 token/置信度 */
.insights-breakdown__row--forecast {
  grid-template-columns: minmax(0, 1.6fr) repeat(5, minmax(0, 1fr));
}

/* 【inc-88 路由证据】7 列网格:provider/样本/成功失败/成功率/平均耗时/平均成本/置信度 */
.insights-breakdown__row--evidence {
  grid-template-columns: minmax(0, 1.6fr) repeat(6, minmax(0, 1fr));
}

/* 【inc-92 模型级下钻】8 列网格:provider/model/样本/成功失败/成功率/平均耗时/平均成本/置信度 */
.insights-breakdown__row--model-evidence {
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.2fr) repeat(6, minmax(0, 1fr));
}

.insights-model-drilldown {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--el-border-color-light);
}

.insights-model-drilldown__title {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}

.insights-breakdown__key {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insights-alerts__thresholds {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-light);
}

.insights-alerts__thresholds-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.insights-alerts__thresholds-title {
  font-size: 12px;
  color: var(--el-text-color-primary);
}

.insights-alerts__threshold-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 8px 12px;
}

.insights-alerts__threshold-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.insights-alerts__suppressed {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.insights-note--dim {
  opacity: 0.8;
}
</style>
