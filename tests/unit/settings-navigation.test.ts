/**
 * New World - useSettingsNavigation 单测(自 Settings.vue 抽出)
 *
 * 设置导航簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * activeTab 深链初始化(仅采纳 SETTINGS_LINKS 内路径, 非法/缺省回退 basic)/
 * embeddedConfigPath 与 embeddedConfigComponent 映射(配置项→组件, 非配置项→null)/
 * selectConfig(页内切换 + router.replace 保持深链; 同路径不重复 replace;
 * 无 router 防御式口径不崩)/ 路由变化同步选中态(/settings→basic,
 * 配置路由→选中, 无关路径不动)/ navTabs 15 项与 models/mcp 计数口径/
 * focusSiblingTab(相邻切换、边界回绕、未知 tab 不动、DOM 焦点兑现)。
 * vue-router / modelsStore / SETTINGS_LINKS / 四内嵌视图全替身。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { reactive, ref, nextTick } from 'vue'

const holder = vi.hoisted(() => ({
  route: null as any,
  router: null as any,
  models: null as any,
}))

vi.mock('vue-router', () => ({
  useRoute: () => holder.route,
  useRouter: () => holder.router,
}))

vi.mock('@/stores/models', () => ({
  useModelsStore: () => holder.models,
}))

vi.mock('@/components/layout/nav-config', () => ({
  SETTINGS_LINKS: [
    { path: '/im-management' },
    { path: '/permissions' },
    { path: '/settings/im-accounts' },
  ],
}))

vi.mock('@/views/ImManagement.vue', () => ({ default: { name: 'ImManagementStub' } }))
vi.mock('@/views/Permissions.vue', () => ({ default: { name: 'PermissionsStub' } }))
vi.mock('@/views/ImAccounts.vue', () => ({ default: { name: 'ImAccountsStub' } }))

import ImManagementStub from '@/views/ImManagement.vue'
import PermissionsStub from '@/views/Permissions.vue'
import { useSettingsNavigation } from '../../src/composables/useSettingsNavigation'

const t = (key: string) => `t:${key}`

function setup(opts: { initialConfigPath?: string; routePath?: string | null; mcpCount?: number; providers?: any[]; query?: Record<string, unknown> } = {}) {
  holder.route = opts.routePath === null ? undefined : reactive({ path: opts.routePath ?? '/settings', query: opts.query ?? {} })
  holder.router = { replace: vi.fn() }
  holder.models = {
    providers: opts.providers ?? [],
    enabledCount: 2,
    totalCount: 5,
  }
  const mcpServers = ref(Array.from({ length: opts.mcpCount ?? 0 }, (_, i) => ({ id: i })))
  return {
    ...useSettingsNavigation({ t, mcpServers, initialConfigPath: opts.initialConfigPath } as any),
    mcpServers,
  }
}

beforeEach(() => {
  holder.route = null
  holder.router = null
  holder.models = null
})

describe('useSettingsNavigation - activeTab 深链初始化', () => {
  it('initialConfigPath 在 SETTINGS_LINKS 内时初始选中该项', () => {
    const { activeTab } = setup({ initialConfigPath: '/permissions' })
    expect(activeTab.value).toBe('/permissions')
  })

  it('非法 initialConfigPath 回退 basic', () => {
    const { activeTab } = setup({ initialConfigPath: '/not-a-link' })
    expect(activeTab.value).toBe('basic')
  })

  it('无 initialConfigPath 回退 basic', () => {
    const { activeTab } = setup()
    expect(activeTab.value).toBe('basic')
  })
})

describe('useSettingsNavigation - inc-410 ?tab= 深链初始化与 watch', () => {
  it('合法 query.tab → 初始选中该页签', () => {
    const { activeTab } = setup({ query: { tab: 'mcp' } })
    expect(activeTab.value).toBe('mcp')
  })

  it('非法 query.tab → 回退 basic(fail-open)', () => {
    const { activeTab } = setup({ query: { tab: 'not-a-tab' } })
    expect(activeTab.value).toBe('basic')
  })

  it('非字符串 query.tab → 回退 basic', () => {
    const { activeTab } = setup({ query: { tab: 42 } })
    expect(activeTab.value).toBe('basic')
  })

  it('initialConfigPath 优先于 query.tab(路由 props 深链口径不变)', () => {
    const { activeTab } = setup({ initialConfigPath: '/permissions', query: { tab: 'mcp' } })
    expect(activeTab.value).toBe('/permissions')
  })

  it('应用内 query.tab 变化 → watch 同步选中态', async () => {
    const { activeTab } = setup({ query: { tab: 'basic' } })
    expect(activeTab.value).toBe('basic')
    holder.route.query = { tab: 'memory' }
    await nextTick()
    expect(activeTab.value).toBe('memory')
  })

  it('应用内非法 query.tab 变化 → 不动选中态', async () => {
    const { activeTab } = setup({ query: { tab: 'mcp' } })
    holder.route.query = { tab: 'garbage' }
    await nextTick()
    expect(activeTab.value).toBe('mcp')
  })
})

describe('useSettingsNavigation - 内嵌面板映射', () => {
  it('配置项 → 对应组件; basic → null', () => {
    const { embeddedConfigPath, embeddedConfigComponent, activeTab } = setup()
    expect(embeddedConfigPath.value).toBeNull()
    expect(embeddedConfigComponent.value).toBeNull()
    activeTab.value = '/permissions'
    expect(embeddedConfigPath.value).toBe('/permissions')
    expect(embeddedConfigComponent.value).toBe((PermissionsStub as any).default ?? PermissionsStub)
  })
})

describe('useSettingsNavigation - selectConfig', () => {
  it('切换 activeTab 并 router.replace 保持深链', () => {
    const { selectConfig, activeTab } = setup({ routePath: '/settings' })
    selectConfig('/im-management')
    expect(activeTab.value).toBe('/im-management')
    expect(holder.router.replace).toHaveBeenCalledWith('/im-management')
  })

  it('route.path 已一致时不重复 replace', () => {
    const { selectConfig } = setup({ routePath: '/im-management' })
    selectConfig('/im-management')
    expect(holder.router.replace).not.toHaveBeenCalled()
  })

  it('无 router(防御式口径)不崩且仍切换 activeTab', () => {
    const { selectConfig, activeTab } = setup({ routePath: null })
    expect(() => selectConfig('/im-management')).not.toThrow()
    expect(activeTab.value).toBe('/im-management')
  })
})

describe('useSettingsNavigation - 路由同步 watch', () => {
  it('初始选中只认 initialConfigPath 深链, 仅 route.path 不触发(watch 无 immediate)', () => {
    const { activeTab } = setup({ routePath: '/permissions' })
    expect(activeTab.value).toBe('basic')
  })

  it('/settings 回到 basic, 配置路由选中对应项, 无关路径不动', async () => {
    const { activeTab } = setup({ initialConfigPath: '/permissions', routePath: '/permissions' })
    expect(activeTab.value).toBe('/permissions')

    holder.route.path = '/settings'
    await nextTick()
    expect(activeTab.value).toBe('basic')

    holder.route.path = '/im-management'
    await nextTick()
    expect(activeTab.value).toBe('/im-management')

    holder.route.path = '/other'
    await nextTick()
    expect(activeTab.value).toBe('/im-management')
  })
})

describe('useSettingsNavigation - navTabs', () => {
  it('15 项固定顺序, 标签经注入 t 生成', () => {
    const { navTabs } = setup()
    expect(navTabs.value).toHaveLength(15)
    expect(navTabs.value.map((x: any) => x.key)).toEqual([
      'basic', 'notifications', 'models', 'mcp', 'git', 'calendar', 'email', 'webdav',
      'github', 'memory', 'insight', 'plugins', 'officeTemplates', 'data', 'about',
    ])
    expect(navTabs.value[0].label).toBe('t:settings.basicTab')
  })

  it('models 计数: providers 为空显示空串, 非空显示 enabled/total', () => {
    const empty = setup({ providers: [] })
    expect(empty.navTabs.value[2].count).toBe('')
    const filled = setup({ providers: [{}, {}] })
    expect(filled.navTabs.value[2].count).toBe('2/5')
  })

  it('mcp 计数跟随注入 ref 动态变化', async () => {
    const { navTabs, mcpServers } = setup({ mcpCount: 0 })
    expect(navTabs.value[3].count).toBe('')
    mcpServers.value = [{ id: 0 }, { id: 1 }, { id: 2 }]
    await nextTick()
    expect(navTabs.value[3].count).toBe('3')
  })
})

describe('useSettingsNavigation - focusSiblingTab', () => {
  // 纸墨方向 IA(变体1「分组」): 遍历顺序 = 分组视觉顺序
  // general[basic,notifications,about] → models[models,officeTemplates] → connect[...] → extend[...] → data[...]
  it('向下相邻切换, 末项回绕首项', async () => {
    const { activeTab, focusSiblingTab } = setup()
    focusSiblingTab(1)
    expect(activeTab.value).toBe('notifications')
    activeTab.value = 'data'
    focusSiblingTab(1)
    expect(activeTab.value).toBe('basic')
  })

  it('向上切换, 首项回绕末项', () => {
    const { activeTab, focusSiblingTab } = setup()
    focusSiblingTab(-1)
    expect(activeTab.value).toBe('data')
  })

  it('未知 tab 不动', () => {
    const { activeTab, focusSiblingTab } = setup()
    activeTab.value = 'nonexistent'
    focusSiblingTab(1)
    expect(activeTab.value).toBe('nonexistent')
  })

  it('兑现后把焦点移到对应 DOM 按钮(存在时)', async () => {
    const btn = document.createElement('button')
    btn.id = 'settings-tab-notifications'
    document.body.appendChild(btn)
    const { focusSiblingTab } = setup()
    focusSiblingTab(1)
    await nextTick()
    expect(document.activeElement).toBe(btn)
    document.body.removeChild(btn)
  })
})
