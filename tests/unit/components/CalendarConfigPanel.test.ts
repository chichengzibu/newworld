import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'

const { api, message, messageBox } = vi.hoisted(() => ({
  api: {
    get: vi.fn(),
    save: vi.fn(),
    test: vi.fn(),
    revoke: vi.fn(),
  },
  message: {
    success: vi.fn(),
    error: vi.fn(),
  },
  messageBox: {
    confirm: vi.fn(),
  },
}))

vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: messageBox }))

import CalendarConfigPanel from '../../../src/components/settings/CalendarConfigPanel.vue'

const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
  'el-switch': {
    props: { modelValue: { type: Boolean, default: false } },
    emits: ['update:modelValue', 'change'],
    template: '<button class="el-switch-stub" role="switch" @click="onClick" />',
    methods: {
      onClick() {
        const next = !this.modelValue
        this.$emit('update:modelValue', next)
        this.$emit('change', next)
      },
    },
  },
}

describe('CalendarConfigPanel', () => {
  function installApi(): void {
    ;(globalThis as any).window.electronAPI = {
      connectorCalendar: api,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('渲染脱敏订阅源：显示名称 / 地址 / 已加密标志', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: {
        enabled: true,
        sources: [
          { id: 'cal_1', url: 'https://cal.example.com/feed.ics', label: '团队排期', username: 'u', hasPassword: true },
        ],
      },
    })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(api.get).toHaveBeenCalled()
    expect(wrapper.text()).toContain('团队排期')
    expect(wrapper.text()).toContain('https://cal.example.com/feed.ics')
    expect(wrapper.text()).toContain('已加密')
    wrapper.unmount()
  })

  it('空状态：无订阅源时显示提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('还没有日历订阅源')
    wrapper.unmount()
  })

  it('加载失败不抛错', async () => {
    installApi()
    api.get.mockRejectedValue(new Error('IPC fail'))
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
    wrapper.unmount()
  })

  it('新增订阅源：校验 url 必填并保存口令', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    api.save.mockResolvedValue({
      success: true,
      data: { enabled: true, sources: [{ url: 'https://cal.example.com/feed.ics', hasPassword: true }] },
    })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openCreate()
    await nextTick()
    await vm.saveFromEditor()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.editorError).toBeTruthy()
    vm.form.url = 'https://cal.example.com/feed.ics'
    vm.form.password = 'secret'
    await vm.saveFromEditor()
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      sources: [expect.objectContaining({ url: 'https://cal.example.com/feed.ics', password: 'secret' })],
    }))
    expect(vm.editorOpen).toBe(false)
    wrapper.unmount()
  })

  it('编辑订阅源：保留 id 与 url，更新名称，口令留空不回传', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: {
        enabled: true,
        sources: [{ id: 'cal_1', url: 'https://a.ics', label: '旧名', hasPassword: true }],
      },
    })
    api.save.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEdit(0)
    await nextTick()
    expect(vm.form.url).toBe('https://a.ics')
    expect(vm.form.label).toBe('旧名')
    expect(vm.form.password).toBe('')
    vm.form.label = '新名'
    await vm.saveFromEditor()
    await flushPromises()
    const savedSource = api.save.mock.calls[0][0].sources[0]
    expect(savedSource.id).toBe('cal_1')
    expect(savedSource.url).toBe('https://a.ics')
    expect(savedSource.label).toBe('新名')
    expect(savedSource.password).toBeUndefined()
    wrapper.unmount()
  })

  it('删除订阅源：确认后保存剩余列表', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: {
        enabled: true,
        sources: [
          { id: 'cal_1', url: 'https://a.ics', hasPassword: false },
          { id: 'cal_2', url: 'https://b.ics', hasPassword: false },
        ],
      },
    })
    api.save.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    messageBox.confirm.mockResolvedValue('confirm')
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.removeSource(0)
    await flushPromises()
    expect(messageBox.confirm).toHaveBeenCalled()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      sources: [expect.objectContaining({ id: 'cal_2', url: 'https://b.ics' })],
    }))
    wrapper.unmount()
  })

  it('删除订阅源：取消则不保存', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: { enabled: true, sources: [{ id: 'cal_1', url: 'https://a.ics', hasPassword: false }] },
    })
    messageBox.confirm.mockRejectedValue('cancel')
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.removeSource(0)
    await flushPromises()
    expect(api.save).not.toHaveBeenCalled()
    expect(wrapper.findAll('.calendar-config__item')).toHaveLength(1)
    wrapper.unmount()
  })

  it('开关切换：持久化 enabled，保存失败时回滚', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    api.save.mockResolvedValue({ success: false, error: 'boom' })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.onToggleEnabled(false)
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
    expect(vm.enabled).toBe(true)
    wrapper.unmount()
  })

  it('测试已存订阅源：回显日程数量', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: {
        enabled: true,
        sources: [{ id: 'cal_1', url: 'https://a.ics', username: 'u', hasPassword: true }],
      },
    })
    api.test.mockResolvedValue({ success: true, data: { eventCount: 3 } })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.testSource(0)
    await flushPromises()
    expect(api.test).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://a.ics', username: 'u' }))
    expect(wrapper.text()).toContain('连接成功，解析到 3 条日程')
    wrapper.unmount()
  })

  it('编辑器内测试连接：使用表单地址', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    api.test.mockResolvedValue({ success: true, data: { eventCount: 5 } })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openCreate()
    await nextTick()
    vm.form.url = 'https://new.ics'
    await vm.testFromEditor()
    await flushPromises()
    expect(api.test).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://new.ics' }))
    expect(wrapper.text()).toContain('连接成功，解析到 5 条日程')
    wrapper.unmount()
  })

  it('inc-63 撤销授权：清空全部订阅源并回空列表', async () => {
    installApi()
    api.get.mockResolvedValue({
      success: true,
      data: {
        enabled: true,
        sources: [
          { id: 'cal_1', url: 'https://cal.example.com/feed.ics', label: '团队排期', username: 'u', hasPassword: true },
        ],
      },
    })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.find('[data-testid="calendar-revoke"]').exists()).toBe(true)

    // 用户取消确认：不发起 revoke
    messageBox.confirm.mockRejectedValue(new Error('cancel'))
    await vm.revokeAccess()
    expect(api.revoke).not.toHaveBeenCalled()

    // 用户确认：清空订阅源并回空列表
    messageBox.confirm.mockResolvedValue(undefined)
    api.revoke.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    await vm.revokeAccess()
    await flushPromises()
    expect(api.revoke).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('日历授权已撤销')
    expect(vm.sources).toHaveLength(0)
    expect(wrapper.text()).toContain('还没有日历订阅源')
    wrapper.unmount()
  })

  it('inc-63 撤销授权：未配置时不显示撤销按钮', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, sources: [] } })
    const wrapper = mount(CalendarConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.find('[data-testid="calendar-revoke"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
