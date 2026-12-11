/**
 * New World - 外观设置簇(自 Settings.vue 抽出)
 *
 * 主题:当前选择(初始化自 appStore.themeMode)/ 选项列表(i18n 文案)/
 * 切换(appStore.setTheme + 成功提示);语言:当前选择(初始化自 localStorage
 * 'nw:locale',缺省 zh-CN)/ 选项列表 / 切换(先更新 ref 再 await setLocale);
 * 显示思维链(inc-169):appStore.showThinking 只读镜像(与 Chat.vue ThinkingBlock
 * 渲染门共享同一 store 态)/ 切换(appStore.setShowThinking 持久化成功才生效,失败显式提示)。
 * appStore 经 useAppStore() 在 composable 内获取(与 Settings.vue 同一 Pinia 单例;
 * Settings.vue 模板直接消费的 appStore.version 仍留在视图);
 * 行为与口径与抽出源完全一致;模板绑定名保持原样。
 */
import { ref, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useAppStore } from '@/stores/app';
import { setLocale, type SupportedLocale } from '@/locales';

export interface UseAppearanceSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useAppearanceSettings(options: UseAppearanceSettingsOptions) {
  const { t } = options;
  const appStore = useAppStore();

  const selectedTheme = ref<'light' | 'dark' | 'system'>(appStore.themeMode);

  const themeOptions = [
    { value: 'light' as const, label: t('settings.themeLight') },
    { value: 'dark' as const, label: t('settings.themeDark') },
    { value: 'system' as const, label: t('settings.themeSystem') }
  ];

  const languageOptions = [
    { value: 'zh-CN' as const, label: '中文' },
    { value: 'en-US' as const, label: 'English' }
  ];

  const currentLocale = ref<SupportedLocale>(
    (typeof localStorage !== 'undefined' && (localStorage.getItem('nw:locale') as SupportedLocale)) || 'zh-CN'
  );

  // 显示思维链(inc-169):只读镜像 appStore 共享态(Chat.vue ThinkingBlock 渲染门同源)
  const showThinking = computed(() => appStore.showThinking);

  const handleThemeChange = (themeKey: 'light' | 'dark' | 'system'): void => {
    appStore.setTheme(themeKey);
    ElMessage.success(t('settings.themeChanged'));
  };

  async function handleLanguageChange(locale: SupportedLocale): Promise<void> {
    currentLocale.value = locale;
    await setLocale(locale);
  }

  /** 切换显示思维链;持久化成功才生效(不乐观翻转),失败显式提示 */
  async function handleShowThinkingChange(next: boolean): Promise<void> {
    const ok = await appStore.setShowThinking(next);
    if (!ok) {
      ElMessage.error(t('settings.showThinkingFailed'));
    }
  }

  return {
    selectedTheme,
    themeOptions,
    languageOptions,
    currentLocale,
    showThinking,
    handleThemeChange,
    handleLanguageChange,
    handleShowThinkingChange,
  };
}
