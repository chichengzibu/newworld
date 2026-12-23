/**
 * inc-410: 设置页检索目录纯函数测试
 * 覆盖: 目录契约(15 页签/5 分区/20 行级) / 空查询缺席 / 页签命中 / 分区命中带 sec /
 * 行级命中带 row+sec 回退(inc-411) / 关键词命中 / 数量帽 / 相关性排序 / 图标全部已注册
 */
import { describe, it, expect } from 'vitest'
import {
  SETTINGS_TAB_KEYS,
  SETTINGS_TABS,
  SETTINGS_GROUPS,
  BASIC_SECTIONS,
  BASIC_ROWS,
  buildSettingsItems,
  buildSettingsRowItems,
} from '../../src/utils/settingsCatalog'
import { runtimeIcons } from '../../src/icons/runtimeIcons'

describe('settingsCatalog 契约', () => {
  it('页签 15 项且键与 navTabs 口径一致', () => {
    expect(SETTINGS_TAB_KEYS).toHaveLength(15)
    expect(SETTINGS_TABS.map((t) => t.key)).toEqual([...SETTINGS_TAB_KEYS])
  })

  it('分组目录: 各组 keys 并集 = SETTINGS_TAB_KEYS, 不重不漏', () => {
    const grouped = SETTINGS_GROUPS.flatMap((g) => g.keys)
    // 不重: 每个键只属于一个组
    expect(new Set(grouped).size).toBe(grouped.length)
    // 不漏: 并集与页签全集一致(顺序无关, 排序后比对)
    expect([...grouped].sort()).toEqual([...SETTINGS_TAB_KEYS].sort())
    // 分组 id 顺序即侧栏渲染顺序(纸墨方向 IA 契约)
    expect(SETTINGS_GROUPS.map((g) => g.id)).toEqual(['general', 'models', 'connect', 'extend', 'data'])
  })

  it('基础设置分区 5 项, id 与 Settings.vue 锚点对应', () => {
    expect(BASIC_SECTIONS.map((s) => s.id)).toEqual(['general', 'security', 'budget', 'shortcuts', 'rewind'])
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

describe('BASIC_ROWS 行级注册表契约 (inc-411)', () => {
  it('20 行, key 唯一, 所属分区都存在于 BASIC_SECTIONS', () => {
    expect(BASIC_ROWS).toHaveLength(20)
    const keys = BASIC_ROWS.map((r) => r.key)
    expect(new Set(keys).size, 'row key 应唯一').toBe(keys.length)
    const secIds = new Set(BASIC_SECTIONS.map((sec) => sec.id))
    for (const r of BASIC_ROWS) {
      expect(secIds.has(r.section), `分区 ${r.section} 不存在`).toBe(true)
    }
  })

  it('所有行级图标都是 runtimeIcons 已注册名', () => {
    for (const r of BASIC_ROWS) {
      expect(r.icon in runtimeIcons, `icon ${r.icon} 未注册`).toBe(true)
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
