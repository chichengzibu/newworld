/**
 * New World — 侧栏信息架构（IA）单一数据源 · v4.7
 * ═══════════════════════════════════════════════════════════════
 * 【v4.7 第二轮优化：从「形式收敛」到「语义重组」】
 * v4.6 只是把 7 个平级图标减到 5 个 + 一个「更多」抽屉，但抽屉里混装了
 * 输入能力（搜索/语音）、配置管理（权限/远程控制/IM 账号）和内容浏览，
 * 且 rail 上仍是「模型管理 / IM 管理」这类配置页占一级导航 —— 与
 * Claude（按内容对象分组）/ VS Code（按工作对象分组）的心智相反。
 *
 * 现在按用户心智分四层，**不删任何路由**：
 *
 *   1. 工作对象  PRIMARY_NAV   → rail 常驻（对话 / 技能 / 定时任务）
 *   2. 输入能力  INPUT_TOOLS   → ChatInput 工具条（搜索 / 语音）
 *   3. 配置容器  SETTINGS_*    → 设置页内的配置导航（模型 / IM / 权限 / 账号）
 *   4. 内容浏览  BROWSE_NAV    → rail 常驻（私有技能仓库）
 *
 * 命令面板 Ctrl+K 仍是全量兜底。设置入口留在 rail 底部（a.nav-icon），
 * 既满足「配置容器」的入口语义，又兼容大量既有 e2e 选择器。
 *
 * 【v4.8 验收反馈：「更多」抽屉退役】抽屉里只剩一个同质浏览项时，抽屉
 * 本身就是噪音。浏览项直接上 rail，与底部设置入口上下分列；不再保留
 * 单项抽屉机制（MoreFilled 触发器 / 弹出面板一并移除）。
 *
 * 【契约】PRODUCTION_ROUTES 必须与 router/index.ts 的生产路由一一对应；
 * 四层路径加起来必须恰好覆盖它、且无重复。由 tests/unit/nav-ia.test.ts 锁定。
 */
import type { Component } from 'vue'
import {
  ChatDotRound, Box, Calendar, ChatLineRound,
  Search, Microphone,
  Goods, Lock, User,
} from '@element-plus/icons-vue'

export interface PrimaryNavItem {
  path: string
  titleKey: string
  icon: Component
  /**
   * 【inc-429】可选角标类型。目前仅 'scheduleFail'(定时任务近 24h 失败计数,与顶部
   * 横幅同源);由 SideNav 读 scheduleNotifications store 渲染,无计数时不显示。
   */
  badge?: 'scheduleFail'
}

export interface NavLinkItem {
  path: string
  titleKey: string
  descKey: string
  icon: Component
}

export const SETTINGS_PATH = '/settings'

/** 生产构建中全部可达页面（与 router/index.ts 对齐，devOnly 与重定向不计入） */
export const PRODUCTION_ROUTES = [
  '/chat',
  '/models',
  '/skills',
  '/schedule',
  '/im-management',
  '/search',
  '/voice',
  '/clawhub',
  '/permissions',
  '/settings/im-accounts',
  '/settings',
] as const

/** 第 1 层：工作对象 —— rail 常驻。数量由契约锁定为 3。 */
export const PRIMARY_NAV: PrimaryNavItem[] = [
  { path: '/chat', titleKey: 'nav.chat', icon: ChatDotRound },
  { path: '/skills', titleKey: 'nav.skills', icon: Box },
  { path: '/schedule', titleKey: 'nav.schedule', icon: Calendar, badge: 'scheduleFail' },
]

/** 「对话」是主入口，与「技能 / 定时任务」之间渲染一条细分隔线 */
export const PRIMARY_DIVIDER_AFTER = 1

/** 第 2 层：输入能力 —— 属于「我怎么输入」，下沉到 ChatInput 工具条 */
export const INPUT_TOOLS: NavLinkItem[] = [
  { path: '/search', titleKey: 'nav.search', descKey: 'nav.descSearch', icon: Search },
  { path: '/voice', titleKey: 'nav.voice', descKey: 'nav.descVoice', icon: Microphone },
]

/**
 * 第 3 层：配置容器 —— 从 rail / 更多里收编回设置页，不再散落三处。
 *
 * 【去重】模型管理原本既在设置页 navTabs(内嵌面板，有完整 CRUD)，又在本配置中心
 * 列了一次 → 设置页左侧出现两个「模型管理」。模型管理是设置页内建 tab，不在这里
 * 重复；配置中心只收纳 navTabs 里确实没有的配置入口。见 SETTINGS_EMBEDDED_PATHS。
 */
export const SETTINGS_LINKS: NavLinkItem[] = [
  { path: '/im-management', titleKey: 'nav.imManagement', descKey: 'nav.descImManagement', icon: ChatLineRound },
  { path: '/permissions', titleKey: 'nav.permissions', descKey: 'nav.descPermissions', icon: Lock },
  { path: '/settings/im-accounts', titleKey: 'nav.imAccounts', descKey: 'nav.descImAccounts', icon: User },
]

/**
 * 由设置页内嵌 tab 承载、不在配置中心重复列出的路由。
 * 仍计入 ALL_NAV_PATHS(路由可达契约)，但入口在 Settings.vue 的 navTabs 里。
 */
export const SETTINGS_EMBEDDED_PATHS: string[] = ['/models']

/** 第 4 层：内容浏览 —— v4.8：单项抽屉退役，浏览项直接上 rail */
export const BROWSE_NAV: NavLinkItem[] = [
  { path: '/clawhub', titleKey: 'nav.clawhub', descKey: 'nav.descClawhub', icon: Goods },
]

/** 四层合起来的完整可达清单（契约单测直接比对 PRODUCTION_ROUTES） */
export const ALL_NAV_PATHS: string[] = [
  ...PRIMARY_NAV.map((i) => i.path),
  ...INPUT_TOOLS.map((i) => i.path),
  ...SETTINGS_LINKS.map((i) => i.path),
  ...SETTINGS_EMBEDDED_PATHS,
  SETTINGS_PATH,
  ...BROWSE_NAV.map((i) => i.path),
]
