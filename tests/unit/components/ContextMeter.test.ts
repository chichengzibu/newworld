/**
 * ContextMeter · 上下文用量仪表守卫 (v4.9)
 * ═══════════════════════════════════════════════════════════════
 * 【这个组件为什么存在】
 * ContextEngine 的裁剪/摘要早就在跑，但用户看不见 —— 等到 AI 突然"忘事"
 * 才发现上下文满了。这个仪表把"还剩多少"变成可见的。
 *
 * 【本守卫锁住的契约】
 *   A. 百分比计算正确，且夹在 0..100
 *   B. 三种状态换色：正常 / ≥85% 警告 / ≥95% 满格
 *   C. 悬停说明必须标明数据来源（真实 vs 估算）—— 拿估算冒充精确比不显示更糟
 *   D. 只有满格才出现重置按钮
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ContextMeter from '../../../src/components/chat/ContextMeter.vue'

const mountMeter = (props: Record<string, unknown>) =>
  mount(ContextMeter, { props: { used: 0, limit: 128000, ...props } })

describe('ContextMeter · 上下文用量仪表', () => {
  it('A. 百分比计算正确', () => {
    const w = mountMeter({ used: 64000, limit: 128000 })
    expect(w.find('.ctx-meter-label').text()).toBe('50%')
  })

  it('A2. 超上限时夹到 100%（不显示 120%）', () => {
    const w = mountMeter({ used: 200000, limit: 128000 })
    expect(w.find('.ctx-meter-label').text()).toBe('100%')
  })

  it('A3. limit=0 时安全返回 0%，不除零', () => {
    const w = mountMeter({ used: 100, limit: 0 })
    expect(w.find('.ctx-meter-label').text()).toBe('0%')
  })

  it('B. ≥85% 进入警告态', () => {
    const w = mountMeter({ used: 110000, limit: 128000 })
    expect(w.classes()).toContain('is-warn')
  })

  it('B2. ≥95% 进入满格态', () => {
    const w = mountMeter({ used: 125000, limit: 128000 })
    expect(w.classes()).toContain('is-full')
  })

  it('B3. 正常区间不带任何告警类', () => {
    const w = mountMeter({ used: 10000, limit: 128000 })
    expect(w.classes()).not.toContain('is-warn')
    expect(w.classes()).not.toContain('is-full')
  })

  it('C. 悬停说明必须标明数据来源（真实）', () => {
    const w = mountMeter({ used: 64000, limit: 128000, source: 'exact' })
    const tip = w.attributes('title') ?? ''
    expect(tip).toContain('模型真实回传')
    expect(tip).toContain('50%')
  })

  it('C2. 估算来源时如实说是估算，不冒充精确', () => {
    const w = mountMeter({ used: 50000, limit: 128000, source: 'estimate' })
    const tip = w.attributes('title') ?? ''
    expect(tip).toContain('字符估算')
    expect(tip).not.toContain('模型真实回传')
  })

  it('D. 只有满格才出现重置按钮', () => {
    expect(mountMeter({ used: 10000, limit: 128000 }).find('.ctx-meter-reset').exists()).toBe(false)
    expect(mountMeter({ used: 125000, limit: 128000 }).find('.ctx-meter-reset').exists()).toBe(true)
  })

  it('D2. 点重置按钮发出 reset 事件', async () => {
    const w = mountMeter({ used: 125000, limit: 128000 })
    await w.find('.ctx-meter-reset').trigger('click')
    expect(w.emitted('reset')).toBeTruthy()
  })
})
