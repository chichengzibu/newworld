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

import GitHubConfigPanel from '../../../src/components/settings/GitHubConfigPanel.vue'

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
  label: '工作 GitHub',
  defaultOwner: 'acme',
  defaultRepo: 'main-app',
  hasToken: true,
  configured: true,
}

describe('GitHubConfigPanel', () => {
  function installApi(): void {
    ;(globalThis as any).window.electronAPI = {
      connectorGitHub: api,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('已配置账号：徽章与表单回填，令牌只提示不回显', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(api.get).toHaveBeenCalled()
    expect(wrapper.text()).toContain('已配置')
    expect(wrapper.text()).toContain('GitHub')
    expect(wrapper.text()).toContain('留空则保持不变')
    const vm = wrapper.vm as any
    expect(vm.form.label).toBe('工作 GitHub')
    expect(vm.form.defaultOwner).toBe('acme')
    expect(vm.form.defaultRepo).toBe('main-app')
    expect(vm.form.token).toBe('')
    // 输入顺序：token=0 / label=1 / defaultOwner=2 / defaultRepo=3
    const inputs = wrapper.findAll('input')
    expect((inputs[0].element as HTMLInputElement).value).toBe('')
    expect((inputs[1].element as HTMLInputElement).value).toBe('工作 GitHub')
    expect((inputs[2].element as HTMLInputElement).value).toBe('acme')
    expect((inputs[3].element as HTMLInputElement).value).toBe('main-app')
    wrapper.unmount()
  })

  it('未配置账号：显示未配置徽章与首次令牌提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasToken: false, configured: false } })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('未配置')
    expect(wrapper.text()).toContain('令牌经加密存储，保存后不会回显。')
    expect(wrapper.text()).not.toContain('留空则保持不变')
    wrapper.unmount()
  })

  it('加载失败不抛错，面板仍渲染', async () => {
    installApi()
    api.get.mockRejectedValue(new Error('IPC fail'))
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
    const vm = wrapper.vm as any
    expect(vm.formError).toBeTruthy()
    wrapper.unmount()
  })

  it('保存校验：首次令牌缺失时不发起保存，补齐后保存成功并提示', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: { enabled: true, hasToken: false, configured: false } })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.saveFromForm()
    expect(api.save).not.toHaveBeenCalled()
    expect(vm.formError).toBe('首次配置需要填写访问令牌。')
    api.save.mockResolvedValue({ success: true, data: configuredView })
    vm.form.token = 'ghp_secret'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      token: 'ghp_secret',
      enabled: true,
    }))
    expect(message.success).toHaveBeenCalledWith('GitHub 账号已保存')
    wrapper.unmount()
  })

  it('已存令牌留空保存：不回传 token，仅更新其余字段', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.label = '新标签'
    await vm.saveFromForm()
    await flushPromises()
    expect(api.save).toHaveBeenCalledTimes(1)
    const payload = api.save.mock.calls[0][0]
    expect(payload.token).toBeUndefined()
    expect(payload.label).toBe('新标签')
    expect(payload.defaultOwner).toBe('acme')
    wrapper.unmount()
  })

  it('开关切换：仅提交 enabled，保存失败时回滚', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.save.mockResolvedValue({ success: false, error: 'boom' })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.onToggleEnabled(false)
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith({ enabled: false })
    expect(vm.enabled).toBe(true)
    expect(message.error).toHaveBeenCalledWith('boom')
    wrapper.unmount()
  })

  it('测试连接成功：回显可访问仓库数，未填令牌不回传', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: true, data: { repoCount: 5 } })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(api.test).toHaveBeenCalledTimes(1)
    expect((api.test.mock.calls[0][0] as Record<string, unknown>).token).toBeUndefined()
    expect(wrapper.text()).toContain('连接成功，令牌可访问 5 个仓库')
    wrapper.unmount()
  })

  it('测试连接失败：如实回显错误', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    api.test.mockResolvedValue({ success: false, error: 'GitHub 认证失败：请核对访问令牌是否有效且未过期' })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.runTest()
    await flushPromises()
    expect(wrapper.text()).toContain('GitHub 认证失败：请核对访问令牌是否有效且未过期')
    wrapper.unmount()
  })

  it('inc-63 撤销授权：按钮仅已配置时显示；确认后清除凭据回到未配置态', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.find('[data-testid="github-revoke"]').exists()).toBe(true)

    // 用户取消确认：不发起 revoke
    messageBox.confirm.mockRejectedValue(new Error('cancel'))
    await vm.revokeAccount()
    expect(api.revoke).not.toHaveBeenCalled()

    // 用户确认：清除凭据并回空视图
    messageBox.confirm.mockResolvedValue(undefined)
    api.revoke.mockResolvedValue({ success: true, data: { enabled: true, hasToken: false, configured: false } })
    await vm.revokeAccount()
    await flushPromises()
    expect(api.revoke).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('GitHub 授权已撤销')
    expect(vm.account.configured).toBe(false)
    expect(wrapper.text()).toContain('未配置')
    
    wrapper.unmount()
  })

  it('inc-63 撤销授权：失败时如实回显错误，本地状态不变', async () => {
    installApi()
    api.get.mockResolvedValue({ success: true, data: configuredView })
    const wrapper = mount(GitHubConfigPanel, { global: { stubs } })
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
