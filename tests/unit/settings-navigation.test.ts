/**
 * New World - useSettingsNavigation 单测(inc-474 IA 精简契约)
 *
 * composable 直接单测:
 * activeTab 初始值(initialConfigPath 经 CONFIG_PATH_TAB 映射 / ?tab= 经 LEGACY_TAB_MAP
 * 归一化 / 非法缺省回退 basic)/ selectEntry(im→/im-management, perm→/permissions,
 * 其余→/settings?tab=<key>; 路径一致不重复 replace; 无 router 防御式口径不崩)/
 * 路由 path 与 query.tab watch 同步 / navTabs 8 项平铺顺序, ext 携带 MCP 计数,
 * notifications 携带「新」徽章 / focusSiblingTab(相邻切换, 边界回绕, 未知 tab 不动,
 * DOM 焦点兑现)。
 * 唯一替身为 vue-router —— models store / SETTINGS_LINKS / 内嵌组件映射
 * 已随 IA 精简退役, 不再 mock。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { reactive, ref, nextTick } from 'vue'

const holder = vi.hoisted(() => ({
  route: null as any,
  router: null as any,
}))

vi.mock('vue-router', () => ({
  useRoute: () => holder.route,
  useRouter: () => holder.router,
}))

import { useSettingsNavigation } from '../../src/composables/useSettingsNavigation'

const t = (key: string) => 't:' + key

function setup(opts: { initialConfigPath?: string; routePath?: string | null; mcpCount?: number; query?: Record<string, unknown>; noRouter?: boolean } = {}) {
  holder.route = opts.routePath === null ? undefined : reactive({ path: opts.routePath ?? '/settings', query: opts.query ?? {} })
  holder.router = opts.noRouter ? null : { replace: vi.fn() }
  const mcpServers = ref(Array.from({ length: opts.mcpCount ?? 0 }, (_, i) => ({ id: i })))
  return {
    ...useSettingsNavigation({ t, mcpServers, initialConfigPath: opts.initialConfigPath } as any),
    mcpServers,
  }
}

beforeEach(() => {
  holder.route = null
  holder.router = null
})

describe('useSettingsNavigation - 返回面契约', () => {
  it('只暴露 activeTab/navTabs/selectEntry/focusSiblingTab(内嵌面已退役)', () => {
    const raw = useSettingsNavigation({ t, mcpServers: ref([]) } as any)
    expect(Object.keys(raw).sort()).toEqual(['activeTab', 'focusSiblingTab', 'navTabs', 'selectEntry'])
  })
})

describe('useSettingsNavigation - activeTab 初始值', () => {
  it('initialConfigPath 经 CONFIG_PATH_TAB 映射到平铺条目', () => {
    expect(setup({ initialConfigPath: '/permissions' }).activeTab.value).toBe('perm')
    expect(setup({ initialConfigPath: '/im-management' }).activeTab.value).toBe('im')
    expect(setup({ initialConfigPath: '/settings/im-accounts' }).activeTab.value).toBe('im')
  })

  it('非法 initialConfigPath 回退 basic', () => {
    expect(setup({ initialConfigPath: '/not-a-link' }).activeTab.value).toBe('basic')
  })

  it('无 initialConfigPath 回退 basic', () => {
    expect(setup().activeTab.value).toBe('basic')
  })

  it('initialConfigPath 优先于 query.tab(路由 props 深链口径不变)', () => {
    const { activeTab } = setup({ initialConfigPath: '/permissions', query: { tab: 'mcp' } })
    expect(activeTab.value).toBe('perm')
  })
})

describe('useSettingsNavigation - ?tab= 深链归一化(LEGACY_TAB_MAP)', () => {
  it('现行键直达, 旧键映射到合并后条目', () => {
    const cases: Array<[string, string]> = [
      ['basic', 'basic'],
      ['notifications', 'notifications'],
      ['ext', 'ext'],
      ['conn', 'conn'],
      ['data', 'data'],
      ['im', 'im'],
      ['perm', 'perm'],
      ['about', 'about'],
      ['models', 'basic'],
      ['mcp', 'ext'],
      ['plugins', 'ext'],
      ['officeTemplates', 'ext'],
      ['git', 'conn'],
      ['calendar', 'conn'],
      ['email', 'conn'],
      ['webdav', 'conn'],
      ['github', 'conn'],
      ['memory', 'data'],
      ['insight', 'data'],
    ]
    for (const [raw, expected] of cases) {
      const { activeTab } = setup({ query: { tab: raw } })
      expect(activeTab.value, '?tab=' + raw).toBe(expected)
    }
  })

  it('非法 query.tab → 回退 basic(fail-open)', () => {
    expect(setup({ query: { tab: 'not-a-tab' } }).activeTab.value).toBe('basic')
  })

  it('非字符串 query.tab → 回退 basic', () => {
    expect(setup({ query: { tab: 42 } }).activeTab.value).toBe('basic')
  })
})

describe('useSettingsNavigation - 路由同步 watch', () => {
  it('初始选中只认初始深链, 仅 route.path 不触发(watch 无 immediate)', () => {
    const { activeTab } = setup({ routePath: '/permissions' })
    expect(activeTab.value).toBe('basic')
  })

  it('path 变化: 配置路由映射对应条目, /settings 读 ?tab=(归一化), 其余路径不动', async () => {
    const { activeTab } = setup({ routePath: '/settings', query: { tab: 'basic' } })
    expect(activeTab.value).toBe('basic')

    holder.route.path = '/permissions'
    await nextTick()
    expect(activeTab.value).toBe('perm')

    holder.route.path = '/im-management'
    await nextTick()
    expect(activeTab.value).toBe('im')

    holder.route.path = '/settings/im-accounts'
    await nextTick()
    expect(activeTab.value).toBe('im')

    holder.route.query = { tab: 'insight' }
    holder.route.path = '/settings'
    await nextTick()
    expect(activeTab.value).toBe('data')

    holder.route.path = '/other'
    await nextTick()
    expect(activeTab.value).toBe('data')
  })

  it('/settings 下非法 ?tab= 回退 basic', async () => {
    const { activeTab } = setup({ routePath: '/settings', query: { tab: 'ext' } })
    expect(activeTab.value).toBe('ext')
    holder.route.query = { tab: 'garbage' }
    holder.route.path = '/permissions'
    await nextTick()
    expect(activeTab.value).toBe('perm')
    holder.route.query = { tab: 'garbage' }
    holder.route.path = '/settings'
    await nextTick()
    expect(activeTab.value).toBe('basic')
  })

  it('应用内 query.tab 变化 → watch 同步选中态(旧键归一化)', async () => {
    const { activeTab } = setup({ query: { tab: 'basic' } })
    expect(activeTab.value).toBe('basic')
    holder.route.query = { tab: 'memory' }
    await nextTick()
    expect(activeTab.value).toBe('data')
  })

  it('应用内非法 query.tab 变化 → 不动选中态', async () => {
    const { activeTab } = setup({ query: { tab: 'ext' } })
    holder.route.query = { tab: 'garbage' }
    await nextTick()
    expect(activeTab.value).toBe('ext')
    holder.route.query = { tab: 42 }
    await nextTick()
    expect(activeTab.value).toBe('ext')
  })
})

describe('useSettingsNavigation - selectEntry', () => {
  it('im/perm 走专属配置路由, 其余页签 ?tab= 深链', () => {
    const im = setup({ routePath: '/settings' })
    im.selectEntry('im')
    expect(im.activeTab.value).toBe('im')
    expect(holder.router.replace).toHaveBeenCalledWith('/im-management')

    const perm = setup({ routePath: '/settings' })
    perm.selectEntry('perm')
    expect(perm.activeTab.value).toBe('perm')
    expect(holder.router.replace).toHaveBeenCalledWith('/permissions')

    const ext = setup({ routePath: '/settings', query: { tab: 'basic' } })
    ext.selectEntry('ext')
    expect(ext.activeTab.value).toBe('ext')
    expect(holder.router.replace).toHaveBeenCalledWith('/settings?tab=ext')
  })

  it('路径与 query 已一致时不重复 replace', () => {
    const im = setup({ routePath: '/im-management' })
    im.selectEntry('im')
    expect(holder.router.replace).not.toHaveBeenCalled()

    const perm = setup({ routePath: '/permissions' })
    perm.selectEntry('perm')
    expect(holder.router.replace).not.toHaveBeenCalled()

    const data = setup({ routePath: '/settings', query: { tab: 'data' } })
    data.selectEntry('data')
    expect(holder.router.replace).not.toHaveBeenCalled()
  })

  it('无 router(防御式口径)不崩且仍切换 activeTab', () => {
    const noRoute = setup({ routePath: null })
    expect(() => noRoute.selectEntry('ext')).not.toThrow()
    expect(noRoute.activeTab.value).toBe('ext')

    const noRouter = setup({ noRouter: true })
    expect(() => noRouter.selectEntry('im')).not.toThrow()
    expect(noRouter.activeTab.value).toBe('im')
  })
})

describe('useSettingsNavigation - navTabs', () => {
  it('8 项平铺固定顺序, 标签经注入 t 生成, 图标契约', () => {
    const { navTabs } = setup()
    expect(navTabs.value).toHaveLength(8)
    expect(navTabs.value.map((x: any) => x.key)).toEqual([
      'basic', 'notifications', 'ext', 'conn', 'data', 'im', 'perm', 'about',
    ])
    expect(navTabs.value.map((x: any) => x.label)).toEqual([
      't:settings.basicTab', 't:settings.notificationsTab', 't:settings.extTab', 't:settings.connTab',
      't:settings.dataTab', 't:settings.imTab', 't:settings.permTab', 't:settings.aboutTab',
    ])
    expect(navTabs.value.map((x: any) => x.icon)).toEqual([
      'Setting', 'Bell', 'Tools', 'Connection', 'Box', 'ChatLineRound', 'Lock', 'InfoFilled',
    ])
  })

  it('notifications 携带「新」徽章, 其余条目无徽章', () => {
    const { navTabs } = setup()
    expect(navTabs.value[1]!.badge).toBe('t:settings.navBadgeNew')
    for (const i of [0, 2, 3, 4, 5, 6, 7]) {
      expect(navTabs.value[i]!.badge).toBeUndefined()
    }
  })

  it('ext 计数跟随注入 ref 动态变化(空显示空串)', async () => {
    const { navTabs, mcpServers } = setup({ mcpCount: 0 })
    expect(navTabs.value[2]!.count).toBe('')
    expect(navTabs.value[0]!.count).toBeUndefined()
    mcpServers.value = [{ id: 0 }, { id: 1 }, { id: 2 }]
    await nextTick()
    expect(navTabs.value[2]!.count).toBe('3')
  })
})

describe('useSettingsNavigation - focusSiblingTab', () => {
  it('按 navTabs 声明顺序向下相邻切换, 末项回绕首项', () => {
    const { activeTab, focusSiblingTab } = setup()
    focusSiblingTab(1)
    expect(activeTab.value).toBe('notifications')
    activeTab.value = 'about'
    focusSiblingTab(1)
    expect(activeTab.value).toBe('basic')
  })

  it('向上切换, 首项回绕末项', () => {
    const { activeTab, focusSiblingTab } = setup()
    focusSiblingTab(-1)
    expect(activeTab.value).toBe('about')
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
