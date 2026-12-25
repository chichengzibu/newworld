/**
 * inc-474 IA 精简契约: Settings 视图级测试。
 * 侧栏 8 平铺条目 / 8 面板 v-show 常驻 / 基础 5 分区(chat 节成立, 20 行) /
 * ext+conn+data 合并面板 / im+perm 内嵌面板 / models 面板与对话框退役(迁 /models)。
 * 重组件子组件(内嵌视图与合并面板)全部 stub, 只断言 Settings.vue 自身的布局与交互契约。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'

// Settings 用 useRoute/useRouter 承载平铺条目切换与深链归一化,
// 单测装一个内存路由(每次 mount 新建, 避免跨用例污染)。
function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings', component: { template: '<div />' } },
      { path: '/im-management', component: { template: '<div />' } },
      { path: '/permissions', component: { template: '<div />' } },
      { path: '/settings/im-accounts', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
}

// Mock element-plus 静态方法(ElMessage / ElMessageBox)。
// 视图从 element-plus 子路径取用,vi.hoisted 共享同一对象,保证主模块与子路径 spy 一致生效
const { ElMessageMock, ElMessageBoxMock } = vi.hoisted(() => ({
  ElMessageMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBoxMock: { confirm: vi.fn().mockResolvedValue('confirm') },
}))
vi.mock('element-plus', () => ({ ElMessage: ElMessageMock, ElMessageBox: ElMessageBoxMock }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: ElMessageMock }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: ElMessageBoxMock }))

// electronAPI mock + store import 之前必须就绪
const { api } = vi.hoisted(() => {
  const api: any = {}
  api.models = {
    list: vi.fn(),
    get: vi.fn(),
    getTemplates: vi.fn(),
    add: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    toggle: vi.fn(),
    test: vi.fn(),
    syncOllama: vi.fn(),
    fetch: vi.fn(),
  }
  api.chat = { conversations: vi.fn(), getConversation: vi.fn(), createConversation: vi.fn(), deleteConversation: vi.fn(), archiveConversation: vi.fn(), pinConversation: vi.fn(), sendMessage: vi.fn(), stopGeneration: vi.fn(), continueGeneration: vi.fn(), getSettings: vi.fn(), updateSettings: vi.fn(), getLastModel: vi.fn(), onMessage: vi.fn(() => () => {}), onConversationUpdate: vi.fn(() => () => {}), onStreamUpdate: vi.fn(() => () => {}) }
  api.permissions = { list: vi.fn(), active: vi.fn(), get: vi.fn(), setActive: vi.fn(), create: vi.fn(), update: vi.fn(), updateRule: vi.fn(), delete: vi.fn(), duplicate: vi.fn(), check: vi.fn() }
  api.schedule = { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), toggle: vi.fn(), history: vi.fn(), execute: vi.fn(), cancel: vi.fn() }
  api.gateway = { status: vi.fn(), logs: vi.fn(), start: vi.fn(), stop: vi.fn(), restart: vi.fn(), config: { get: vi.fn(), set: vi.fn() }, onStatusChange: vi.fn(() => () => {}), onLog: vi.fn(() => () => {}) }
  // app / shortCut / heremes / mcp / config (extra namespaces used by Settings)
  api.app = { getVersion: vi.fn().mockResolvedValue({ success: true, data: '1.0.0' }), getPlatform: vi.fn(() => 'win32') }
  api.config = {
    get: vi.fn().mockResolvedValue({ success: true, data: null }),
    // set returns a Promise that supports .catch (uses await)
    set: vi.fn(() => ({ catch: vi.fn() })),
  }
  api.shortcut = { get: vi.fn().mockResolvedValue({ success: true, data: { toggle: 'Ctrl+Alt+P' } }), set: vi.fn().mockResolvedValue({ success: true }) }
  api.hermes = {
    getMemories: vi.fn().mockResolvedValue({ success: true, data: { coreMemory: '', experienceMemory: '', memories: [] } }),
    saveCoreMemory: vi.fn().mockResolvedValue({ success: true }),
  }
  api.mcp = {
    list: vi.fn().mockResolvedValue({ success: true, data: [] }),
    add: vi.fn().mockResolvedValue({ success: true }),
    update: vi.fn().mockResolvedValue({ success: true }),
    remove: vi.fn().mockResolvedValue({ success: true }),
    test: vi.fn().mockResolvedValue({ success: true }),
  }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
  return { api }
})

import Settings from '../../../src/views/Settings.vue'

// Stub element-plus 组件 + 内部组件(重组件一律 stub, 只留类名锚点供归属断言)
const stubs = {
  'el-button': { template: '<button class="el-button-stub"><slot /></button>' },
  'el-card': { template: '<div class="el-card-stub"><slot /><slot name="header" /></div>' },
  'el-form': { template: '<form><slot /></form>' },
  'el-form-item': { template: '<div class="el-form-item-stub"><slot /></div>' },
  'el-input': { template: '<input class="el-input-stub" />', props: ['modelValue'] },
  'el-input-number': { template: '<input class="el-input-number-stub" />' },
  'el-select': { template: '<select class="el-select-stub"><slot /></select>' },
  'el-option': { template: '<option class="el-option-stub"><slot /></option>' },
  'el-tag': { template: '<span class="el-tag-stub"><slot /></span>' },
  'el-tooltip': { template: '<div class="el-tooltip-stub"><slot /></div>' },
  'el-icon': { template: '<i class="el-icon-stub"><slot /></i>' },
  ImManagement: { template: '<div class="im-management-stub" />' },
  ImAccounts: { template: '<div class="im-accounts-stub" />' },
  Permissions: { template: '<div class="permissions-stub" />' },
  NwMcpServerPanel: { template: '<div class="nw-mcp-panel-stub" />' },
  PluginPanel: { template: '<div class="plugin-panel-stub" />' },
  HookPanel: { template: '<div class="hook-panel-stub" />' },
  OfficeTemplatePanel: { template: '<div class="office-template-panel-stub" />' },
  CalendarConfigPanel: { template: '<div class="calendar-panel-stub" />' },
  EmailConfigPanel: { template: '<div class="email-panel-stub" />' },
  WebDavConfigPanel: { template: '<div class="webdav-panel-stub" />' },
  GitHubConfigPanel: { template: '<div class="github-panel-stub" />' },
  GitCredentialPanel: { template: '<div class="git-credential-panel-stub" />' },
  MemoryAuditPanel: { template: '<div class="memory-audit-stub" />' },
  InsightsDashboard: { template: '<div class="insights-stub" />' },
  ErrorLedgerPanel: { template: '<div class="error-ledger-stub" />' },
  EmptyState: { template: '<div class="empty-state-stub" />' },
  McpServerCard: { template: '<div class="mcp-card-stub" />', props: ['server'] },
  McpServerFormDialog: { template: '<div class="mcp-form-stub" />', props: ['modelValue', 'server'] },
  McpToolsDialog: { template: '<div class="mcp-tools-stub" />', props: ['modelValue'] },
  ShortcutRecorder: { template: '<div class="shortcut-recorder-stub" />', props: ['modelValue'] },
  FeedbackModal: { template: '<div class="feedback-modal-stub" />', props: ['modelValue'] },
}

const NAV_KEYS = ['basic', 'notifications', 'ext', 'conn', 'data', 'im', 'perm', 'about']
const NAV_LABELS = ['基础设置', '通知', '扩展', '连接', '数据与观测', 'IM 管理', '权限管理', '关于']
const LEGACY_KEYS = ['models', 'mcp', 'git', 'calendar', 'email', 'webdav', 'github', 'memory', 'insight', 'plugins', 'officeTemplates']
const BASIC_ROW_KEYS = [
  'autostart', 'safe-mode', 'theme', 'default-model', 'language', 'always-on-top',
  'edge-hide', 'gateway-token', 'show-thinking', 'rewind-undo-seconds', 'rewind-confirm',
  'sandbox-tier', 'auto-review', 'network-attribution', 'web-fetch-private', 'workspace-dirs',
  'budget-limit', 'budget-status', 'global-shortcut', 'feedback',
]

function panelShown(wrapper: ReturnType<typeof mount>, key: string): boolean {
  const el = wrapper.find('#settings-panel-' + key).element as HTMLElement
  return el.style.display !== 'none'
}

describe('Settings.vue', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    // 默认成功返回
    api.models.list.mockResolvedValue({ success: true, data: [] })
    api.models.getTemplates.mockResolvedValue({
      success: true,
      data: [{ name: 'OpenAI', type: 'openai', defaultConfig: { baseUrl: 'https://api.openai.com/v1' } }],
    })
    // config.set 需要支持 .catch() 链式调用 (app.ts store 使用)
    api.config.set = vi.fn(() => ({ catch: vi.fn() }))
  })

  async function mountSettings(opts: { initialRoute?: string } = {}) {
    const router = makeRouter()
    if (opts.initialRoute) await router.push(opts.initialRoute)
    const wrapper = mount(Settings, {
      global: { stubs, plugins: [router] },
      attachTo: document.body,
    })
    await flushPromises()
    return { wrapper, router }
  }

  it('mounts without throwing, 页头渲染标题与描述', async () => {
    const { wrapper } = await mountSettings()
    expect(wrapper.find('.settings-page').exists()).toBe(true)
    expect(wrapper.find('.page-title').text()).toBe('系统设置')
    expect(wrapper.find('.page-desc').text()).toContain('全部配置在一处管理')
    wrapper.unmount()
  })

  it('侧栏 8 平铺条目: id 顺序, 中文标签, 徽章与计数', async () => {
    const { wrapper } = await mountSettings()
    const nav = wrapper.find('nav[role="tablist"]')
    expect(nav.exists()).toBe(true)
    const buttons = nav.findAll('button[role="tab"]')
    expect(buttons).toHaveLength(8)
    expect(buttons.map((b) => b.attributes('id'))).toEqual(NAV_KEYS.map((k) => 'settings-tab-' + k))
    expect(buttons.map((b) => b.find('.settings-nav__label').text())).toEqual(NAV_LABELS)
    // inc-435 新徽章仅通知条目; MCP 计数为空时不渲染计数槽
    expect(buttons[1]!.find('.settings-nav__tag').text()).toBe('新')
    expect(buttons[2]!.find('.settings-nav__count').exists()).toBe(false)
    wrapper.unmount()
  })

  it('默认选中 basic: aria-selected/aria-controls/tabindex 漫游契约', async () => {
    const { wrapper } = await mountSettings()
    for (const key of NAV_KEYS) {
      const btn = wrapper.find('#settings-tab-' + key)
      expect(btn.attributes('aria-controls')).toBe('settings-panel-' + key)
      expect(btn.attributes('aria-selected')).toBe(key === 'basic' ? 'true' : 'false')
      expect(btn.attributes('tabindex')).toBe(key === 'basic' ? '0' : '-1')
    }
    wrapper.unmount()
  })

  it('8 面板 v-show 常驻: role/aria-labelledby, 默认仅 basic 可见', async () => {
    const { wrapper } = await mountSettings()
    for (const key of NAV_KEYS) {
      const panel = wrapper.find('#settings-panel-' + key)
      expect(panel.exists(), 'panel ' + key + ' 应存在').toBe(true)
      expect(panel.attributes('role')).toBe('tabpanel')
      expect(panel.attributes('aria-labelledby')).toBe('settings-tab-' + key)
    }
    expect(panelShown(wrapper, 'basic')).toBe(true)
    for (const key of NAV_KEYS.filter((k) => k !== 'basic')) {
      expect(panelShown(wrapper, key), 'panel ' + key + ' 默认应隐藏').toBe(false)
    }
    wrapper.unmount()
  })

  it('models 面板与旧页签退役(迁 /models, 不再出现在设置页)', async () => {
    const { wrapper } = await mountSettings()
    for (const key of LEGACY_KEYS) {
      expect(wrapper.find('#settings-tab-' + key).exists(), 'tab ' + key + ' 应退役').toBe(false)
      expect(wrapper.find('#settings-panel-' + key).exists(), 'panel ' + key + ' 应退役').toBe(false)
    }
    wrapper.unmount()
  })

  it('基础面板 5 分区齐全, chat 节承载思维链与回退两行', async () => {
    const { wrapper } = await mountSettings()
    for (const sec of ['general', 'chat', 'security', 'budget', 'shortcuts']) {
      expect(wrapper.find('#settings-sec-' + sec).exists(), 'section ' + sec + ' 应存在').toBe(true)
    }
    const chat = wrapper.find('#settings-sec-chat')
    expect(chat.find('#settings-row-show-thinking').exists()).toBe(true)
    expect(chat.find('#settings-row-rewind-undo-seconds').exists()).toBe(true)
    expect(chat.find('#settings-row-rewind-confirm').exists()).toBe(true)
    // 分区标题与描述(catalog.section.chat + settings.chatSectionDesc)
    expect(wrapper.text()).toContain('对话与回退')
    expect(wrapper.text()).toContain('分叉行为')
    // 基础面板头部描述走 settings.basicDesc
    expect(wrapper.find('#settings-panel-basic .settings-h__desc').text()).toContain('基础偏好')
    wrapper.unmount()
  })

  it('基础面板 20 条行级锚点齐全', async () => {
    const { wrapper } = await mountSettings()
    for (const key of BASIC_ROW_KEYS) {
      expect(wrapper.find('#settings-row-' + key).exists(), 'row ' + key + ' 应存在').toBe(true)
    }
    wrapper.unmount()
  })

  it('ext 合并面板: MCP 空态 + NW + 插件 + Hooks + Office 模板', async () => {
    const { wrapper } = await mountSettings()
    const ext = wrapper.find('#settings-panel-ext')
    expect(ext.find('.empty-state-stub').exists()).toBe(true)
    expect(ext.find('.nw-mcp-panel-stub').exists()).toBe(true)
    expect(ext.find('.plugin-panel-stub').exists()).toBe(true)
    expect(ext.find('#settings-sec-hooks .hook-panel-stub').exists()).toBe(true)
    expect(ext.find('.office-template-panel-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('conn 合并面板: Git 凭据 + 日历 + 邮箱 + 云盘 + GitHub', async () => {
    const { wrapper } = await mountSettings()
    const conn = wrapper.find('#settings-panel-conn')
    expect(conn.find('.git-credential-panel-stub').exists()).toBe(true)
    expect(conn.find('.calendar-panel-stub').exists()).toBe(true)
    expect(conn.find('.email-panel-stub').exists()).toBe(true)
    expect(conn.find('.webdav-panel-stub').exists()).toBe(true)
    expect(conn.find('.github-panel-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('data 合并面板: 记忆审计 + Embedding + 备份 + 观测', async () => {
    const { wrapper } = await mountSettings()
    const data = wrapper.find('#settings-panel-data')
    expect(data.find('.memory-audit-stub').exists()).toBe(true)
    expect(data.find('[data-testid="embedding-settings"]').exists()).toBe(true)
    expect(data.find('[data-testid="backup-panel"]').exists()).toBe(true)
    expect(data.find('.insights-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('im/perm 内嵌面板: 承载对应视图(embedded)', async () => {
    const { wrapper } = await mountSettings()
    const im = wrapper.find('#settings-panel-im')
    expect(im.find('.im-management-stub').exists()).toBe(true)
    expect(im.find('.im-accounts-stub').exists()).toBe(true)
    expect(wrapper.find('#settings-panel-perm .permissions-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('about 面板: 更新卡 + 错误台账', async () => {
    const { wrapper } = await mountSettings()
    const about = wrapper.find('#settings-panel-about')
    expect(about.find('.error-ledger-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('notifications 面板: 调度通知与任务完成提醒行齐全', async () => {
    const { wrapper } = await mountSettings()
    const panel = wrapper.find('#settings-panel-notifications')
    for (const key of ['notify-fail', 'notify-expire', 'notify-success', 'notify-task-done']) {
      expect(panel.find('#settings-row-' + key).exists(), 'row ' + key + ' 应存在').toBe(true)
    }
    wrapper.unmount()
  })

  it('点击 ext 条目: 面板切换且路由深链同步', async () => {
    const { wrapper, router } = await mountSettings()
    await wrapper.find('#settings-tab-ext').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('#settings-tab-ext').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('#settings-tab-basic').attributes('aria-selected')).toBe('false')
    expect(panelShown(wrapper, 'ext')).toBe(true)
    expect(panelShown(wrapper, 'basic')).toBe(false)
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(router.currentRoute.value.query.tab).toBe('ext')
    wrapper.unmount()
  })

  it('点击 im/perm 条目: 跳转专属配置路由', async () => {
    const { wrapper, router } = await mountSettings()
    await wrapper.find('#settings-tab-im').trigger('click')
    await flushPromises()
    await nextTick()
    expect(router.currentRoute.value.path).toBe('/im-management')
    expect(panelShown(wrapper, 'im')).toBe(true)

    await wrapper.find('#settings-tab-perm').trigger('click')
    await flushPromises()
    await nextTick()
    expect(router.currentRoute.value.path).toBe('/permissions')
    expect(panelShown(wrapper, 'perm')).toBe(true)
    wrapper.unmount()
  })

  it('旧 ?tab=models 深链经归一化落到 basic 条目', async () => {
    const { wrapper } = await mountSettings({ initialRoute: '/settings?tab=models' })
    expect(wrapper.find('#settings-tab-basic').attributes('aria-selected')).toBe('true')
    expect(panelShown(wrapper, 'basic')).toBe(true)
    wrapper.unmount()
  })

  it('initializes shortcutConfig from electronAPI.shortcut.get on mount', async () => {
    api.shortcut.get.mockResolvedValueOnce({ success: true, data: { toggle: 'Ctrl+Shift+Y' } })
    const { wrapper } = await mountSettings()
    const vm: any = wrapper.vm
    expect(vm.shortcutConfig.toggle).toBe('Ctrl+Shift+Y')
    wrapper.unmount()
  })

  it('falls back to default shortcut when get returns no toggle', async () => {
    api.shortcut.get.mockResolvedValueOnce({ success: true, data: {} })
    const { wrapper } = await mountSettings()
    const vm: any = wrapper.vm
    expect(vm.shortcutConfig.toggle).toBe('Ctrl+Alt+P')
    wrapper.unmount()
  })

  it('changing the toggle inline-saves through the watcher', async () => {
    const { wrapper } = await mountSettings()
    const vm: any = wrapper.vm
    vm.shortcutConfig.toggle = 'Ctrl+Shift+X'
    await flushPromises()
    expect(api.shortcut.set).toHaveBeenCalledWith('toggle', 'Ctrl+Shift+X')
    wrapper.unmount()
  })

  it('resetShortcutConfig restores default and saves', async () => {
    const { wrapper } = await mountSettings()
    const vm: any = wrapper.vm
    vm.shortcutConfig.toggle = 'garbage'
    await vm.resetShortcutConfig()
    expect(vm.shortcutConfig.toggle).toBe('Ctrl+Alt+P')
    expect(api.shortcut.set).toHaveBeenCalledWith('toggle', 'Ctrl+Alt+P')
    wrapper.unmount()
  })

  it('handleThemeChange delegates to appStore.setTheme', async () => {
    const { wrapper } = await mountSettings()
    const vm: any = wrapper.vm
    const spy = vi.spyOn(vm.appStore, 'setTheme')
    vm.handleThemeChange('ocean-blue')
    expect(spy).toHaveBeenCalledWith('ocean-blue')
    const ElMessage = (await import('element-plus')).ElMessage
    expect(ElMessage.success).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('mount fetches provider list (templates fetch retired with models panel)', async () => {
    const { wrapper } = await mountSettings()
    expect(api.models.list).toHaveBeenCalled()
    expect(api.models.getTemplates).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
