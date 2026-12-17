/**
 * inc-410: 设置页检索目录纯函数测试
 * 覆盖: 目录契约(14 页签/4 分区) / 空查询缺席 / 页签命中 / 分区命中带 sec /
 * 关键词命中 / 数量帽 / 相关性排序 / 图标全部已注册
 */
import { describe, it, expect } from 'vitest'
import {
  SETTINGS_TAB_KEYS,
  SETTINGS_TABS,
  BASIC_SECTIONS,
  buildSettingsItems,
} from '../../src/utils/settingsCatalog'
import { runtimeIcons } from '../../src/icons/runtimeIcons'

describe('settingsCatalog 契约', () => {
  it('页签 14 项且键与 navTabs 口径一致', () => {
    expect(SETTINGS_TAB_KEYS).toHaveLength(14)
    expect(SETTINGS_TABS.map((t) => t.key)).toEqual([...SETTINGS_TAB_KEYS])
  })

  it('基础设置分区 4 项, id 与 Settings.vue 锚点对应', () => {
    expect(BASIC_SECTIONS.map((s) => s.id)).toEqual(['general', 'security', 'budget', 'shortcuts'])
  })

  it('所有图标都是 runtimeIcons 已注册名(runtime-icon-registry 门禁同源)', () => {
    const icons = [...SETTINGS_TABS.map((t) => t.icon), ...BASIC_SECTIONS.map((s) => s.icon)]
    for (const icon of icons) {
      expect(icon in runtimeIcons, `icon ${icon} 未注册`).toBe(true)
    }
  })
})

describe('buildSettingsItems', () => {
  it('空查询 → 空(面板空查询态不预载设置域)', () => {
    expect(buildSettingsItems()).toEqual([])
    expect(buildSettingsItems({ query: '   ' })).toEqual([])
  })

  it('搜「模型管理」→ 命中页签, query.tab=models', () => {
    const items = buildSettingsItems({ query: '模型管理' })
    expect(items.length).toBeGreaterThan(0)
    const tab = items.find((i) => i.id === 'settings-tab-models')
    expect(tab, '模型管理页签应命中').toBeTruthy()
    expect(tab!.query).toEqual({ tab: 'models' })
    expect(tab!.kind).toBe('settings-tab')
  })

  it('搜「沙箱」→ 命中执行安全分区, query 带 tab=basic + sec=security', () => {
    const items = buildSettingsItems({ query: '沙箱' })
    const sec = items.find((i) => i.id === 'settings-sec-security')
    expect(sec, '执行安全分区应命中').toBeTruthy()
    expect(sec!.query).toEqual({ tab: 'basic', sec: 'security' })
    expect(sec!.kind).toBe('settings-section')
  })

  it('搜「主题」→ 命中通用设置分区(关键词跨字段)', () => {
    const items = buildSettingsItems({ query: '主题' })
    const sec = items.find((i) => i.id === 'settings-sec-general')
    expect(sec, '通用设置分区应经关键词命中').toBeTruthy()
  })

  it('搜「备份」→ 数据备份页签与(无)分区都不漏, 页签命中', () => {
    const items = buildSettingsItems({ query: '备份' })
    const tab = items.find((i) => i.id === 'settings-tab-data')
    expect(tab, '数据备份页签应命中').toBeTruthy()
    expect(tab!.query).toEqual({ tab: 'data' })
  })

  it('数量帽默认 8, 可配置', () => {
    // 「设置」会命中大量页签关键词 —— 帽应生效
    const capped = buildSettingsItems({ query: '设置', limit: 3 })
    expect(capped.length).toBeLessThanOrEqual(3)
    const def = buildSettingsItems({ query: '设置' })
    expect(def.length).toBeLessThanOrEqual(8)
  })

  it('相关性排序: 标题命中强于关键词命中', () => {
    const items = buildSettingsItems({ query: '观测看板' })
    // 标题精确包含 = 2 分(+boost), 应排最前
    expect(items[0]!.id).toBe('settings-tab-insight')
  })

  it('无关查询 → 空', () => {
    expect(buildSettingsItems({ query: 'zzz不存在' })).toEqual([])
  })
})
