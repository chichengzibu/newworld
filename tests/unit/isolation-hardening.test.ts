/**
 * IsolationHardening 测试
 *
 * 【这个测试的核心目的：防止谎报】
 * 安全模块最容易出的问题是"明明做不到，却报告已启用"。
 * 用户看到"沙箱已启用"就放心跑不可信代码 —— 这是最危险的失败模式。
 *
 * 所以这里锁死的不是"功能多强"，而是：
 *   ① selfCheck 必须把做不到的项列进 unsupported，不能藏
 *   ② degraded 标记必须准确
 *   ③ describeForUser 必须让用户看懂边界
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { IsolationHardening } = await import('../../electron/sandbox/IsolationHardening')

describe('IsolationHardening', () => {
  const h = IsolationHardening.getInstance()

  it('selfCheck 结构完整', () => {
    const r = h.selfCheck()
    expect(r.platform).toBe(process.platform)
    expect(Array.isArray(r.applied)).toBe(true)
    expect(Array.isArray(r.unsupported)).toBe(true)
    expect(typeof r.degraded).toBe('boolean')
  })

  it('【关键】必须如实列出做不到的项，不能谎报完全隔离', () => {
    const r = h.selfCheck()
    // 无论哪个平台，容器级隔离都不支持（用户决策）
    const items = r.unsupported.map((u) => u.item).join('|')
    expect(items).toMatch(/容器级/)
    // degraded 必须为 true —— 我们不可能是满隔离
    expect(r.degraded, '绝不能报告为未降级（等于谎称已完全隔离）').toBe(true)
  })

  it('每条 unsupported 都必须给出原因（不能只写"不支持"）', () => {
    const r = h.selfCheck()
    for (const u of r.unsupported) {
      expect(u.reason.length, `${u.item} 缺少原因说明`).toBeGreaterThan(5)
    }
  })

  it('describeForUser 输出包含边界声明，不误导用户', () => {
    const text = h.describeForUser()
    expect(text).toContain('隔离能力')
    // 必须明确说不是容器级隔离
    expect(text).toContain('不是容器级隔离')
    // 必须有 ✓/✗ 两类，让用户看到差别
    expect(text).toContain('✓')
    expect(text).toContain('✗')
  })

  it('withUlimit 在 Windows 上原样返回（不做 shell 包装）', () => {
    const r = h.withUlimit('ls', ['-la'])
    if (process.platform === 'win32') {
      expect(r.command).toBe('ls')
      expect(r.args).toEqual(['-la'])
    } else {
      // POSIX 上必须包装，且原始命令作为独立参数（不被 shell 重新切分）
      expect(r.command).toBe('/bin/sh')
      expect(r.args).toContain('ls')
      expect(r.args).toContain('-la')
    }
  })

  it('withUlimit 不会把用户参数拼进 shell 脚本（防注入）', () => {
    const r = h.withUlimit('echo', ['$(whoami)', '; rm -rf /'])
    if (process.platform === 'win32') return
    // 危险字符串必须作为独立 args 出现，而不是拼进 -c 的脚本字符串里
    const scriptIdx = r.args.indexOf('-c')
    const script = r.args[scriptIdx + 1]
    expect(script).not.toContain('whoami')
    expect(script).not.toContain('rm -rf')
    expect(r.args).toContain('$(whoami)')
    expect(r.args).toContain('; rm -rf /')
  })

  it('hardenWorkspaceAcl 对不存在的目录明确失败', () => {
    const r = h.hardenWorkspaceAcl('/definitely/not/exist/xyz')
    expect(r.ok).toBe(false)
    expect(r.reason).toBeTruthy()
  })

  it('hardenWorkspaceAcl 在非 Windows 上明确说明不支持（不是静默成功）', () => {
    if (process.platform === 'win32') return
    const r = h.hardenWorkspaceAcl('/tmp')
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('仅 Windows')
  })
})
