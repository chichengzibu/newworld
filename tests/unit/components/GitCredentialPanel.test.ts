import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

const { api, message } = vi.hoisted(() => ({
  api: {
    list: vi.fn(),
    status: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  },
  message: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn() },
}))

import GitCredentialPanel from '../../../src/components/settings/GitCredentialPanel.vue'

const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
}

describe('GitCredentialPanel', () => {
  function installApi(): void {
    ;(globalThis as any).window.electronAPI = {
      gitCredentials: api,
    }
  }

  it('renders redacted credential views without a secret field', async () => {
    installApi()
    api.list.mockResolvedValue({
      success: true,
      data: [{
        id: 'git_abcdefgh',
        origin: 'https://github.com',
        pathPrefix: '/team/repo',
        username: 'x-access-token',
        label: 'Company repository',
        hasSecret: true,
        createdAt: 1,
        updatedAt: 2,
      }],
    })
    api.status.mockResolvedValue({
      success: true,
      data: {
        encryptionAvailable: true,
        count: 1,
        maxCredentials: 32,
        persistence: null,
      },
    })

    const wrapper = mount(GitCredentialPanel, { global: { stubs } })
    await flushPromises()

    expect(wrapper.text()).toContain('Company repository')
    expect(wrapper.text()).toContain('https://github.com/team/repo')
    expect(wrapper.text()).toContain('已加密')
    expect(wrapper.text()).not.toContain('ghp_')
    wrapper.unmount()
  })

  it('sends the token only on save and clears it after success', async () => {
    installApi()
    api.list.mockResolvedValue({ success: true, data: [] })
    api.status.mockResolvedValue({
      success: true,
      data: {
        encryptionAvailable: true,
        count: 0,
        maxCredentials: 32,
        persistence: null,
      },
    })
    api.save.mockResolvedValue({
      success: true,
      data: {
        id: 'git_abcdefgh',
        origin: 'https://github.com',
        pathPrefix: '/',
        username: 'x-access-token',
        hasSecret: true,
        createdAt: 1,
        updatedAt: 2,
      },
    })

    const wrapper = mount(GitCredentialPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openCreate()
    await nextTick()
    vm.form.origin = 'https://github.com'
    vm.form.username = 'x-access-token'
    vm.form.secret = 'ghp_form-secret'
    await vm.saveCredential()
    await flushPromises()

    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
      origin: 'https://github.com',
      username: 'x-access-token',
      secret: 'ghp_form-secret',
    }))
    expect(vm.form.secret).toBe('')
    expect(wrapper.find('[data-testid="git-credential-editor"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('disables saving when OS secure storage is unavailable', async () => {
    installApi()
    api.list.mockResolvedValue({ success: true, data: [] })
    api.status.mockResolvedValue({
      success: true,
      data: {
        encryptionAvailable: false,
        count: 0,
        maxCredentials: 32,
        persistence: null,
      },
    })

    const wrapper = mount(GitCredentialPanel, { global: { stubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openCreate()
    await nextTick()

    const submit = wrapper.find('button[type="submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('系统安全存储当前不可用')
    wrapper.unmount()
  })
})
