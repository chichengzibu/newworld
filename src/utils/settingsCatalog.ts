/**
 * New World - 设置页检索目录 (inc-410)
 *
 * 命令面板 v2 的第四检索域: 设置页签 + 基础设置分区。
 * 设计动机: inc-408 把会话/技能纳入面板检索后,「搜设置项」成为最高频缺口 ——
 * 用户搜「主题」「沙箱」「预算」时期望直达设置页对应位置,而不是只得到
 * 「系统设置」这一个粗粒度入口。Raycast/Linear 的对象检索同样遵循
 * 「入口粒度 = 用户心智粒度」: 搜「模型管理」应直达页签,搜「沙箱」应直达分区。
 *
 * 纪律:
 *   - 纯函数 + 纯数据,无 IO,可单测;fuzzyMatch 复用 palette-sources(打分口径统一);
 *   - 图标一律取 runtimeIcons 已注册名(runtime-icon-registry 门禁会扫描字符串字面量);
 *   - 页签键与 useSettingsNavigation.navTabs 对齐(SETTINGS_TAB_KEYS 由导航测试锁定);
 *   - 分区锚点与 Settings.vue 的 settings-sec-* id 一一对应(契约测试钉住)。
 */
import { fuzzyMatch, type PaletteSourceItem } from '@/components/common/palette-sources'

export interface SettingsTabEntry {
  /** useSettingsNavigation.navTabs 的 key */
  key: string
  title: string
  icon: string
  keywords: string[]
}

export interface SettingsSectionEntry {
  /** Settings.vue 内锚点 id 后缀: settings-sec-<id> */
  id: string
  title: string
  icon: string
  keywords: string[]
}

/** 设置页页签键(与 navTabs 顺序一致;契约: 14 项) */
export const SETTINGS_TAB_KEYS: readonly string[] = [
  'basic', 'models', 'mcp', 'git', 'calendar', 'email',
  'webdav', 'github', 'memory', 'insight', 'plugins',
  'officeTemplates', 'data', 'about',
]

/** 设置页签目录(标题与 zh-CN.ts 的 *Tab 文案一致) */
export const SETTINGS_TABS: readonly SettingsTabEntry[] = [
  { key: 'basic', title: '基础设置', icon: 'Setting', keywords: ['设置', '通用', 'general', 'settings', 'preferences'] },
  { key: 'models', title: '模型管理', icon: 'MagicStick', keywords: ['模型', 'llm', 'provider', 'api', '密钥', 'model'] },
  { key: 'mcp', title: 'MCP 配置', icon: 'Connection', keywords: ['mcp', 'server', '工具', '协议'] },
  { key: 'git', title: 'Git 凭据', icon: 'Key', keywords: ['git', '凭据', 'token', '仓库', 'credentials'] },
  { key: 'calendar', title: '日历订阅', icon: 'Calendar', keywords: ['日历', '订阅', 'ics', 'calendar'] },
  { key: 'email', title: '邮箱账号', icon: 'Message', keywords: ['邮箱', '邮件', 'imap', 'smtp', 'email'] },
  { key: 'webdav', title: '云盘', icon: 'Cloudy', keywords: ['云盘', 'webdav', 'nextcloud', '存储'] },
  { key: 'github', title: 'GitHub', icon: 'Files', keywords: ['github', '仓库', 'pr', 'repository'] },
  { key: 'memory', title: '记忆管理', icon: 'Memo', keywords: ['记忆', 'hermes', 'recall', 'memory'] },
  { key: 'insight', title: '观测看板', icon: 'TrendCharts', keywords: ['观测', '看板', '指标', '监控', 'insight', 'metrics'] },
  { key: 'plugins', title: '插件', icon: 'Tools', keywords: ['插件', '扩展', 'plugins', 'extensions'] },
  { key: 'officeTemplates', title: 'Office 模板', icon: 'Document', keywords: ['office', '模板', 'word', 'excel', 'ppt', 'template'] },
  { key: 'data', title: '数据备份', icon: 'Box', keywords: ['备份', '恢复', '导出', '导入', 'backup', 'restore'] },
  { key: 'about', title: '关于', icon: 'InfoFilled', keywords: ['关于', '版本', '许可证', '致谢', 'about', 'version'] },
]

/** 基础设置页内分区锚点(与 Settings.vue settings-sec-* id 对应;契约: 4 项) */
export const BASIC_SECTIONS: readonly SettingsSectionEntry[] = [
  { id: 'general', title: '通用设置', icon: 'Setting', keywords: ['主题', '深色', '浅色', '语言', '开机自启', '置顶', '贴边', '令牌', 'theme', 'language', 'general'] },
  { id: 'security', title: '执行安全', icon: 'Lock', keywords: ['沙箱', '审批', '安全', '工作目录', '网络', 'sandbox', 'security', 'approval'] },
  { id: 'budget', title: '成本预算', icon: 'TrendCharts', keywords: ['成本', '预算', '花费', '限额', 'budget', 'cost'] },
  { id: 'shortcuts', title: '快捷键设置', icon: 'Operation', keywords: ['快捷键', '热键', '快捷', 'shortcut', 'hotkey', 'ctrl'] },
]

export interface SettingsSourceItem extends Omit<PaletteSourceItem, 'kind' | 'refId'> {
  kind: 'settings-tab' | 'settings-section'
  /** 深链 query: tab 必填, sec 仅分区项 */
  query: { tab: string; sec?: string }
}

/**
 * 设置域检索项: 页签 + 基础设置分区,按相关性排序,数量帽默认 8。
 * 无 query 时返回空(面板空查询态不预载设置域,与 inc-408 会话/技能组同口径)。
 */
export function buildSettingsItems(opts?: { query?: string; limit?: number }): SettingsSourceItem[] {
  const query = typeof opts?.query === 'string' ? opts.query.trim() : ''
  if (!query) return []
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 8

  const scored: Array<{ item: SettingsSourceItem; score: number }> = []

  for (const tab of SETTINGS_TABS) {
    const score = fuzzyMatch(query, tab.title)
    let best = score
    for (const kw of tab.keywords) best = Math.max(best, fuzzyMatch(query, kw))
    if (best === 0) continue
    scored.push({
      score: best,
      item: {
        id: `settings-tab-${tab.key}`,
        kind: 'settings-tab',
        title: tab.title,
        subtitle: '设置页签',
        icon: tab.icon,
        keywords: ['settings', '设置', tab.key, ...tab.keywords],
        query: { tab: tab.key },
      },
    })
  }

  for (const sec of BASIC_SECTIONS) {
    const score = fuzzyMatch(query, sec.title)
    let best = score
    for (const kw of sec.keywords) best = Math.max(best, fuzzyMatch(query, kw))
    if (best === 0) continue
    scored.push({
      score: best,
      item: {
        id: `settings-sec-${sec.id}`,
        kind: 'settings-section',
        title: sec.title,
        subtitle: '基础设置 · 分区直达',
        icon: sec.icon,
        keywords: ['settings', '设置', '基础设置', sec.id, ...sec.keywords],
        query: { tab: 'basic', sec: sec.id },
      },
    })
  }

  // 相关性降序;Array.sort 稳定 —— 同分保持目录序(页签在前,分区在后)
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((s) => s.item)
}
