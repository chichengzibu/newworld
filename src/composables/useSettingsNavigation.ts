/**
 * New World - 设置导航簇(自 Settings.vue 抽出)
 *
 * activeTab(初始值受 initialConfigPath 深链约束,仅采纳 SETTINGS_LINKS 内的路径)/
 * 侧栏 navTabs(15 项,models/mcp 计数经注入 t 与 modelsStore/mcpServers 动态生成)/
 * 配置中心内嵌面板映射(CONFIG_PAGE_COMPONENTS markRaw)/ embeddedConfigPath 与
 * embeddedConfigComponent / selectConfig(页内切换 + router.replace 保持深链与 e2e
 * waitForURL 成立)/ 路由变化同步选中态 watch / focusSiblingTab(上下键焦点切换)。
 * 防御式取路由口径保留:单测/嵌入场景可能没有安装 vue-router(注入为 undefined),
 * 不能让 route.path 访问直接崩掉整个设置页。
 * modelsStore 经 useModelsStore() 在 composable 内获取(与 Settings.vue 同一 Pinia 单例);
 * mcpServers 经 options 注入(与 Settings.vue 的 useMcpServers 同一 ref 实例,
 * 不可在内部二次调用 —— 每次调用产生独立 ref,会导致计数失真);
 * 行为与口径与抽出源完全一致;模板绑定名保持原样。
 */
import { computed, markRaw, nextTick, ref, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { SETTINGS_LINKS } from '@/components/layout/nav-config';
import { SETTINGS_GROUPS, SETTINGS_TAB_KEYS } from '@/utils/settingsCatalog';
import { useModelsStore } from '@/stores/models';
import ImManagement from '@/views/ImManagement.vue';
import Permissions from '@/views/Permissions.vue';
import ImAccounts from '@/views/ImAccounts.vue';

export interface UseSettingsNavigationOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
  /** MCP server 列表 ref(与 Settings.vue 的 useMcpServers 同一实例)。 */
  mcpServers: Ref<any[]>;
  /** 路由深链传入的初始配置路径(v4.9 内嵌面板契约)。 */
  initialConfigPath?: string;
}

export function useSettingsNavigation(options: UseSettingsNavigationOptions) {
  const { t, mcpServers, initialConfigPath } = options;
  const modelsStore = useModelsStore();

  // 防御式取路由：单测/嵌入场景可能没有安装 vue-router（注入为 undefined），
  // 这里不能让 route.path 访问直接崩掉整个设置页。
  const route = useRoute() as ReturnType<typeof useRoute> | undefined;
  const router = useRouter() as ReturnType<typeof useRouter> | undefined;

  // 配置中心四条路由直达时，初始选中对应配置项；否则从基础设置开始
    // inc-410: 命令面板 ?tab=<key> 深链(防御式取 query: 单测替身 route 可能无 query)
  const queryTabRaw = (route as { query?: Record<string, unknown> } | undefined)?.query?.tab;
  const queryTab = typeof queryTabRaw === 'string' ? queryTabRaw : '';

  const activeTab = ref(
    initialConfigPath && SETTINGS_LINKS.some((l) => l.path === initialConfigPath)
      ? initialConfigPath
      : queryTab && SETTINGS_TAB_KEYS.includes(queryTab)
        ? queryTab
        : 'basic',
  );

  /** 配置中心路由 → 内嵌组件映射（markRaw 防止被响应式代理） */
  const CONFIG_PAGE_COMPONENTS: Record<string, ReturnType<typeof markRaw>> = {
    '/im-management': markRaw(ImManagement),
    '/permissions': markRaw(Permissions),
    '/settings/im-accounts': markRaw(ImAccounts),
  };

  /** 当前选中的配置中心路径；非配置项时为 null */
  const embeddedConfigPath = computed(() =>
    SETTINGS_LINKS.some((l) => l.path === activeTab.value) ? activeTab.value : null,
  );
  const embeddedConfigComponent = computed(() =>
    embeddedConfigPath.value ? CONFIG_PAGE_COMPONENTS[embeddedConfigPath.value] : null,
  );

  /**
   * 点击配置中心入口：在设置页内切换（不整页跳转）。
   * 同时把 hash 换成目标路径，保证深链可分享、既有 e2e 的 waitForURL 仍成立。
   */
  function selectConfig(path: string): void {
    activeTab.value = path;
    if (route && router && route.path !== path) void router.replace(path);
  }

  // 路由变化时同步选中态：回到 /settings 显示基础设置；进入配置路由则选中对应项。
  // （同一组件实例被复用时 watch 生效，避免「从 /permissions 点侧栏设置仍停在权限页」）
  watch(
    () => route?.path,
    (p) => {
      if (p === '/settings') {
        activeTab.value = 'basic';
      } else if (p && SETTINGS_LINKS.some((l) => l.path === p)) {
        activeTab.value = p;
      }
    },
  );
  // inc-410: 已在设置页时面板 push /settings?tab=<key> 属应用内导航(同路径不同 query),
  // path watch 不触发 —— 单独 watch query 同步选中态;非法键忽略(fail-open)。
  watch(
    () => (route as { query?: Record<string, unknown> } | undefined)?.query?.tab,
    (tab) => {
      if (typeof tab === 'string' && SETTINGS_TAB_KEYS.includes(tab)) {
        activeTab.value = tab;
      }
    },
  );

  const navTabs = computed(() => [
    { key: 'basic', label: t('settings.basicTab'), icon: 'Setting' },
    // 【inc-429】通知页签:调度通知三开关面板(settings-panel-notifications)。
    // inc-435: 「新」徽章对齐已批准效果图(赤陶软底小标签), 文案走 i18n。
    { key: 'notifications', label: t('settings.notificationsTab'), icon: 'Bell', badge: t('settings.navBadgeNew') },
    {
      key: 'models',
      label: t('settings.modelsTab'),
      icon: 'MagicStick',
      count: modelsStore.providers.length > 0
        ? `${modelsStore.enabledCount}/${modelsStore.totalCount}`
        : ''
    },
    {
      key: 'mcp',
      label: t('settings.mcpTab'),
      icon: 'Connection',
      count: mcpServers.value.length > 0 ? String(mcpServers.value.length) : ''
    },
    { key: 'git', label: t('settings.gitTab'), icon: 'Key' },
    { key: 'calendar', label: t('settings.calendarTab'), icon: 'Calendar' },
    { key: 'email', label: t('settings.emailTab'), icon: 'Message' },
    { key: 'webdav', label: t('settings.webdavTab'), icon: 'Cloudy' },
    { key: 'github', label: t('settings.githubTab'), icon: 'Files' },
    { key: 'memory', label: t('settings.memoryTab'), icon: 'Memo' },
    { key: 'insight', label: t('settings.insightTab'), icon: 'TrendCharts' },
    { key: 'plugins', label: t('settings.pluginsTab'), icon: 'Tools' },
    { key: 'officeTemplates', label: t('settings.officeTemplatesTab'), icon: 'Document' },
    { key: 'data', label: t('settings.dataTab'), icon: 'Box' },
    { key: 'about', label: t('settings.aboutTab'), icon: 'InfoFilled' }
  ]);

  /**
   * 分组导航 (纸墨方向 IA · 变体1「分组」): 把 navTabs 按 SETTINGS_GROUPS 分簇。
   * 标签/图标/计数全部复用 navTabs 的既有生成逻辑(t 文案 + 动态计数),
   * 分组只决定「渲染顺序与归属」, 不新增任何状态 —— navTabs 仍是单一数据源。
   * 组内某键在 navTabs 缺失时静默跳过(fail-open, 与深链非法键同口径)。
   */
  const navGroups = computed(() =>
    SETTINGS_GROUPS.map(group => ({
      id: group.id,
      title: t(group.titleKey),
      tabs: group.keys
        .map(key => navTabs.value.find(tab => tab.key === key))
        .filter((tab): tab is NonNullable<typeof tab> => Boolean(tab)),
    }))
  );

  function focusSiblingTab(direction: -1 | 1): void {
    // 纸墨方向 IA: 键盘上下键按「分组视觉顺序」遍历(与侧栏渲染一致),
    // 而不是 navTabs 的声明顺序 —— 用户看到什么顺序, 键盘就走什么顺序。
    const keys = navGroups.value.flatMap(group => group.tabs.map(tab => tab.key));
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
    navGroups,
    embeddedConfigPath,
    embeddedConfigComponent,
    selectConfig,
    focusSiblingTab,
  };
}
