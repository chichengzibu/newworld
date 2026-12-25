/**
 * New World - 设置页检索目录 (inc-410)
 *
 * 原命令面板的第四检索域;inc-470 命令面板退役后检索层暂无宿主,模块作为
 * 带单测的纯函数基建保留(设置页若要自建搜索入口可随时接线)。
 * 设计动机(inc-408/410/411): 用户搜「主题」「沙箱」「预算」时期望直达设置页
 * 对应位置,而不是只得到「系统设置」这一个粗粒度入口。Raycast/Linear 的对象
 * 检索同样遵循「入口粒度 = 用户心智粒度」: 搜「模型管理」应直达页签,搜「沙箱」应直达分区。
 *
 * 纪律:
 *   - 纯函数 + 纯数据,无 IO,可单测;fuzzyMatch 自原 palette-sources 内联(inc-470,打分口径不变);
 *   - 图标一律取 runtimeIcons 已注册名(runtime-icon-registry 门禁会扫描字符串字面量);
 *   - 页签键与 useSettingsNavigation.navTabs 对齐(SETTINGS_TAB_KEYS 由导航测试锁定);
 *   - 分区锚点与 Settings.vue 的 settings-sec-* id 一一对应(契约测试钉住)。
 */
/**
 * 模糊匹配打分(inc-470 自原 palette-sources 原样内联 —— 命令面板退役后
 * 设置目录检索是唯一消费者,口径保持: 子串 2 / 字符顺序 1 / 否则 0)。
 */
export function fuzzyMatch(needle: string, haystack: string): number {
  if (!needle) return 1
  const n = needle.toLowerCase()
  const h = haystack.toLowerCase()
  if (h.includes(n)) return 2
  let i = 0
  for (const ch of h) {
    if (ch === n[i]) i++
    if (i === n.length) return 1
  }
  return 0
}

/** 检索项基础形状(原 palette-sources PaletteSourceItem 去掉 kind/refId 的子集,inc-470 内联) */
export interface SettingsSearchItemBase {
  /** 展示用唯一 id(带域前缀,防跨域碰撞) */
  id: string
  title: string
  subtitle: string
  icon: string
  keywords: string[]
  badge?: string
}

export interface SettingsTabEntry {
  /** useSettingsNavigation.navTabs 的 key */
  key: string
  titleKey: string
  title: string
  icon: string
  keywords: string[]
}

export interface SettingsSectionEntry {
  /** Settings.vue 内锚点 id 后缀: settings-sec-<id> */
  id: string
  titleKey: string
  title: string
  icon: string
  keywords: string[]
}

/** 设置页页签键(与 navTabs 顺序一致;契约: 15 项) */
export const SETTINGS_TAB_KEYS: readonly string[] = [
  'basic', 'notifications', 'models', 'mcp', 'git', 'calendar', 'email',
  'webdav', 'github', 'memory', 'insight', 'plugins',
  'officeTemplates', 'data', 'about',
]

/** 设置页签目录(标题与 zh-CN.ts 的 *Tab 文案一致) */
export const SETTINGS_TABS: readonly SettingsTabEntry[] = [
  { key: 'basic', titleKey: 'catalog.tab.basic', title: '基础设置', icon: 'Setting', keywords: ['设置', '通用', 'general', 'settings', 'preferences'] },
  // 【inc-429】通知页签:调度通知三开关(ConfigStore schedule.notify.*)+ 通知语言说明。
  { key: 'notifications', titleKey: 'catalog.tab.notifications', title: '通知', icon: 'Bell', keywords: ['通知', '提醒', '推送', '失败', '到期', '调度', 'notification', 'notify', 'schedule', 'push'] },
  { key: 'models', titleKey: 'catalog.tab.models', title: '模型管理', icon: 'MagicStick', keywords: ['模型', 'llm', 'provider', 'api', '密钥', 'model'] },
  { key: 'mcp', titleKey: 'catalog.tab.mcp', title: 'MCP 配置', icon: 'Connection', keywords: ['mcp', 'server', '工具', '协议'] },
  { key: 'git', titleKey: 'catalog.tab.git', title: 'Git 凭据', icon: 'Key', keywords: ['git', '凭据', 'token', '仓库', 'credentials'] },
  { key: 'calendar', titleKey: 'catalog.tab.calendar', title: '日历订阅', icon: 'Calendar', keywords: ['日历', '订阅', 'ics', 'calendar'] },
  { key: 'email', titleKey: 'catalog.tab.email', title: '邮箱账号', icon: 'Message', keywords: ['邮箱', '邮件', 'imap', 'smtp', 'email'] },
  { key: 'webdav', titleKey: 'catalog.tab.webdav', title: '云盘', icon: 'Cloudy', keywords: ['云盘', 'webdav', 'nextcloud', '存储'] },
  { key: 'github', titleKey: 'catalog.tab.github', title: 'GitHub', icon: 'Files', keywords: ['github', '仓库', 'pr', 'repository'] },
  { key: 'memory', titleKey: 'catalog.tab.memory', title: '记忆管理', icon: 'Memo', keywords: ['记忆', 'hermes', 'recall', 'memory'] },
  { key: 'insight', titleKey: 'catalog.tab.insight', title: '观测看板', icon: 'TrendCharts', keywords: ['观测', '看板', '指标', '监控', 'insight', 'metrics'] },
  { key: 'plugins', titleKey: 'catalog.tab.plugins', title: '插件', icon: 'Tools', keywords: ['插件', '扩展', 'plugins', 'extensions'] },
  { key: 'officeTemplates', titleKey: 'catalog.tab.officeTemplates', title: 'Office 模板', icon: 'Document', keywords: ['office', '模板', 'word', 'excel', 'ppt', 'template'] },
  { key: 'data', titleKey: 'catalog.tab.data', title: '数据备份', icon: 'Box', keywords: ['备份', '恢复', '导出', '导入', 'backup', 'restore'] },
  { key: 'about', titleKey: 'catalog.tab.about', title: '关于', icon: 'InfoFilled', keywords: ['关于', '版本', '许可证', '致谢', 'about', 'version'] },
]

/**
 * 设置导航分组 (纸墨方向 IA · 变体1「分组」): 侧栏按用户心智分簇,
 * 组内顺序即渲染顺序, 键盘上下键遍历同样遵循此顺序(focusSiblingTab)。
 * 契约: 各组 keys 的并集 = SETTINGS_TAB_KEYS(15 项, 不重不漏), 由导航测试锁定。
 * SETTINGS_TAB_KEYS 本身不因 IA 重排 —— 深链/命令面板目录与视觉分组解耦。
 */
export interface SettingsGroupEntry {
  id: string
  titleKey: string
  title: string
  /** 组内页签键(顺序即渲染顺序) */
  keys: readonly string[]
}

export const SETTINGS_GROUPS: readonly SettingsGroupEntry[] = [
  { id: 'general', titleKey: 'catalog.group.general', title: '通用', keys: ['basic', 'notifications', 'about'] },
  { id: 'models', titleKey: 'catalog.group.models', title: '模型与产出', keys: ['models', 'officeTemplates'] },
  { id: 'connect', titleKey: 'catalog.group.connect', title: '连接器', keys: ['git', 'calendar', 'email', 'webdav', 'github'] },
  { id: 'extend', titleKey: 'catalog.group.extend', title: '扩展与安全', keys: ['mcp', 'plugins'] },
  { id: 'data', titleKey: 'catalog.group.data', title: '数据与观测', keys: ['memory', 'insight', 'data'] },
]

/** 基础设置页内分区锚点(与 Settings.vue settings-sec-* id 对应;契约: 5 项) */
export const BASIC_SECTIONS: readonly SettingsSectionEntry[] = [
  { id: 'general', titleKey: 'catalog.section.general', title: '通用设置', icon: 'Setting', keywords: ['主题', '深色', '浅色', '语言', '开机自启', '置顶', '贴边', '令牌', 'theme', 'language', 'general'] },
  { id: 'security', titleKey: 'catalog.section.security', title: '执行安全', icon: 'Lock', keywords: ['沙箱', '审批', '安全', '工作目录', '网络', 'sandbox', 'security', 'approval'] },
  { id: 'budget', titleKey: 'catalog.section.budget', title: '成本预算', icon: 'TrendCharts', keywords: ['成本', '预算', '花费', '限额', 'budget', 'cost'] },
  { id: 'shortcuts', titleKey: 'catalog.section.shortcuts', title: '快捷键设置', icon: 'Operation', keywords: ['快捷键', '热键', '快捷', 'shortcut', 'hotkey', 'ctrl'] },
  // 【inc-430】回退与分叉分区:检查点回退的两项行为设置(撤销窗口 + 二次确认)
  { id: 'rewind', titleKey: 'catalog.section.rewind', title: '回退与分叉', icon: 'Connection', keywords: ['回退', '分叉', '撤销', '检查点', '折叠', 'rewind', 'fork', 'undo', 'checkpoint'] },
]

/** 基础设置行级条目(inc-411): 与 Settings.vue 的 settings-row-* 锚点一一对应(契约测试钉住) */
export interface SettingsRowEntry {
  /** Settings.vue 内锚点 id 后缀: settings-row-<key> */
  key: string
  /** 所属分区 id(BASIC_SECTIONS 之一) —— 深链回退锚点与副标题展示 */
  section: string
  /** 展示标题(zh 回退: 调用方未传 tr 时直接使用) */
  titleKey: string
  title: string
  icon: string
  keywords: string[]
}

/**
 * 基础设置行级索引(inc-411) —— VS Code Settings 搜索「直达具体设置行」粒度的采纳:
 * 搜「开机自启」「沙箱」「预算上限」直接落到那一行并高亮,而不是分区概览。
 * 覆盖基础设置 5 分区全部 20 条静态行;动态状态行(安全模式挂起请求)不索引。
 * 其余页签多为动态数据管理(模型/凭据/记忆),行级索引记入 Backlog。
 */
export const BASIC_ROWS: readonly SettingsRowEntry[] = [
  { key: 'autostart', section: 'general', titleKey: 'catalog.row.autostart', title: '开机自启', icon: 'Lightning', keywords: ['自启', '启动', '登录时', 'autostart', 'launch', '开机'] },
  { key: 'safe-mode', section: 'general', titleKey: 'catalog.row.safe-mode', title: '安全模式', icon: 'Refresh', keywords: ['重启', '恢复模式', '故障排查', 'safe mode', 'relaunch'] },
  { key: 'show-thinking', section: 'general', titleKey: 'catalog.row.show-thinking', title: '显示思维链', icon: 'Memo', keywords: ['思考', '思维链', '推理过程', 'thinking', 'cot'] },
  { key: 'theme', section: 'general', titleKey: 'catalog.row.theme', title: '主题', icon: 'Moon', keywords: ['深色', '浅色', '跟随系统', '外观', 'theme', 'dark', 'light'] },
  { key: 'default-model', section: 'general', titleKey: 'catalog.row.default-model', title: '默认模型', icon: 'MagicStick', keywords: ['模型', 'llm', 'provider', '默认对话模型'] },
  { key: 'language', section: 'general', titleKey: 'catalog.row.language', title: '界面语言', icon: 'Setting', keywords: ['语言', '中文', 'english', 'locale', 'i18n'] },
  { key: 'always-on-top', section: 'general', titleKey: 'catalog.row.always-on-top', title: '窗口置顶', icon: 'Monitor', keywords: ['置顶', '悬浮', '总在最前', 'ontop', 'pin'] },
  { key: 'edge-hide', section: 'general', titleKey: 'catalog.row.edge-hide', title: '贴边隐藏', icon: 'Monitor', keywords: ['贴边', '边缘隐藏', '自动隐藏', 'edge', 'dock'] },
  { key: 'gateway-token', section: 'general', titleKey: 'catalog.row.gateway-token', title: '网关访问令牌', icon: 'Key', keywords: ['令牌', 'token', 'gateway', 'openclaw', '外部接入', '鉴权'] },
  { key: 'sandbox-tier', section: 'security', titleKey: 'catalog.row.sandbox-tier', title: '沙箱档位', icon: 'Lock', keywords: ['沙箱', 'sandbox', '隔离', '档位', '执行安全'] },
  { key: 'auto-review', section: 'security', titleKey: 'catalog.row.auto-review', title: '自动审查低风险操作', icon: 'Filter', keywords: ['审查', '自动放行', '低风险', '审批', 'review'] },
  { key: 'network-attribution', section: 'security', titleKey: 'catalog.row.network-attribution', title: '网络请求记录', icon: 'Connection', keywords: ['网络', '审计', '域名', '记录', 'attribution', '日志'] },
  { key: 'web-fetch-private', section: 'security', titleKey: 'catalog.row.web-fetch-private', title: '允许 web_fetch 访问内网地址', icon: 'Unlock', keywords: ['内网', 'web_fetch', '回环', 'localhost', '私有地址', 'ssrf'] },
  { key: 'workspace-dirs', section: 'security', titleKey: 'catalog.row.workspace-dirs', title: '工作目录', icon: 'Folder', keywords: ['目录', '文件夹', '读写范围', 'workspace', '越界'] },
  { key: 'budget-limit', section: 'budget', titleKey: 'catalog.row.budget-limit', title: '日预算上限（美元）', icon: 'TrendCharts', keywords: ['预算', '上限', '花费', '限额', '成本', 'budget', 'usd', '美元'] },
  { key: 'budget-status', section: 'budget', titleKey: 'catalog.row.budget-status', title: '今日状态', icon: 'TrendCharts', keywords: ['今日', '花费', '用量', '状态', 'budget', '今天花了'] },
  { key: 'global-shortcut', section: 'shortcuts', titleKey: 'catalog.row.global-shortcut', title: '全局唤起快捷键', icon: 'Operation', keywords: ['快捷键', '热键', '唤起', 'shortcut', 'hotkey', 'ctrl'] },
  { key: 'feedback', section: 'shortcuts', titleKey: 'catalog.row.feedback', title: '反馈与帮助', icon: 'EditPen', keywords: ['反馈', '帮助', 'feedback', '建议', '问题上报'] },
  // 【inc-430】回退与分叉两行
  { key: 'rewind-undo-seconds', section: 'rewind', titleKey: 'catalog.row.rewind-undo-seconds', title: '回退撤销窗口', icon: 'Clock', keywords: ['撤销', '窗口', 'undo', '回退时限', '秒'] },
  { key: 'rewind-confirm', section: 'rewind', titleKey: 'catalog.row.rewind-confirm', title: '回退前二次确认', icon: 'Lock', keywords: ['确认', '二次确认', 'confirm', '回退弹窗'] },
]

export interface SettingsSourceItem extends SettingsSearchItemBase {
  kind: 'settings-tab' | 'settings-section'
  /** 深链 query: tab 必填, sec 仅分区项 */
  query: { tab: string; sec?: string }
}

/**
 * 设置域检索项: 页签 + 基础设置分区,按相关性排序,数量帽默认 8。
 * 无 query 时返回空(面板空查询态不预载设置域,与 inc-408 会话/技能组同口径)。
 */
export function buildSettingsItems(opts?: { query?: string; limit?: number; tr?: (key: string, named?: Record<string, unknown>) => string }): SettingsSourceItem[] {
  const query = typeof opts?.query === 'string' ? opts.query.trim() : ''
  if (!query) return []
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 8
  const tr = opts?.tr;

  const scored: Array<{ item: SettingsSourceItem; score: number }> = []

  for (const tab of SETTINGS_TABS) {
    const tabTitle = tr ? tr(tab.titleKey) : tab.title;
    const score = fuzzyMatch(query, tabTitle)
    let best = score
    for (const kw of tab.keywords) best = Math.max(best, fuzzyMatch(query, kw))
    if (best === 0) continue
    scored.push({
      score: best,
      item: {
        id: `settings-tab-${tab.key}`,
        kind: 'settings-tab',
        title: tabTitle,
        subtitle: tr ? tr('catalog.subtitle.tab') : '设置页签',
        icon: tab.icon,
        keywords: ['settings', '设置', tab.key, ...tab.keywords],
        query: { tab: tab.key },
      },
    })
  }

  for (const sec of BASIC_SECTIONS) {
    const secTitle = tr ? tr(sec.titleKey) : sec.title;
    const score = fuzzyMatch(query, secTitle)
    let best = score
    for (const kw of sec.keywords) best = Math.max(best, fuzzyMatch(query, kw))
    if (best === 0) continue
    scored.push({
      score: best,
      item: {
        id: `settings-sec-${sec.id}`,
        kind: 'settings-section',
        title: secTitle,
        subtitle: tr ? tr('catalog.subtitle.section') : '基础设置 · 分区直达',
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

/** 行级检索项(inc-411): query 三参齐全 —— row 主锚点, sec 为行缺失时的回退 */
export interface SettingsRowItem extends SettingsSearchItemBase {
  kind: 'settings-row'
  query: { tab: string; sec: string; row: string }
}

/**
 * 行级检索(inc-411): 打分口径与 buildSettingsItems 完全一致(标题/关键词跨字段取最大分,
 * 相关性降序稳定排序),默认帽 6 —— 行级是精确目标,露出宜少而准。
 * 空查询返回空,与 inc-408/410 同口径。
 */
export function buildSettingsRowItems(opts?: { query?: string; limit?: number; tr?: (key: string, named?: Record<string, unknown>) => string }): SettingsRowItem[] {
  const query = typeof opts?.query === 'string' ? opts.query.trim() : ''
  if (!query) return []
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 6
  const tr = opts?.tr;

  const sectionTitle = new Map(BASIC_SECTIONS.map((sec) => [sec.id, tr ? tr(sec.titleKey) : sec.title]))
  const scored: Array<{ item: SettingsRowItem; score: number }> = []

  for (const row of BASIC_ROWS) {
    const rowTitle = tr ? tr(row.titleKey) : row.title;
    const score = fuzzyMatch(query, rowTitle)
    let best = score
    for (const kw of row.keywords) best = Math.max(best, fuzzyMatch(query, kw))
    if (best === 0) continue
    scored.push({
      score: best,
      item: {
        id: `settings-row-${row.key}`,
        kind: 'settings-row',
        title: rowTitle,
        subtitle: tr ? tr('catalog.subtitle.row', { section: sectionTitle.get(row.section) ?? row.section }) : `基础设置 · ${sectionTitle.get(row.section) ?? row.section}`,
        icon: row.icon,
        keywords: ['settings', '设置', '设置项', row.key, row.section, ...row.keywords],
        query: { tab: 'basic', sec: row.section, row: row.key },
      },
    })
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((sc) => sc.item)
}
