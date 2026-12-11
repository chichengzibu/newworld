/**
 * New World - 批量套版(mail-merge)纯函数内核
 *
 * 【要补的短板】
 * 中文办公的经典批量场景:一份模板 + 一批数据 → N 份个性化成品
 * (工资条、通知单、客户报告、邀请函)。此前只有单份 create_artifact,
 * 批量只能逐份手调 —— 慢,且漏一份都没人知道。
 *
 * 【设计】
 * 占位符 {{key}} 的替换发生在内容字符串上、渲染器解析之前 ——
 * Markdown / CSV / 幻灯片文本三种格式零改动共用同一套替换,
 * 本模块不碰渲染与落盘,可独立单测。
 *
 * 【口径(fail-closed)】
 * 某条数据缺 key 或值为 null/undefined → 该条判失败并报缺失清单;
 * 空字符串 '' 视为「有值」,替换为空 —— 「故意留空」和「没给」要分得开。
 */

/** 占位符 {{key}}:key 允许字母/数字/下划线、中文、点、短横线;两侧空白容忍。
 *  模块级常量安全:matchAll / replace 都不留 lastIndex 状态(已实测钉死)。 */
export const PLACEHOLDER_RE = /\{\{\s*([\w\u4e00-\u9fa5.-]+)\s*\}\}/g

/** 一条批量数据:字段值允许字符串/数字/布尔;缺失与 null 表示「这条给不了」 */
export type BatchRecord = Record<string, string | number | boolean | null | undefined>

/** 替换结果:value 是替换后的文本;missing 是缺失字段清单(fail-closed) */
export type BatchSubstitutionResult =
  | { ok: true; value: string }
  | { ok: false; missing: string[] }

/** 按出现顺序提取模板里的全部占位符 key(去重) */
export function extractPlaceholders(content: string): string[] {
  const seen = new Set<string>()
  for (const match of content.matchAll(PLACEHOLDER_RE)) {
    seen.add(match[1])
  }
  return [...seen]
}

/** 用一条数据替换内容中的全部 {{key}};缺 key / 值为 null → 失败并报缺失清单 */
export function resolveItemContent(content: string, record: BatchRecord): BatchSubstitutionResult {
  return substitute(content, record)
}

/** 渲染文件名模板;缺 key 口径与 resolveItemContent 完全一致 */
export function renderFilename(template: string, record: BatchRecord): BatchSubstitutionResult {
  return substitute(template, record)
}

function substitute(
  template: string,
  record: BatchRecord,
): BatchSubstitutionResult {
  const missing: string[] = []
  const value = template.replace(PLACEHOLDER_RE, (_match, key: string) => {
    const field = record[key]
    if (field === undefined || field === null) {
      if (!missing.includes(key)) missing.push(key)
      return `{{${key}}}`
    }
    return String(field)
  })
  if (missing.length > 0) return { ok: false, missing }
  return { ok: true, value }
}
