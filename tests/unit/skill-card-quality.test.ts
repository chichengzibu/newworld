/**
 * inc-79 SkillCard 结构健康检查徽标 —— 组件测试
 * ═══════════════════════════════════════════════════════════════
 * 钉住「用户能不能看到该看到的东西」:
 *   ① quality 缺失(旧 IPC 数据) → 不渲染徽标,卡片布局不变
 *   ② 仅 warnings → 「结构提示」warning 徽标,title 列出全部提示
 *   ③ 有 errors → 「结构缺陷」danger 徽标,errors+warnings 都在 title 里
 *   ④ quality 干净 → 不渲染徽标
 */
import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({
  View: { template: '<i />' },
  CircleCheck: { template: '<i />' },
  Document: { template: '<i />' },
  Box: { template: '<i />' },
  Clock: { template: '<i />' },
  Warning: { template: '<i />' },
}))

import SkillCard from '../../src/components/skills/SkillCard.vue'

const baseSkill = {
  id: 'demo-skill',
  name: '演示技能',
  description: '一个演示技能',
  triggerKeywords: ['演示'],
  enabled: true,
  usageCount: 0,
  successRate: null,
}

function mountCard(quality?: unknown) {
  return mount(SkillCard, {
    props: { skill: { ...baseSkill, quality } },
    global: {
      stubs: {
        'el-icon': { template: '<i><slot /></i>' },
        'el-button': { template: '<button><slot /></button>' },
        'el-switch': { props: ['modelValue'], template: '<input />' },
        'el-tag': { template: '<span><slot /></span>' },
      },
    },
  })
}

describe('SkillCard 结构健康检查徽标 (inc-79)', () => {
  it('renders no badge when quality data is absent (legacy IPC payload)', () => {
    const wrapper = mountCard(undefined)
    expect(wrapper.text()).not.toContain('结构')
    expect(wrapper.find('.quality-tag').exists()).toBe(false)
  })

  it('renders no badge when quality is clean', () => {
    const wrapper = mountCard({ valid: true, errors: [], warnings: [], checkedAt: 1 })
    expect(wrapper.find('.quality-tag').exists()).toBe(false)
  })

  it('shows a warning badge listing all quality hints', () => {
    const wrapper = mountCard({
      valid: true,
      errors: [],
      warnings: [
        { code: 'no-trigger', message: '缺少触发信号,自动触发可能失效' },
        { code: 'no-description', message: '文档没有描述,技能卡将按名称显示' },
      ],
      checkedAt: 1,
    })
    const tag = wrapper.find('.quality-tag')
    expect(tag.exists()).toBe(true)
    expect(tag.text()).toContain('结构提示')
    const title = tag.attributes('title') ?? ''
    expect(title).toContain('缺少触发信号,自动触发可能失效')
    expect(title).toContain('文档没有描述,技能卡将按名称显示')
  })

  it('shows a danger badge when structural errors exist', () => {
    const wrapper = mountCard({
      valid: false,
      errors: [{ code: 'empty-content', message: '技能文档为空,无法解析出任何内容' }],
      warnings: [{ code: 'no-trigger', message: '缺少触发信号,自动触发可能失效' }],
      checkedAt: 1,
    })
    const tag = wrapper.find('.quality-tag')
    expect(tag.exists()).toBe(true)
    expect(tag.text()).toContain('结构缺陷')
    const title = tag.attributes('title') ?? ''
    expect(title).toContain('技能文档为空')
    expect(title).toContain('缺少触发信号')
  })
})