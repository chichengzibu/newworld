import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi, beforeEach } from 'vitest'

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

import WebDavConfigPanel from '../../../src/components/settings/WebDavConfigPanel.vue'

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

const configuredView = {
  enabled: true,
  serverUrl: 'https://dav.example.com/dav',
  username: 'u@example.com',
  label: '测试云盘',
  hasPassword: true,
  configured: true,
}

describe('WebDavConfigPanel', () => {
  function installApi(): void {
    ;(globalThis as any).window.electronAPI = {
      connectorWebDav: api,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('已配置账号：徽章与表单回填，密码只提示不回显', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(api.get).toHaveBeenCalled()
    expect(wrapper.text()).toContain('已配置')
    expect(wrapper.text()).toContain('云盘（WebDAV）')
    expect(wrapper.text()).toContain('留空则保持不变')
    const vm = wrapper.vm as any
    expect(vm.form.serverUrl).toBe('https://dav.example.com/dav')
    expect(vm.form.username).toBe('u@example.com')
    expect(vm.form.label).toBe('测试云盘')
    expect(vm.form.password).toBe('')
    // 输入顺序：serverUrl=0 / username=1 / label=2 / password=3
    const inputs = wrapper.findAll('input')
    expect((inputs[0].element as HTMLInputElement).value).toBe('https://dav.example.com/dav')
    expect((inputs[1].element as HTMLInputElement).value).toBe('u@example.com')
    expect((inputs[2].element as HTMLInputElement).value).toBe('测试云盘')
    expect((inputs[3].element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })

  it('未配置账号：显示未配置徽章与首次密码提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('未配置')
    expect(wrapper.text()).toContain('口令经加密存储，保存后不会回显。')
    expect(wrapper.text()).not.toContain('留空则保持不变')
    wrapper.unmount()
  })

  it('加载失败不抛错，面板仍渲染', async () => {
    installApi()
    api.get.mockRejectedValue(new Error('IPC fail'))
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
    const vm = wrapper.vm as any
    expect(vm.formError).toBeTruthy()
    wrapper.unmount()
  })

  it('保存校验：必填项与首次密码缺失时不发起保存，补齐后保存成功并提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('服务器地址与账号为必填项。')
    vm.form.serverUrl = 'https://dav.example.com/dav'
    vm.form.username = 'u@example.com'
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('首次配置需要填写应用密码 / 口令。')
    api.save.mockResolvedValue({ success: true, data: configuredView })
    vm.form.password = 'secret'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'secret',
      enabled: true,
    }))
    expect(message.success).toHaveBeenCalledWith('云盘账号已保存')
    wrapper.unmount()
  })

  it('已存口令留空保存：不回传 password，仅更新其余字段', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.label = '新云盘'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledTimes(1)
    const payload = api.save.mock.calls[0][0]
    expect(payload.password).toBeUndefined()
    expect(payload.label).toBe('新云盘')
    expect(payload.serverUrl).toBe('https://dav.example.com/dav')
    wrapper.unmount()
  })

  it('开关切换：仅提交 enabled，保存失败时回滚', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: false, error: 'boom' })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.onToggleEnabled(false)
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith({ enabled: false })
    expect(vm.enabled).toBe(true)
    expect(message.error).toHaveBeenCalledWith('boom')
    wrapper.unmount()
  })

  it('测试连接成功：回显根目录条目数，未填口令不回传', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: true, data: { entryCount: 5 } })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(api.test).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
    }))
    expect((api.test.mock.calls[0][0] as Record<string, unknown>).password).toBeUndefined()
    expect(wrapper.text()).toContain('连接成功，根目录共 5 个条目')
    wrapper.unmount()
  })

  it('测试连接失败：如实回显错误', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: false, error: 'WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令' })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(wrapper.text()).toContain('WebDAV 认证失败：请核对服务器地址、账号与应用密码/口令')
    wrapper.unmount()
  })

  it('inc-63 撤销授权：按钮仅已配置时显示；确认后清除凭据回到未配置态', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.find('[data-testid="webdav-revoke"]').exists()).toBe(true)

    // 用户取消确认：不发起 revoke
    messageBox.confirm.mockRejectedValue(new Error('cancel'))
    await vm.revokeAccount()
    expect(api.revoke).not.toHaveBeenCalled()

    // 用户确认：清除凭据并回空视图
    messageBox.confirm.mockResolvedValue(undefined)
    api.revoke.mockResolvedValue({ success: true, data: { ...configuredView, username: '', hasPassword: false, configured: false } })
    await vm.revokeAccount()
    await flushPromises()
    expect(api.revoke).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('云盘授权已撤销')
    expect(vm.account.configured).toBe(false)
    expect(wrapper.text()).toContain('未配置')
    
    wrapper.unmount()
  })

  it('inc-63 撤销授权：失败时如实回显错误，本地状态不变', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(WebDavConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    messageBox.confirm.mockResolvedValue(undefined)
    api.revoke.mockResolvedValue({ success: false, error: '凭据清除失败' })
    await vm.revokeAccount()
    await flushPromises()
    expect(message.error).toHaveBeenCalledWith('凭据清除失败')
    expect(vm.account.configured).toBe(true)
    wrapper.unmount()
  })
})