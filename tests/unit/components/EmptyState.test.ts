import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { Calendar } from '@element-plus/icons-vue'
import EmptyState from '../../../src/components/common/EmptyState.vue'

const iconStubs = {
  // el-icon 在单测环境未全局注册(与 UpdateBanner 测试同一容忍口径), 桩直通图标插槽
  'el-icon': { template: '<i class="el-icon-stub"><slot /></i>' },
}

describe('EmptyState 统一空态组件', () => {
  it('渲染标题与 data-testid', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务' },
      global: { stubs: iconStubs },
    })
    expect(w.attributes('data-testid')).toBe('empty-state')
    expect(w.find('.empty-state__title').text()).toBe('暂无任务')
  })

  it('description 缺省时不渲染描述节点', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务' },
      global: { stubs: iconStubs },
    })
    expect(w.find('.empty-state__desc').exists()).toBe(false)
  })

  it('description 提供时渲染引导文案', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务', description: '创建第一个定时任务' },
      global: { stubs: iconStubs },
    })
    expect(w.find('.empty-state__desc').text()).toBe('创建第一个定时任务')
  })

  it('action 插槽缺省时不渲染动作区', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务' },
      global: { stubs: iconStubs },
    })
    expect(w.find('.empty-state__action').exists()).toBe(false)
  })

  it('action 插槽渲染主操作', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务' },
      slots: { action: '<button class="action-stub">新建</button>' },
      global: { stubs: iconStubs },
    })
    expect(w.find('.empty-state__action').exists()).toBe(true)
    expect(w.find('.action-stub').exists()).toBe(true)
  })

  it('图标渲染于基座内且基座 aria-hidden', () => {
    const w = mount(EmptyState, {
      props: { icon: Calendar, title: '暂无任务' },
      global: { stubs: iconStubs },
    })
    const mark = w.find('.empty-state__mark')
    expect(mark.exists()).toBe(true)
    expect(mark.attributes('aria-hidden')).toBe('true')
    expect(mark.find('svg').exists()).toBe(true)
  })
})
