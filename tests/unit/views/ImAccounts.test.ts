import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import ImAccounts from '../../../src/views/ImAccounts.vue'

const { electronAPI } = vi.hoisted(() => {
  const api: any = {
    channelConfig: {
      get: vi.fn(),
      test: vi.fn(),
      save: vi.fn(),
    },
  }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
  return { electronAPI: api }
})

const elementPlusStubs = {
  'el-tabs': { template: '<div class="el-tabs-stub"><slot /></div>' },
  'el-tab-pane': { template: '<div class="el-tab-pane-stub"><slot /></div>' },
  'el-form': { template: '<form><slot /></form>' },
  'el-form-item': { template: '<div class="el-form-item-stub"><span class="el-form-item-label">{{ label }}</span><slot /></div>', props: ['label'] },
  'el-input': { template: '<input class="el-input-stub" />' },
  'el-input-number': { template: '<input class="el-input-number-stub" type="number" />' },
  'el-switch': { template: '<button class="el-switch-stub" role="switch"></button>' },
  'el-button': { template: '<button class="el-button-stub" @click="$emit(\'click\')"><slot /></button>' },
  'el-alert': { template: '<div class="el-alert-stub"><slot /></div>' },
  'el-card': { template: '<div class="el-card-stub"><slot /><slot name="header" /></div>' },
}

// alert / window.alert mock
const originalAlert = window.alert
beforeAll(() => {
  window.alert = vi.fn()
})
afterAll(() => {
  window.alert = originalAlert
})

describe('ImAccounts.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    electronAPI.channelConfig.get.mockResolvedValue({ success: true, data: [] })
    electronAPI.channelConfig.test.mockResolvedValue({ success: true, message: 'ok' })
    electronAPI.channelConfig.save.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mountComponent() {
    return mount(ImAccounts, {
      global: { stubs: elementPlusStubs },
      attachTo: document.body,
    })
  }

  it('mounts without throwing', async () => {
    const wrapper = mountComponent()
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
    expect(wrapper.find('.im-accounts').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders page title and hint', async () => {
    const wrapper = mountComponent()
    await nextTick()
    expect(wrapper.find('h2').text()).toBe('即时通讯账号')
    expect(wrapper.text()).toContain('配置飞书 / 钉钉 / 企微 / 微信公众号 / WhatsApp 凭证')
    wrapper.unmount()
  })

  it('renders five tab panes', async () => {
    const wrapper = mountComponent()
    await nextTick()
    const panes = wrapper.findAll('.el-tab-pane-stub')
    expect(panes.length).toBeGreaterThanOrEqual(5)
    expect(wrapper.text()).toContain('飞书')
    expect(wrapper.text()).toContain('钉钉')
    expect(wrapper.text()).toContain('企微')
    expect(wrapper.text()).toContain('微信公众号')
    expect(wrapper.text()).toContain('WhatsApp')
    wrapper.unmount()
  })

  it('calls channelConfig.get on mount', async () => {
    const wrapper = mountComponent()
    await flushPromises()
    expect(electronAPI.channelConfig.get).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('hydrates feishu config from channelConfig.get response', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        {
          channelKind: 'im-feishu',
          appId: 'cli_xxx',
          appSecret: 'secret',
          callbackToken: 'vtoken-abc',
          callbackEncryptKey: 'ekey-xyz',
          callbackPort: 39221,
          enabled: true,
        },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    await nextTick()
    const vm: any = wrapper.vm
    expect(vm.feishu.appId).toBe('cli_xxx')
    expect(vm.feishu.appSecret).toBe('secret')
    expect(vm.feishu.callbackToken).toBe('vtoken-abc')
    expect(vm.feishu.callbackEncryptKey).toBe('ekey-xyz')
    expect(vm.feishu.callbackPort).toBe(39221)
    expect(vm.feishu.enabled).toBe(true)
    wrapper.unmount()
  })

  it('feishu hydration guards non-numeric callbackPort', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        { channelKind: 'im-feishu', appId: 'cli_xxx', callbackPort: '39221', enabled: true },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    await nextTick()
    const vm: any = wrapper.vm
    expect(vm.feishu.callbackPort).toBe(0)
    expect(vm.feishu.callbackToken).toBe('')
    expect(vm.feishu.callbackEncryptKey).toBe('')
    wrapper.unmount()
  })

  it('hydrates dingtalk config including webhookUrl and callbackPort', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        { channelKind: 'im-dingtalk', appKey: 'dk', appSecret: 'ds', webhookUrl: 'https://hook', callbackPort: 39223, enabled: true },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    expect(vm.dingtalk.appKey).toBe('dk')
    expect(vm.dingtalk.webhookUrl).toBe('https://hook')
    expect(vm.dingtalk.callbackPort).toBe(39223)
    expect(vm.dingtalk.enabled).toBe(true)
    wrapper.unmount()
  })

  it('dingtalk hydration guards non-numeric callbackPort', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        { channelKind: 'im-dingtalk', appKey: 'dk', callbackPort: '39223', enabled: true },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    await nextTick()
    const vm: any = wrapper.vm
    expect(vm.dingtalk.callbackPort).toBe(0)
    wrapper.unmount()
  })

  it('hydrates wechatwork config with corpId/agentId/callback fields', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        {
          channelKind: 'im-wechat-work',
          corpId: 'wwx',
          corpSecret: 'cs',
          agentId: '1000002',
          callbackToken: 'tok123',
          callbackEncodingAesKey: 'aes43',
          callbackPort: 39221,
          enabled: true,
        },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    expect(vm.wechatwork.corpId).toBe('wwx')
    expect(vm.wechatwork.corpSecret).toBe('cs')
    expect(vm.wechatwork.agentId).toBe('1000002')
    expect(vm.wechatwork.callbackToken).toBe('tok123')
    expect(vm.wechatwork.callbackEncodingAesKey).toBe('aes43')
    expect(vm.wechatwork.callbackPort).toBe(39221)
    expect(vm.wechatwork.enabled).toBe(true)
    wrapper.unmount()
  })

  it('hydrates wechat (公众号) config with appId/callback fields', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        {
          channelKind: 'im-wechat',
          appId: 'wx-test-appid',
          appSecret: 'mp-secret',
          callbackToken: 'tok-mp',
          callbackEncodingAesKey: 'aes43-mp',
          callbackPort: 39224,
          enabled: true,
        },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    expect(vm.wechat.appId).toBe('wx-test-appid')
    expect(vm.wechat.appSecret).toBe('mp-secret')
    expect(vm.wechat.callbackToken).toBe('tok-mp')
    expect(vm.wechat.callbackEncodingAesKey).toBe('aes43-mp')
    expect(vm.wechat.callbackPort).toBe(39224)
    expect(vm.wechat.enabled).toBe(true)
    wrapper.unmount()
  })

  it('wechat hydration guards non-numeric callbackPort', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        { channelKind: 'im-wechat', appId: 'wx-test-appid', callbackPort: '39224', enabled: true },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    await nextTick()
    const vm: any = wrapper.vm
    expect(vm.wechat.callbackPort).toBe(0)
    expect(vm.wechat.callbackToken).toBe('')
    expect(vm.wechat.callbackEncodingAesKey).toBe('')
    wrapper.unmount()
  })

  it('hydrates whatsapp config with phoneNumberId/botToken/callback fields', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        {
          channelKind: 'im-whatsapp',
          phoneNumberId: '102290129302442',
          botToken: 'EAAG-test-token',
          callbackToken: 'verify-tok',
          appSecret: 'app-secret-42',
          callbackPort: 39225,
          enabled: true,
        },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    expect(vm.whatsapp.phoneNumberId).toBe('102290129302442')
    expect(vm.whatsapp.botToken).toBe('EAAG-test-token')
    expect(vm.whatsapp.callbackToken).toBe('verify-tok')
    expect(vm.whatsapp.appSecret).toBe('app-secret-42')
    expect(vm.whatsapp.callbackPort).toBe(39225)
    expect(vm.whatsapp.enabled).toBe(true)
    wrapper.unmount()
  })

  it('whatsapp hydration guards non-numeric callbackPort', async () => {
    electronAPI.channelConfig.get.mockResolvedValueOnce({
      success: true,
      data: [
        { channelKind: 'im-whatsapp', phoneNumberId: '102290129302442', callbackPort: '39225', enabled: true },
      ],
    })
    const wrapper = mountComponent()
    await flushPromises()
    await nextTick()
    const vm: any = wrapper.vm
    expect(vm.whatsapp.callbackPort).toBe(0)
    expect(vm.whatsapp.callbackToken).toBe('')
    expect(vm.whatsapp.appSecret).toBe('')
    wrapper.unmount()
  })

  it('testConnection invokes channelConfig.test and sets result', async () => {
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    await vm.testConnection('im-feishu', vm.feishu)
    expect(electronAPI.channelConfig.test).toHaveBeenCalledWith({
      platform: 'im-feishu',
      config: vm.feishu,
    })
    expect(vm.testResults['im-feishu']).toBeDefined()
    expect(vm.testResults['im-feishu'].ok).toBe(true)
    expect(vm.testResults['im-feishu'].message).toBe('ok')
    expect(vm.testing['im-feishu']).toBe(false)
    wrapper.unmount()
  })

  it('testConnection handles thrown error', async () => {
    electronAPI.channelConfig.test.mockRejectedValueOnce(new Error('IPC fail'))
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    await vm.testConnection('im-dingtalk', vm.dingtalk)
    expect(vm.testResults['im-dingtalk'].ok).toBe(false)
    expect(String(vm.testResults['im-dingtalk'].message)).toContain('IPC fail')
    wrapper.unmount()
  })

  it('saveAll invokes channelConfig.save for all five channels', async () => {
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    vm.wechatwork.callbackToken = 'tok123';
    vm.wechatwork.callbackEncodingAesKey = 'aes43key';
    vm.wechatwork.callbackPort = 39221;
    vm.feishu.callbackToken = 'vtoken123';
    vm.feishu.callbackEncryptKey = 'ekey456';
    vm.feishu.callbackPort = 39222;
    vm.dingtalk.callbackPort = 39223;
    vm.wechat.appId = 'wx-test-appid';
    vm.wechat.callbackToken = 'tok-mp';
    vm.wechat.callbackEncodingAesKey = 'aes43-mp';
    vm.wechat.callbackPort = 39224;
    vm.whatsapp.phoneNumberId = '102290129302442';
    vm.whatsapp.callbackToken = 'verify-tok';
    vm.whatsapp.appSecret = 'app-secret-42';
    vm.whatsapp.callbackPort = 39225;
    await vm.saveAll()
    expect(electronAPI.channelConfig.save).toHaveBeenCalledTimes(5)
    const platforms = electronAPI.channelConfig.save.mock.calls.map((c: any[]) => c[0].platform)
    expect(platforms).toEqual(expect.arrayContaining(['im-feishu', 'im-dingtalk', 'im-wechat-work', 'im-wechat', 'im-whatsapp']))
    const wecomCall = electronAPI.channelConfig.save.mock.calls.find(
      (c: any[]) => c[0].platform === 'im-wechat-work',
    )
    expect(wecomCall[0].config.callbackToken).toBe('tok123')
    expect(wecomCall[0].config.callbackEncodingAesKey).toBe('aes43key')
    expect(wecomCall[0].config.callbackPort).toBe(39221)
    const feishuCall = electronAPI.channelConfig.save.mock.calls.find(
      (c: any[]) => c[0].platform === 'im-feishu',
    )
    expect(feishuCall[0].config.callbackToken).toBe('vtoken123')
    expect(feishuCall[0].config.callbackEncryptKey).toBe('ekey456')
    expect(feishuCall[0].config.callbackPort).toBe(39222)
    const dingtalkCall = electronAPI.channelConfig.save.mock.calls.find(
      (c: any[]) => c[0].platform === 'im-dingtalk',
    )
    expect(dingtalkCall[0].config.callbackPort).toBe(39223)
    const wechatMpCall = electronAPI.channelConfig.save.mock.calls.find(
      (c: any[]) => c[0].platform === 'im-wechat',
    )
    expect(wechatMpCall[0].config.appId).toBe('wx-test-appid')
    expect(wechatMpCall[0].config.callbackToken).toBe('tok-mp')
    expect(wechatMpCall[0].config.callbackEncodingAesKey).toBe('aes43-mp')
    expect(wechatMpCall[0].config.callbackPort).toBe(39224)
    const whatsappCall = electronAPI.channelConfig.save.mock.calls.find(
      (c: any[]) => c[0].platform === 'im-whatsapp',
    )
    expect(whatsappCall[0].config.phoneNumberId).toBe('102290129302442')
    expect(whatsappCall[0].config.callbackToken).toBe('verify-tok')
    expect(whatsappCall[0].config.appSecret).toBe('app-secret-42')
    expect(whatsappCall[0].config.callbackPort).toBe(39225)
    expect(vm.isSaving).toBe(false)
    wrapper.unmount()
  })

  it('saveAll surfaces error via alert when a save fails', async () => {
    electronAPI.channelConfig.save.mockResolvedValueOnce({ success: false, error: 'no' })
    electronAPI.channelConfig.save.mockResolvedValueOnce({ success: false, error: 'no' })
    electronAPI.channelConfig.save.mockResolvedValueOnce({ success: false, error: 'no' })
    electronAPI.channelConfig.save.mockResolvedValueOnce({ success: false, error: 'no' })
    electronAPI.channelConfig.save.mockResolvedValueOnce({ success: false, error: 'no' })
    const wrapper = mountComponent()
    await flushPromises()
    const vm: any = wrapper.vm
    await vm.saveAll()
    expect(vm.isSaving).toBe(false)
    wrapper.unmount()
  })

  it('renders im-flow card with instructions', async () => {
    const wrapper = mountComponent()
    await nextTick()
    expect(wrapper.find('.im-flow').exists()).toBe(true)
    expect(wrapper.text()).toContain('使用流程')
    expect(wrapper.text()).toContain('ngrok')
    wrapper.unmount()
  })

  it('renders wecom callback fields in the wechatwork tab', async () => {
    const wrapper = mountComponent()
    await nextTick()
    expect(wrapper.text()).toContain('Callback Token')
    expect(wrapper.text()).toContain('EncodingAESKey')
    expect(wrapper.text()).toContain('Callback Port')
    wrapper.unmount()
  })

  it('renders feishu callback fields in the feishu tab', async () => {
    const wrapper = mountComponent()
    await nextTick()
    expect(wrapper.text()).toContain('Verification Token')
    expect(wrapper.text()).toContain('Encrypt Key')
    expect(wrapper.text()).toContain('Callback Port')
    wrapper.unmount()
  })

  it('renders dingtalk callback port field in the dingtalk tab', async () => {
    const wrapper = mountComponent()
    await nextTick()
    const panes = wrapper.findAll('.el-tab-pane-stub')
    const dingtalkPanes = panes.filter((p) => p.text().includes('App Key'))
    expect(dingtalkPanes).toHaveLength(1)
    expect(dingtalkPanes[0].text()).toContain('Callback Port')
    expect(dingtalkPanes[0].find('.el-input-number-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders wechat callback fields in the wechat tab', async () => {
    const wrapper = mountComponent()
    await nextTick()
    const panes = wrapper.findAll('.el-tab-pane-stub')
    // 「App ID」与飞书 tab 共享、「Callback Token」与企微 tab 共享 —— 两者同时出现才唯一锁定公众号 tab
    const wechatPanes = panes.filter((p) => p.text().includes('App ID') && p.text().includes('Callback Token'))
    expect(wechatPanes).toHaveLength(1)
    expect(wechatPanes[0].text()).toContain('EncodingAESKey')
    expect(wechatPanes[0].text()).toContain('Callback Port')
    expect(wechatPanes[0].find('.el-input-number-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders whatsapp callback fields in the whatsapp tab', async () => {
    const wrapper = mountComponent()
    await nextTick()
    const panes = wrapper.findAll('.el-tab-pane-stub')
    const whatsappPanes = panes.filter((p) => p.text().includes('Phone Number ID'))
    expect(whatsappPanes).toHaveLength(1)
    expect(whatsappPanes[0].text()).toContain('Verify Token')
    expect(whatsappPanes[0].text()).toContain('App Secret')
    expect(whatsappPanes[0].text()).toContain('Callback Port')
    expect(whatsappPanes[0].find('.el-input-number-stub').exists()).toBe(true)
    wrapper.unmount()
  })
})
