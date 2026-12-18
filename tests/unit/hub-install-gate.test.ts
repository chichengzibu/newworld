/**
 * New World — 安装确认门纯函数测试(inc-415 公开技能层 · 安装信任门)
 * ═══════════════════════════════════════════════════════════════════════
 * 【这一批在测什么】
 * buildHubInstallGate 的**组合与文案**:什么情况下打扰用户、什么情况下
 * 不打扰、危险/注意/脚本/信任各级披露怎么拼装、超长截断。
 * 确认门是安装第三方技能前最后一道人工门 —— 文案错了等于没有门,
 * 所以每个分支都用例钉住,不靠人眼。
 *
 * 【边界】
 * 扫描规则本身由 tests/unit/skill-security-scan.test.ts 覆盖(inc-82);
 * 预览取正文的网络路径由 tests/unit/skill-hub-preview-scan.test.ts 覆盖。
 * 本文件是纯函数,无网络、无 DOM、无 electron。
 */
import { describe, it, expect } from 'vitest'
import { buildHubInstallGate, type HubPreviewData } from '../../src/composables/hubInstallGate'

const dangerFinding = { code: 'shell-pipe-exec', severity: 'danger' as const, message: '检测到网络脚本管道执行——典型供应链攻击向量' }
const warnFinding = { code: 'encoded-exec', severity: 'warn' as const, message: '检测到编码/混淆执行模式' }

describe('inc-415 安装确认门 buildHubInstallGate', () => {
  it('官方源+已扫描+干净+无脚本 → 不打扰(null)', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true, sourceName: 'Anthropic 官方技能集',
      security: { findings: [], hasDanger: false, hasWarn: false },
    })
    expect(gate).toBeNull()
  })

  it('preview 失败(null/undefined)→ 返回 null,由调用方走"预览失败"分支', () => {
    expect(buildHubInstallGate(null)).toBeNull()
    expect(buildHubInstallGate(undefined)).toBeNull()
  })

  it('官方源+danger 命中 → error 框,标题点明高危,披露规则文案', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: { findings: [dangerFinding], hasDanger: true, hasWarn: false },
    })
    expect(gate).not.toBeNull()
    expect(gate!.boxType).toBe('error')
    expect(gate!.title).toContain('高危')
    expect(gate!.message).toContain('[高危]')
    expect(gate!.message).toContain(dangerFinding.message)
    expect(gate!.confirmText).toBe('仍然安装')
    expect(gate!.cancelButtonText).toBe('取消')
  })

  it('warn-only → warning 框,披露[注意]前缀,不谎报高危', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: { findings: [warnFinding], hasDanger: false, hasWarn: true },
    })
    expect(gate!.boxType).toBe('warning')
    expect(gate!.message).toContain('[注意]')
    expect(gate!.message).not.toContain('高危内容')
  })

  it('danger+warn 混合 → error 框,两种前缀都在', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: { findings: [dangerFinding, warnFinding], hasDanger: true, hasWarn: true },
    })
    expect(gate!.boxType).toBe('error')
    expect(gate!.message).toContain('[高危]')
    expect(gate!.message).toContain('[注意]')
  })

  it('非官方源+干净+已扫描 → 仍披露"未经官方审核"(信任分级)', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: false, sourceName: 'Skill-Shelf 社区技能库',
      security: { findings: [], hasDanger: false, hasWarn: false },
    })
    expect(gate).not.toBeNull()
    expect(gate!.boxType).toBe('warning')
    expect(gate!.message).toContain('未经官方审核')
    expect(gate!.message).toContain('Skill-Shelf 社区技能库')
    expect(gate!.message).toContain('不构成安全保证')
    expect(gate!.message).not.toContain('无法读取技能正文')
  })

  it('非官方源+未扫描(security=null)→ 如实披露"未执行安全扫描",不谎报干净', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: false, sourceName: '我的团队库',
      security: null,
    })
    expect(gate).not.toBeNull()
    expect(gate!.message).toContain('未执行安全扫描')
    expect(gate!.message).toContain('未经官方审核')
    // 未扫描时不应出现"启发式…不构成安全保证"(那是已扫描口径)
    expect(gate!.message).not.toContain('不构成安全保证')
  })

  it('官方源+未扫描 → 也打扰(不能因为官方就跳过披露取不到正文)', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: null,
    })
    expect(gate).not.toBeNull()
    expect(gate!.message).toContain('未执行安全扫描')
  })

  it('可执行脚本 → 列出名单+白名单说明+脚本正文不扫描的如实披露', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md', 'scripts/a.py'], executables: ['scripts/a.py'], official: true,
      security: { findings: [], hasDanger: false, hasWarn: false },
    })
    expect(gate).not.toBeNull()
    expect(gate!.message).toContain('1 个可执行脚本')
    expect(gate!.message).toContain('scripts/a.py')
    expect(gate!.message).toContain('白名单与确认')
    expect(gate!.message).toContain('脚本正文不做内容扫描')
    expect(gate!.message).not.toContain('未经官方审核') // 官方源不加信任线
  })

  it('非官方+danger+脚本+未扫描来源名缺失 → 各节齐全,来源用"该技能"兜底', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: ['scripts/x.sh'], official: false,
      security: { findings: [dangerFinding], hasDanger: true, hasWarn: false },
    })
    expect(gate!.boxType).toBe('error')
    expect(gate!.message).toContain('[高危]')
    expect(gate!.message).toContain('可执行脚本')
    expect(gate!.message).toContain('该技能')
  })

  it('findings 超过 5 条 → 截断展示并给出总数', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      code: `r${i}`, severity: 'warn' as const, message: `规则${i}`,
    }))
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: { findings: many, hasDanger: false, hasWarn: true },
    })
    expect(gate!.message).toContain('安全扫描发现 7 处风险')
    expect(gate!.message).toContain('规则4')
    expect(gate!.message).not.toContain('规则5]')
    expect(gate!.message).toContain('等共 7 处')
  })

  it('executables 超过 10 个 → 前 10 个+总数', () => {
    const execs = Array.from({ length: 12 }, (_, i) => `s${i}.py`)
    const gate = buildHubInstallGate({
      files: ['SKILL.md', ...execs], executables: execs, official: true,
      security: { findings: [], hasDanger: false, hasWarn: false },
    })
    expect(gate!.message).toContain('12 个可执行脚本')
    expect(gate!.message).toContain('s9.py')
    expect(gate!.message).not.toContain('s10.py')
    expect(gate!.message).toContain('等共 12 个')
  })

  it('security 存在但 findings 缺省 → 按干净处理(官方源不打扰)', () => {
    const gate = buildHubInstallGate({
      files: ['SKILL.md'], executables: [], official: true,
      security: {} as HubPreviewData['security'],
    })
    expect(gate).toBeNull()
  })
})
