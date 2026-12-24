/**
 * New World — 开源技能库安装确认门(inc-415 公开技能层 · 安装信任门)
 * ═══════════════════════════════════════════════════════════════════════
 * 纯函数:hubPreview 数据 → 确认框内容。无 electron / DOM / 网络依赖,
 * node 直接可测(tests/unit/hub-install-gate.test.ts)。
 *
 * 【为什么单独成模块】
 * 确认门是安装第三方技能前最后一道人工门,文案决定用户实际看到什么、
 * 理解什么。把拼装逻辑埋在 composable 里,测试就得 mock ElMessageBox;
 * 抽成纯函数,组合与文案可以直接钉住。
 *
 * 【信任分级(对标审计 G3②)】
 * - 官方源(内置且上游维护,如 anthropics/skills):干净 + 无脚本 → 不打扰;
 * - 社区源 / 自定义源:即使干净也披露「未经官方审核」;
 * - 任何源:启发式扫描命中 → 逐条披露规则,高危用 error 框;
 * - 正文取不到 → 不谎报「干净」,如实披露「未扫描」。
 */

import i18n from '@/locales'
import { clauseSeparator, listSeparator } from '@/utils/localeFormat'

export interface HubSecurityFinding {
  code: string
  severity: 'danger' | 'warn'
  message: string
}

export interface HubPreviewData {
  files?: string[]
  executables?: string[]
  /** null / 缺省 = 正文取不到未扫描 */
  security?: {
    findings?: HubSecurityFinding[]
    hasDanger?: boolean
    hasWarn?: boolean
  } | null
  official?: boolean
  sourceName?: string
}

export interface HubInstallGate {
  title: string
  message: string
  boxType: 'warning' | 'error'
  confirmText: string
  cancelButtonText: string
}

/** findings 超过上限就截断 —— 确认门是披露,不是审计报告 */
const MAX_FINDINGS_SHOWN = 5

export function buildHubInstallGate(data: HubPreviewData | null | undefined): HubInstallGate | null {
  if (!data) return null

  const findings = data.security?.findings ?? []
  const execs = data.executables ?? []
  const scanned = !!data.security
  const official = data.official === true

  // 官方源 + 已扫描 + 干净 + 无脚本:唯一不打扰的组合
  if (official && scanned && findings.length === 0 && execs.length === 0) return null

  const hasDanger = findings.some(f => f.severity === 'danger')
  const sections: string[] = []

  if (findings.length > 0) {
    const shown = findings.slice(0, MAX_FINDINGS_SHOWN)
    const list = shown.map(f => `[${f.severity === 'danger' ? i18n.global.t('hubInstallGate.findingDanger') : i18n.global.t('hubInstallGate.findingWarning')}] ${f.message}`).join(clauseSeparator())
    const tail = findings.length > MAX_FINDINGS_SHOWN ? i18n.global.t('hubInstallGate.findingsTail', { count: findings.length }) : ''
    sections.push(i18n.global.t('hubInstallGate.scanFound', { count: findings.length, list, tail }))
  } else if (!scanned) {
    sections.push(i18n.global.t('hubInstallGate.unscannedBody'))
  }

  if (execs.length > 0) {
    const listText = execs.slice(0, 10).map(f => `· ${f}`).join(listSeparator())
    const tail = execs.length > 10 ? i18n.global.t('hubInstallGate.execTail', { count: execs.length }) : ''
    sections.push(
      i18n.global.t('hubInstallGate.execNotice', { count: execs.length, list: listText, tail }) +
        i18n.global.t('hubInstallGate.execNoticeTail'),
    )
  }

  if (!official) {
    const name = data.sourceName ? i18n.global.t('hubInstallGate.sourceNamed', { name: data.sourceName }) : i18n.global.t('hubInstallGate.thisSkill')
    sections.push(
      i18n.global.t('hubInstallGate.communitySource', { name }) +
        (scanned ? i18n.global.t('hubInstallGate.heuristicDisclaimer') : ''),
    )
  }

  return {
    title: hasDanger ? i18n.global.t('hubInstallGate.gateTitleDanger') : i18n.global.t('hubInstallGate.gateTitleConfirm'),
    message: sections.join('\n'),
    boxType: hasDanger ? 'error' : 'warning',
    confirmText: i18n.global.t('common.installAnyway'),
    cancelButtonText: i18n.global.t('common.cancel'),
  }
}
