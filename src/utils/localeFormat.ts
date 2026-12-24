/**
 * New World - 语言感知的格式化助手 (inc-445B)
 *
 * 把此前硬编码中文的分隔符与日期格式收敛为跟随当前界面语言:
 * - 列举/ clauses 分隔符: 中文用「、」「；」, 其他语言用 ", " 与 "; "
 * - 日期时间: vue-i18n 当前 locale ('zh-CN' / 'en-US') 本身即合法 BCP47 标签,
 *   直接交给 toLocaleString / Intl.DateTimeFormat
 * 所有函数在调用时刻读取 i18n.global.locale: 组件渲染 / computed 上下文中
 * 天然参与依赖追踪, setLocale 切换语言后立即生效。
 */
import i18n from '@/locales'

/** 当前界面语言标签 (BCP47); legacy:false 模式下 locale 为 Ref */
export function currentLocale(): string {
  const locale = i18n.global.locale
  return typeof locale === 'string' ? locale : locale.value
}

function isChinese(): boolean {
  return currentLocale().toLowerCase().startsWith('zh')
}

/** 列举分隔符: 中文「、」, 其他语言 ", " */
export function listSeparator(): string {
  return isChinese() ? '、' : ', '
}

/** 子句分隔符: 中文「；」, 其他语言 "; " */
export function clauseSeparator(): string {
  return isChinese() ? '；' : '; '
}

/** 跟随当前语言的日期时间 (等价 toLocaleString(currentLocale())) */
export function formatDateTime(value: string | number | Date): string {
  return new Date(value).toLocaleString(currentLocale())
}

/** 跟随当前语言的 24 小时制 时:分 */
export function formatClockTime(value: string | number | Date): string {
  return new Date(value).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' })
}

/** 跟随当前语言的 月:日 */
export function formatMonthDay(value: string | number | Date): string {
  return new Date(value).toLocaleDateString(currentLocale(), { month: 'numeric', day: 'numeric' })
}

/** 跟随当前语言的 中等日期 + 短时间 */
export function formatDateTimeMedium(value: string | number | Date): string {
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
