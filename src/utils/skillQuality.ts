/**
 * inc-81: 技能结构健康检查结果的共享格式化。
 *
 * 目录预览(SkillsView)与导入对话框(SkillImportDialog)用同一口径拼接
 * 问题说明,避免两处手写 join 各写各的;纯函数零依赖。
 * quality 由主进程计算(SkillDraftValidator,inc-78/79),渲染层只负责呈现。
 */

import { clauseSeparator } from '@/utils/localeFormat'

export interface SkillQualityIssueLike {
  code?: string
  message?: string
}

export interface SkillQualityLike {
  valid?: boolean
  errors?: SkillQualityIssueLike[]
  warnings?: SkillQualityIssueLike[]
}

/**
 * 把全部问题说明拼成一行(errors 在前、warnings 在后,分隔符跟随当前语言);
 * 没有问题时返回空串——调用方以「空串 = 不渲染/不提示」为准。
 * 单项缺 message 时回落 code;message 与 code 都缺的项跳过(防御 IPC 旧数据)。
 */
export function describeSkillQualityIssues(quality: SkillQualityLike | undefined | null): string {
  if (!quality) return ''
  const issues = [...(quality.errors ?? []), ...(quality.warnings ?? [])]
    .filter(i => Boolean(i) && (i.message || i.code))
  return issues.map(i => i.message || i.code || '').join(clauseSeparator())
}

export interface SecurityFindingLike {
  code?: string
  message?: string
}

export interface SecurityScanLike {
  findings?: SecurityFindingLike[]
}

/**
 * inc-82: 把安全扫描发现拼成一行(分隔符跟随当前语言);
 * 没有发现时返回空串 —— 调用方以「空串 = 不渲染/不提示」为准。
 * 单项缺 message 时回落 code;message 与 code 都缺的项跳过(防御 IPC 旧数据)。
 */
export function describeSecurityIssues(scan: SecurityScanLike | undefined | null): string {
  if (!scan) return ''
  const findings = (scan.findings ?? []).filter(f => Boolean(f) && (f.message || f.code))
  return findings.map(f => f.message || f.code || '').join(clauseSeparator())
}