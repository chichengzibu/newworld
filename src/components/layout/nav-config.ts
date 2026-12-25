/**
 * New World — 侧栏信息架构（IA）单一数据源 · v5
 * ═══════════════════════════════════════════════════════════════
 * 【inc-471：对齐已审批原型（.tmp-build-logs/ui-prototype-2026-12-25/）】
 * v4.7/v4.8 的「四层分组」把模型管理这类高频工作对象收进了设置页，
 * 原型审批轮用户要求模型管理回到一级导航。v5 不再按「心智容器」拆层，
 * 而是对齐原型的 60px 图标轨自上而下三段式：
 *
 *   1. 主组 PRIMARY_NAV → rail 常驻五项（对话 / 模型 / 技能 / 定时任务 / 设置）
 *   2. 弹性 spacer      → 主组与次组分离（原型 .rail-spacer，flex:1）
 *   3. 次组 MIDDLE_NAV  → 语音朗读 / 私有仓库（原型 MODULES.slice(5)）
 *   4. 底部主题按钮     → 浅色/深色循环（SideNav 内接线 appStore.toggleTheme）
 *
 * 分隔线退役（原型无分隔线，PRIMARY_DIVIDER_AFTER 随之移除）；
 * BROWSE_NAV 并入 MIDDLE_NAV 后删除（唯一引用方 SideNav 就地清理）。
 * 命令面板 Ctrl+K 仍是全量兜底；设置页内的「配置中心」（SETTINGS_LINKS，
 * IM / 权限 / 账号）保持不变 —— 那是设置页侧栏的入口，与 rail 无关。
 *
 * 【契约】PRODUCTION_ROUTES 必须与 router/index.ts 的生产路由一一对应；
 * PRIMARY_NAV + MIDDLE_NAV + SETTINGS_LINKS 加起来必须恰好覆盖它、且无重复
 * （/settings 由主组承载）。由 tests/unit/nav-ia.test.ts 锁定。
 */
import type { Component } from 'vue'
import {
  ChatDotRound, Cpu, Box, Calendar, Setting, ChatLineRound,
  Microphone,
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
  '/voice',
  '/clawhub',
  '/permissions',
  '/settings/im-accounts',
  '/settings',
] as const

/** 主组：rail 常驻五项，第一项对话。数量与顺序由契约锁定（inc-471）。 */
export const PRIMARY_NAV: PrimaryNavItem[] = [
  { path: '/chat', titleKey: 'nav.chat', icon: ChatDotRound },
  { path: '/models', titleKey: 'nav.models', icon: Cpu },
  { path: '/skills', titleKey: 'nav.skills', icon: Box },
  { path: '/schedule', titleKey: 'nav.schedule', icon: Calendar, badge: 'scheduleFail' },
  { path: SETTINGS_PATH, titleKey: 'nav.settings', icon: Setting },
]

/**
 * 输入能力 —— ChatInput 工具条的语音入口。
 * 【inc-471】/voice 同时上 rail 次组（MIDDLE_NAV）；本导出保留供工具条
 * 使用（ChatInput.vue 引用），但不计入 ALL_NAV_PATHS 覆盖清单 ——
 * /voice 的可达性由 MIDDLE_NAV 承载，避免重复计数。
 */
export const INPUT_TOOLS: NavLinkItem[] = [
  { path: '/voice', titleKey: 'nav.voice', descKey: 'nav.descVoice', icon: Microphone },
]

/**
 * 配置容器 —— 设置页左侧「配置中心」的入口（Settings.vue / useSettingsNavigation
 * 消费），与 rail 无关。模型管理不在这里重复（它是设置页内建 tab，且 v5 起
 * 主入口在 rail 主组）。
 */
export const SETTINGS_LINKS: NavLinkItem[] = [
  { path: '/im-management', titleKey: 'nav.imManagement', descKey: 'nav.descImManagement', icon: ChatLineRound },
  { path: '/permissions', titleKey: 'nav.permissions', descKey: 'nav.descPermissions', icon: Lock },
  { path: '/settings/im-accounts', titleKey: 'nav.imAccounts', descKey: 'nav.descImAccounts', icon: User },
]

/**
 * 由设置页内嵌 tab 承载、不在配置中心重复列出的路由。
 * 【inc-471】/models 已上 rail 主组（PRIMARY_NAV），可达性由主组承载，
 * 从本清单移除以免 ALL_NAV_PATHS 重复计数。设置页的「模型管理」tab 由
 * settingsCatalog 的 SETTINGS_TAB_KEYS 独立维护，与本常量解耦。
 * 仍保留导出与 ALL_NAV_PATHS 计入位，供未来内嵌入口使用。
 */
export const SETTINGS_EMBEDDED_PATHS: string[] = []

/** 次组：rail 底部的内容/能力入口（原型 MODULES.slice(5)：语音朗读 + 私有仓库） */
export const MIDDLE_NAV: NavLinkItem[] = [
  { path: '/voice', titleKey: 'nav.voice', descKey: 'nav.descVoice', icon: Microphone },
  { path: '/clawhub', titleKey: 'nav.clawhub', descKey: 'nav.descClawhub', icon: Goods },
]

/** 完整可达清单（契约单测直接比对 PRODUCTION_ROUTES）。
 *  /settings 由 PRIMARY_NAV 第五项承载；INPUT_TOOLS 不计入（见其注释）。 */
export const ALL_NAV_PATHS: string[] = [
  ...PRIMARY_NAV.map((i) => i.path),
  ...MIDDLE_NAV.map((i) => i.path),
  ...SETTINGS_LINKS.map((i) => i.path),
  ...SETTINGS_EMBEDDED_PATHS,
]
