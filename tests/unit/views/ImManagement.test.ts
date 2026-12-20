import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import zhMessages from '../../../src/locales/zh-CN'

// 视图从子路径取 ElMessage/ElMessageBox
// (src/views/ImManagement.vue:343-344),vi.hoisted 共享同一对象保证 spy 生效
const { ElMessageMock, ElMessageBoxMock } = vi.hoisted(() => ({
  ElMessageMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBoxMock: { confirm: vi.fn().mockResolvedValue('confirm') },
}))
vi.mock('element-plus', () => ({ ElMessage: ElMessageMock, ElMessageBox: ElMessageBoxMock }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: ElMessageMock }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: ElMessageBoxMock }))

/**
 * P0-01: IM 管理 UI — 配置面板
 *
 * 验证 ImManagement.vue 的核心交互:
 * - 加载通道列表
 * - 卡片渲染
 * - 打开/关闭对话框
 * - 保存 / 测试 / 删除 入口
 */

const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  messages: { 'zh-CN': zhMessages },
})

const mockChannelConfigs = [
  { channelKind: 'im-feishu', appId: 'cli_xxx', enabled: true, updatedAt: Date.now() },
  { channelKind: 'im-telegram', botToken: 't_xxx', enabled: false, updatedAt: Date.now() },
]

const mockWebhookSnapshot = {
  config: {
    enabled: true,
    host: '127.0.0.1',
    port: 18790,
    basePath: '/hooks/im',
    tlsEnabled: true,
    tlsConfigured: true,
    maxBodyBytes: 65536,
    clockSkewMs: 300000,
    replayWindowMs: 600000,
    updatedAt: Date.now(),
    channels: [
      {
        kind: 'im-feishu',
        enabled: true,
        keys: [
          {
            id: 'nw_0123456789abcdef01234567',
            state: 'active' as const,
            createdAt: Date.now() - 60_000,
          },
        ],
      },
    ],
    persistence: { status: 'healthy' },
  },
  status: {
    running: true,
    host: '127.0.0.1',
    port: 18790,
    basePath: '/hooks/im',
    protocol: 'https' as const,
    accepted: 2,
    rejected: 1,
  },
}

;(globalThis as any).window = (globalThis as any).window || {}
;(window as any).electronAPI = {
  channelConfig: {
    get: vi.fn().mockResolvedValue({ success: true, data: mockChannelConfigs }),
    save: vi.fn().mockResolvedValue({ success: true }),
    test: vi.fn().mockResolvedValue({ success: true, data: { message: 'ok' } }),
    delete: vi.fn().mockResolvedValue({ success: true, data: { removed: true } }),
  },
  channel: {
    list: vi.fn().mockResolvedValue({ success: true, data: [] }),
    inboundStatus: vi.fn().mockResolvedValue({ success: true, data: {} }),
    pollerStatus: vi.fn().mockResolvedValue({ success: true, data: { running: false, offset: 0, polls: 0 } }),
    messageStats: vi.fn().mockResolvedValue({ success: true, data: { total: 0, byChannel: {}, sinceMs: 0 } }),
    messageHistory: vi.fn().mockResolvedValue({ success: true, data: [] }),
    // 【inc-338】EventBus 历史面(有界环观测面; 载荷超限主进程侧诚实截断)
    eventHistory: vi.fn().mockResolvedValue({ success: true, data: [] }),
    routingList: vi.fn().mockResolvedValue({ success: true, data: [] }),
    routingAdd: vi.fn().mockResolvedValue({ success: true }),
    routingRemove: vi.fn().mockResolvedValue({ success: true, data: { removed: true } }),
    permissionList: vi.fn().mockResolvedValue({ success: true, data: [] }),
    permissionGrant: vi.fn().mockResolvedValue({ success: true }),
    permissionRevoke: vi.fn().mockResolvedValue({ success: true, data: { revoked: true } }),
    permissionExport: vi.fn().mockResolvedValue({ success: true, data: '{}' }),
    permissionImport: vi.fn().mockResolvedValue({ success: true, data: { imported: 0, skipped: 0 } }),
  },
  channelWebhook: {
    get: vi.fn().mockResolvedValue({ success: true, data: mockWebhookSnapshot }),
    status: vi.fn().mockResolvedValue({ success: true, data: mockWebhookSnapshot }),
    saveSettings: vi.fn().mockResolvedValue({ success: true }),
    setChannel: vi.fn().mockResolvedValue({ success: true }),
    rotateKey: vi.fn().mockResolvedValue({
      success: true,
      data: {
        keyId: 'nw_abcdef0123456789abcdef01',
        secret: 'rotated-secret',
      },
    }),
    revokeKey: vi.fn().mockResolvedValue({ success: true, data: { revoked: true } }),
  },
}

// Element-plus 组件 stub(避免 jsdom 不全 + 加快测试)
const elementPlusStubs = {
  'el-tabs': { template: '<div class="el-tabs-stub"><slot /></div>' },
  'el-tab-pane': { template: '<div class="el-tab-pane-stub"><slot /></div>' },
  'el-button': { template: '<button class="el-button-stub" @click="$emit(\'click\')"><slot /></button>' },
  'el-icon': { template: '<span class="el-icon-stub"><slot /></span>' },
  'el-input': { template: '<input class="el-input-stub" />' },
  'el-input-number': { template: '<input class="el-input-number-stub" type="number" />' },
  'el-select': { template: '<select class="el-select-stub"><slot /></select>' },
  'el-select-v2': { template: '<select class="el-select-stub"><slot /></select>' },
  'el-option': { template: '<option class="el-option-stub"><slot /></option>' },
  'el-option-group': { template: '<optgroup class="el-option-group-stub"><slot /></optgroup>' },
  'el-switch': { template: '<button class="el-switch-stub" @click="$emit(\'update:modelValue\', !modelValue)" role="switch" />', props: ['modelValue'] },
  'el-form': { template: '<form><slot /></form>' },
  'el-form-item': { template: '<div class="el-form-item-stub"><span class="el-form-item-label">{{ label }}</span><slot /></div>', props: ['label'] },
  'el-dialog': { template: '<div class="el-dialog-stub" v-if="modelValue"><slot /><slot name="footer" /></div>', props: ['modelValue', 'title', 'width'] },
  'el-empty': { template: '<div class="el-empty-stub">{{ description }}</div>', props: ['description'] },
  'el-statistic': { template: '<div class="el-statistic-stub"><span class="title">{{ title }}</span> <span class="value">{{ value }}</span></div>', props: ['title', 'value'] },
  'el-table': { template: '<div class="el-table-stub"><slot /></div>' },
  'el-table-column': { template: '<div class="el-table-column-stub" />', props: ['label', 'prop', 'width'] },
  'el-pagination': { template: '<div class="el-pagination-stub" />' },
  'el-tag': { template: '<span class="el-tag-stub" :data-type="type"><slot /></span>', props: ['type', 'size'] },
}

import ImManagement from '../../../src/views/ImManagement.vue'
import IMWebhookPanel from '../../../src/components/channel/IMWebhookPanel.vue'

describe('P0-01: ImManagement 配置面板', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('挂载后加载通道列表', async () => {
    const wrapper = mount(ImManagement, {
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    expect((window as any).electronAPI.channelConfig.get).toHaveBeenCalled()
    expect(wrapper.text()).toContain('IM 管理')
  })

  it('空状态:无通道时显示 empty', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({ success: true, data: [] })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    expect(wrapper.html()).toContain('empty')
  })

  it('有通道时:卡片显示通道名 + 启用状态', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({ success: true, data: mockChannelConfigs })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('飞书 / Lark')
    expect(wrapper.text()).toContain('Telegram')
  })

  it('enabledCount 计算正确', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({ success: true, data: mockChannelConfigs })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    // mockChannelConfigs: feishu enabled, telegram disabled → 1 enabled
    expect(wrapper.text()).toContain('已启用 1')
  })

  it('加载失败时不抛错', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockRejectedValue(new Error('IPC fail'))
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    expect(wrapper.exists()).toBe(true)
  })

  it('Tab 切换:6 个 tab 名称正确', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const html = wrapper.html()
    expect(html).toContain('通道配置')
    expect(html).toContain('状态仪表板')
    expect(html).toContain('消息查看器')
    expect(html).toContain('路由规则')
    expect(html).toContain('入站授权')
    expect(html).toContain('公网回调')
  })
})

describe('P0-06: ImManagement 公网回调', () => {
  const channelOptions = [
    { kind: 'im-feishu', displayName: '飞书 / Lark', enabled: true },
  ]

  beforeEach(() => {
    ;(window as any).electronAPI.channelWebhook.status = vi.fn().mockResolvedValue({
      success: true,
      data: mockWebhookSnapshot,
    })
  })

  it('加载签名入口状态与密钥列表', async () => {
    const wrapper = mount(IMWebhookPanel, {
      props: { channels: channelOptions },
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    expect((window as any).electronAPI.channelWebhook.status).toHaveBeenCalled()
    expect(vm.webhookStatus.running).toBe(true)
    expect(vm.webhookSelectedKind).toBe('im-feishu')
    expect(vm.webhookKeys).toHaveLength(1)
    expect(vm.webhookKeys[0].id).toBe('nw_0123456789abcdef01234567')
    expect(vm.webhookEndpoint).toBe('https://127.0.0.1:18790/hooks/im/im-feishu')
  })

  it('基础 IM 通道未启用时拒绝启用回调通道', async () => {
    const wrapper = mount(IMWebhookPanel, {
      props: {
        channels: [{ kind: 'im-feishu', displayName: '飞书 / Lark', enabled: false }],
      },
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.webhookSelectedKind = 'im-feishu'
    await vm.toggleWebhookChannel(true)
    expect((window as any).electronAPI.channelWebhook.setChannel).not.toHaveBeenCalled()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  it('生成新密钥后只展示一次，并刷新密钥状态', async () => {
    const wrapper = mount(IMWebhookPanel, {
      props: { channels: channelOptions },
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.webhookSelectedKind = 'im-feishu'
    await vm.rotateWebhookKey()
    expect((window as any).electronAPI.channelWebhook.rotateKey).toHaveBeenCalledWith({
      channelKind: 'im-feishu',
    })
    expect(vm.rotatedWebhookKey).toEqual({
      keyId: 'nw_abcdef0123456789abcdef01',
      secret: 'rotated-secret',
    })
    expect(vm.webhookSecretVisible).toBe(true)
  })

  it('撤销密钥经二次确认后调用后端', async () => {
    const wrapper = mount(IMWebhookPanel, {
      props: { channels: channelOptions },
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.webhookSelectedKind = 'im-feishu'
    await vm.revokeWebhookKey('nw_0123456789abcdef01234567')
    expect(ElMessageBoxMock.confirm).toHaveBeenCalled()
    expect((window as any).electronAPI.channelWebhook.revokeKey).toHaveBeenCalledWith({
      channelKind: 'im-feishu',
      keyId: 'nw_0123456789abcdef01234567',
    })
  })

  it('保存 TLS 配置时不回显已有路径', async () => {
    const wrapper = mount(IMWebhookPanel, {
      props: { channels: channelOptions },
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.webhookConfig.tlsCertificatePath).toBe('')
    expect(vm.webhookConfig.tlsPrivateKeyPath).toBe('')
    await vm.saveWebhookSettings()
    expect((window as any).electronAPI.channelWebhook.saveSettings).toHaveBeenCalledWith({
      enabled: true,
      host: '127.0.0.1',
      port: 18790,
      basePath: '/hooks/im',
      tlsEnabled: true,
    })
  })
})

describe('P0-04: ImManagement 路由规则', () => {
  it('初始 routingRules 为空数组', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    expect(wrapper.text()).toContain('共 0 条规则')
  })

  it('handleSaveRule: 缺触发词时 warning', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const { ElMessage } = await import('element-plus')
    const vm = wrapper.vm as any
    vm.ruleForm.trigger = ''
    vm.ruleForm.targetChannel = ''
    vm.handleSaveRule()
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  it('handleSaveRule: 完整字段 → 规则加入列表', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.ruleForm.trigger = '日程|schedule'
    vm.ruleForm.targetChannel = 'im-feishu'
    vm.ruleForm.targetUserId = 'chat_001'
    vm.ruleForm.priority = 10
    vm.handleSaveRule()
    expect(vm.routingRules.length).toBe(1)
    expect(vm.routingRules[0].trigger).toBe('日程|schedule')
  })
})

describe('P0-05: ImManagement 权限', () => {
  it('handleSavePermission: 缺 subject 时 warning', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const { ElMessage } = await import('element-plus')
    const vm = wrapper.vm as any
    vm.permissionForm.subject = ''
    vm.handleSavePermission()
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  it('handleSavePermission: 完整字段 → 真授权 IPC + 从后端刷新列表', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const { ElMessage } = await import('element-plus')
    const vm = wrapper.vm as any
    // 真链路：grant 写 IMPermissionManager，permission:list 回读刷新 UI
    ;(window as any).electronAPI.channel.permissionList = vi.fn().mockResolvedValue({
      success: true,
      data: [{ id: 'im-feishu:张三', subject: '张三', scope: 'im-feishu' }],
    })
    vm.permissionForm.subject = '张三'
    vm.permissionForm.scope = ['im-feishu']
    await vm.handleSavePermission()
    expect((window as any).electronAPI.channel.permissionGrant).toHaveBeenCalledWith({
      channelKind: 'im-feishu', userId: '张三',
    })
    expect(vm.permissions.length).toBe(1)
    expect(vm.permissions[0].subject).toBe('张三')
    expect(ElMessage.success).toHaveBeenCalled()
  })
})

describe('P0-02/03 状态 + 消息', () => {
  it('statusSummary 计算字段(默认无 testError → online = enabled 数)', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [
        { channelKind: 'im-feishu', enabled: true },
        { channelKind: 'im-telegram', enabled: true },
        { channelKind: 'im-slack', enabled: false },
      ],
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    // 2 enabled, 0 with testError → online 2, offline 0, disabled 1
    expect(vm.statusSummary.online).toBe(2)
    expect(vm.statusSummary.offline).toBe(0)
    expect(vm.statusSummary.disabled).toBe(1)
  })

  it('handleTestChannel 失败后 → 计入 offline', async () => {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [{ channelKind: 'im-feishu', enabled: true }],
    })
    ;(window as any).electronAPI.channelConfig.test = vi.fn().mockResolvedValue({ success: false, error: 'token bad' })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.handleTestChannel(vm.channels[0])
    expect(vm.channels[0].testError).toBe('token bad')
    expect(vm.statusSummary.online).toBe(0)
    expect(vm.statusSummary.offline).toBe(1)
  })

  it('reloadMessages: 消息列表初始为空', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.reloadMessages()
    expect(vm.allMessages).toEqual([])
  })

  it('filteredMessages 按 channel + keyword 过滤', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.allMessages = [
      { ts: Date.now(), channelId: 'im-feishu', direction: 'in', message: { text: '你好' } },
      { ts: Date.now(), channelId: 'im-telegram', direction: 'in', message: { text: 'hello world' } },
    ]
    vm.messageFilter.channel = 'im-feishu'
    expect(vm.filteredMessages.length).toBe(1)
    vm.messageFilter.channel = ''
    vm.messageFilter.keyword = 'hello'
    expect(vm.filteredMessages.length).toBe(1)
  })
})

describe('inc-290: ImManagement 出站回执展示面', () => {
  it('reloadMessages: 出站行带回执 → receipt 描述符(归一全集 + 主 id + 多块)', async () => {
    ;(window as any).electronAPI.channel.messageHistory = vi.fn().mockResolvedValue({
      success: true,
      data: [
        { ts: Date.now(), channelId: 'im-telegram', direction: 'out', message: { text: 'hi', providerMessageId: 'tg_1', providerMessageIds: ['tg_1', 'tg_2'] } },
      ],
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.allMessages.length).toBe(1)
    expect(vm.allMessages[0].receipt).toEqual({ primaryId: 'tg_1', chunkIds: ['tg_1', 'tg_2'], chunkCount: 2, multiPart: true })
  })

  it('reloadMessages: 入站行不计算回执(providerMessageId 为消息自身身份非回执)', async () => {
    ;(window as any).electronAPI.channel.messageHistory = vi.fn().mockResolvedValue({
      success: true,
      data: [
        { ts: Date.now(), channelId: 'im-feishu', direction: 'in', message: { text: 'hello', providerMessageId: 'om_in_1' } },
      ],
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.allMessages.length).toBe(1)
    expect(vm.allMessages[0].receipt).toBeUndefined()
  })

  it('reloadMessages: 出站行无回执 → receipt undefined(诚实不渲染)', async () => {
    ;(window as any).electronAPI.channel.messageHistory = vi.fn().mockResolvedValue({
      success: true,
      data: [
        { ts: Date.now(), channelId: 'im-feishu', direction: 'out', message: { text: 'sent' } },
      ],
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.allMessages[0].receipt).toBeUndefined()
  })

  it('shortReceiptId: 超 14 字符截断加 ellipsis, 不超原样', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.shortReceiptId('abc')).toBe('abc')
    expect(vm.shortReceiptId('12345678901234')).toBe('12345678901234')
    expect(vm.shortReceiptId('123456789012345')).toBe('12345678901234…')
  })

  it('copyReceiptId: 写入剪贴板 + 成功提示', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
    await vm.copyReceiptId('tg_abc')
    expect(writeText).toHaveBeenCalledWith('tg_abc')
    expect(ElMessageMock.success).toHaveBeenCalledWith('已复制平台消息 id')
  })
})

describe('P2-01: ImManagement 快速回复', () => {
  it('QUICK_REPLY_TEMPLATES 至少 5 个模板', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(Array.isArray(vm.QUICK_REPLY_TEMPLATES)).toBe(true)
    expect(vm.QUICK_REPLY_TEMPLATES.length).toBeGreaterThanOrEqual(5)
  })

  it('初始 selectedMessage 和 replyText 为空', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.selectedMessage).toBeNull()
    expect(vm.replyText).toBe('')
  })

  it('selectMessageForReply → 选中消息 + 清空 replyText', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectMessageForReply({ id: 'm1', channel: 'im-feishu', sender: 'u1', content: 'hi' })
    expect(vm.selectedMessage.id).toBe('m1')
    expect(vm.replyText).toBe('')
  })

  it('applyTemplate → 填入 replyText', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.applyTemplate('好的,稍等')
    expect(vm.replyText).toBe('好的,稍等')
  })

  it('clearMessageSelection → 清空选中 + replyText', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectMessageForReply({ id: 'm1', channel: 'im-feishu', sender: 'u1' })
    vm.replyText = '回复内容'
    vm.clearMessageSelection()
    expect(vm.selectedMessage).toBeNull()
    expect(vm.replyText).toBe('')
  })

  it('sendQuickReply: 无选中消息时直接 return', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const spy = vi.fn()
    ;(window as any).electronAPI.channel.send = spy
    await vm.sendQuickReply()
    expect(spy).not.toHaveBeenCalled()
  })

  it('sendQuickReply: 空文本时直接 return', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectedMessage = { id: 'm1', channel: 'im-feishu', channelId: 'im-feishu', sender: 'u1' }
    vm.replyText = '   '
    const spy = vi.fn()
    ;(window as any).electronAPI.channel.send = spy
    await vm.sendQuickReply()
    expect(spy).not.toHaveBeenCalled()
  })

  it('sendQuickReply 成功 → 调 channel.send + 清空(inc-284: 参照 = 平台消息 id 非内部 UUID)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectedMessage = {
      id: 'internal-uuid-1',
      channel: 'im-feishu',
      channelId: 'im-feishu-1',
      sender: 'u1',
      message: { providerMessageId: 'om_platform_9' },
    }
    vm.replyText = '好的稍等'
    const spy = vi.fn().mockResolvedValue({ success: true, data: { messageId: 'msg-1' } })
    ;(window as any).electronAPI.channel.send = spy
    await vm.sendQuickReply()
    expect(spy).toHaveBeenCalledWith({
      channelId: 'im-feishu-1',
      to: 'u1',
      text: '好的稍等',
      replyToId: 'om_platform_9',
    })
    expect(vm.selectedMessage).toBeNull()
    expect(vm.replyText).toBe('')
  })

  it('inc-284: sendQuickReply providerMessageId 缺位 → replyToId undefined(顶层发送如实)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectedMessage = { id: 'internal-uuid-2', channel: 'im-feishu', channelId: 'im-feishu-1', to: 'oc_1', message: {} }
    vm.replyText = 'hello'
    const spy = vi.fn().mockResolvedValue({ success: true })
    ;(window as any).electronAPI.channel.send = spy
    await vm.sendQuickReply()
    expect(spy).toHaveBeenCalledOnce()
    const sent = spy.mock.calls[0][0]
    expect(sent.to).toBe('oc_1')
    expect(sent.text).toBe('hello')
    expect(sent.replyToId).toBeUndefined()
  })

  it('sendQuickReply 失败 → 保留选中', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selectedMessage = { id: 'm1', channel: 'im-feishu', channelId: 'im-feishu-1', sender: 'u1' }
    vm.replyText = 'hello'
    const spy = vi.fn().mockResolvedValue({ success: false, error: '网络错误' })
    ;(window as any).electronAPI.channel.send = spy
    await vm.sendQuickReply()
    expect(vm.selectedMessage).not.toBeNull()
    expect(vm.replyText).toBe('hello')
  })

  it('messageRowClass → 选中行返回特殊 class', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = { id: 'row-1' }
    expect(vm.messageRowClass({ row })).toBe('')
    vm.selectedMessage = { id: 'row-1' }
    expect(vm.messageRowClass({ row })).toBe('message-row-selected')
  })
})

/**
 * inc-25：企业微信回调 UI 配置闭环 —— 入站面板。
 * 主进程仅在回调配置齐备且启用时报告 im-wechat-work 条目；
 * 出现即追加一张「厂商回调」卡片，如实展示回调地址与收/拒计数。
 */
describe('inc-25: 入站面板企业微信回调', () => {
  const wecomChannelConfig = {
    channelKind: 'im-wechat-work',
    corpId: 'wwx',
    callbackToken: 'tok',
    callbackEncodingAesKey: 'aes43',
    enabled: true,
    updatedAt: Date.now(),
  }
  const wecomChannelConfigNoCallback = {
    channelKind: 'im-wechat-work',
    corpId: 'wwx',
    enabled: true,
    updatedAt: Date.now(),
  }

  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  function mockChannels(config: any[]): void {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({ success: true, data: config })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    mockChannels([...mockChannelConfigs, wecomChannelConfig])
  })

  it('回调配置齐备且端点运行中：追加厂商回调卡片并展示回调地址与计数', async () => {
    mockInbound({
      'im-wechat-work': {
        running: true,
        messages: 2,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39221,
          path: '/wecom/callback',
          accepted: 2,
          rejected: 0,
        },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat-work')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(2)
    expect(row.detail).toContain('http://127.0.0.1:39221/wecom/callback')
    expect(row.detail).toContain('端口每次启动分配')
    expect(row.detail).toContain('已收 2 / 拒 0')
    // 企业微信不再被列入「仅出站」
    expect(vm.outboundOnlyLabels).not.toContain('企业微信')
    wrapper.unmount()
  })

  it('回调配置齐备但端点未启动：卡片显示「已启用但未运行」，不展示回调地址', async () => {
    mockInbound({
      'im-wechat-work': {
        running: false,
        messages: 0,
        callback: { running: false, host: '127.0.0.1', port: 0, path: '/wecom/callback', accepted: 0, rejected: 0 },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat-work')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('已启用但未运行')
    expect(row.detail).not.toContain('回调地址')
    wrapper.unmount()
  })

  it('回调未配置：不追加企业微信卡片，企业微信仍在「仅出站」', async () => {
    mockChannels([...mockChannelConfigs, wecomChannelConfigNoCallback])
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.inboundRows.find((r: any) => r.kind === 'im-wechat-work')).toBeUndefined()
    expect(vm.outboundOnlyLabels).toContain('企业微信')
    wrapper.unmount()
  })

  it('固定端口：portSource=configured 时标注「固定端口」而非「每次启动分配」', async () => {
    mockInbound({
      'im-wechat-work': {
        running: true,
        messages: 0,
        callback: { running: true, host: '127.0.0.1', port: 39221, path: '/wecom/callback', accepted: 0, rejected: 0, portSource: 'configured' },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat-work')
    expect(row.stateText).toBe('入站运行中')
    expect(row.detail).toContain('http://127.0.0.1:39221/wecom/callback')
    expect(row.detail).toContain('固定端口')
    expect(row.detail).not.toContain('端口每次启动分配')
    wrapper.unmount()
  })
})

/**
 * inc-29：飞书回调 UI 配置闭环 —— 入站面板条件卡片 + 通道对话框回调字段。
 * 主进程仅在回调配置齐备且启用时报告 im-feishu 条目；
 * 出现即追加一张「厂商回调」卡片，飞书移出「仅出站」。
 * inc-251 更新：Lark 入站接线后，回调字段与条件卡片对 Lark 族开放（族端点同类, im-lark 配置源）。
 */
describe('inc-29: 入站面板飞书回调', () => {
  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({ success: true, data: mockChannelConfigs })
  })

  it('回调配置齐备且端点运行中：追加飞书厂商回调卡片并展示回调地址与计数', async () => {
    mockInbound({
      'im-feishu': {
        running: true,
        messages: 3,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39222,
          path: '/feishu/callback',
          accepted: 3,
          rejected: 1,
        },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-feishu')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(3)
    expect(row.detail).toContain('http://127.0.0.1:39222/feishu/callback')
    expect(row.detail).toContain('端口每次启动分配')
    expect(row.detail).toContain('已收 3 / 拒 1')
    // 飞书不再被列入「仅出站」
    expect(vm.outboundOnlyLabels).not.toContain('飞书')
    wrapper.unmount()
  })

  it('回调配置齐备但端点未启动：卡片显示「已启用但未运行」，不展示回调地址', async () => {
    mockInbound({
      'im-feishu': {
        running: false,
        messages: 0,
        callback: { running: false, host: '127.0.0.1', port: 0, path: '/feishu/callback', accepted: 0, rejected: 0 },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-feishu')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('已启用但未运行')
    expect(row.detail).not.toContain('回调地址')
    wrapper.unmount()
  })

  it('回调未配置：不追加飞书卡片，飞书仍在「仅出站」', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.inboundRows.find((r: any) => r.kind === 'im-feishu')).toBeUndefined()
    expect(vm.outboundOnlyLabels).toContain('飞书')
    wrapper.unmount()
  })

  it('固定端口：portSource=configured 时标注「固定端口」而非「每次启动分配」', async () => {
    mockInbound({
      'im-feishu': {
        running: true,
        messages: 0,
        callback: { running: true, host: '127.0.0.1', port: 39222, path: '/feishu/callback', accepted: 0, rejected: 0, portSource: 'configured' },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-feishu')
    expect(row.stateText).toBe('入站运行中')
    expect(row.detail).toContain('http://127.0.0.1:39222/feishu/callback')
    expect(row.detail).toContain('固定端口')
    expect(row.detail).not.toContain('端口每次启动分配')
    wrapper.unmount()
  })

  it('通道对话框：im-feishu 与 im-lark 均展示回调字段（inc-251 族字段对 Lark 开放）', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.dialogVisible = true
    vm.formData.kind = 'im-feishu'
    await nextTick()
    expect(wrapper.text()).toContain('Verification Token')
    expect(wrapper.text()).toContain('Encrypt Key')
    vm.formData.kind = 'im-lark'
    await nextTick()
    expect(wrapper.text()).toContain('Verification Token')
    expect(wrapper.text()).toContain('Encrypt Key')
    wrapper.unmount()
  })

  it('inc-251：Lark 回调条目出现 → 追加 Lark 厂商回调卡片，Lark 移出「仅出站」', async () => {
    mockInbound({
      'im-lark': {
        running: true,
        messages: 2,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39223,
          path: '/feishu/callback',
          accepted: 2,
          rejected: 0,
        },
      },
    })
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [
        ...mockChannelConfigs,
        { channelKind: 'im-lark', appId: 'cli_yyy', enabled: true, updatedAt: Date.now() },
      ],
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-lark')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(2)
    expect(row.detail).toContain('http://127.0.0.1:39223/feishu/callback')
    expect(vm.outboundOnlyLabels).not.toContain('Lark(海外飞书)')
    wrapper.unmount()
  })
})

/**
 * inc-31：钉钉回调 UI 配置闭环 —— 入站面板条件卡片 + 通道对话框回调字段。
 * 主进程仅在回调配置齐备且启用时报告 im-dingtalk 条目；
 * 出现即追加一张「厂商回调」卡片，钉钉移出「仅出站」。
 */
describe('inc-31: 入站面板钉钉回调', () => {
  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    // 钉钉必须出现在通道列表里，否则「仅出站」过滤不含钉钉，(a)(c) 的断言会失真
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [...mockChannelConfigs, { channelKind: 'im-dingtalk', appKey: 'dk', appSecret: 'ds', enabled: true, updatedAt: Date.now() }],
    })
  })

  it('回调配置齐备且端点运行中：追加钉钉厂商回调卡片并展示回调地址与计数', async () => {
    mockInbound({
      'im-dingtalk': {
        running: true,
        messages: 3,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39223,
          path: '/dingtalk/callback',
          accepted: 3,
          rejected: 1,
        },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-dingtalk')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(3)
    expect(row.detail).toContain('http://127.0.0.1:39223/dingtalk/callback')
    expect(row.detail).toContain('端口每次启动分配')
    expect(row.detail).toContain('已收 3 / 拒 1')
    // 钉钉不再被列入「仅出站」
    expect(vm.outboundOnlyLabels).not.toContain('钉钉')
    wrapper.unmount()
  })
  it('回调配置齐备但端点未启动：卡片显示「已启用但未运行」，不展示回调地址', async () => {
    mockInbound({
      'im-dingtalk': {
        running: false,
        messages: 0,
        callback: { running: false, host: '127.0.0.1', port: 0, path: '/dingtalk/callback', accepted: 0, rejected: 0 },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-dingtalk')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('已启用但未运行')
    expect(row.detail).not.toContain('回调地址')
    wrapper.unmount()
  })

  it('回调未配置：不追加钉钉卡片，钉钉仍在「仅出站」', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.inboundRows.find((r: any) => r.kind === 'im-dingtalk')).toBeUndefined()
    expect(vm.outboundOnlyLabels).toContain('钉钉')
    wrapper.unmount()
  })

  it('固定端口：portSource=configured 时标注「固定端口」而非「每次启动分配」', async () => {
    mockInbound({
      'im-dingtalk': {
        running: true,
        messages: 0,
        callback: { running: true, host: '127.0.0.1', port: 39223, path: '/dingtalk/callback', accepted: 0, rejected: 0, portSource: 'configured' },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-dingtalk')
    expect(row.stateText).toBe('入站运行中')
    expect(row.detail).toContain('http://127.0.0.1:39223/dingtalk/callback')
    expect(row.detail).toContain('固定端口')
    expect(row.detail).not.toContain('端口每次启动分配')
    wrapper.unmount()
  })

  it('通道对话框：im-dingtalk 展示 Webhook URL 与回调端口，im-wechat-work 不展示 Webhook URL', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.dialogVisible = true
    vm.formData.kind = 'im-dingtalk'
    await nextTick()
    expect(wrapper.text()).toContain('Webhook URL')
    expect(wrapper.text()).toContain('Callback Port')
    vm.formData.kind = 'im-wechat-work'
    await nextTick()
    expect(wrapper.text()).not.toContain('Webhook URL')
    wrapper.unmount()
  })
})
/**
 * inc-33：微信公众号回调 UI 配置闭环 —— 入站面板条件卡片 + 通道对话框回调字段。
 * 主进程仅在回调配置齐备且启用时报告 im-wechat 条目；
 * 出现即追加一张「厂商回调」卡片，微信公众号移出「仅出站」。
 */
describe('inc-33: 入站面板微信公众号回调', () => {
  const wechatMpChannelConfig = {
    channelKind: 'im-wechat',
    appId: 'wx-test-appid',
    enabled: true,
    updatedAt: Date.now(),
  }

  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    // 公众号必须出现在通道列表里，否则「仅出站」过滤不含公众号，未配置态断言会失真
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [...mockChannelConfigs, wechatMpChannelConfig],
    })
  })

  it('回调配置齐备且端点运行中：追加微信公众号厂商回调卡片并展示回调地址与计数', async () => {
    mockInbound({
      'im-wechat': {
        running: true,
        messages: 3,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39224,
          path: '/wechat-mp/callback',
          accepted: 3,
          rejected: 1,
        },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(3)
    expect(row.detail).toContain('http://127.0.0.1:39224/wechat-mp/callback')
    expect(row.detail).toContain('端口每次启动分配')
    expect(row.detail).toContain('已收 3 / 拒 1')
    // 微信公众号不再被列入「仅出站」
    expect(vm.outboundOnlyLabels).not.toContain('微信公众号')
    wrapper.unmount()
  })

  it('回调配置齐备但端点未启动：卡片显示「已启用但未运行」，不展示回调地址', async () => {
    mockInbound({
      'im-wechat': {
        running: false,
        messages: 0,
        callback: { running: false, host: '127.0.0.1', port: 0, path: '/wechat-mp/callback', accepted: 0, rejected: 0 },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('已启用但未运行')
    expect(row.detail).not.toContain('回调地址')
    wrapper.unmount()
  })

  it('回调未配置：不追加微信公众号卡片，公众号仍在「仅出站」', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.inboundRows.find((r: any) => r.kind === 'im-wechat')).toBeUndefined()
    expect(vm.outboundOnlyLabels).toContain('微信公众号')
    wrapper.unmount()
  })

  it('固定端口：portSource=configured 时标注「固定端口」而非「每次启动分配」', async () => {
    mockInbound({
      'im-wechat': {
        running: true,
        messages: 0,
        callback: { running: true, host: '127.0.0.1', port: 39224, path: '/wechat-mp/callback', accepted: 0, rejected: 0, portSource: 'configured' },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-wechat')
    expect(row.stateText).toBe('入站运行中')
    expect(row.detail).toContain('http://127.0.0.1:39224/wechat-mp/callback')
    expect(row.detail).toContain('固定端口')
    expect(row.detail).not.toContain('端口每次启动分配')
    wrapper.unmount()
  })

  it('通道对话框：im-wechat 展示回调字段，im-telegram 不展示', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.dialogVisible = true
    vm.formData.kind = 'im-wechat'
    await nextTick()
    expect(wrapper.text()).toContain('Callback Token')
    expect(wrapper.text()).toContain('EncodingAESKey')
    expect(wrapper.text()).toContain('Callback Port')
    vm.formData.kind = 'im-telegram'
    await nextTick()
    expect(wrapper.text()).not.toContain('Callback Token')
    wrapper.unmount()
  })
})
/**
 * inc-35：WhatsApp 回调 UI 配置闭环 —— 入站面板条件卡片 + 通道对话框回调字段。
 * 主进程仅在回调配置齐备且启用时报告 im-whatsapp 条目；
 * 出现即追加一张「厂商回调」卡片，WhatsApp 移出「仅出站」。
 */
describe('inc-35: 入站面板 WhatsApp 回调', () => {
  const whatsappChannelConfig = {
    channelKind: 'im-whatsapp',
    phoneNumberId: '102290129302442',
    enabled: true,
    updatedAt: Date.now(),
  }

  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    // WhatsApp 必须出现在通道列表里，否则「仅出站」过滤不含 WhatsApp，未配置态断言会失真
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: [...mockChannelConfigs, whatsappChannelConfig],
    })
  })

  it('回调配置齐备且端点运行中：追加 WhatsApp 厂商回调卡片并展示回调地址与计数', async () => {
    mockInbound({
      'im-whatsapp': {
        running: true,
        messages: 3,
        callback: {
          running: true,
          host: '127.0.0.1',
          port: 39225,
          path: '/whatsapp/callback',
          accepted: 3,
          rejected: 1,
        },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-whatsapp')
    expect(row).toBeDefined()
    expect(row.mechanism).toContain('厂商回调')
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(3)
    expect(row.detail).toContain('http://127.0.0.1:39225/whatsapp/callback')
    expect(row.detail).toContain('端口每次启动分配')
    expect(row.detail).toContain('已收 3 / 拒 1')
    // WhatsApp 不再被列入「仅出站」
    expect(vm.outboundOnlyLabels).not.toContain('WhatsApp')
    wrapper.unmount()
  })

  it('回调配置齐备但端点未启动：卡片显示「已启用但未运行」，不展示回调地址', async () => {
    mockInbound({
      'im-whatsapp': {
        running: false,
        messages: 0,
        callback: { running: false, host: '127.0.0.1', port: 0, path: '/whatsapp/callback', accepted: 0, rejected: 0 },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-whatsapp')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('已启用但未运行')
    expect(row.detail).not.toContain('回调地址')
    wrapper.unmount()
  })

  it('回调未配置：不追加 WhatsApp 卡片，WhatsApp 仍在「仅出站」', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.inboundRows.find((r: any) => r.kind === 'im-whatsapp')).toBeUndefined()
    expect(vm.outboundOnlyLabels).toContain('WhatsApp')
    wrapper.unmount()
  })

  it('固定端口：portSource=configured 时标注「固定端口」而非「每次启动分配」', async () => {
    mockInbound({
      'im-whatsapp': {
        running: true,
        messages: 0,
        callback: { running: true, host: '127.0.0.1', port: 39225, path: '/whatsapp/callback', accepted: 0, rejected: 0, portSource: 'configured' },
      },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-whatsapp')
    expect(row.stateText).toBe('入站运行中')
    expect(row.detail).toContain('http://127.0.0.1:39225/whatsapp/callback')
    expect(row.detail).toContain('固定端口')
    expect(row.detail).not.toContain('端口每次启动分配')
    wrapper.unmount()
  })

  it('通道对话框：im-whatsapp 展示回调字段，im-discord 不展示', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.dialogVisible = true
    vm.formData.kind = 'im-whatsapp'
    await nextTick()
    expect(wrapper.text()).toContain('Verify Token')
    expect(wrapper.text()).toContain('App Secret')
    expect(wrapper.text()).toContain('Callback Port')
    vm.formData.kind = 'im-discord'
    await nextTick()
    expect(wrapper.text()).not.toContain('Verify Token')
    wrapper.unmount()
  })
})
/**
 * inc-36：QQ Gateway 免公网入站 —— 入站面板恒定卡片。
 * QQ 与 Telegram/Discord/Slack/Rocket.Chat 同属免公网可入站通道：
 * 卡片恒定展示（机制 Gateway WebSocket），且移出「仅出站」。
 */
describe('inc-36: 入站面板 QQ Gateway', () => {
  const qqChannelConfig = {
    channelKind: 'im-qq',
    appId: '1000001',
    enabled: true,
    updatedAt: Date.now(),
  }

  function mockInbound(data: Record<string, any>): void {
    ;(window as any).electronAPI.channel.inboundStatus = vi.fn().mockResolvedValue({ success: true, data })
  }

  function mockChannels(list: any[]): void {
    ;(window as any).electronAPI.channelConfig.get = vi.fn().mockResolvedValue({
      success: true,
      data: list,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockInbound({})
    mockChannels(mockChannelConfigs)
  })

  it('QQ 恒定出现在可入站卡片（Gateway WebSocket），未启用时显示「未启用」，且不在「仅出站」', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-qq')
    expect(row).toBeDefined()
    expect(row.mechanism).toBe('Gateway WebSocket')
    expect(row.stateText).toBe('未启用')
    expect(vm.outboundOnlyLabels).not.toContain('QQ 机器人')
    wrapper.unmount()
  })

  it('QQ 配置齐备且 Gateway 运行中：卡片显示「入站运行中」与消息计数', async () => {
    mockChannels([...mockChannelConfigs, qqChannelConfig])
    mockInbound({
      'im-qq': { running: true, messages: 3 },
    })
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const row = vm.inboundRows.find((r: any) => r.kind === 'im-qq')
    expect(row).toBeDefined()
    expect(row.stateText).toBe('入站运行中')
    expect(row.messages).toBe(3)
    expect(row.detail).toContain('已收到 3 条消息')
    expect(vm.outboundOnlyLabels).not.toContain('QQ 机器人')
    wrapper.unmount()
  })
})

describe('P2-04: ImManagement 权限导入导出(inc-176 激活 permission:export/import)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as any).electronAPI.channel.permissionExport = vi.fn().mockResolvedValue({ success: true, data: '{}' })
    ;(window as any).electronAPI.channel.permissionImport = vi.fn().mockResolvedValue({ success: true, data: { imported: 0, skipped: 0 } })
  })

  function mountView() {
    return mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
  }

  it('导出:取回 JSON 并打开预览对话框', async () => {
    ;(window as any).electronAPI.channel.permissionExport = vi.fn().mockResolvedValue({
      success: true,
      data: '{\n  "im-feishu": ["张三"]\n}',
    })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openExportDialog()
    expect((window as any).electronAPI.channel.permissionExport).toHaveBeenCalled()
    expect(vm.exportDialogVisible).toBe(true)
    expect(vm.exportJson).toContain('im-feishu')
  })

  it('导出:空授权集显示空对象提示', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openExportDialog()
    expect(vm.exportJson).toBe('{}')
    expect(wrapper.text()).toContain('当前没有任何授权记录')
  })

  it('导出:success:false 显式报错且不开窗', async () => {
    ;(window as any).electronAPI.channel.permissionExport = vi.fn().mockResolvedValue({ success: false, error: 'boom' })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openExportDialog()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.error).toHaveBeenCalled()
    expect(vm.exportDialogVisible).toBe(false)
  })

  it('导出:API 缺失显式提示不调用', async () => {
    const saved = (window as any).electronAPI.channel.permissionExport
    ;(window as any).electronAPI.channel.permissionExport = undefined
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openExportDialog()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.warning).toHaveBeenCalled()
    expect(vm.exportDialogVisible).toBe(false)
    ;(window as any).electronAPI.channel.permissionExport = saved
  })

  it('复制:有 clipboard 能力写入并成功提示', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText }, configurable: true })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.exportJson = '{"im-feishu":["张三"]}'
    await vm.copyExportJson()
    expect(writeText).toHaveBeenCalledWith('{"im-feishu":["张三"]}')
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.success).toHaveBeenCalled()
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('复制:无 clipboard 能力显式提示不静默', async () => {
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: undefined, configurable: true })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.exportJson = '{}'
    await vm.copyExportJson()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.error).toHaveBeenCalled()
    expect(ElMessage.success).not.toHaveBeenCalled()
  })

  it('导入:空内容 warning 且不弹确认', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.importJson = '   '
    await vm.handleImportPermissions()
    const { ElMessage, ElMessageBox } = await import('element-plus')
    expect(ElMessage.warning).toHaveBeenCalled()
    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    expect((window as any).electronAPI.channel.permissionImport).not.toHaveBeenCalled()
  })

  it('导入:确认门先行,确认后真调用并刷新列表', async () => {
    ;(window as any).electronAPI.channel.permissionImport = vi.fn().mockResolvedValue({
      success: true,
      data: { imported: 2, skipped: 1 },
    })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.importDialogVisible = true
    vm.importJson = '{"im-feishu":["李四","王五"]}'
    vm.importMode = 'merge'
    await vm.handleImportPermissions()
    const { ElMessage, ElMessageBox } = await import('element-plus')
    expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)
    expect((window as any).electronAPI.channel.permissionImport).toHaveBeenCalledWith({
      json: '{"im-feishu":["李四","王五"]}',
      mode: 'merge',
    })
    expect(vm.importDialogVisible).toBe(false)
    expect(ElMessage.success).toHaveBeenCalled()
    // 导入后从后端回读刷新列表
    expect((window as any).electronAPI.channel.permissionList).toHaveBeenCalled()
  })

  it('导入:覆盖模式传导 mode=replace 且确认文案明示破坏性', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.importJson = '{"im-feishu":["赵六"]}'
    vm.importMode = 'replace'
    await vm.handleImportPermissions()
    const { ElMessageBox } = await import('element-plus')
    const confirmCall = (ElMessageBox.confirm as any).mock.calls[0]
    expect(String(confirmCall[0])).toContain('覆盖导入会先清空现有全部授权')
    expect((window as any).electronAPI.channel.permissionImport).toHaveBeenCalledWith({
      json: '{"im-feishu":["赵六"]}',
      mode: 'replace',
    })
  })

  it('导入:用户取消确认则不调用', async () => {
    const { ElMessageBox } = await import('element-plus')
    ElMessageBox.confirm.mockRejectedValueOnce('cancel')
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.importJson = '{"im-feishu":["李四"]}'
    await vm.handleImportPermissions()
    expect((window as any).electronAPI.channel.permissionImport).not.toHaveBeenCalled()
    expect(vm.importing).toBe(false)
  })

  it('导入:success:false 显式报错且窗口不关', async () => {
    ;(window as any).electronAPI.channel.permissionImport = vi.fn().mockResolvedValue({
      success: false,
      error: 'JSON 解析失败: xxx',
    })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.importDialogVisible = true
    vm.importJson = 'not-json{'
    await vm.handleImportPermissions()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.error).toHaveBeenCalled()
    expect(vm.importDialogVisible).toBe(true)
    expect(vm.importing).toBe(false)
  })

  it('导入:API 缺失显式提示', async () => {
    const saved = (window as any).electronAPI.channel.permissionImport
    ;(window as any).electronAPI.channel.permissionImport = undefined
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openImportDialog()
    const { ElMessage } = await import('element-plus')
    expect(ElMessage.warning).toHaveBeenCalled()
    expect(vm.importDialogVisible).toBe(false)
    ;(window as any).electronAPI.channel.permissionImport = saved
  })
})

describe('inc-248: 群聊隐式提及开关(ImManagement)', () => {
  it('编辑 telegram 通道: 隐式提及节展示, 拨关后保存携带 implicitMentions.replyToBot = false', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: { botToken: 't' } })
    await nextTick()
    expect(wrapper.text()).toContain('回复 bot 即确认')
    vm.setImplicitMention('replyToBot', false)
    await nextTick()
    await vm.handleSave()
    const save = (window as any).electronAPI.channelConfig.save
    expect(save).toHaveBeenCalled()
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-telegram')
    expect(payload.config.implicitMentions).toEqual({ replyToBot: false })
  })

  it('未拨动: 保存不携带 implicitMentions(缺位 = 允许, 与 openclaw unset flags preserve defaults 一致)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-discord', displayName: 'DC', enabled: true, config: { botToken: 't' } })
    await nextTick()
    await vm.handleSave()
    const save = (window as any).electronAPI.channelConfig.save
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-discord')
    expect(payload.config.implicitMentions).toBeUndefined()
  })

  it('其他平台(如飞书): 不展示隐式提及节(仅产出隐式证据的平台可见)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-feishu', displayName: 'FS', enabled: true, config: { appId: 'cli_x' } })
    await nextTick()
    expect(wrapper.text()).not.toContain('回复 bot 即确认')
  })
})

describe('inc-259: 群聊提及门控 + 回复引用 UI 开关面', () => {
  it('群聊提及门控全平台对话框均展示(im-feishu / im-telegram / im-rocket)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    for (const kind of ['im-feishu', 'im-telegram', 'im-rocket']) {
      vm.openEditDialog({ kind, displayName: kind, enabled: true, config: {} })
      await nextTick()
      expect(wrapper.text()).toContain('群聊提及门控')
    }
    wrapper.unmount()
  })

  it('setRequireMention 写显式布尔(缺位 = false 语义如实保留)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.setRequireMention(true)
    expect(vm.formData.requireMention).toBe(true)
    vm.setRequireMention(false)
    expect(vm.formData.requireMention).toBe(false)
    wrapper.unmount()
  })

  it('回复引用治理仅消费回复元数据的平台展示(飞书/Telegram 可见; Rocket/钉钉诚实不展示)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-feishu', displayName: 'FS', enabled: true, config: {} })
    await nextTick()
    expect(wrapper.text()).toContain('回复引用')
    expect(wrapper.text()).toContain('私聊引用覆盖')
    expect(wrapper.text()).toContain('群聊引用覆盖')
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: {} })
    await nextTick()
    expect(wrapper.text()).toContain('回复引用')
    vm.openEditDialog({ kind: 'im-rocket', displayName: 'RK', enabled: true, config: {} })
    await nextTick()
    expect(wrapper.text()).not.toContain('回复引用')
    vm.openEditDialog({ kind: 'im-dingtalk', displayName: 'DD', enabled: true, config: {} })
    await nextTick()
    expect(wrapper.text()).not.toContain('回复引用')
    wrapper.unmount()
  })

  it('setReplyToMode 归一收全集 off/first/all/batched(inc-284; 非法值诚实回落 all)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.setReplyToMode('off')
    expect(vm.formData.replyToMode).toBe('off')
    vm.setReplyToMode('first')
    expect(vm.formData.replyToMode).toBe('first')
    vm.setReplyToMode('batched')
    expect(vm.formData.replyToMode).toBe('batched')
    vm.setReplyToMode('all')
    expect(vm.formData.replyToMode).toBe('all')
    vm.setReplyToMode('bogus')
    expect(vm.formData.replyToMode).toBe('all')
    wrapper.unmount()
  })

  it('setReplyToModeByChatType 跟随(空值) = 删除键(inc-284: 全集接受; 缺位保留通道级语义)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.setReplyToModeByChatType('group', 'off')
    expect(vm.formData.replyToModeByChatType).toEqual({ group: 'off' })
    vm.setReplyToModeByChatType('direct', 'all')
    expect(vm.formData.replyToModeByChatType).toEqual({ group: 'off', direct: 'all' })
    vm.setReplyToModeByChatType('group', 'first')
    expect(vm.formData.replyToModeByChatType).toEqual({ group: 'first', direct: 'all' })
    vm.setReplyToModeByChatType('direct', 'batched')
    expect(vm.formData.replyToModeByChatType).toEqual({ group: 'first', direct: 'batched' })
    vm.setReplyToModeByChatType('group', '')
    expect(vm.formData.replyToModeByChatType).toEqual({ direct: 'batched' })
    wrapper.unmount()
  })

  it('handleSave 携带新字段入 payload(requireMention/replyToMode/replyToModeByChatType)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-feishu', displayName: 'FS', enabled: true, config: {} })
    await nextTick()
    vm.setRequireMention(true)
    vm.setReplyToMode('off')
    vm.setReplyToModeByChatType('group', 'off')
    const save = (window as any).electronAPI.channelConfig.save
    save.mockClear()
    await vm.handleSave()
    expect(save).toHaveBeenCalledOnce()
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-feishu')
    expect(payload.config.requireMention).toBe(true)
    expect(payload.config.replyToMode).toBe('off')
    expect(payload.config.replyToModeByChatType).toEqual({ group: 'off' })
    wrapper.unmount()
  })
})

describe('inc-260: Slack 线程参与开关(ImManagement)', () => {
  it('编辑 slack 通道: 线程参与节展示, 拨关后保存携带 implicitMentions.threadParticipation = false', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-slack', displayName: 'SL', enabled: true, config: { botToken: 'xoxb-t' } })
    await nextTick()
    expect(wrapper.text()).toContain('回复 bot 即确认')
    expect(wrapper.text()).toContain('线程参与即确认')
    vm.setImplicitMention('threadParticipation', false)
    await nextTick()
    await vm.handleSave()
    const save = (window as any).electronAPI.channelConfig.save
    expect(save).toHaveBeenCalled()
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-slack')
    expect(payload.config.implicitMentions).toEqual({ threadParticipation: false })
    wrapper.unmount()
  })

  it('telegram 通道: 不展示线程参与节(仅 Slack 产出 bot_thread_participant 证据)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: { botToken: 't' } })
    await nextTick()
    expect(wrapper.text()).toContain('回复 bot 即确认')
    expect(wrapper.text()).not.toContain('线程参与即确认')
    wrapper.unmount()
  })

  it('slack 通道未拨动: 保存不携带 implicitMentions(缺位 = 允许, 与 openclaw unset 语义一致)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-slack', displayName: 'SL', enabled: true, config: { botToken: 'xoxb-t' } })
    await nextTick()
    await vm.handleSave()
    const save = (window as any).electronAPI.channelConfig.save
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-slack')
    expect(payload.config.implicitMentions).toBeUndefined()
    wrapper.unmount()
  })
})

describe('inc-261: 发送失败治理配置面(ImManagement)', () => {
  it('全平台对话框展示失败冷却阈值/冷却时长(每通道出站路径均消费)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    for (const kind of ['im-feishu', 'im-telegram', 'im-rocket']) {
      vm.openEditDialog({ kind, displayName: kind, enabled: true, config: {} })
      await nextTick()
      expect(wrapper.text()).toContain('失败冷却阈值')
      expect(wrapper.text()).toContain('冷却时长')
    }
    wrapper.unmount()
  })

  it('setSendGovernance: 秒写回 ms / 空值删键 / 双键皆空删整个 sendGovernance', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.setSendGovernance('failureThreshold', 5)
    expect(vm.formData.sendGovernance).toEqual({ failureThreshold: 5 })
    vm.setSendGovernance('cooldownSeconds', 90)
    expect(vm.formData.sendGovernance).toEqual({ failureThreshold: 5, cooldownMs: 90_000 })
    vm.setSendGovernance('cooldownSeconds', null)
    expect(vm.formData.sendGovernance).toEqual({ failureThreshold: 5 })
    vm.setSendGovernance('failureThreshold', undefined)
    expect(vm.formData.sendGovernance).toBeUndefined()
    wrapper.unmount()
  })

  it('handleSave 携带 sendGovernance 入 payload(阈值原样 + 冷却秒 → ms)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: {} })
    await nextTick()
    vm.setSendGovernance('failureThreshold', 2)
    vm.setSendGovernance('cooldownSeconds', 30)
    const save = (window as any).electronAPI.channelConfig.save
    save.mockClear()
    await vm.handleSave()
    expect(save).toHaveBeenCalledOnce()
    const payload = save.mock.calls[0][0]
    expect(payload.platform).toBe('im-telegram')
    expect(payload.config.sendGovernance).toEqual({ failureThreshold: 2, cooldownMs: 30_000 })
    wrapper.unmount()
  })

  it('未拨动: 保存不携带 sendGovernance(缺位 = guard 缺省 3 次 / 60s)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-feishu', displayName: 'FS', enabled: true, config: {} })
    await nextTick()
    const save = (window as any).electronAPI.channelConfig.save
    save.mockClear()
    await vm.handleSave()
    expect(save).toHaveBeenCalledOnce()
    const payload = save.mock.calls[0][0]
    expect(payload.config.sendGovernance).toBeUndefined()
    wrapper.unmount()
  })
})

/**
 * inc-273: 话题级覆盖 UI 行编辑(openclaw telegram topics 字段合并纪律等价的编辑面)。
 * 扁平 UI 行 ↔ 嵌套配置映射: 话题 ID 非空的行写入该会话条目的 topics 子表;
 * 会话 ID 为空的行不写(话题行必须挂在会话下); 同会话多行合并为一条目。
 */
describe('inc-273: 话题级覆盖 UI 行编辑', () => {
  it('水合: 会话级行 + topics 子表逐键展开; 仅携带 topics 的条目只展开话题行', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.failureNoticeGovernance = {
      overrides: {
        'chat-1': { policy: 'silent', cooldownMs: 7200000, topics: { '42': { policy: 'once' } } },
        'chat-2': { topics: { '*': { afterFailures: 2 } } },
      },
    }
    vm.initOverrideRows()
    const rows = vm.overrideRows
    expect(rows).toHaveLength(3)
    const convRow = rows.find((r: any) => r.to === 'chat-1' && r.topic === '')
    expect(convRow.policy).toBe('silent')
    expect(convRow.cooldownSeconds).toBe(7200)
    const topicRow = rows.find((r: any) => r.to === 'chat-1' && r.topic === '42')
    expect(topicRow.policy).toBe('once')
    const wildcardRow = rows.find((r: any) => r.to === 'chat-2' && r.topic === '*')
    expect(wildcardRow.afterFailures).toBe(2)
    expect(rows.some((r: any) => r.to === 'chat-2' && r.topic === '')).toBe(false)
    wrapper.unmount()
  })

  it('话题行写回: 冷却秒 → ms 入 topics 子表(会话条目无直接字段)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.failureNoticeGovernance = undefined
    vm.overrideRows = [{ id: 900, to: 'chat-7', topic: '42', policy: 'silent', cooldownSeconds: 100, afterFailures: null }]
    vm.syncOverrideRows()
    expect(vm.formData.failureNoticeGovernance.overrides).toEqual({
      'chat-7': { topics: { '42': { policy: 'silent', cooldownMs: 100000 } } },
    })
    wrapper.unmount()
  })

  it('会话 ID 为空的行不写(话题行必须挂在会话下)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.failureNoticeGovernance = undefined
    vm.overrideRows = [{ id: 901, to: '', topic: '42', policy: 'silent', cooldownSeconds: null, afterFailures: null }]
    vm.syncOverrideRows()
    expect(vm.formData.failureNoticeGovernance).toBeUndefined()
    wrapper.unmount()
  })

  it('同会话多行合并为一条目: 会话级行直接字段 + 话题行 topics 子表', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.failureNoticeGovernance = undefined
    vm.overrideRows = [
      { id: 902, to: 'chat-9', topic: '', policy: 'once', cooldownSeconds: null, afterFailures: null },
      { id: 903, to: 'chat-9', topic: '7', policy: 'silent', cooldownSeconds: null, afterFailures: 3 },
    ]
    vm.syncOverrideRows()
    expect(vm.formData.failureNoticeGovernance.overrides).toEqual({
      'chat-9': { policy: 'once', topics: { '7': { policy: 'silent', afterFailures: 3 } } },
    })
    wrapper.unmount()
  })

  it('同话题键重复行: 后者覆盖前者(Map 语义)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.failureNoticeGovernance = undefined
    vm.overrideRows = [
      { id: 904, to: 'chat-a', topic: '7', policy: 'once', cooldownSeconds: null, afterFailures: null },
      { id: 905, to: 'chat-a', topic: '7', policy: 'silent', cooldownSeconds: null, afterFailures: null },
    ]
    vm.syncOverrideRows()
    expect(vm.formData.failureNoticeGovernance.overrides).toEqual({
      'chat-a': { topics: { '7': { policy: 'silent' } } },
    })
    wrapper.unmount()
  })

  it('往返保真: 水合后未改动同步, 结构与原配置一致', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const gov = { overrides: { 'chat-5': { policy: 'silent', topics: { '42': { cooldownMs: 7200000 }, '*': { afterFailures: 2 } } } } }
    vm.formData.failureNoticeGovernance = gov
    vm.initOverrideRows()
    vm.syncOverrideRows()
    expect(vm.formData.failureNoticeGovernance.overrides).toEqual(gov.overrides)
    wrapper.unmount()
  })
})

/**
 * inc-275: 每群提及策略 UI 行编辑(openclaw groups.<chatId>.requireMention 等价的编辑面)。
 * 行写回结构与 normalizeGroupMentions 归一口径一致: require → { requireMention: true }, off → { requireMention: false },
 * 跟随/空会话 ID 行不写; 同键后行覆盖前行(Map 语义)。
 */
describe('inc-275: 每群提及策略 UI 行编辑', () => {
  it('水合: 显式布尔条目展开为行; 无显式字段条目不展开', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = {
      'chat-1': { requireMention: true },
      'chat-2': { requireMention: false },
      'chat-3': {},
      '*': { requireMention: true },
    }
    vm.initGroupMentionRows()
    const rows = vm.groupMentionRows
    expect(rows).toHaveLength(3)
    expect(rows.find((r: any) => r.to === 'chat-1').policy).toBe('require')
    expect(rows.find((r: any) => r.to === 'chat-2').policy).toBe('off')
    expect(rows.find((r: any) => r.to === '*').policy).toBe('require')
    expect(rows.some((r: any) => r.to === 'chat-3')).toBe(false)
    wrapper.unmount()
  })

  it('写回: require/off 行写显式布尔; 跟随行与空会话 ID 行不写', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = undefined
    vm.groupMentionRows = [
      { id: 801, to: 'chat-1', policy: 'require' },
      { id: 802, to: 'chat-2', policy: 'off' },
      { id: 803, to: 'chat-3', policy: '' },
      { id: 804, to: '', policy: 'require' },
    ]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toEqual({
      'chat-1': { requireMention: true },
      'chat-2': { requireMention: false },
    })
    wrapper.unmount()
  })

  it('全跟随/全空 → 删除整个 groupMentions(与 unset 语义一致)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = { 'chat-9': { requireMention: true } }
    vm.groupMentionRows = [{ id: 805, to: 'chat-9', policy: '' }]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toBeUndefined()
    wrapper.unmount()
  })

  it('同键后行覆盖前行(Map 语义, inc-273 同纪律)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = undefined
    vm.groupMentionRows = [
      { id: 806, to: ' chat-5 ', policy: 'require' },
      { id: 807, to: 'chat-5', policy: 'off' },
    ]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toEqual({
      'chat-5': { requireMention: false },
    })
    wrapper.unmount()
  })

  it('openEditDialog 水合 + handleSave 携带 groupMentions 入 payload(往返保真)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: { groupMentions: { 'chat-6': { requireMention: true }, '*': { requireMention: false } } } })
    await nextTick()
    expect(vm.groupMentionRows).toHaveLength(2)
    const save = (window as any).electronAPI.channelConfig.save
    save.mockClear()
    await vm.handleSave()
    expect(save).toHaveBeenCalledOnce()
    const payload = save.mock.calls[0][0]
    expect(payload.config.groupMentions).toEqual({
      'chat-6': { requireMention: true },
      '*': { requireMention: false },
    })
    wrapper.unmount()
  })
})

/**
 * inc-276: 每群 bot 线程提及继承(openclaw group ?? account 继承等价的编辑面)。
 * 行 botThread 维度三态独立写回: 空 = 跟随通道 / require = 要求提及(隐式失效) / off = 免提及;
 * 与 requireMention 维度字段级不串扰(条目缺该字段则不写该字段)。
 */
describe('inc-276: 每群 bot 线程提及继承 UI', () => {
  it('水合: 双字段条目展开双维度; 单字段条目另一维度为跟随; 无字段条目不展开', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = {
      'chat-1': { requireMention: true, requireMentionInBotThreads: false },
      'chat-2': { requireMentionInBotThreads: true },
      'chat-3': {},
    }
    vm.initGroupMentionRows()
    const rows = vm.groupMentionRows
    expect(rows).toHaveLength(2)
    const row1 = rows.find((r: any) => r.to === 'chat-1')
    expect(row1.policy).toBe('require')
    expect(row1.botThread).toBe('off')
    const row2 = rows.find((r: any) => r.to === 'chat-2')
    expect(row2.policy).toBe('')
    expect(row2.botThread).toBe('require')
    expect(rows.some((r: any) => r.to === 'chat-3')).toBe(false)
    wrapper.unmount()
  })

  it('写回: 双维度独立写入; 跟随维度不写(字段级不串扰)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = undefined
    vm.groupMentionRows = [
      { id: 901, to: 'chat-1', policy: 'require', botThread: 'require' },
      { id: 902, to: 'chat-2', policy: 'off', botThread: '' },
      { id: 903, to: 'chat-3', policy: '', botThread: 'off' },
      { id: 904, to: 'chat-4', policy: '', botThread: '' },
    ]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toEqual({
      'chat-1': { requireMention: true, requireMentionInBotThreads: true },
      'chat-2': { requireMention: false },
      'chat-3': { requireMentionInBotThreads: false },
    })
    wrapper.unmount()
  })

  it('同键后行覆盖前行; 全跟随 → 删除整个 groupMentions', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.formData.groupMentions = { 'chat-9': { requireMention: true, requireMentionInBotThreads: true } }
    vm.groupMentionRows = [
      { id: 905, to: 'chat-5', policy: 'require', botThread: 'off' },
      { id: 906, to: 'chat-5', policy: 'off', botThread: 'require' },
      { id: 907, to: 'chat-9', policy: '', botThread: '' },
    ]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toEqual({
      'chat-5': { requireMention: false, requireMentionInBotThreads: true },
    })
    vm.groupMentionRows = [{ id: 908, to: 'chat-5', policy: '', botThread: '' }]
    vm.syncGroupMentionRows()
    expect(vm.formData.groupMentions).toBeUndefined()
    wrapper.unmount()
  })

  it('openEditDialog 水合 + handleSave 携带双字段 groupMentions 入 payload(往返保真)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openEditDialog({ kind: 'im-telegram', displayName: 'TG', enabled: true, config: { groupMentions: { 'chat-6': { requireMention: true, requireMentionInBotThreads: false } } } })
    await nextTick()
    expect(vm.groupMentionRows).toHaveLength(1)
    expect(vm.groupMentionRows[0].policy).toBe('require')
    expect(vm.groupMentionRows[0].botThread).toBe('off')
    const save = (window as any).electronAPI.channelConfig.save
    save.mockClear()
    await vm.handleSave()
    expect(save).toHaveBeenCalledOnce()
    const payload = save.mock.calls[0][0]
    expect(payload.config.groupMentions).toEqual({
      'chat-6': { requireMention: true, requireMentionInBotThreads: false },
    })
    wrapper.unmount()
  })
})

describe('inc-317: ImManagement 入站置顶事件消费面', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as any).electronAPI.channel.pinEvents = vi.fn()
  })

  function mkPinRow(overrides: Record<string, any> = {}) {
    return {
      id: 'm1',
      channelId: 'sl-main',
      channel: 'im-slack',
      sender: 'C555',
      content: 'hi',
      message: { to: 'C555', providerMessageId: '1733999998.000100' },
      ...overrides,
    }
  }

  it('loadPinEvents supported → 会话对齐过滤 + limit 50 + 标签映射', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    const pinEvents = (window as any).electronAPI.channel.pinEvents
    pinEvents.mockResolvedValue({
      success: true,
      data: {
        supported: true,
        events: [
          { chatRef: 'C555', messageRef: '1.000000', operatorId: 'U777', action: 'pinned', itemType: 'message', atMs: 1733999999000 },
          { chatRef: 'C999', messageRef: '2.000000', action: 'unpinned' },
        ],
      },
    })
    vm.selectMessageForReply(mkPinRow())
    await vm.loadPinEvents()
    expect(pinEvents).toHaveBeenCalledWith({ channelId: 'sl-main', limit: 50 })
    expect(vm.pinEventRows).toHaveLength(1)
    expect(vm.pinEventRows[0].messageRef).toBe('1.000000')
    expect(vm.pinEventNote).toBe('')
    expect(vm.pinEventLabel(vm.pinEventRows[0])).toContain('+置顶')
    expect(vm.pinEventTitle(vm.pinEventRows[0])).toContain('操作者 U777')
  })

  it('supported=false → 诚实缺位提示(不制造假成功)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    ;(window as any).electronAPI.channel.pinEvents.mockResolvedValue({ success: true, data: { supported: false } })
    vm.selectMessageForReply(mkPinRow())
    await vm.loadPinEvents()
    expect(vm.pinEventRows).toHaveLength(0)
    expect(vm.pinEventNote).toBe('该通道无入站置顶事件流')
  })

  it('supported 空集 → 诚实空集提示; 取消置顶标签映射', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    ;(window as any).electronAPI.channel.pinEvents.mockResolvedValue({ success: true, data: { supported: true, events: [] } })
    vm.selectMessageForReply(mkPinRow())
    await vm.loadPinEvents()
    expect(vm.pinEventNote).toBe('该会话暂无置顶事件(诚实空集)')
    expect(vm.pinEventLabel({ chatRef: 'C555', messageRef: '9.000000', action: 'unpinned' })).toContain('-取消置顶')
  })

  it('会话参照缺位 → 不过滤诚实呈现全量', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    ;(window as any).electronAPI.channel.pinEvents.mockResolvedValue({
      success: true,
      data: {
        supported: true,
        events: [
          { chatRef: 'C555', messageRef: '1.000000', action: 'pinned' },
          { chatRef: 'C999', messageRef: '2.000000', action: 'unpinned' },
        ],
      },
    })
    vm.selectMessageForReply(mkPinRow({ sender: '', message: { providerMessageId: '1.000000' } }))
    await vm.loadPinEvents()
    expect(vm.pinEventRows).toHaveLength(2)
  })

  it('选中清除 → 置顶事件态同清(防残留读数错位)', async () => {
    const wrapper = mount(ImManagement, { global: { plugins: [i18n], stubs: elementPlusStubs } })
    await flushPromises()
    const vm = wrapper.vm as any
    ;(window as any).electronAPI.channel.pinEvents.mockResolvedValue({
      success: true,
      data: { supported: true, events: [{ chatRef: 'C555', messageRef: '1.000000', action: 'pinned' }] },
    })
    vm.selectMessageForReply(mkPinRow())
    await vm.loadPinEvents()
    expect(vm.pinEventRows).toHaveLength(1)
    vm.clearMessageSelection()
    expect(vm.pinEventRows).toHaveLength(0)
    expect(vm.pinEventNote).toBe('')
  })
})
describe('inc-338: 事件总线历史面', () => {
  it('挂载联动读取事件历史, 主题选项按观察集渲染', async () => {
    ;(window as any).electronAPI.channel.eventHistory = vi.fn().mockResolvedValue({
      success: true,
      data: [
        { id: 'e1', topic: 'im:channel:attach:recorded', timestamp: Date.now(), source: 'AttachDeliveryLedger', payload: { id: 'att-1' } },
        { id: 'e2', topic: 'im:message:recorded', timestamp: Date.now(), source: 'InboundBridge', payload: { preview: 'partial', truncatedChars: 500 }, truncated: true },
      ],
    })
    const wrapper = mount(ImManagement, {
      global: { plugins: [i18n], stubs: elementPlusStubs },
    })
    await flushPromises()
    expect((window as any).electronAPI.channel.eventHistory).toHaveBeenCalledWith({ limit: 100 })
    const html = wrapper.html()
    expect(html).toContain('事件总线历史')
    expect(html).toContain('im:channel:attach:recorded')
    expect(html).toContain('im:message:recorded')
  })
})
