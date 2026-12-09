/**
 * MXC 探测测试
 *
 * 【守的底线：不谎报】
 * 这个模块唯一的价值是「让用户能验证我们的结论」。
 * 所以测试要守的不是"探测准不准"（那依赖真实系统），而是：
 *   ① build 不够时必须 available:false，不能含糊
 *   ② 不可用必须给出**可行动的信息**（版本号 + 升级要求），不能只说"不支持"
 *   ③ 拿不到修订号时如实标注 revisionConfirmed:false，不假装知道
 *   ④ available:true 不得暗示"隔离已生效"
 *
 * 【关于注入版本参数】
 * ESM 下无法 spy node:os 的导出（命名空间不可配置）。
 * 所以 probeMxc 接受可选的 release / versionLabel / platform，
 * 测试直接构造版本场景 —— 测的是真实判断逻辑，不是 mock 行为。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { probeMxc, describeMxcProbe, MXC_MIN_BUILD } = await import('../../electron/sandbox/MxcProbe')

/** 构造一个 Win 环境探测 */
function winProbe(release: string, versionLabel = 'Windows 11 Pro') {
  return probeMxc({ release, versionLabel, platform: 'win32' })
}

describe('probeMxc', () => {
  it('结构完整', () => {
    const r = probeMxc()
    expect(typeof r.available).toBe('boolean')
    expect(typeof r.reason).toBe('string')
    expect(r.reason.length).toBeGreaterThan(5)
    expect(typeof r.build).toBe('number')
    expect(r.requiredBuild).toBe(MXC_MIN_BUILD)
    expect(typeof r.current).toBe('string')
  })

  it('【关键】build 低于 26100 → 必须 available:false', () => {
    const r = winProbe('10.0.19045', 'Windows 10 Pro')
    expect(r.available).toBe(false)
    expect(r.build).toBe(19045)
  })

  it('【关键】不可用时必须给出可行动信息（版本号 + 要求 + 怎么办）', () => {
    const r = winProbe('10.0.19045', 'Windows 10 Pro')
    expect(r.reason).toContain('19045')
    expect(r.reason).toContain(String(MXC_MIN_BUILD))
    expect(r.reason).toMatch(/升级|更新/)
  })

  it('Windows 10 与旧版 Win11 的提示文案不同', () => {
    const win10 = winProbe('10.0.19045', 'Windows 10 Pro')
    expect(win10.reason).toContain('Windows 10')

    // build 22000+ 是 Win11，但 22631 (23H2) 仍不够
    const win11Old = winProbe('10.0.22631', 'Windows 11 Pro')
    expect(win11Old.available).toBe(false)
    expect(win11Old.reason).toContain('24H2')
    expect(win11Old.reason).not.toContain('当前为 Windows 10')
  })

  it('build 达标 → available:true，但不谎称隔离已生效', () => {
    const r = winProbe('10.0.26100')
    expect(r.available).toBe(true)
    expect(r.reason).toMatch(/无法自动读取|更新系统补丁/)
  })

  it('【不谎报】修订号永远标记为未确认（Node 拿不到 UBR）', () => {
    expect(winProbe('10.0.26100').revisionConfirmed).toBe(false)
    expect(winProbe('10.0.19045').revisionConfirmed).toBe(false)
  })

  it('版本号无法解析时明确报错，不猜', () => {
    const r = winProbe('garbage')
    expect(r.available).toBe(false)
    expect(r.build).toBe(0)
    expect(r.reason).toContain('无法解析')
  })

  it('边界：刚好 26100 → 满足', () => {
    expect(winProbe('10.0.26100').available).toBe(true)
  })

  it('边界：26099 → 不满足', () => {
    expect(winProbe('10.0.26099').available).toBe(false)
  })

  it('非 Windows 平台明确说明只支持 Windows', () => {
    const r = probeMxc({ platform: 'linux' })
    expect(r.available).toBe(false)
    expect(r.reason).toContain('仅支持 Windows')
  })
})

describe('describeMxcProbe', () => {
  it('不可用时以 ✗ 开头并含当前系统与要求', () => {
    const text = describeMxcProbe(winProbe('10.0.19045', 'Windows 10 Pro'))
    expect(text).toContain('✗')
    expect(text).toContain('19045')
    expect(text).toContain(String(MXC_MIN_BUILD))
  })

  it('可用时以 ✓ 开头，且明确说明尚未接入', () => {
    const text = describeMxcProbe(winProbe('10.0.26100'))
    expect(text).toContain('✓')
    expect(text).toContain('尚未接入')
  })
})
