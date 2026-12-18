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
    const list = shown.map(f => `[${f.severity === 'danger' ? '高危' : '注意'}] ${f.message}`).join('；')
    const tail = findings.length > MAX_FINDINGS_SHOWN ? `；等共 ${findings.length} 处` : ''
    sections.push(`安全扫描发现 ${findings.length} 处风险：${list}${tail}。`)
  } else if (!scanned) {
    sections.push('无法读取技能正文（可能网络问题），未执行安全扫描。')
  }

  if (execs.length > 0) {
    const listText = execs.slice(0, 10).map(f => `· ${f}`).join('、')
    const tail = execs.length > 10 ? `，等共 ${execs.length} 个` : ''
    sections.push(
      `这个技能包含 ${execs.length} 个可执行脚本：${listText}${tail}。` +
        '它们只会在 agent 通过 Bash 调用时运行，且仍需通过白名单与确认；脚本正文不做内容扫描。',
    )
  }

  if (!official) {
    const name = data.sourceName ? `来源「${data.sourceName}」` : '该技能'
    sections.push(
      `${name}为社区/自定义来源，未经官方审核。` +
        (scanned ? '本地扫描为启发式规则，不构成安全保证。' : ''),
    )
  }

  return {
    title: hasDanger ? '安装前安全检查：发现高危内容' : '安装前确认',
    message: sections.join('\n'),
    boxType: hasDanger ? 'error' : 'warning',
    confirmText: '仍然安装',
    cancelButtonText: '取消',
  }
}
