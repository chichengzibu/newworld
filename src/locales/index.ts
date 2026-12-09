/**
 * New World - i18n 国际化入口
 */

import { createI18n } from 'vue-i18n';
import zhCN from './zh-CN';

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type SupportedLocale = typeof SUPPORTED_LOCALES[number];

export const LOCALE_STORAGE_KEY = 'nw:locale';

type LocaleModule = { default?: Record<string, unknown> } | Record<string, unknown>;

function resolveInitialLocale(): SupportedLocale {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored && (SUPPORTED_LOCALES as readonly string[]).includes(stored)) {
      return stored as SupportedLocale;
    }
  } catch {
    // localStorage may not be available in tests
  }
  if (typeof navigator !== 'undefined') {
    const lang = navigator.language?.toLowerCase() ?? '';
    if (lang.startsWith('zh')) return 'zh-CN';
  }
  return 'zh-CN';
}

/**
 * 【CSP 加固】消息形态选择:
 * - 优先用构建期预编译的 AST(见 vite.config.mts precompileI18nPlugin) —
 *   运行时走 JIT 解释路径, 零 new Function, CSP 无需 unsafe-eval
 * - generated/*.ast.json 不存在时(测试环境/预编译失败)回退字符串消息 —
 *   Node 环境无 CSP, 字符串路径天然可用
 * 注意: 中英必须同为 AST 或同为字符串, 混用会让 fallback 语言走 eval。
 */
const astModules = import.meta.glob('./generated/zh-CN.ast.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;

const astZh = astModules['./generated/zh-CN.ast.json'];
const englishLoaders = import.meta.glob('./generated/en-US.ast.json', {
  eager: false,
  import: 'default',
}) as Record<string, () => Promise<LocaleModule>>;

const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: 'zh-CN',
  fallbackLocale: 'en-US',
  messages: {
    'zh-CN': (astZh ?? zhCN) as Record<string, unknown>,
  }
});

let requestedLocale = resolveInitialLocale();
let englishLoad: Promise<void> | null = null;

async function loadEnglishMessages(): Promise<void> {
  if (!englishLoad) {
    englishLoad = (async () => {
      const loader = englishLoaders['./generated/en-US.ast.json'];
      if (!loader) {
        throw new Error('English locale AST is unavailable');
      }
      const loaded = await loader();
      const messages = (
        loaded && typeof loaded === 'object' && 'default' in loaded
          ? loaded.default
          : loaded
      ) as Record<string, unknown> | undefined;
      if (!messages) {
        throw new Error('English locale AST is empty');
      }
      i18n.global.setLocaleMessage('en-US', messages);
    })().catch((error) => {
      englishLoad = null;
      throw error;
    });
  }
  return englishLoad;
}

export async function initializeLocale(): Promise<void> {
  requestedLocale = resolveInitialLocale();
  if (requestedLocale === 'en-US') {
    await loadEnglishMessages();
  }
  i18n.global.locale.value = requestedLocale;
}

export async function setLocale(locale: SupportedLocale): Promise<void> {
  requestedLocale = locale;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore
  }
  if (locale === 'en-US') {
    await loadEnglishMessages();
  }
  if (requestedLocale === locale) {
    i18n.global.locale.value = locale;
  }
}

export default i18n;
