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
  // inc-178:删除按钮用 Delete 图标 —— mock 是显式枚举的,漏一个整份 spec 全红
  Delete: { template: '<i />' },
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

function mountCard(quality?: unknown, extra?: Record<string, unknown>) {
  return mount(SkillCard, {
    props: { skill: { ...baseSkill, quality, ...extra } },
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

describe('SkillCard 安全扫描与权限预览 (inc-82)', () => {
  it('renders no security or permission badges when data is absent', () => {
    const wrapper = mountCard(undefined)
    expect(wrapper.text()).not.toContain('安全')
    expect(wrapper.text()).not.toContain('工具受限')
  })

  it('warn-only findings → 「安全提示」warning badge, title lists all findings', () => {
    const wrapper = mountCard(undefined, {
      security: {
        findings: [
          { code: 'encoded-exec', severity: 'warn', message: '检测到编码/混淆执行模式' },
          { code: 'diskless-downloader', severity: 'warn', message: '检测到系统自带下载原语' },
        ],
        hasDanger: false,
        hasWarn: true,
      },
    })
    const tag = wrapper.find('.quality-tag')
    expect(tag.exists()).toBe(true)
    expect(tag.text()).toContain('安全提示')
    const title = tag.attributes('title') ?? ''
    expect(title).toContain('检测到编码/混淆执行模式')
    expect(title).toContain('检测到系统自带下载原语')
  })

  it('danger findings + 已允许 → 「高风险·已允许」badge 与撤销入口 (inc-83)', () => {
    const wrapper = mountCard(undefined, {
      security: {
        findings: [{ code: 'shell-pipe-exec', severity: 'danger', message: '检测到网络脚本管道执行' }],
        hasDanger: true,
        hasWarn: false,
      },
      securityApproved: true,
    })
    const tag = wrapper.find('.quality-tag')
    expect(tag.text()).toContain('高风险·已允许')
    expect(tag.attributes('title') ?? '').toContain('检测到网络脚本管道执行')
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('撤销允许'))
    expect(btn).toBeTruthy()
  })

  it('danger findings + 未允许 → 「高风险·未允许」badge,点「允许使用」emit approve-security (inc-83)', async () => {
    const wrapper = mountCard(undefined, {
      security: {
        findings: [{ code: 'shell-pipe-exec', severity: 'danger', message: '检测到网络脚本管道执行' }],
        hasDanger: true,
        hasWarn: false,
      },
    })
    const tag = wrapper.find('.quality-tag')
    expect(tag.text()).toContain('高风险·未允许')
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('允许使用'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    expect(wrapper.emitted('approve-security')?.[0]).toEqual(['demo-skill', true])
  })

  it('allowed-tools declaration → 「工具受限」badge, title lists tool names', () => {
    const wrapper = mountCard(undefined, { allowedTools: ['Read', 'Bash'] })
    const tag = wrapper.find('.quality-tag')
    expect(tag.exists()).toBe(true)
    expect(tag.text()).toContain('工具受限')
    const title = tag.attributes('title') ?? ''
    expect(title).toContain('Read')
    expect(title).toContain('Bash')
  })
})

describe('SkillCard 删除入口 (inc-178)', () => {
  it('渲染删除按钮并抛出 delete 事件(携带技能对象)', async () => {
    const wrapper = mountCard()
    const btn = wrapper.findAll('button').find((b) => b.text().includes('删除'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    expect(wrapper.emitted('delete')).toBeTruthy()
    expect(wrapper.emitted('delete')![0][0]).toMatchObject({ id: 'demo-skill', name: '演示技能' })
  })
})
