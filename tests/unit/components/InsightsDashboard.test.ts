/**
 * P1-9 观测看板组件测试
 * 盯的是诚实呈现：窗口摘要与周期对比、样本不足标注、异常过滤与下钻展开、
 * 导出走 Blob 下载，以及 API 缺失（旧 stub 环境）时不崩溃。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { message } = vi.hoisted(() => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))

import { createI18n } from 'vue-i18n'
import InsightsDashboard from '../../../src/components/settings/InsightsDashboard.vue'
import zhMessages from '../../../src/locales/zh-CN'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
  'el-button': { template: '<button @click="$emit(\'click\')"><slot /></button>' },
  'el-switch': {
    props: ['modelValue'],
    emits: ['update:model-value', 'change'],
    template: '<button class="el-switch-stub" @click="$emit(\'change\', !$props.modelValue)"><slot /></button>',
  },
  'el-input': {
    props: ['modelValue'],
    emits: ['update:model-value'],
    template: '<input class="el-input-stub" :value="modelValue" @input="$emit(\'update:model-value\', $event.target.value)" />',
  },
  'el-input-number': {
    props: ['modelValue', 'min', 'max', 'step'],
    emits: ['update:model-value'],
    template: '<input class="el-input-number-stub" type="number" :value="modelValue" @input="$emit(\'update:model-value\', Number($event.target.value))" />',
  },
}

function makeTrends() {
  return {
    days: 14,
    buckets: [
      {
        dateKey: '2026-12-07', dayStart: 1, total: 3, success: 2, failed: 1,
        cancelled: 0, incomplete: 0, terminal: 3, successRate: 2 / 3,
        costUsd: 0.5, toolCalls: 4, toolFailures: 1,
      },
      {
        dateKey: '2026-12-08', dayStart: 2, total: 1, success: 1, failed: 0,
        cancelled: 0, incomplete: 0, terminal: 1, successRate: 1,
        costUsd: 0.25, toolCalls: 0, toolFailures: 0,
      },
    ],
    comparison: {
      days: 14,
      currentRange: { from: 1, to: 3 },
      previousRange: { from: 0, to: 1 },
      current: {
        sampleSize: 4, terminal: 4, success: 3, failed: 1, cancelled: 0, incomplete: 0,
        successRate: 0.75, p95Ms: 4200, costUsd: 0.75, toolCalls: 4, toolFailures: 1,
      },
      previous: {
        sampleSize: 2, terminal: 2, success: 1, failed: 1, cancelled: 0, incomplete: 0,
        successRate: 0.5, p95Ms: 2100, costUsd: 0.5, toolCalls: 2, toolFailures: 0,
      },
    },
    retention: { maxRuns: 2000, stored: 4 },
    sampleGate: 30,
    sampleSufficient: false,
  }
}

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-rec-1',
    runId: 'run-abc',
    source: 'ui',
    conversationId: 'conv-x',
    startedAt: new Date(2026, 11, 8, 9, 0, 0).getTime(),
    durationMs: 4200,
    status: 'failed',
    iterations: 3,
    toolCallCount: 5,
    toolFailureCount: 2,
    tools: [{ name: 'bash', calls: 5, failures: 2 }],
    approvalRequested: 1,
    approvalApproved: 1,
    approvalDenied: 0,
    approvalTimedOut: 0,
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    costUsd: 0.0021,
    costStatus: 'known',
    appliedSkills: [],
    ...overrides,
  }
}

function makeAlertsView(overrides: Record<string, unknown> = {}) {
  return {
    notificationsEnabled: true,
    cooldownMinutes: 60,
    rules: [
      { id: 'consecutive-failures', title: '连续失败', description: '最近窗口内连续多个终态 run 全部失败', severity: 'critical', enabled: true, lastFiredAt: null },
      { id: 'success-rate-low', title: '成功率过低', description: '最近 24h 终态样本成功率低于阈值', severity: 'warning', enabled: true, lastFiredAt: 1733644800000 },
      { id: 'p95-slow', title: 'p95 时长超标', description: '最近 24h 成功 run 的 p95 时长超过阈值', severity: 'warning', enabled: true, lastFiredAt: null },
      { id: 'error-spike', title: '失败率突增', description: '最近 12h 失败率比前 12h 明显上升', severity: 'warning', enabled: false, lastFiredAt: null },
      { id: 'cost-burn', title: '成本烧穿', description: '最近 24h 已知成本累计超过阈值', severity: 'warning', enabled: true, lastFiredAt: null },
      { id: 'forecast-cost-high', title: '单次成本过高', description: '模型按 run 平均成本超过阈值(14 天预测窗口口径,需达到最小样本数)', severity: 'warning', enabled: true, lastFiredAt: null },
    ],
    recentAlerts: [
      {
        id: 'consecutive-failures@1733659200000',
        ruleId: 'consecutive-failures',
        severity: 'critical',
        title: '连续失败',
        message: '最近 24h 内连续 3 个 run 失败(阈值 3)',
        firedAt: 1733659200000,
        runIds: ['f1', 'f2', 'f3'],
        snapshot: { consecutiveFailures: 3, required: 3 },
      },
    ],
    suppressed: [
      { ruleId: 'p95-slow', reason: '成功且带时长的样本 2/5,不足最小样本数' },
      { ruleId: 'cost-burn', reason: '已知成本样本 1/3,不足最小样本数' },
    ],
    evaluatedAt: 1733659260000,
    thresholds: {
      consecutiveFailures: { count: 3 },
      successRate: { minSamples: 10, thresholdPercent: 60 },
      p95: { minSamples: 5, thresholdMs: 300000 },
      spike: { minSamplesPerWindow: 8, spikePercentPoints: 25 },
      cost: { minKnownRuns: 3, thresholdUsd: 10 },
      forecast: { minSamples: 10, thresholdUsd: 0.5 },
    },
    limitations: [
      '本地规则告警:评估窗口固定(24h/突增 12h/单次成本预测 14 天),阈值可自定义(见视图 thresholds)',
      '只覆盖账本可观测的信号:窗口外或样本不足的劣化不会触发(见抑制清单)',
      '没有告警不等于没有问题:本模块不能替代完整可观测平台',
    ],
    ...overrides,
  }
}

function makeBreakdownView(overrides: Record<string, unknown> = {}) {
  return {
    dimension: 'model',
    days: 14,
    windowStart: 1733558400000,
    windowEnd: 1733659260000,
    buckets: [
      {
        key: 'deepseek/deepseek-chat', sampleSize: 4, terminal: 4, success: 3, failed: 1,
        cancelled: 0, incomplete: 0, successRate: 0.75, p50Ms: 2100, p95Ms: 4200,
        costUsd: 0.5, toolCalls: 4, toolFailures: 1,
      },
      {
        key: 'ollama/qwen3:14b', sampleSize: 2, terminal: 1, success: 1, failed: 0,
        cancelled: 0, incomplete: 1, successRate: 1, costUsd: 0.25, toolCalls: 0, toolFailures: 0,
      },
    ],
    distinctCount: 2,
    truncated: false,
    sampleGate: 30,
    sampleSufficient: false,
    limitations: [
      '维度分桶是同窗口相关性视图,不构成因果结论',
      '技能与工具类别维度:一个 run 可计入多个桶(多技能/多类别),桶间样本之和可能大于窗口 run 数',
      '窗口与每日趋势一致(本地日界,默认 14 天);桶内样本通常较小,比率波动属正常',
    ],
    ...overrides,
  }
}

function makeProfileView(statsOverrides: Record<string, unknown> = {}) {
  return {
    stats: {
      totalRuns: 12,
      decidedRuns: 10,
      successRuns: 8,
      successRate: 0.8,
      avgDurationMs: 42000,
      periodStart: new Date(2026, 10, 20).getTime(),
      periodEnd: new Date(2026, 11, 8).getTime(),
      topModels: [
        { provider: 'deepseek', model: 'deepseek-chat', uses: 6 },
        { provider: 'ollama', model: 'qwen3:14b', uses: 4 },
      ],
      topSkills: [{ name: 'weekly-report', uses: 3 }],
      topHours: [{ hour: 9, runs: 5 }, { hour: 14, runs: 4 }],
      topTools: [],
      approvalStats: null,
      topErrorCodes: [],
      avgIterations: null,
      ...statsOverrides,
    },
    minRuns: 3,
  }
}

function makeEvidenceView(overrides: Record<string, unknown> = {}) {
  return {
    days: 14,
    windowStart: 0,
    windowEnd: 0,
    minSamples: 5,
    entries: [
      { providerId: 'p-deepseek', samples: 8, successes: 7, failures: 1, successRate: 0.875, avgDurationMs: 42000, pricedRuns: 8, avgCostUsd: 0.02, confidence: 'low' },
      { providerId: 'p-ollama', samples: 5, successes: 4, failures: 1, successRate: 0.8, avgDurationMs: null, pricedRuns: 0, avgCostUsd: null, confidence: 'low' },
    ],
    attributedRuns: 13,
    excludedRuns: 2,
    unattributedRuns: 3,
    limitations: ['证据样本仅覆盖窗口内带 providerId 归属的终态 run;cancelled/unknown 与无 providerId 的旧账本 run 不计入'],
    ...overrides,
  }
}

/** 【inc-92】模型级证据下钻视图(routingEvidence 响应的 models 附加字段)。 */
function makeModelEvidenceView(overrides: Record<string, unknown> = {}) {
  return {
    days: 14,
    windowStart: 0,
    windowEnd: 0,
    minSamples: 5,
    entries: [
      { providerId: 'p-deepseek', model: 'deepseek-chat', samples: 8, successes: 6, failures: 2, successRate: 0.75, avgDurationMs: 51000, pricedRuns: 8, avgCostUsd: 0.03, confidence: 'low' },
    ],
    attributedRuns: 13,
    unattributedModelRuns: 1,
    excludedRuns: 2,
    unattributedRuns: 3,
    limitations: ['模型级证据样本仅覆盖窗口内带 providerId 与 model 归属的终态 run;cancelled/unknown、无 providerId 与缺 model 的 run 不计入'],
    ...overrides,
  }
}

/** inc-177 成本覆盖基报告(agent-runs summary,账本全量口径)。 */
function makeCoverage(costOverrides: Record<string, unknown> = {}) {
  return {
    summary: {
      source: 'agent_run_metrics',
      sampleSize: 10,
      sampleGate: 30,
      sampleSufficient: false,
      completedRuns: 8,
      successRate: 0.8,
      failedRuns: 2,
      cancelledRuns: 0,
      incompleteRuns: 0,
      completionTime: { sampleSize: 8, p50Ms: 3000, p95Ms: 8000 },
      approval: { runsWithRequest: 3, requested: 3, approved: 3, denied: 0, timedOut: 0 },
      cost: {
        totalTokens: 5000,
        promptTokens: 4000,
        completionTokens: 1000,
        totalCostUsd: 0.02,
        knownCostRuns: 6,
        unpricedRuns: 4,
        coverageRate: 0.6,
        ...costOverrides,
      },
      toolCalls: 12,
      toolFailures: 1,
      bySource: [],
      byToolCategory: [],
      limitations: [],
    },
    recent: [],
    persistence: null,
  }
}

/** inc-177 定价表(默认表 + 用户自定义)。 */
function makePricingList() {
  return [
    { model: 'gpt-4o', inputPer1kUsd: 0.005, outputPer1kUsd: 0.015, custom: false },
    { model: 'my-proxy-model', inputPer1kUsd: 0.001, outputPer1kUsd: 0.002, custom: true },
  ]
}

function installApi(insightOverrides: Record<string, unknown> = {}) {
  const insight = {
    agentRunsTrends: vi.fn().mockResolvedValue({ success: true, data: makeTrends() }),
    alertsView: vi.fn().mockResolvedValue({ success: true, data: makeAlertsView() }),
    alertsConfig: vi.fn().mockResolvedValue({ success: true, data: makeAlertsView() }),
    agentRunsAnomalies: vi.fn().mockResolvedValue({
      success: true,
      data: { filter: 'failed', total: 0, runs: [] },
    }),
    agentRunsBreakdown: vi.fn().mockResolvedValue({ success: true, data: makeBreakdownView() }),
    exportMetrics: vi.fn().mockResolvedValue({
      success: true,
      data: { format: 'json', filename: 'agent-runs-x.json', content: '{}' },
    }),
    agentRunsAttribution: vi.fn().mockResolvedValue({
      success: true,
      data: { totalFailures: 0, attributed: 0, buckets: [], limitations: [] },
    }),
    userProfile: vi.fn().mockResolvedValue({ success: true, data: makeProfileView() }),
    agentRuns: vi.fn().mockResolvedValue({ success: true, data: makeCoverage() }),
    getPricing: vi.fn().mockResolvedValue({ success: true, data: makePricingList() }),
    setPricing: vi.fn().mockResolvedValue({ success: true, data: { model: 'x', inputPer1kUsd: 0, outputPer1kUsd: 0 } }),
    ...insightOverrides,
  }
  ;(window as any).electronAPI = { insight }
  return insight
}

async function mountDashboard() {
  const wrapper = mount(InsightsDashboard, { global: { stubs, plugins: [i18n] } })
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('InsightsDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as any).electronAPI = undefined
  })

  it('渲染窗口摘要、周期对比与样本不足标注', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const text = wrapper.text()
    expect(text).toContain('75.0%')
    expect(text).toContain('+25.0pp')
    expect(text).toContain('当前窗口终态样本不足')
    expect(wrapper.text()).toContain('账本本地保留')
  })

  it('渲染每日趋势行与相对条宽', async () => {
    installApi()
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('2026-12-08')
    const bars = wrapper.findAll('.insights-trend-row__bar')
    expect(bars).toHaveLength(2)
    expect(bars[0].attributes('style')).toContain('width: 100%')
    expect(bars[1].attributes('style')).toContain('width: 33%')
  })

  it('切换异常口径并下钻展开明细', async () => {
    const runs = [makeRun()]
    const insight = installApi({
      agentRunsAnomalies: vi.fn().mockResolvedValue({
        success: true,
        data: { filter: 'failed', total: 1, runs },
      }),
    })
    const wrapper = await mountDashboard()
    expect(insight.agentRunsAnomalies).toHaveBeenCalledWith({ filter: 'failed', limit: 50 })
    expect(wrapper.find('.insights-run__row').text()).toContain('失败')

    const allButton = wrapper.findAll('.insights-filter').find((b) => b.text() === '全部')
    expect(allButton).toBeTruthy()
    await allButton!.trigger('click')
    await flushPromises()
    expect(insight.agentRunsAnomalies).toHaveBeenLastCalledWith({ filter: 'all', limit: 50 })

    await wrapper.find('.insights-run__row').trigger('click')
    const detail = wrapper.find('.insights-run__detail')
    expect(detail.exists()).toBe(true)
    expect(detail.text()).toContain('run-abc')
    expect(detail.text()).toContain('conv-x')
    expect(detail.text()).toContain('bash：5 次')
  })

  it('未定价 run 如实显示未定价', async () => {
    installApi({
      agentRunsAnomalies: vi.fn().mockResolvedValue({
        success: true,
        data: {
          filter: 'unpriced',
          total: 1,
          runs: [makeRun({ status: 'success', costStatus: 'unpriced', costUsd: 0 })],
        },
      }),
    })
    const wrapper = await mountDashboard()
    expect(wrapper.find('.insights-run__row').text()).toContain('未定价')
  })

  it('导出走 Blob 下载并提示成功', async () => {
    const insight = installApi()
    // 先挂载再装 createElement spy：spy 若在 mount 前生效，Vue 建元素会拿到普通对象。
    const wrapper = await mountDashboard()

    const anchor = { href: '', download: '', click: vi.fn() }
    const createObjectURL = vi.fn(() => 'blob:insights')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const realCreate = document.createElement.bind(document)
    // 只接管 <a>；其余标签（含 Vue 重渲染需要的注释/元素节点）走真实实现。
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (String(tag).toLowerCase() === 'a') return anchor as unknown as HTMLElement
      return realCreate(tag)
    }) as any)
    try {
      const buttons = wrapper.findAll('.insights-actions button')
      await buttons[0].trigger('click')
      await flushPromises()

      expect(insight.exportMetrics).toHaveBeenCalledWith({ format: 'json', days: 30 })
      expect(anchor.download).toBe('agent-runs-x.json')
      expect(anchor.click).toHaveBeenCalled()
      expect(createObjectURL).toHaveBeenCalled()
      expect(revokeObjectURL).toHaveBeenCalled()
      expect(message.success).toHaveBeenCalledWith('已导出 agent-runs-x.json')
    } finally {
      createSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('失败归因渲染类别占比与限制说明', async () => {
    installApi({
      agentRunsAttribution: vi.fn().mockResolvedValue({
        success: true,
        data: {
          totalFailures: 3,
          attributed: 2,
          buckets: [
            { category: 'tool', count: 2, rate: 2 / 3, samples: ['a', 'b'] },
            { category: 'unknown', count: 1, rate: 1 / 3, samples: ['c'] },
          ],
          limitations: ['限制一', '限制二', '限制三'],
        },
      }),
    })
    const wrapper = await mountDashboard()
    const text = wrapper.text()
    expect(text).toContain('失败归因')
    expect(text).toContain('工具失败')
    expect(text).toContain('证据不足')
    expect(text).toContain('66.7%')
    expect(text).toContain('共 3 个失败 run，2 个命中信号')
    expect(text).toContain('限制一')
  })

  it('无失败时失败归因显示空状态', async () => {
    installApi()
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('暂无失败运行')
  })

  it('渲染趋势告警、规则开关、抑制清单与限制说明', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const text = wrapper.text()
    expect(text).toContain('趋势告警')
    expect(text).toContain('最近 24h 内连续 3 个 run 失败(阈值 3)')
    expect(text).toContain('严重')
    expect(text).toContain('p95 时长超标')
    expect(text).toContain('成功且带时长的样本 2/5,不足最小样本数')
    expect(text).toContain('没有告警不等于没有问题')
    expect(text).toContain('上次触发')
    expect(wrapper.find('.insights-alert__badge--critical').exists()).toBe(true)
  })

  it('渲染阈值编辑区并回显当前阈值(p95 以秒)', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const block = wrapper.find('.insights-alerts__thresholds')
    expect(block.exists()).toBe(true)
    expect(block.text()).toContain('告警阈值')
    expect(block.text()).toContain('保存阈值')
    expect(block.text()).toContain('评估窗口固定')
    const inputs = wrapper.findAll('.insights-alerts__threshold-grid input')
    expect(inputs).toHaveLength(11)
    // 回显默认阈值:p95 300000ms 显示为 300 秒,成本 10 美元,单次成本 10 样本/0.5 美元
    expect((inputs[0].element as HTMLInputElement).value).toBe('3')
    expect((inputs[4].element as HTMLInputElement).value).toBe('300')
    expect((inputs[8].element as HTMLInputElement).value).toBe('10')
    expect((inputs[9].element as HTMLInputElement).value).toBe('10')
    expect((inputs[10].element as HTMLInputElement).value).toBe('0.5')
  })

  it('编辑阈值后保存走 alertsConfig 全量提交(p95 秒换毫秒)', async () => {
    const insight = installApi()
    const wrapper = await mountDashboard()
    const inputs = wrapper.findAll('.insights-alerts__threshold-grid input')
    await inputs[4].setValue(45)
    await wrapper.find('.insights-alerts__thresholds-header button').trigger('click')
    await flushPromises()
    expect(insight.alertsConfig).toHaveBeenCalledWith({
      thresholds: {
        consecutiveFailures: { count: 3 },
        successRate: { minSamples: 10, thresholdPercent: 60 },
        p95: { minSamples: 5, thresholdMs: 45000 },
        spike: { minSamplesPerWindow: 8, spikePercentPoints: 25 },
        cost: { minKnownRuns: 3, thresholdUsd: 10 },
        forecast: { minSamples: 10, thresholdUsd: 0.5 },
      },
    })
  })

  it('旧后端未返回阈值时阈值区整体隐藏', async () => {
    installApi({
      alertsView: vi.fn().mockResolvedValue({
        success: true,
        data: makeAlertsView({ thresholds: undefined }),
      }),
    })
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('趋势告警')
    expect(wrapper.find('.insights-alerts__thresholds').exists()).toBe(false)
  })

  it('切换规则开关走 alertsConfig 并用返回视图替换', async () => {
    const insight = installApi({
      alertsConfig: vi.fn().mockResolvedValue({
        success: true,
        data: makeAlertsView({ recentAlerts: [] }),
      }),
    })
    const wrapper = await mountDashboard()
    const ruleRows = wrapper.findAll('.insights-alerts__rule')
    expect(ruleRows).toHaveLength(6)
    await ruleRows[2].find('.el-switch-stub').trigger('click')
    await flushPromises()
    expect(insight.alertsConfig).toHaveBeenCalledWith({ ruleId: 'p95-slow', enabled: false })
    expect(wrapper.text()).toContain('最近没有触发告警')
  })

  it('通知总开关切换调用 alertsConfig', async () => {
    const insight = installApi()
    const wrapper = await mountDashboard()
    const headerSwitch = wrapper.find('.insights-section__header .el-switch-stub')
    expect(headerSwitch.exists()).toBe(true)
    await headerSwitch.trigger('click')
    await flushPromises()
    expect(insight.alertsConfig).toHaveBeenCalledWith({ notificationsEnabled: false })
  })

  it('渲染多维下钻分桶与限制说明', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('多维下钻'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('deepseek/deepseek-chat')
    expect(section!.text()).toContain('75.0%')
    expect(section!.text()).toContain('4.2s')
    expect(section!.text()).toContain('$0.5000')
    expect(section!.text()).toContain('不构成因果结论')
    expect(section!.text()).toContain('当前窗口终态样本不足')
    expect(wrapper.findAll('.insights-breakdown__row')).toHaveLength(3) // 表头 + 2 个桶
  })

  it('切换多维下钻维度走 agentRunsBreakdown 新维度', async () => {
    const insight = installApi()
    const wrapper = await mountDashboard()
    expect(insight.agentRunsBreakdown).toHaveBeenCalledWith({ dimension: 'model', days: 14 })
    const sourceButton = wrapper.findAll('.insights-filter').find((b) => b.text() === '来源')
    expect(sourceButton).toBeTruthy()
    await sourceButton!.trigger('click')
    await flushPromises()
    expect(insight.agentRunsBreakdown).toHaveBeenLastCalledWith({ dimension: 'source', days: 14 })
  })

  it('多维下钻加载失败只影响该区块', async () => {
    installApi({
      agentRunsBreakdown: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
    })
    const wrapper = await mountDashboard()
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('多维下钻'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('2026-12-08') // 其他区块不受影响
  })

  it('alertsView 失败时显示加载失败', async () => {
    installApi({
      alertsView: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
    })
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('加载失败')
  })

  it('API 缺失时不崩溃并显示降级提示(inc-454 契约)', async () => {
    ;(window as any).electronAPI = {}
    const wrapper = await mountDashboard()
    // inc-454: insight 连接器缺失时整板降级 —— 提示条在位、不再走「加载失败请点击重试」误导文案
    expect(wrapper.text()).toContain('观测看板不可用')
    expect(wrapper.text()).not.toContain('加载失败')
  })

  it('渲染用户画像维度与归纳口径标注', async () => {
    const insight = installApi()
    const wrapper = await mountDashboard()
    expect(insight.userProfile).toHaveBeenCalled()
    const text = wrapper.text()
    expect(text).toContain('用户画像')
    expect(text).toContain('非用户明示偏好')
    expect(text).toContain('deepseek/deepseek-chat(6 次)')
    expect(text).toContain('weekly-report(3 次)')
    expect(text).toContain('9 时 / 14 时')
    expect(text).toContain('80.0%')
    expect(text).toContain('42.0s')
    expect(text).toContain('2026-11-20 ~ 2026-12-08')
  })

  it('画像 v3 行为维度: 工具/审批/失败类型/迭代渲染', async () => {
    installApi({
      userProfile: vi.fn().mockResolvedValue({
        success: true,
        data: makeProfileView({
          topTools: [
            { name: 'Bash', calls: 12, failures: 1 },
            { name: 'Read', calls: 3, failures: 0 },
          ],
          approvalStats: { requested: 5, approved: 4, denied: 1, timedOut: 0 },
          topErrorCodes: [{ errorCode: 'timeout', runs: 2 }],
          avgIterations: 3.5,
        }),
      }),
    })
    const wrapper = await mountDashboard()
    const text = wrapper.text()
    expect(text).toContain('Bash(12 次, 1 失败)')
    expect(text).toContain('Read(3 次)')
    expect(text).toContain('需审批 5 次')
    expect(text).toContain('批准 4 / 拒绝 1 / 超时 0')
    expect(text).toContain('timeout(2 次)')
    expect(text).toContain('3.5 轮/次')
  })

  it('画像 v3 维度为空时对应行整体隐藏', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const text = wrapper.text()
    expect(text).toContain('常用模型')
    expect(text).not.toContain('常用工具')
    expect(text).not.toContain('审批行为')
    expect(text).not.toContain('常见失败类型')
    expect(text).not.toContain('平均迭代')
  })

  it('画像样本不足时如实标注门槛', async () => {
    installApi({
      userProfile: vi.fn().mockResolvedValue({
        success: true,
        data: makeProfileView({ totalRuns: 2 }),
      }),
    })
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('样本不足')
    expect(wrapper.text()).toContain('2/3')
  })

  it('账本为空时显示尚未归纳', async () => {
    installApi({
      userProfile: vi.fn().mockResolvedValue({
        success: true,
        data: makeProfileView({
          totalRuns: 0, decidedRuns: 0, successRuns: 0, successRate: null,
          avgDurationMs: null, periodStart: null, periodEnd: null,
          topModels: [], topSkills: [], topHours: [],
        }),
      }),
    })
    const wrapper = await mountDashboard()
    expect(wrapper.text()).toContain('运行账本为空')
  })

  it('画像加载失败只影响画像区,不影响其他区块', async () => {
    installApi({
      userProfile: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
    })
    const wrapper = await mountDashboard()
    const profileSection = wrapper.findAll('.insights-section').find((s) => s.text().includes('用户画像'))
    expect(profileSection).toBeTruthy()
    expect(profileSection!.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('2026-12-08')
  })

  it('渲染路由证据区:成功率、耗时与成本口径如实', async () => {
    const insight = installApi({
      agentRunsRoutingEvidence: vi.fn().mockResolvedValue({ success: true, data: makeEvidenceView() }),
    })
    const wrapper = await mountDashboard()
    expect(insight.agentRunsRoutingEvidence).toHaveBeenCalledWith({ days: 14 })
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('路由证据'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('p-deepseek')
    expect(section!.text()).toContain('87.5%')
    expect(section!.text()).toContain('42.0s')
    expect(section!.text()).toContain('$0.0200')
    expect(section!.text()).toContain('7/1')
    expect(section!.text()).toContain('终态带 provider 归属 13 次')
    expect(section!.text()).toContain('不计入')
  })

  it('路由证据加载失败只影响该区块', async () => {
    installApi({
      agentRunsRoutingEvidence: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
    })
    const wrapper = await mountDashboard()
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('路由证据'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('2026-12-08')
  })

  it('渲染模型级证据下钻:provider+模型 行与缺 model 口径如实', async () => {
    installApi({
      agentRunsRoutingEvidence: vi.fn().mockResolvedValue({
        success: true,
        data: { ...makeEvidenceView(), models: makeModelEvidenceView() },
      }),
    })
    const wrapper = await mountDashboard()
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('路由证据'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('模型级下钻')
    expect(section!.text()).toContain('deepseek-chat')
    expect(section!.text()).toContain('75.0%')
    expect(section!.text()).toContain('6/2')
    expect(section!.text()).toContain('51.0s')
    expect(section!.text()).toContain('$0.0300')
    expect(section!.text()).toContain('1 次缺 model 字段、')
  })

  it('模型级证据为空时如实提示,不渲染下钻表', async () => {
    installApi({
      agentRunsRoutingEvidence: vi.fn().mockResolvedValue({
        success: true,
        data: { ...makeEvidenceView(), models: makeModelEvidenceView({ entries: [] }) },
      }),
    })
    const wrapper = await mountDashboard()
    const section = wrapper.findAll('.insights-section').find((s) => s.text().includes('路由证据'))
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('暂无达到样本门槛的 provider+模型 组合')
    expect(section!.text()).not.toContain('模型级下钻')
  })
})

describe('inc-177: InsightsDashboard 成本覆盖与模型定价', () => {
  function findPricingSection(wrapper: Awaited<ReturnType<typeof mountDashboard>>) {
    return wrapper.findAll('.insights-section').find((s) => s.text().includes('成本覆盖与模型定价'))
  }

  it('渲染成本覆盖率与未定价提示', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    expect(section).toBeTruthy()
    expect(section!.text()).toContain('成本覆盖率（账本全量）')
    expect(section!.text()).toContain('60.0%')
    expect(section!.text()).toContain('已定价 6 / 未定价 4 次运行')
    expect(section!.text()).toContain('历史未定价运行不回溯')
  })

  it('无未定价运行时不显示未定价提示', async () => {
    installApi({ agentRuns: vi.fn().mockResolvedValue({ success: true, data: makeCoverage({ unpricedRuns: 0, coverageRate: 1 }) }) })
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    expect(section!.text()).toContain('100.0%')
    expect(section!.text()).not.toContain('未定价运行所用模型')
  })

  it('coverageRate 缺失时如实显示暂无成本样本', async () => {
    installApi({
      agentRuns: vi.fn().mockResolvedValue({
        success: true,
        data: makeCoverage({ knownCostRuns: 0, unpricedRuns: 0, coverageRate: undefined }),
      }),
    })
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    expect(section!.text()).toContain('暂无成本样本')
  })

  it('定价表渲染默认与自定义条目', async () => {
    installApi()
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    expect(section!.text()).toContain('gpt-4o')
    expect(section!.text()).toContain('my-proxy-model')
    expect(section!.text()).toContain('自定义')
  })

  it('保存定价:模型名为空时 warning 且不调用', async () => {
    const api = installApi()
    const wrapper = await mountDashboard()
    const vm = wrapper.vm as any
    vm.pricingForm.model = '   '
    await vm.savePricing()
    expect(message.warning).toHaveBeenCalled()
    expect(api.setPricing).not.toHaveBeenCalled()
  })

  it('保存定价:单价为负时 warning 且不调用', async () => {
    const api = installApi()
    const wrapper = await mountDashboard()
    const vm = wrapper.vm as any
    vm.pricingForm.model = 'my-model'
    vm.pricingForm.inputPer1kUsd = -1
    vm.pricingForm.outputPer1kUsd = 0.002
    await vm.savePricing()
    expect(message.warning).toHaveBeenCalled()
    expect(api.setPricing).not.toHaveBeenCalled()
  })

  it('保存定价:成功 → setPricing 调用、表单清空、定价表与覆盖率回读刷新', async () => {
    const api = installApi()
    const wrapper = await mountDashboard()
    const vm = wrapper.vm as any
    vm.pricingForm.model = ' my-proxy-model '
    vm.pricingForm.inputPer1kUsd = 0.0011
    vm.pricingForm.outputPer1kUsd = 0.0022
    await vm.savePricing()
    expect(api.setPricing).toHaveBeenCalledWith({ model: 'my-proxy-model', inputPer1kUsd: 0.0011, outputPer1kUsd: 0.0022 })
    expect(message.success).toHaveBeenCalled()
    expect(vm.pricingForm.model).toBe('')
    // 初始加载 + 保存后回读:定价表与覆盖率各至少两次
    expect(api.getPricing.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(api.agentRuns.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('保存定价:success:false 显式报错且表单保留', async () => {
    const api = installApi({
      setPricing: vi.fn().mockResolvedValue({ success: false, error: '单价必须是非负数(每 1k token 的美元价)' }),
    })
    const wrapper = await mountDashboard()
    const vm = wrapper.vm as any
    vm.pricingForm.model = 'my-model'
    vm.pricingForm.inputPer1kUsd = 0.001
    vm.pricingForm.outputPer1kUsd = 0.002
    await vm.savePricing()
    expect(message.error).toHaveBeenCalledWith('单价必须是非负数(每 1k token 的美元价)')
    expect(message.success).not.toHaveBeenCalled()
    expect(vm.pricingForm.model).toBe('my-model')
  })

  it('覆盖率或定价表单路失败时区块如实降级', async () => {
    installApi({
      agentRuns: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
    })
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    // 覆盖率失败但定价表成功:定价表仍呈现,覆盖率行不呈现
    expect(section!.text()).toContain('gpt-4o')
    expect(section!.text()).not.toContain('成本覆盖率（账本全量）')
  })

  it('两路同时失败时显示加载失败', async () => {
    installApi({
      agentRuns: vi.fn().mockRejectedValue(new Error('ipc down')),
      getPricing: vi.fn().mockResolvedValue({ success: false, error: 'ipc down' }),
    })
    const wrapper = await mountDashboard()
    const section = findPricingSection(wrapper)
    expect(section!.text()).toContain('加载失败，请点击刷新重试')
  })
})
