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

import EmailConfigPanel from '../../../src/components/settings/EmailConfigPanel.vue'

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
  host: 'imap.qq.com',
  port: 993,
  username: 'u@qq.com',
  mailbox: 'INBOX',
  label: '工作邮箱',
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  hasPassword: true,
  configured: true,
}

describe('EmailConfigPanel', () => {
  function installApi(): void {
    ;(globalThis as any).window.electronAPI = {
      connectorEmail: api,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('已配置账号：徽章与表单回填，密码只提示不回显', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(api.get).toHaveBeenCalled()
    expect(wrapper.text()).toContain('已配置')
    expect(wrapper.text()).toContain('邮箱账号（IMAP/SMTP）')
    expect(wrapper.text()).toContain('留空则保持不变')
    const vm = wrapper.vm as any
    expect(vm.form.host).toBe('imap.qq.com')
    expect(vm.form.port).toBe('993')
    expect(vm.form.username).toBe('u@qq.com')
    expect(vm.form.mailbox).toBe('INBOX')
    expect(vm.form.label).toBe('工作邮箱')
    expect(vm.form.smtpHost).toBe('smtp.qq.com')
    expect(vm.form.smtpPort).toBe('465')
    expect(vm.form.password).toBe('')
    const inputs = wrapper.findAll('input')
    expect((inputs[0].element as HTMLInputElement).value).toBe('imap.qq.com')
    expect((inputs[5].element as HTMLInputElement).value).toBe('工作邮箱')
    expect((inputs[6].element as HTMLInputElement).value).toBe('smtp.qq.com')
    expect((inputs[7].element as HTMLInputElement).value).toBe('465')
    wrapper.unmount()
  })

  it('未配置账号：显示未配置徽章与首次密码提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('未配置')
    expect(wrapper.text()).toContain('授权码经加密存储，保存后不会回显。')
    expect(wrapper.text()).not.toContain('留空则保持不变')
    wrapper.unmount()
  })

  it('加载失败不抛错，面板仍渲染', async () => {
    installApi()
    api.get.mockRejectedValue(new Error('IPC fail'))
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
    const vm = wrapper.vm as any
    expect(vm.formError).toBeTruthy()
    wrapper.unmount()
  })

  it('保存校验：必填项与首次密码缺失时不发起保存', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('IMAP 服务器与账号为必填项。')
    vm.form.host = 'imap.qq.com'
    vm.form.username = 'u@qq.com'
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('首次配置需要填写授权码 / 密码。')
    api.save.mockResolvedValue({ success: true, data: configuredView })
    vm.form.password = 'secret'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'secret',
      enabled: true,
    }))
    expect(message.success).toHaveBeenCalledWith('邮箱账号已保存')
    wrapper.unmount()
  })

  it('保存校验：端口非法时报错且不发起保存', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.host = 'imap.qq.com'
    vm.form.username = 'u@qq.com'
    vm.form.password = 'secret'
    vm.form.port = '99999'
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('端口必须是 1-65535 的整数。')
    wrapper.unmount()
  })

  it('已存口令留空保存：不回传 password，仅更新其余字段', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.mailbox = 'Archive'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledTimes(1)
    const payload = api.save.mock.calls[0][0]
    expect(payload.password).toBeUndefined()
    expect(payload.mailbox).toBe('Archive')
    expect(payload.host).toBe('imap.qq.com')
    wrapper.unmount()
  })

  it('开关切换：仅提交 enabled，保存失败时回滚', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: false, error: 'boom' })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.onToggleEnabled(false)
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith({ enabled: false })
    expect(vm.enabled).toBe(true)
    expect(message.error).toHaveBeenCalledWith('boom')
    wrapper.unmount()
  })

  it('测试连接成功：回显邮件数量', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: true, data: { messageCount: 12 } })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(api.test).toHaveBeenCalledWith(expect.objectContaining({
      host: 'imap.qq.com',
      username: 'u@qq.com',
    }))
    expect(wrapper.text()).toContain('连接成功，邮箱共 12 封邮件')
    wrapper.unmount()
  })

  it('测试连接失败：如实回显错误', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: false, error: 'IMAP 登录失败：请核对邮箱账号与授权码/密码' })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(wrapper.text()).toContain('IMAP 登录失败：请核对邮箱账号与授权码/密码')
    wrapper.unmount()
  })

  it('SMTP 字段保存：填写时随表单回传（inc-43）', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    api.save.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.host = 'imap.corp.example'
    vm.form.username = 'u@corp.example'
    vm.form.password = 'secret'
    vm.form.smtpHost = 'smtp.corp.example'
    vm.form.smtpPort = '587'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      host: 'imap.corp.example',
      smtpHost: 'smtp.corp.example',
      smtpPort: 587,
    }))
    wrapper.unmount()
  })

  it('SMTP 端口非法：报错且不发起保存', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.host = 'imap.qq.com'
    vm.form.username = 'u@qq.com'
    vm.form.password = 'secret'
    vm.form.smtpPort = '70000'
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('SMTP 端口必须是 1-65535 的整数。')
    wrapper.unmount()
  })

  it('SMTP 字段留空：不回传字段（后端按 imap.* 推导 / 缺省 465）', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.smtpHost = ''
    vm.form.smtpPort = ''
    await vm.saveFromForm()
    await flushPromises()
    const payload = api.save.mock.calls[0][0]
    expect(payload.smtpHost).toBeUndefined()
    expect(payload.smtpPort).toBeUndefined()
    expect(payload.host).toBe('imap.qq.com')
    wrapper.unmount()
  })

  it('inc-63 撤销授权：按钮仅已配置时显示；确认后清除凭据回到未配置态', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.find('[data-testid="email-revoke"]').exists()).toBe(true)

    // 用户取消确认：不发起 revoke
    messageBox.confirm.mockRejectedValue(new Error('cancel'))
    await vm.revokeAccount()
    expect(api.revoke).not.toHaveBeenCalled()

    // 用户确认：清除凭据并回空视图
    messageBox.confirm.mockResolvedValue(undefined)
    api.revoke.mockResolvedValue({ success: true, data: { enabled: true, hasPassword: false, configured: false } })
    await vm.revokeAccount()
    await flushPromises()
    expect(api.revoke).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('邮箱账号已撤销')
    expect(vm.account.configured).toBe(false)
    expect(wrapper.text()).toContain('未配置')
    
    wrapper.unmount()
  })

  it('inc-63 撤销授权：失败时如实回显错误，本地状态不变', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(EmailConfigPanel, { global: { stubs } })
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