/**
 * inc-410: 设置页检索目录纯函数测试
 * inc-474 IA 精简契约: 目录 8 平铺页签(分组导出退役) / 基础 5 分区(chat 节成立) / 20 行级。
 * 覆盖: 目录契约 / 空查询缺席 / 页签命中 / 分区命中带 sec / 行级命中带 row+sec 回退(inc-411) /
 * 关键词命中 / 数量帽 / 相关性排序 / 图标全部已注册 / 旧页签键经目录不可达
 */
import { describe, it, expect } from 'vitest'
import * as settingsCatalogModule from '../../src/utils/settingsCatalog'
import {
  SETTINGS_TAB_KEYS,
  SETTINGS_TABS,
  BASIC_SECTIONS,
  BASIC_ROWS,
  buildSettingsItems,
  buildSettingsRowItems,
} from '../../src/utils/settingsCatalog'
import { runtimeIcons } from '../../src/icons/runtimeIcons'

const LEGACY_TAB_KEYS = ['models', 'mcp', 'plugins', 'officeTemplates', 'git', 'calendar', 'email', 'webdav', 'github', 'memory', 'insight']

describe('settingsCatalog 契约 (inc-474)', () => {
  it('页签 8 项, 顺序与 navTabs 口径一致', () => {
    expect(SETTINGS_TAB_KEYS).toEqual(['basic', 'notifications', 'ext', 'conn', 'data', 'im', 'perm', 'about'])
    expect(SETTINGS_TABS.map((t) => t.key)).toEqual([...SETTINGS_TAB_KEYS])
  })

  it('页签 titleKey 与图标契约', () => {
    expect(SETTINGS_TABS.map((t) => t.titleKey)).toEqual([
      'catalog.tab.basic', 'catalog.tab.notifications',
      'settings.extTab', 'settings.connTab', 'settings.dataTab',
      'settings.imTab', 'settings.permTab',
      'catalog.tab.about',
    ])
    expect(SETTINGS_TABS.map((t) => t.icon)).toEqual([
      'Setting', 'Bell', 'Tools', 'Connection', 'Box', 'ChatLineRound', 'Lock', 'InfoFilled',
    ])
  })

  it('分组目录导出已退役(侧栏平铺, 无分组)', () => {
    expect(settingsCatalogModule).not.toHaveProperty('SETTINGS_GROUPS')
  })

  it('基础设置 5 分区, chat 节位于 general 与 security 之间', () => {
    expect(BASIC_SECTIONS.map((s) => s.id)).toEqual(['general', 'chat', 'security', 'budget', 'shortcuts'])
    const chat = BASIC_SECTIONS.find((s) => s.id === 'chat')!
    expect(chat.titleKey).toBe('catalog.section.chat')
    expect(chat.icon).toBe('ChatLineRound')
  })

  it('所有图标都是 runtimeIcons 已注册名(runtime-icon-registry 门禁同源)', () => {
    const icons = [...SETTINGS_TABS.map((t) => t.icon), ...BASIC_SECTIONS.map((s) => s.icon)]
    for (const icon of icons) {
      expect(icon in runtimeIcons, 'icon ' + icon + ' 未注册').toBe(true)
    }
  })
})

describe('buildSettingsItems', () => {
  it('空查询 → 空(面板空查询态不预载设置域)', () => {
    expect(buildSettingsItems()).toEqual([])
    expect(buildSettingsItems({ query: '   ' })).toEqual([])
  })

  it('搜「扩展」→ 命中 ext 页签, query.tab=ext', () => {
    const items = buildSettingsItems({ query: '扩展' })
    expect(items.length).toBeGreaterThan(0)
    const tab = items.find((i) => i.id === 'settings-tab-ext')
    expect(tab, 'ext 页签应命中').toBeTruthy()
    expect(tab!.query).toEqual({ tab: 'ext' })
    expect(tab!.kind).toBe('settings-tab')
  })

  it('旧页签键经目录不可达(models/mcp/git/memory 等已退役)', () => {
    for (const query of ['模型管理', 'MCP', 'Git 凭据', '日历', '邮箱', '云盘', '记忆管理', '观测看板', '插件', 'Office']) {
      const items = buildSettingsItems({ query })
      for (const legacy of LEGACY_TAB_KEYS) {
        const hit = items.find((i) => i.id === 'settings-tab-' + legacy)
        expect(hit, '查询「' + query + '」不应出现旧页签 ' + legacy).toBeUndefined()
      }
    }
  })

  it('搜「沙箱」→ 命中执行安全分区, query 带 tab=basic + sec=security', () => {
    const items = buildSettingsItems({ query: '沙箱' })
    const sec = items.find((i) => i.id === 'settings-sec-security')
    expect(sec, '执行安全分区应命中').toBeTruthy()
    expect(sec!.query).toEqual({ tab: 'basic', sec: 'security' })
    expect(sec!.kind).toBe('settings-section')
  })

  it('搜「思维链」→ 命中 chat 分区, query 带 tab=basic + sec=chat', () => {
    const items = buildSettingsItems({ query: '思维链' })
    const sec = items.find((i) => i.id === 'settings-sec-chat')
    expect(sec, 'chat 分区应命中').toBeTruthy()
    expect(sec!.query).toEqual({ tab: 'basic', sec: 'chat' })
    expect(sec!.kind).toBe('settings-section')
  })

  it('搜「主题」→ 命中通用设置分区(关键词跨字段)', () => {
    const items = buildSettingsItems({ query: '主题' })
    const sec = items.find((i) => i.id === 'settings-sec-general')
    expect(sec, '通用设置分区应经关键词命中').toBeTruthy()
  })

  it('搜「备份」→ 数据与观测页签命中', () => {
    const items = buildSettingsItems({ query: '备份' })
    const tab = items.find((i) => i.id === 'settings-tab-data')
    expect(tab, '数据与观测页签应命中').toBeTruthy()
    expect(tab!.query).toEqual({ tab: 'data' })
  })

  it('数量帽默认 8, 可配置', () => {
    // 「设置」会命中大量页签关键词 —— 帽应生效
    const capped = buildSettingsItems({ query: '设置', limit: 3 })
    expect(capped.length).toBeLessThanOrEqual(3)
    const def = buildSettingsItems({ query: '设置' })
    expect(def.length).toBeLessThanOrEqual(8)
  })

  it('相关性排序: 标题命中排最前', () => {
    const items = buildSettingsItems({ query: '扩展' })
    // 标题精确包含 = 2 分(+boost), 应排最前
    expect(items[0]!.id).toBe('settings-tab-ext')
  })

  it('无关查询 → 空', () => {
    expect(buildSettingsItems({ query: 'zzz不存在' })).toEqual([])
  })
})

describe('BASIC_ROWS 行级注册表契约 (inc-411)', () => {
  it('20 行, key 唯一, 所属分区都存在于 BASIC_SECTIONS', () => {
    expect(BASIC_ROWS).toHaveLength(20)
    const keys = BASIC_ROWS.map((r) => r.key)
    expect(new Set(keys).size, 'row key 应唯一').toBe(keys.length)
    const secIds = new Set(BASIC_SECTIONS.map((sec) => sec.id))
    for (const r of BASIC_ROWS) {
      expect(secIds.has(r.section), '分区 ' + r.section + ' 不存在').toBe(true)
    }
  })

  it('chat 节含 show-thinking 与回退两行(inc-474 自 general/rewind 迁入)', () => {
    const chatRows = BASIC_ROWS.filter((r) => r.section === 'chat').map((r) => r.key)
    expect(chatRows).toEqual(['show-thinking', 'rewind-undo-seconds', 'rewind-confirm'])
  })

  it('所有行级图标都是 runtimeIcons 已注册名', () => {
    for (const r of BASIC_ROWS) {
      expect(r.icon in runtimeIcons, 'icon ' + r.icon + ' 未注册').toBe(true)
    }
  })
})

describe('buildSettingsRowItems (inc-411)', () => {
  it('空查询 → 空(与页签/分区/会话/技能同口径)', () => {
    expect(buildSettingsRowItems()).toEqual([])
    expect(buildSettingsRowItems({ query: '   ' })).toEqual([])
  })

  it('搜「开机自启」→ 命中的行级项排最前, query 三参齐全(tab/sec/row)', () => {
    const items = buildSettingsRowItems({ query: '开机自启' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]!.id, '标题级命中应排最前').toBe('settings-row-autostart')
    const row = items.find((i) => i.id === 'settings-row-autostart')
    expect(row!.query).toEqual({ tab: 'basic', sec: 'general', row: 'autostart' })
    expect(row!.kind).toBe('settings-row')
    expect(row!.subtitle).toBe('基础设置 · 通用设置')
  })

  it('搜「思维链」→ 命中 show-thinking 行, sec 回退为 chat 节标题', () => {
    const items = buildSettingsRowItems({ query: '思维链' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]!.id).toBe('settings-row-show-thinking')
    const row = items.find((i) => i.id === 'settings-row-show-thinking')
    expect(row!.query).toEqual({ tab: 'basic', sec: 'chat', row: 'show-thinking' })
    expect(row!.subtitle).toBe('基础设置 · 对话与回退')
  })

  it('搜「内网」→ 命中的 web_fetch 内网放行列(标题子串)', () => {
    const items = buildSettingsRowItems({ query: '内网' })
    expect(items[0]!.id).toBe('settings-row-web-fetch-private')
  })

  it('关键词跨字段命中: 搜「审计」→ 网络请求记录行', () => {
    const items = buildSettingsRowItems({ query: '审计' })
    const row = items.find((i) => i.id === 'settings-row-network-attribution')
    expect(row, '网络请求记录行应经关键词命中').toBeTruthy()
  })

  it('数量帽默认 6, 可配置', () => {
    const def = buildSettingsRowItems({ query: '预算' })
    expect(def.length).toBeLessThanOrEqual(6)
    const capped = buildSettingsRowItems({ query: 'budget', limit: 2 })
    expect(capped.length).toBeLessThanOrEqual(2)
  })

  it('无关查询 → 空', () => {
    expect(buildSettingsRowItems({ query: 'zzz不存在' })).toEqual([])
  })
})
