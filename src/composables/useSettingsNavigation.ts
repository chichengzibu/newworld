/**
 * New World - 设置导航簇(自 Settings.vue 抽出)
 *
 * inc-474 IA 精简(v6): 侧栏从「分组 + 配置中心内嵌」收敛为 8 个平铺条目
 * (basic / notifications / ext / conn / data / im / perm / about)。
 * activeTab(初始值受 initialConfigPath 深链与 ?tab= 归一化约束)/
 * 侧栏 navTabs(ext 携带 MCP 计数)/ selectEntry(平铺条目点击: im→/im-management,
 * perm→/permissions, 其余→/settings?tab=<key>, 页内切换 + router.replace 保持深链与
 * e2e waitForURL 成立)/ 路由变化同步选中态 watch / focusSiblingTab(上下键焦点切换)。
 * 防御式取路由口径保留:单测/嵌入场景可能没有安装 vue-router(注入为 undefined),
 * 不能让 route.path 访问直接崩掉整个设置页。
 * mcpServers 经 options 注入(与 Settings.vue 的 useMcpServers 同一 ref 实例,
 * 不可在内部二次调用 —— 每次调用产生独立 ref,会导致计数失真)。
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { SETTINGS_TAB_KEYS } from '@/utils/settingsCatalog';

export interface UseSettingsNavigationOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
  /** MCP server 列表 ref(与 Settings.vue 的 useMcpServers 同一实例)。 */
  mcpServers: Ref<any[]>;
  /** 路由深链传入的初始配置路径(v4.9 内嵌面板契约)。 */
  initialConfigPath?: string;
}

/**
 * 深链归一化(inc-474): 旧页签键 → 新平铺键。合并后的页签承接原深链,
 * 使历史 ?tab=mcp / ?tab=git 等链接仍落到对应新条目(fail-open: 未知键忽略)。
 */
const LEGACY_TAB_MAP: Record<string, string> = {
  models: 'basic',
  mcp: 'ext',
  plugins: 'ext',
  officeTemplates: 'ext',
  git: 'conn',
  calendar: 'conn',
  email: 'conn',
  webdav: 'conn',
  github: 'conn',
  memory: 'data',
  insight: 'data',
};

/** 配置中心三条路由 → 平铺页签键(路由同步与深链初始化共用)。 */
const CONFIG_PATH_TAB: Record<string, string> = {
  '/im-management': 'im',
  '/permissions': 'perm',
  '/settings/im-accounts': 'im',
};

function normalizeTab(raw: string): string | null {
  if (SETTINGS_TAB_KEYS.includes(raw)) return raw;
  return LEGACY_TAB_MAP[raw] ?? null;
}

export function useSettingsNavigation(options: UseSettingsNavigationOptions) {
  const { t, mcpServers, initialConfigPath } = options;

  // 防御式取路由：单测/嵌入场景可能没有安装 vue-router（注入为 undefined），
  // 这里不能让 route.path 访问直接崩掉整个设置页。
  const route = useRoute() as ReturnType<typeof useRoute> | undefined;
  const router = useRouter() as ReturnType<typeof useRouter> | undefined;

  // inc-410: 命令面板 ?tab=<key> 深链(防御式取 query: 单测替身 route 可能无 query)
  const queryTabRaw = (route as { query?: Record<string, unknown> } | undefined)?.query?.tab;
  const queryTab = typeof queryTabRaw === 'string' ? queryTabRaw : '';

  // 初始选中:配置中心深链优先,其次 ?tab=(归一化),最后基础设置。
  function resolveInitialTab(): string {
    if (initialConfigPath && CONFIG_PATH_TAB[initialConfigPath]) return CONFIG_PATH_TAB[initialConfigPath];
    if (queryTab) {
      const normalized = normalizeTab(queryTab);
      if (normalized) return normalized;
    }
    return 'basic';
  }

  const activeTab = ref(resolveInitialTab());

  /**
   * 点击平铺条目:im/perm 走专属配置路由(深链可分享、e2e waitForURL 成立),
   * 其余页签在 /settings 内以 ?tab=<key> 切换。页内切换不整页跳转。
   */
  function selectEntry(key: string): void {
    activeTab.value = key;
    if (!route || !router) return;
    if (key === 'im') {
      if (route.path !== '/im-management') void router.replace('/im-management');
      return;
    }
    if (key === 'perm') {
      if (route.path !== '/permissions') void router.replace('/permissions');
      return;
    }
    const currentTab = typeof (route as { query?: Record<string, unknown> }).query?.tab === 'string'
      ? (route as { query?: Record<string, string> }).query?.tab
      : '';
    if (route.path !== '/settings' || currentTab !== key) {
      void router.replace(`/settings?tab=${key}`);
    }
  }

  // 路由变化时同步选中态：配置路由映射对应平铺条目;/settings 读 ?tab=(归一化),
  // 缺省/非法回基础设置;其余路径不动。
  watch(
    () => route?.path,
    (p) => {
      if (p === '/im-management' || p === '/settings/im-accounts') {
        activeTab.value = 'im';
        return;
      }
      if (p === '/permissions') {
        activeTab.value = 'perm';
        return;
      }
      if (p === '/settings') {
        const raw = (route as { query?: Record<string, unknown> } | undefined)?.query?.tab;
        const tab = typeof raw === 'string' ? normalizeTab(raw) : null;
        activeTab.value = tab ?? 'basic';
      }
    },
  );
  // 已在设置页时 ?tab=<key> 属应用内导航(同路径不同 query),path watch 不触发 ——
  // 单独 watch query 同步选中态;旧键归一化,非法键忽略(fail-open)。
  watch(
    () => (route as { query?: Record<string, unknown> } | undefined)?.query?.tab,
    (tab) => {
      if (typeof tab !== 'string') return;
      const normalized = normalizeTab(tab);
      if (normalized) activeTab.value = normalized;
    },
  );

  const navTabs = computed(() => [
    { key: 'basic', label: t('settings.basicTab'), icon: 'Setting' },
    // 【inc-429】通知页签:调度通知三开关面板(settings-panel-notifications)。
    // inc-435: 「新」徽章对齐已批准效果图(赤陶软底小标签), 文案走 i18n。
    { key: 'notifications', label: t('settings.notificationsTab'), icon: 'Bell', badge: t('settings.navBadgeNew') },
    // 【inc-474】扩展 = 插件 + MCP + Office 模板 + Hooks;计数沿用 MCP server 数。
    {
      key: 'ext',
      label: t('settings.extTab'),
      icon: 'Tools',
      count: mcpServers.value.length > 0 ? String(mcpServers.value.length) : ''
    },
    { key: 'conn', label: t('settings.connTab'), icon: 'Connection' },
    { key: 'data', label: t('settings.dataTab'), icon: 'Box' },
    { key: 'im', label: t('settings.imTab'), icon: 'ChatLineRound' },
    { key: 'perm', label: t('settings.permTab'), icon: 'Lock' },
    { key: 'about', label: t('settings.aboutTab'), icon: 'InfoFilled' }
  ]);

  function focusSiblingTab(direction: -1 | 1): void {
    // inc-474: 侧栏平铺,键盘上下键按 navTabs 声明顺序遍历(与渲染一致)。
    const keys = navTabs.value.map((tab) => tab.key);
    const idx = keys.indexOf(activeTab.value);
    if (idx < 0) return;
    const nextIdx = (idx + direction + keys.length) % keys.length;
    activeTab.value = keys[nextIdx];
    nextTick(() => {
      const el = document.getElementById(`settings-tab-${keys[nextIdx]}`) as HTMLButtonElement | null;
      el?.focus();
    });
  }

  return {
    activeTab,
    navTabs,
    selectEntry,
    focusSiblingTab,
  };
}
