/**
 * New World - useChatPresentation 单测(自 Chat.vue 抽出)
 *
 * 呈现文案簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * orbTooltip 估算模式五行口径(流式估算标注, 不出现输入/输出行)/
 * exact 模式(真实 usage 标注 + 输入/输出行; 思考行仅在 reasoning>0,
 * 模型行仅在 usageModel 非空 —— 不拿估算值冒充真实数据)/
 * greetingText 六档时段边界(5/6, 11/12, 13/14, 17/18, 21/22 两侧)/
 * stepStatusIcon 四态映射(success/failed/running/未知 → Clock)。
 * orbStore 全替身(vi.hoisted holder);t 走真实 zh-CN 语言包;greetingText 用 fake timers 钉住时段口径。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CircleCheck, CircleClose, Refresh, Clock } from '@element-plus/icons-vue'

const holder = vi.hoisted(() => ({ orb: null as any }))

vi.mock('@/stores/orb', () => ({
  useOrbStore: () => holder.orb,
}))

import { useChatPresentation } from '../../src/composables/useChatPresentation'
import i18n from '@/locales'

// 【inc-427】t 走 @/locales 真实 zh-CN 实例(默认中文) —— 原 t:${key} 替身锁不住文案, 本文件断言即语言包口径
const t = i18n.global.t

function setup(orbOverrides: any = {}) {
  holder.orb = {
    contextUsage: 0.42,
    usageSource: 'estimate',
    statusText: 'orb.status.idle',
    breathDuration: 4000,
    activity: 0.3,
    tokenRate: 12,
    tokenCount: 345,
    exactPromptTokens: 0,
    exactCompletionTokens: 0,
    exactReasoningTokens: 0,
    usageModel: '',
    ...orbOverrides,
  }
  return useChatPresentation({ t } as any)
}

beforeEach(() => {
  holder.orb = null
})

describe('useChatPresentation - orbTooltip', () => {
  it('估算模式: 五行口径, 标注流式估算, 不出现输入/输出行', () => {
    const { orbTooltip } = setup()
    const lines = orbTooltip.value.split('\n')
    expect(lines).toHaveLength(5)
    expect(lines[0]).toBe('状态: 待命')
    expect(lines[1]).toBe('呼吸周期: 4.00s')
    expect(lines[2]).toBe('神经激活: 30%')
    expect(lines[3]).toBe('生成速率: 12 tok/s（流式估算）')
    expect(lines[4]).toBe('上下文占用: 42%（累计 345 tokens）')
    expect(orbTooltip.value).not.toContain('输入:')
  })

  it('exact 模式: 真实 usage 标注 + 输入/输出行', () => {
    const { orbTooltip } = setup({
      usageSource: 'exact',
      exactPromptTokens: 120,
      exactCompletionTokens: 45,
    })
    const lines = orbTooltip.value.split('\n')
    expect(lines[3]).toContain('真实 usage')
    expect(lines[5]).toBe('输入: 120 / 输出: 45 tokens')
  })

  it('思考行仅在 reasoning>0 显示, 模型行仅在 usageModel 非空显示', () => {
    const without = setup({ usageSource: 'exact', exactReasoningTokens: 0, usageModel: '' })
    expect(without.orbTooltip.value).not.toContain('思考:')
    expect(without.orbTooltip.value).not.toContain('模型:')

    const withAll = setup({ usageSource: 'exact', exactReasoningTokens: 88, usageModel: 'qwen3.5:9b' })
    const lines = withAll.orbTooltip.value.split('\n')
    expect(lines).toContain('思考: 88 tokens')
    expect(lines).toContain('模型: qwen3.5:9b')
  })
})

describe('useChatPresentation - greetingText 时段口径', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const cases: Array<[string, string]> = [
    ['2026-12-09T03:00:00', '夜深了 — 还有我能帮的吗?'],
    ['2026-12-09T05:59:59', '夜深了 — 还有我能帮的吗?'],
    ['2026-12-09T06:00:00', '早上好'],
    ['2026-12-09T11:59:59', '早上好'],
    ['2026-12-09T12:00:00', '中午好,该吃饭啦'],
    ['2026-12-09T13:59:59', '中午好,该吃饭啦'],
    ['2026-12-09T14:00:00', '下午好,继续加油'],
    ['2026-12-09T17:59:59', '下午好,继续加油'],
    ['2026-12-09T18:00:00', '晚上好,辛苦了一天'],
    ['2026-12-09T21:59:59', '晚上好,辛苦了一天'],
    ['2026-12-09T22:00:00', '深夜了 — 别忘了休息'],
  ]

  for (const [iso, expected] of cases) {
    it(`${iso.slice(11, 16)} → ${expected}`, () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
      const { greetingText } = setup()
      expect(greetingText.value).toBe(expected)
    })
  }
})

describe('useChatPresentation - stepStatusIcon', () => {
  it('四态映射与未知回退', () => {
    const { stepStatusIcon } = setup()
    expect(stepStatusIcon('success')).toBe(CircleCheck)
    expect(stepStatusIcon('failed')).toBe(CircleClose)
    expect(stepStatusIcon('running')).toBe(Refresh)
    expect(stepStatusIcon('pending')).toBe(Clock)
    expect(stepStatusIcon('')).toBe(Clock)
  })
})
